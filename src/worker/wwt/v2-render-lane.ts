import { BottleShipMachine } from "./machine";
import { WwtCompiler } from "./translator";
import { sameV2Bytes } from "./v2-render-memory";

export const V2_ENTRY = 0x809f08;
export const V2_IMAGE_START = 0x7d7000;
export const V2_IMAGE_END = 0xab0000;
export const V2_CODE_END = 0x840000;
export const V2_STACK_BYTES = 0x4000;

export const V2_MAX_FRAMES = 44_100;
export type V2Slice = { address: number; bytes: Uint8Array<ArrayBufferLike> };
export type V2RenderTask = {
    state: Uint8Array<ArrayBufferLike>;
    slices: V2Slice[];
    returnPc: number;
    tick: number;
};

export async function createV2Lane(module: WebAssembly.Module, relaxed: boolean, limit: number, compactX87Compare = false) {
    const compiler = WwtCompiler.fromAbi11Module(module, "v2-worker-probe", undefined, relaxed, compactX87Compare);
    const machine = new BottleShipMachine(compiler, limit, 0x10000, 0);
    await machine.init();
    const cpu = machine.newCpu();
    const abi = machine.abi.cpu;
    const ram = new Uint8Array(machine.memory.buffer);
    const data = new DataView(ram.buffer);
    const sentinel = limit - 0x1000;
    ram[sentinel] = 0xf4;
    machine.loadModuleSync(compiler.translate(Uint8Array.of(0xf4), sentinel, [], limit), "V2 return");
    machine.canExecute = address => (address >= V2_IMAGE_START && address < V2_CODE_END) || address === sentinel;
    machine.canWriteCode = () => false;
    machine.codeEnd = address => (address & ~0xffff) + 0x10000;
    const resolveMiss = machine.onMiss;
    machine.onMiss = (state, pc) => {
        if (!machine.canExecute!(pc)) throw new Error("V2 attempted to leave the synth code region");
        return resolveMiss(state, pc);
    };
    machine.onFault = (_state, code, pc) => {
        if (pc === sentinel && code === machine.abi.fault.PRIVILEGED_INSTRUCTION) return machine.stopAddress;
        throw new Error(`V2 guest fault ${code} at ${pc.toString(16)}`);
    };
    let codeReady = false;
    return {
        run(task: V2RenderTask, output?: Uint8Array<SharedArrayBuffer>) {
            const [image] = task.slices;
            if (image.address !== V2_IMAGE_START || image.bytes.length !== V2_IMAGE_END - V2_IMAGE_START
                || task.state.length !== abi.SIZE || task.slices.length !== 3 || task.returnPc === sentinel) {
                throw new Error("Unexpected V2 render state");
            }
            for (const slice of task.slices) {
                if (slice.address < 0x1000 || slice.address + slice.bytes.length > limit) {
                    throw new Error("V2 snapshot exceeds guest RAM");
                }
            }
            const code = image.bytes.subarray(0, V2_CODE_END - V2_IMAGE_START);
            if (codeReady) {
                // The unpacked image includes writable pages. Refresh translations at
                // the handoff before using any code that the guest changed between calls.
                for (let offset = 0; offset < code.length; offset += 0x1000) {
                    const page = V2_IMAGE_START + offset;
                    if (!sameV2Bytes(code, offset, ram, page, 0x1000)) {
                        machine.invalidateTranslationPages(page >>> 12, (page >>> 12) + 1);
                    }
                }
            }
            for (const slice of task.slices) ram.set(slice.bytes, slice.address);
            codeReady = true;
            ram.set(task.state, cpu);
            data.setUint32(cpu + abi.PREEMPT_AT, (task.tick + 20_000) >>> 0, true);
            data.setUint32(cpu + abi.CODE_WRITABLE, 0, true);
            data.setUint32(cpu + abi.CALL_DEPTH, 0, true);
            data.setUint32(cpu + abi.RESUME, 0, true);
            data.setUint32(machine.tickAddr, task.tick, true);
            const esp = data.getUint32(cpu + abi.GPR + 16, true);
            if (esp < task.slices[1].address || esp + 4 > task.slices[1].address + task.slices[1].bytes.length
                || data.getUint32(esp, true) !== task.returnPc) throw new Error("Unexpected V2 stack");
            data.setUint32(esp, sentinel, true);
            const from = performance.now();
            const stop = machine.run(cpu, V2_ENTRY);
            const cpuMs = performance.now() - from;
            data.setUint32(esp, task.returnPc, true);
            if (stop !== machine.stopAddress || !sameV2Bytes(code, 0, ram, V2_IMAGE_START, code.length)) {
                throw new Error("V2 failed to return with unchanged executable bytes");
            }
            if (output) {
                output.set(ram.subarray(cpu, cpu + abi.SIZE));
                for (const { address, bytes } of task.slices) {
                    output.set(ram.subarray(address, address + bytes.length), bytes.byteOffset);
                }
            }
            return {
                cpuMs,
                state: output?.subarray(0, abi.SIZE) ?? ram.slice(cpu, cpu + abi.SIZE),
                slices: task.slices.map(({ address, bytes }) => ({
                    address,
                    bytes: output?.subarray(bytes.byteOffset, bytes.byteOffset + bytes.length)
                        ?? ram.slice(address, address + bytes.length),
                })),
            };
        },
        close: () => machine.dispose(),
    };
}
