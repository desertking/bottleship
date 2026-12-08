import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const EXE = process.env.BLITZ3D_EXE ?? `${process.env.HOME}/tools/codex-auftraege/youtestament-online/.arbeit/installed/The You Testament (Windowed).exe`;
const KERNEL = process.env.BLITZ3D_KERNEL ?? new URL("../../src/worker/wwt/blitz3d/kernel.wasm", import.meta.url).pathname;
const ENTRY = 0x10075fb0;
const STATS = 0x1013570c;
const CURR = 0x1013867c;
const DEBUGGER = 0x10131280;
const RING = 0x10136660;
const COUNTER = 0x10130e50;

const HEAP = 0x10400000;
const STACK = 0x10800000;
const LIMIT = 0x10a00000;

function loadPe(memory: Uint8Array, file: Uint8Array) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const pe = view.getUint32(0x3c, true);
    const sections = view.getUint16(pe + 6, true);
    const optional = view.getUint16(pe + 20, true);
    const base = view.getUint32(pe + 52, true);
    memory.set(file.subarray(0, 0x1000), base);
    for (let s = 0; s < sections; s++) {
        const h = pe + 24 + optional + 40 * s;
        const va = view.getUint32(h + 12, true), raw = view.getUint32(h + 16, true), ptr = view.getUint32(h + 20, true);
        memory.set(file.subarray(ptr, ptr + raw), base + va);
    }
}

test.skipIf(!existsSync(EXE) || !existsSync(KERNEL))("Blitz3D Frustum(Frustum, Transform) nativ bitgleich zur Gastausführung", async () => {
    const [compilerBytes, kernelBytes] = [
        readFileSync(process.env.BLITZ3D_PROVIDER ?? new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url)),
        readFileSync(KERNEL),
    ];
    const compiler = await WwtCompiler.fromBytes(compilerBytes, true, false, true);
    const machine = new BottleShipMachine(compiler, LIMIT);
    await machine.init();
    try {
        const memory = machine.bytes;
        const view = new DataView(memory.buffer);
        loadPe(memory, readFileSync(EXE));
        machine.canWriteCode = () => false;
        const { instance } = await WebAssembly.instantiate(kernelBytes, { env: { memory: machine.memory } });
        const run = instance.exports.run as (...args: number[]) => number;
        const cpu = machine.newCpu();
        const abi = machine.abi.cpu;
        const initial = memory.slice(cpu, cpu + abi.SIZE);
        const pristineData = memory.slice(0x10111000, 0x10180000);
        let seed = 1;
        const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
        const f32 = (a: number, v: number) => view.setFloat32(a, v, true);
        const u32 = (a: number, v: number) => view.setUint32(a, v >>> 0, true);
        const src = HEAP, tform = HEAP + 0x200, dst = HEAP + 0x400;
        const setup = (k: number, cw: number) => {
            memory.set(initial, cpu);
            memory.set(pristineData, 0x10111000);
            memory.fill(0x5a, STACK - 0x4000, STACK + 0x100);
            const scale = [0.01, 1, 10, 1000][k % 4];
            for (let i = 0; i < 0x100; i += 4) f32(src + i, (random() - 0.5) * scale * 4);
            if (k % 7 === 3) for (let i = 0x60; i < 0x6c; i += 4) f32(src + i + 12, view.getFloat32(src + i, true));
            const ang = random() * 6.3, c = Math.cos(ang), s = Math.sin(ang), z = 0.25 + random() * 3;
            [c * z, 0, -s * z, 0, z, 0, s * z, 0, c * z, (random() - 0.5) * 50, (random() - 0.5) * 50, (random() - 0.5) * 50].forEach((v, i) => f32(tform + 4 * i, v));
            for (let i = 0; i < 0x100; i += 4) u32(dst + i, 0x7fc00000 + i);
            const esp = STACK - 0x40;
            [machine.stopAddress, src, tform].forEach((v, i) => u32(esp + 4 * i, v));
            [0x1245, dst, 0x231e, 0x11110, esp, 0x11120, 0x11130, 0x11140].forEach((v, reg) => u32(cpu + abi.GPR + 4 * reg, v));
            view.setUint32(cpu + abi.FPU_TOP, Math.floor(random() * 8), true);
            view.setUint8(cpu + abi.FPU_TAG, 0);
            view.setUint16(cpu + abi.FPU_CW, cw, true);
            view.setUint16(cpu + abi.FPU_SW, 0x20, true);
            view.setUint32(cpu + abi.PREEMPT_AT, 0x70000000, true);
        };
        const state = () => ({
            registers: Array.from(new Uint32Array(memory.slice(cpu + abi.GPR, cpu + abi.GPR + 32).buffer)).map(x => x.toString(16)),
            flags: machine.eflags(cpu),
            lazy: Array.from(new Uint32Array(memory.slice(cpu + abi.FK, cpu + abi.FC + 4).buffer)),
            top: view.getUint32(cpu + abi.FPU_TOP, true),
            status: view.getUint16(cpu + abi.FPU_SW, true),
            tag: view.getUint8(cpu + abi.FPU_TAG),
            x87: Buffer.from(memory.slice(cpu + abi.FPU_ST, cpu + abi.FPU_ST + 64)).toString("hex"),
            stack: Buffer.from(memory.slice(STACK - 0x4000, STACK + 0x100)).toString("base64"),
            dst: Buffer.from(memory.slice(dst, dst + 0x100)).toString("hex"),
            data: Buffer.from(memory.slice(0x10111000, 0x10180000)).toString("base64"),
        });
        const cases: [number, number, number][] = [];
        for (let i = 0; i < 160; i++) cases.push([i % 9, [0x037f, 0x027f, 0x007f, 0x003f][i % 4], i]);
        let hits = 0;
        const diffs: string[] = [];
        for (const [k, cw, i] of cases) {
            seed = 3000 + i; setup(k, cw);
            expect(machine.run(cpu, ENTRY)).toBe(machine.stopAddress);
            const expected = state();
            seed = 3000 + i; setup(k, cw);
            const before = state();
            const next = run(cpu, LIMIT, machine.storeMap, ENTRY, 0) >>> 0;
            if (next === 0) {
                const after = state();
                for (const key of ["registers", "lazy", "x87", "status", "dst", "data"] as const) {
                    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) diffs.push(`Fall ${i}: Rückfall verändert ${key}`);
                }
                diffs.push(`Fall ${i}: Rückfall`);
                continue;
            }
            hits++;
            expect(next).toBe(machine.stopAddress);
            const actual = state();
            for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
                if (JSON.stringify(actual[key]) !== JSON.stringify(expected[key])) diffs.push(`Fall ${i} k=${k} cw=${cw.toString(16)}: ${key}`);
            }
        }
        console.log("Frustum Treffer", hits, "von", cases.length, "Unterschiede", diffs.length, diffs.slice(0, 20));
        expect(diffs.filter(d => !d.endsWith("Rückfall"))).toEqual([]);
        expect(hits).toBeGreaterThan(cases.length * 0.7);
    } finally {
        machine.dispose();
    }
});
