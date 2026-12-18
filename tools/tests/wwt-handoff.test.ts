import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { compileHandoffProbe, runHandoffProbe, type HandoffProbeCode, type ProbeV86 } from "../bench-v86/wwt-handoff-probe";
import { WwtCpu } from "../../src/worker/wwt/cpu";
import { installWwtHypercall } from "../../src/worker/wwt/hypercall";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const lib = fileURLToPath(new URL("../../vendor/v86/build/libv86.mjs", import.meta.url));
const v86Wasm = fileURLToPath(new URL("../../vendor/v86/build/v86.wasm", import.meta.url));
const ramSize = 16 << 20;
const wasm = (file: string) => Bun.file(new URL(`../../public/${file}.wasm`, import.meta.url)).arrayBuffer();
const liveRegisters = { xmm: 0x12345678, x87: 1.25, fs: 0x55667788 };
const sharedAssets = process.env.BS_SHARED_HANDOFF_ASSETS;

async function prepareWwt(code: HandoffProbeCode, paged = false) {
    const [compiler, hypercall, d3d9Arena] = await Promise.all([
        wasm(paged ? "wwt-provider/wwt_wasm" : "wwt-provider/wwt_abi11"), wasm("wwt-hypercall"), wasm("wwt-d3d9-arena"),
    ]);
    const translator = await WwtCompiler.fromBytes(compiler, !paged);
    const machine = new BottleShipMachine(translator, ramSize, 0x1000, 0);
    try {
        await machine.init();
        await machine.wallClock?.init();
        const base = machine.nativeAlloc(4096, 4096);
        const compiled = await compileHandoffProbe(translator, ramSize, code);
        const hooks = await installWwtHypercall(machine, ramSize, base, { hypercall, d3d9Arena });
        return { cpu: new WwtCpu(machine, ramSize, hooks, base), machine, compiled };
    } catch (error) {
        machine.dispose();
        throw error;
    }
}

async function makeProbeV86(wasmPath = v86Wasm) {
    const { V86 } = await import(lib);
    return (): ProbeV86 => new V86({ autostart: false, memory_size: ramSize, wasm_path: wasmPath });
}

test("unpaged v86 guest resumes in ABI-11 WWT with live RAM, flags, x87 and XMM", async () => {
    const makeV86 = await makeProbeV86();
    for (const relaxed of [false, true]) {
        const result = await runHandoffProbe(makeV86, code => prepareWwt(code), relaxed);
        expect(result.flags & 0x41).toBe(0x41);
        expect(result.retired).toBeGreaterThan(400_000);
        expect(result.v86CompiledAtStart).toBeGreaterThan(0);
        expect(result.v86WhilePreparing).toBeGreaterThan(0);
        expect(result.compiled).toBe(0);
        expect(result.fpuTag).toBe(relaxed ? 0x7ffe : 0x3fff);
        expect(result).toMatchObject({ warm: true, before: 41, port: 42, integer: 42, ...liveRegisters });
    }
    const changed = await runHandoffProbe(makeV86, code => prepareWwt(code), true, { changeCode: true });
    expect(changed).toMatchObject({ warm: false, before: 41, port: 43, integer: 43, ...liveRegisters });
    expect(changed.compiled).toBeGreaterThan(0);
}, 30_000);

test.skipIf(!sharedAssets)("protected WWT continues in v86's shared RAM at a nonzero offset", async () => {
    const makeV86 = await makeProbeV86(`${sharedAssets}/v86.wasm`);
    const bytes = await Bun.file(`${sharedAssets}/wwt_wasm.wasm`).arrayBuffer();
    for (const [relaxedX87, changeCode] of [[false, false], [false, true], [true, false], [true, true]]) {
        const translator = await WwtCompiler.fromBytes(bytes, false, false, relaxedX87);
        const result = await runHandoffProbe(makeV86, async (code, source) => {
            const machine = new BottleShipMachine(translator, ramSize, 0x1000, 0,
                { memory: source.wasm_memory, offset: source.mem8.byteOffset });
            try {
                await machine.init();
                const compiled = await compileHandoffProbe(translator, ramSize, code, true);
                const cpu = new WwtCpu(machine, ramSize, {
                    pageAddress: 0, d3d9ArenaExports: {}, supportsHandler: () => false,
                    dispatch: () => false, integerRoute: () => "general",
                }, machine.nativeAlloc(4096, 4096));
                return { machine, compiled, cpu };
            } catch (error) {
                machine.dispose();
                throw error;
            }
        }, true, { paged: true, changeCode });
        const expected = changeCode ? 43 : 42;
        expect(result.v86CompiledAtStart).toBeGreaterThan(0);
        expect(result.v86WhilePreparing).toBeGreaterThan(0);
        expect(result).toMatchObject({
            sharedRam: true, warm: !changeCode, before: 41, port: expected,
            integer: expected, resultInV86Ram: expected, ...liveRegisters,
        });
        expect(result.stagedHits).toBe(changeCode ? 0 : 1);
        expect(result.hleResult).toBe(22);
        expect(result.compiled > 0).toBe(changeCode);
        expect(result.wwtTsc).toBeGreaterThan(result.v86Tsc);
    }
}, 30_000);

test("protected WWT resumes an identity-paged guest and rejects aliased pages", async () => {
    const makeV86 = await makeProbeV86();
    const paged = { paged: true };
    const prepareProtected = (code: HandoffProbeCode) => prepareWwt(code, true);
    const result = await runHandoffProbe(makeV86, prepareProtected, true, paged);
    expect(result).toMatchObject({ warm: true, compiled: 0, before: 41, port: 42, integer: 42, ...liveRegisters });
    await expect(runHandoffProbe(makeV86, code => prepareWwt(code), true, paged)).rejects.toThrow("paging requires the protected provider");
    await expect(runHandoffProbe(makeV86, prepareProtected, true, { ...paged, aliasDataPage: true })).rejects.toThrow("identity page map");
}, 30_000);

test.skipIf(!sharedAssets)("protected WWT yields at the scheduler park without spending the instruction budget", async () => {
    const compiler = await WwtCompiler.fromBytes(await Bun.file(`${sharedAssets}/wwt_wasm.wasm`).arrayBuffer());
    const offset = 0x10000;
    const initial = (offset + ramSize) / 0x10000;
    const memory = new WebAssembly.Memory({ initial, maximum: 65536, shared: true });
    const machine = new BottleShipMachine(compiler, ramSize, 0x1000, 0, { memory, offset });
    try {
        await machine.init();
        const cpu = new WwtCpu(machine, ramSize, {
            pageAddress: 0, d3d9ArenaExports: {}, supportsHandler: () => false,
            dispatch: () => false, integerRoute: () => "general",
        }, machine.nativeAlloc(4096, 4096));
        const park = 0x100000;
        cpu.mem8.set([0xeb, 0xfe], park);
        cpu.instruction_pointer[0] = park;
        const budget = new Uint32Array(memory.buffer, cpu.wm.exports.get_cycle_budget_ptr(), 1);
        budget[0] = 50_000;
        const release = cpu.wm.exports.set_wwt_park_exit!(park);
        cpu.main_loop();
        expect(cpu.instruction_counter[0]).toBe(0);
        expect(cpu.instruction_pointer[0]).toBe(park);

        // If the bytes at the scheduler address change, execute the replacement.
        cpu.mem8.set([0x40, 0xeb, 0xfe], park); // inc eax; jmp $
        cpu.main_loop();
        expect(cpu.reg32[0]).toBe(1);
        expect(cpu.instruction_pointer[0]).toBe(park + 1);
        release();
    } finally {
        machine.dispose();
    }
});

test.skipIf(!sharedAssets)("staged WWT honors the selected x87 precision mode", async () => {
    const bytes = await Bun.file(`${sharedAssets}/wwt_wasm.wasm`).arrayBuffer();
    const offset = 0x10000;
    const entry = 0x100000;
    const data = 0x101000;
    const stack = 0x200000;
    for (const relaxed of [false, true]) {
        const compiler = await WwtCompiler.fromBytes(bytes, false, false, relaxed);
        const memory = new WebAssembly.Memory({ initial: (offset + ramSize) / 0x10000, maximum: 65536, shared: true });
        const machine = new BottleShipMachine(compiler, ramSize, 0x1000, 0, { memory, offset });
        try {
            await machine.init();
            const cpu = machine.newCpu();
            const guest = new DataView(memory.buffer, offset, ramSize);
            new Uint8Array(memory.buffer, offset + entry, 27).set([
                0xdb, 0xe3,                         // fninit (PC=64)
                0xdd, 0x05, 0, 0x10, 0x10, 0,      // fld qword [data]
                0xdc, 0x05, 8, 0x10, 0x10, 0,      // fadd qword [data+8]
                0xdc, 0x25, 0, 0x10, 0x10, 0,      // fsub qword [data]
                0xdd, 0x1d, 16, 0x10, 0x10, 0,     // fstp qword [data+16]
                0xc3,
            ]);
            guest.setFloat64(data, 1, true);
            guest.setFloat64(data + 8, 2 ** -55, true);
            guest.setUint32(stack, machine.stopAddress, true);
            const native = new DataView(memory.buffer);
            native.setUint32(cpu + machine.abi.cpu.GPR + 16, stack, true);
            native.setUint32(cpu + machine.abi.cpu.PREEMPT_AT, 0x70000000, true);
            expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
            expect(guest.getFloat64(data + 16, true)).toBe(relaxed ? 0 : 2 ** -55);
        } finally {
            machine.dispose();
        }
    }
});
