import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { WwtSharedEflags } from "../../src/worker/wwt/shared-eflags";

const GUEST_LIMIT = 4 << 20;
const ENTRY = 0x20000;
const STACK = 0x18000;
const DATA = 0x16000;

async function createMachine(share: boolean) {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const flags = globalThis as { __wwtSharedFlagHelper?: boolean };
    const prior = flags.__wwtSharedFlagHelper;
    flags.__wwtSharedFlagHelper = share;
    let machine;
    try {
        machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    } finally {
        flags.__wwtSharedFlagHelper = prior;
    }
    await machine.init();
    return { compiler, machine };
}

test("sharing unused EFLAGS keeps the demand path's x86 state and fault address", async () => {
    const run = async (share: boolean) => {
        const { machine } = await createMachine(share);
        try {
            const cpu = machine.newCpu();
            const mem = new Uint8Array(machine.memory.buffer);
            const view = new DataView(mem.buffer);
            const { GPR, PREEMPT_AT } = machine.abi.cpu;
            const code = Uint8Array.of(0x8b, 0x06, 0x83, 0xc0, 0x07, 0x89, 0x07, 0xc3);
            // mov eax,[esi]; add eax,7; mov [edi],eax; ret.
            mem.set(code, ENTRY);
            view.setUint32(DATA, 0x7ffffffb, true);
            machine.codeEnd = () => ENTRY + code.length;
            let fault: number[] | undefined;
            machine.onFault = (_cpu, code, eip, address) => {
                fault = [code, eip, address];
                return machine.stopAddress;
            };
            const execute = (address: number) => {
                view.setUint32(cpu + GPR + 16, STACK, true);
                view.setUint32(cpu + GPR + 24, address, true);
                view.setUint32(cpu + GPR + 28, DATA + 4, true);
                view.setUint32(cpu + PREEMPT_AT, 0xffffffff, true);
                view.setUint32(STACK, machine.stopAddress, true);
                expect(machine.run(cpu, ENTRY)).toBe(machine.stopAddress);
                return { registers: [...new Uint32Array(mem.buffer, cpu + GPR, 8)],
                    flags: machine.eflags(cpu), value: view.getUint32(DATA + 4, true) };
            };
            const result = execute(DATA);
            expect(result.value).toBe(0x80000002);
            const afterFault = execute(0);
            expect(fault).toEqual([0xc0000005, ENTRY, 0]);
            const linker = (machine as unknown as { flagLinker?: WwtSharedEflags }).flagLinker;
            if (share) expect(linker?.stats.linkedModules).toBe(1);
            return { result, afterFault, fault };
        } finally {
            machine.dispose();
        }
    };
    expect(await run(true)).toEqual(await run(false));
});

test("sharing preserves module metadata and translates every Wasm fault offset", async () => {
    const { compiler, machine } = await createMachine(true);
    try {
        const helper = compiler.translate(Uint8Array.of(0xc3), ENTRY + 0x1000, [], GUEST_LIMIT, false, 1);
        const { instance } = machine.loadModuleSync(helper, "flags-template");
        const linker = WwtSharedEflags.create(helper, instance.exports.eflags as CallableFunction, compiler.abi.traps_section)!;
        const input = compiler.translate(Uint8Array.of(0x8b, 0x06, 0x89, 0x07, 0xc3),
            ENTRY, [], GUEST_LIMIT, false, 0);
        const linked = linker.link(input);
        expect(linked.length).toBeLessThan(input.length);
        const stockModule = new WebAssembly.Module(input);
        const linkedModule = new WebAssembly.Module(linked);
        expect(WebAssembly.Module.imports(linkedModule)).toEqual([
            ...WebAssembly.Module.imports(stockModule), { module: "env", name: "eflags", kind: "function" },
        ]);
        expect(WebAssembly.Module.exports(linkedModule)).toEqual(WebAssembly.Module.exports(stockModule));
        const stockEflags = machine.loadModuleSync(stockModule, "stock-flags").instance.exports.eflags as CallableFunction;
        const linkedEflags = machine.loadModuleSync(linkedModule, "shared-flags").instance.exports.eflags as CallableFunction;
        for (const width of [0, 0x100, 0x200]) {
            for (let kind = 0; kind < 16; kind++) {
                for (const value of [0, 1, -1, 0x7fffffff, -0x80000000]) {
                    expect(linkedEflags(width | kind, value, value + 1, value - 1, 1)).toBe(
                        stockEflags(width | kind, value, value + 1, value - 1, 1));
                }
            }
        }
        for (const section of ["name", "wwt.smc_ranges", "wwt.funcs", "wwt.residue"]) {
            expect(WebAssembly.Module.customSections(linkedModule, section)).toEqual(
                WebAssembly.Module.customSections(stockModule, section));
        }
        const trapName = compiler.abi.traps_section!;
        const [stockTraps] = WebAssembly.Module.customSections(stockModule, trapName);
        if (stockTraps) {
            const [linkedTraps] = WebAssembly.Module.customSections(linkedModule, trapName);
            const before = new Uint32Array(stockTraps), after = new Uint32Array(linkedTraps);
            expect(after[0]).toBeGreaterThan(0);
            const shift = after[1] - before[1];
            expect(shift).toBeLessThan(0);
            for (let i = 1; i < before.length; i += 4) {
                expect(after[i]).toBe(before[i] + shift);
                expect(linked[after[i]]).toBe(input[before[i]]);
                expect([...after.subarray(i + 1, i + 4)]).toEqual([...before.subarray(i + 1, i + 4)]);
            }
        }
        const truncated = input.subarray(0, input.length - 1);
        expect(linker.link(truncated)).toBe(truncated);
        const readsFlags = compiler.translate(Uint8Array.of(0x9c, 0x58, 0xc3), ENTRY, [], GUEST_LIMIT, false, 0);
        expect(linker.link(readsFlags)).toBe(readsFlags);
    } finally {
        machine.dispose();
    }
});

test.each(["wwt_abi11_function_regions", "wwt_wasm"])("materialized and pending flags match %s", async provider => {
    const bytes = await Bun.file(new URL(`../../public/wwt-provider/${provider}.wasm`, import.meta.url)).arrayBuffer();
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(bytes), GUEST_LIMIT);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const A = machine.abi.cpu;
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        for (const kind of [0, 1, 2, 0x100, 0x201]) {
            set(A.FK, kind);
            for (let i = 0; i < 4096; i++) {
                const value = i | 0xfffff000;
                set(A.FA, value + 1);
                set(A.FB, i);
                set(A.FC, i & 1);
                set(A.FR, value);
                set(A.DF, i & 1);
                set(A.EFLAGS_SYS, i & 0x200);
                const flags = machine["evalFlags"](kind, value, value + 1, i, i & 1);
                expect(machine.eflags(cpu)).toBe(flags | ((i & 1) << 10) | (i & 0x200) | 2);
            }
        }
    } finally {
        machine.dispose();
    }
});
