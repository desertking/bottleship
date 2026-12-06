import type { WwtCpu } from "./cpu";
import type { BottleShipMachine } from "./machine";
import { V2_ENTRY, V2_IMAGE_START, V2_IMAGE_END, V2_STACK_BYTES, V2_MAX_FRAMES, type V2RenderTask } from "./v2-render-lane";
import { sameV2Bytes } from "./v2-render-memory";

export { V2_ENTRY } from "./v2-render-lane";

type Result = { cpuMs: number; state: Uint8Array; slices: V2RenderTask["slices"] };
type Pending = {
    task: V2RenderTask;
    ended?: number;
    result?: Result;
    submitted: number;
    expectedMs: number;
    nativeEsp: number;
    presents: number;
    sequence: number;
    wake?: () => void;
    timer: ReturnType<typeof setTimeout>;
};

const signature = [0x60, 0x9b, 0xd9, 0x3d, 0x44, 0x4f, 0x8c, 0, 0x66, 0xa1, 0x44, 0x4f, 0x8c, 0];

export function hasV2RenderEntry(machine: BottleShipMachine): boolean {
    const ram = new Uint8Array(machine.memory.buffer);
    return machine.abi.version === 11 && signature.every((byte, index) => byte === ram[V2_ENTRY + index]);
}

export async function installV2RenderProbe(machine: BottleShipMachine, cpu: WwtCpu, thread: () => number,
    park: () => (() => void) | undefined, presents: () => number) {
    const ram = new Uint8Array(machine.memory.buffer);
    const data = new DataView(ram.buffer);
    const abi = machine.abi.cpu;
    const matches = () => signature.every((byte, index) => byte === ram[V2_ENTRY + index]);
    if (machine.abi.version !== 11 || !matches()) throw new Error("Expected unpacked .kkrieger V2 routine");
    const packetSize = abi.SIZE + (V2_IMAGE_END - V2_IMAGE_START) + V2_STACK_BYTES + 20 + 8 * V2_MAX_FRAMES;
    const input = new SharedArrayBuffer(packetSize);
    const output = new SharedArrayBuffer(packetSize);
    const queue = new Int32Array(new SharedArrayBuffer(8));
    let sequence = 0;
    const worker = new Worker(new URL("./v2-render.worker.ts", import.meta.url), { type: "module" });
    try {
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("V2 worker startup timeout")), 10_000);
            worker.onerror = event => {
                clearTimeout(timer);
                reject(new Error(event.message));
            };
            worker.onmessage = ({ data }) => {
                clearTimeout(timer);
                if (data?.ready) resolve();
                else reject(new Error(data?.error || "V2 worker startup failed"));
            };
            worker.postMessage({ ...machine.probeCompiler, limit: machine.guestLimit, output, queue });
        });
    } catch (error) {
        worker.terminate();
        throw error;
    }

    let pending: Pending | undefined;
    let disabled = false;
    let warmed = false;
    const stats = { entries: 0, offloaded: 0, committed: 0, fallback: 0, conflicts: 0, misses: 0,
        cpuMs: 0, serviceMs: 0, snapshotMs: 0, validationMs: 0, renderToCommitMs: 0, commitMisses: 0,
        overlappedPresents: 0, maxLateMs: 0, frames: 0, warmupMs: 0, warmupCpuMs: 0, lastError: "" };
    function finish(result?: Result, error?: string) {
        if (!pending || pending.ended !== undefined) return;
        clearTimeout(pending.timer);
        if (error) {
            stats.lastError = error;
            disabled = true;
            worker.terminate();
        }
        if (!pending.wake) {
            stats.warmupMs = performance.now() - pending.submitted;
            stats.warmupCpuMs = result?.cpuMs ?? 0;
            warmed = result !== undefined;
            pending = undefined;
            return;
        }
        pending.ended = performance.now();
        pending.result = result;
        pending.wake();
    }
    worker.onerror = event => finish(undefined, event.message);
    worker.onmessage = ({ data }) => {
        if (data.error) {
            finish(undefined, data.error);
            return;
        }
        if (!pending || data.sequence !== pending.sequence || Atomics.load(queue, 1) !== data.sequence) return;
        finish({
            cpuMs: data.cpuMs,
            state: new Uint8Array(output, 0, abi.SIZE),
            slices: pending.task.slices.map(({ address, bytes }) => ({
                address, bytes: new Uint8Array(output, bytes.byteOffset, bytes.length),
            })),
        });
    };

    const decide = (native: number): number => {
        if (thread() !== 2) return 0;
        const esp = data.getUint32(native + abi.GPR + 16, true);
        if (pending) {
            if (pending.ended === undefined || pending.nativeEsp !== esp) return 0;
            const { result, task, submitted, expectedMs } = pending;
            stats.overlappedPresents += Math.max(0, presents() - pending.presents);
            const latency = performance.now() - submitted;
            pending = undefined;
            stats.serviceMs += latency;
            if (latency > expectedMs) {
                stats.misses++;
                stats.maxLateMs = Math.max(stats.maxLateMs, latency - expectedMs);
            }
            if (!result || result.state.length !== abi.SIZE || result.slices.length !== task.slices.length) {
                stats.fallback++;
                return 0;
            }
            const validationStarted = performance.now();
            for (const [index, original] of task.slices.entries()) {
                const after = result.slices[index];
                if (after.address !== original.address || after.bytes.length !== original.bytes.length
                    || !sameV2Bytes(original.bytes, 0, ram, original.address, original.bytes.length)) {
                    stats.validationMs += performance.now() - validationStarted;
                    stats.conflicts++;
                    return 0;
                }
            }
            stats.validationMs += performance.now() - validationStarted;
            const end = new DataView(result.state.buffer, result.state.byteOffset, result.state.byteLength);
            if (end.getUint32(abi.GPR + 16, true) !== esp + 20) {
                stats.fallback++;
                disabled = true;
                stats.lastError = "Unexpected V2 return stack";
                return 0;
            }
            for (const slice of result.slices) ram.set(slice.bytes, slice.address);
            // The native scheduling fields belong to the owning machine.
            ram.set(result.state.subarray(abi.GPR, abi.FAULT_CODE), native + abi.GPR);
            ram.set(result.state.subarray(abi.FPU_I64, abi.FPU_I64_VALID + 1), native + abi.FPU_I64);
            ram.set(result.state.subarray(abi.FPU_EXT_LO, abi.FPU_EXT_RESULT), native + abi.FPU_EXT_LO);
            data.setUint32(native + abi.EIP, task.returnPc, true);
            stats.committed++;
            stats.cpuMs += result.cpuMs;
            const renderToCommit = performance.now() - submitted;
            stats.renderToCommitMs += renderToCommit;
            if (renderToCommit > expectedMs) stats.commitMisses++;
            return task.returnPc;
        }

        stats.entries++;
        if (disabled || !matches() || esp < V2_STACK_BYTES + 0x1000 || esp + 20 > machine.guestLimit) return 0;
        const returnPc = data.getUint32(esp, true);
        const pcm = data.getUint32(esp + 4, true);
        const frames = data.getUint32(esp + 8, true);
        const separate = data.getUint32(esp + 12, true);
        const pcmSize = frames * 8;
        const stackStart = esp - V2_STACK_BYTES;
        const stackSize = V2_STACK_BYTES + 20;
        const overlaps = (a: number, n: number, b: number, m: number) => a < b + m && b < a + n;
        const pcmInImage = pcm >= V2_IMAGE_START && pcm + pcmSize <= V2_IMAGE_END;
        if (!frames || frames > V2_MAX_FRAMES || separate || pcm < 0x1000 || pcm + pcmSize > machine.guestLimit
            || returnPc < 0x1000 || returnPc >= machine.guestLimit
            || (!pcmInImage && overlaps(pcm, pcmSize, V2_IMAGE_START, V2_IMAGE_END - V2_IMAGE_START))
            || overlaps(stackStart, stackSize, V2_IMAGE_START, V2_IMAGE_END - V2_IMAGE_START)
            || overlaps(stackStart, stackSize, pcm, pcmSize)) return 0;
        const snapshotStarted = performance.now();
        const state = new Uint8Array(input, 0, abi.SIZE);
        state.set(ram.subarray(native, native + abi.SIZE));
        let offset = abi.SIZE;
        const slices = [[V2_IMAGE_START, V2_IMAGE_END], [stackStart, esp + 20], [pcm, pcmInImage ? pcm : pcm + pcmSize]]
            .map(([address, end]) => {
                const bytes = new Uint8Array(input, offset, end - address);
                bytes.set(ram.subarray(address, end));
                offset += bytes.length;
                return { address, bytes };
            });
        const task: V2RenderTask = { state, slices, returnPc, tick: data.getUint32(machine.tickAddr, true) };
        stats.snapshotMs += performance.now() - snapshotStarted;
        // The first task compiles the lane's hot path privately. The guest runs
        // its original render call while the lane warms and keeps its own PCM.
        let wake: (() => void) | undefined;
        if (warmed) {
            cpu.publishGuestState(native, V2_ENTRY);
            wake = park();
            if (!wake) return 0;
        }
        const timer = setTimeout(() => finish(undefined, "V2 render timeout"), 30_000);
        sequence++;
        pending = { task, submitted: performance.now(), expectedMs: frames / 44_100 * 1000,
            nativeEsp: esp, presents: presents(), sequence, wake, timer };
        if (wake) {
            stats.offloaded++;
            stats.frames += frames;
        }
        Atomics.store(queue, 0, sequence);
        try { worker.postMessage({ task, sequence }); }
        catch (error) { finish(undefined, String(error)); }
        return wake ? machine.yieldAddress : 0;
    };
    const dispose = () => {
        if (pending) clearTimeout(pending.timer);
        pending = undefined;
        worker.terminate();
    };
    try {
        machine.setProbeEntry(V2_ENTRY, decide, dispose);
    } catch (error) {
        dispose();
        throw error;
    }
    return () => ({ ...stats, pending: Boolean(pending) });
}
