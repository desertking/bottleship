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

async function makeProbeV86() {
    const { V86 } = await import(lib);
    return (): ProbeV86 => new V86({ autostart: false, memory_size: ramSize, wasm_path: v86Wasm });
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

test("protected WWT resumes an identity-paged guest and rejects aliased pages", async () => {
    const makeV86 = await makeProbeV86();
    const paged = { paged: true };
    const prepareProtected = (code: HandoffProbeCode) => prepareWwt(code, true);
    const result = await runHandoffProbe(makeV86, prepareProtected, true, paged);
    expect(result).toMatchObject({ warm: true, compiled: 0, before: 41, port: 42, integer: 42, ...liveRegisters });
    await expect(runHandoffProbe(makeV86, code => prepareWwt(code), true, paged)).rejects.toThrow("paging requires the protected provider");
    await expect(runHandoffProbe(makeV86, prepareProtected, true, { ...paged, aliasDataPage: true })).rejects.toThrow("identity page map");
}, 30_000);
