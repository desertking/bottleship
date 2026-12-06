import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { findOpcodeSplit } from "../../src/worker/wwt/opcode-aabb";
import { centreHalfOffset, centreHex, splitHex, valueHalfOffset, valueHex } from "../../src/worker/wwt/opcode-aabb/signature";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const split = 0x21000;
const centre = 0x22000;
const value = 0x22100;
const half = 0x23000;
const stack = 0x54000;
const builder = 0x60000;
const vtable = 0x60800;
const node = 0x61000;
const primitives = 0x62000;
const boxes = 0x64000;
const bytesOf = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

function load(memory: Uint8Array) {
    const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
    memory.set(bytesOf(splitHex), split);
    memory.set(bytesOf(centreHex), centre);
    memory.set(bytesOf(valueHex), value);
    view.setUint32(centre + centreHalfOffset, half, true);
    view.setUint32(value + valueHalfOffset, half, true);
    view.setFloat32(half, 0.5, true);
}

test("OPCODE Split matches guest execution bit for bit and falls back cleanly", async () => {
    const [compilerBytes, kernel] = await Promise.all([
        Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer(),
        Bun.file(new URL("../../src/worker/wwt/opcode-aabb/prefix.wasm", import.meta.url)).arrayBuffer(),
    ]);
    const compiler = await WwtCompiler.fromBytes(compilerBytes, true, false, true);
    const machine = new BottleShipMachine(compiler, 4 << 20);
    await machine.init();
    try {
        const memory = machine.bytes;
        load(memory);
        machine.canWriteCode = () => true;
        const ranges = [{ start: split, end: split + 0x100 }, { start: centre, end: centre + 0x200 }, { start: half, end: half + 4 }];
        const match = findOpcodeSplit(memory, ranges)!;
        expect(match.pc).toBe(split);
        expect(match.half).toBe(half);
        for (const [low, high] of [[split, split + 0x73], [match.loop, split + 0x73], [centre, centre + 24], [value, value + 33]]) {
            machine.loadModuleSync(compiler.translate(memory.subarray(low, high), low, [], machine.guestLimit,
                false, 1, false, false, [], true), "OPCODE Split reference");
        }
        const { instance } = await WebAssembly.instantiate(kernel, { env: { memory: machine.memory } });
        const kernelSplit = instance.exports.split as (...args: number[]) => number;
        const cpu = machine.newCpu();
        const abi = machine.abi.cpu;
        const view = new DataView(memory.buffer);
        const initial = memory.slice(cpu, cpu + 0x400);
        let seed = 1;
        const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
        const setup = (count: number, axis: number, cw: number, mode: number) => {
            memory.set(initial, cpu);
            memory.fill(0x7d, stack - 128, stack + 16);
            memory.fill(0, builder, boxes + 24 * 512);
            view.setUint32(builder, vtable, true);
            view.setUint32(builder + 0x48, boxes, true);
            view.setUint32(vtable + 8, centre, true);
            view.setUint32(vtable + 12, value, true);
            for (let k = 0; k < 6; k++) view.setFloat32(node + 4 * k, (random() - 0.5) * 64, true);
            view.setUint32(node + 0x20, primitives, true);
            view.setUint32(node + 0x24, count, true);
            for (let i = 0; i < count; i++) {
                view.setUint32(primitives + 4 * i, (i * 7 + 3) % count, true);
                for (let k = 0; k < 6; k++) {
                    const v = mode === 1 && k < 3 ? view.getFloat32(node + 4 * k, true) * 2 - view.getFloat32(node + 12 + 4 * k, true)
                        : (random() - 0.5) * 64 * (1 + random() * 1e3);
                    view.setFloat32(boxes + 24 * i + 4 * k, v, true);
                }
                if (mode === 1) for (let k = 0; k < 3; k++) view.setFloat32(boxes + 24 * i + 12 + 4 * k, view.getFloat32(node + 12 + 4 * k, true), true);
            }
            [0x1245, node, 0x231e, 0x11110, stack, 0x11120, 0x11130, 0x11140].forEach((v, reg) =>
                view.setUint32(cpu + abi.GPR + 4 * reg, v, true));
            [machine.stopAddress, axis, builder].forEach((v, i) => view.setUint32(stack + 4 * i, v, true));
            view.setUint32(cpu + abi.FPU_TOP, 3, true);
            view.setUint8(cpu + abi.FPU_TAG, 1);
            view.setUint16(cpu + abi.FPU_CW, cw, true);
            view.setUint16(cpu + abi.FPU_SW, 0x20, true);
            view.setUint32(cpu + abi.PREEMPT_AT, 0x70000000, true);
        };
        const state = () => ({
            registers: memory.slice(cpu + abi.GPR, cpu + abi.GPR + 32),
            flags: machine.eflags(cpu),
            lazyFlags: memory.slice(cpu + abi.FK, cpu + abi.FC + 4),
            top: view.getUint32(cpu + abi.FPU_TOP, true),
            status: view.getUint16(cpu + abi.FPU_SW, true),
            tag: view.getUint8(cpu + abi.FPU_TAG),
            x87: memory.slice(cpu + abi.FPU_ST, cpu + abi.FPU_ST + 64),
            frame: memory.slice(stack - 128, stack + 16),
            data: Buffer.from(memory.slice(primitives, primitives + 4 * 512)).toString("base64"),
        });
        const cases: [number, number, number, number][] = [];
        for (const count of [2, 3, 17, 256, 511]) for (const axis of [0, 1, 2]) for (const cw of [0x007f, 0x027f, 0x037f]) for (const mode of [0, 1]) cases.push([count, axis, cw, mode]);
        const expected = cases.map(([count, axis, cw, mode]) => {
            seed = count * 131 + axis * 7 + cw + mode; setup(count, axis, cw, mode);
            expect(machine.run(cpu, split)).toBe(machine.stopAddress);
            return state();
        });
        const timing = (label: string) => {
            for (const count of [8, 64, 512]) {
                const reps = Math.max(200, 400000 / count | 0);
                seed = 9; setup(count, 1, 0x027f, 0);
                const c0 = memory.slice(cpu, cpu + 0x400), s0 = memory.slice(stack - 128, stack + 16);
                const p0 = memory.slice(primitives, primitives + 4 * count);
                const restore = () => { memory.set(c0, cpu); memory.set(s0, stack - 128); memory.set(p0, primitives); };
                let t0 = performance.now();
                for (let r = 0; r < reps; r++) restore();
                const base = performance.now() - t0;
                t0 = performance.now();
                for (let r = 0; r < reps; r++) { restore(); machine.run(cpu, split); }
                const ns = (performance.now() - t0 - base) * 1e6 / reps / count;
                console.log(label, count, ns.toFixed(2), "ns/Primitiv");
            }
        };
        timing("gast");
        const stats = { active: true, hits: 0, fallbacks: 0, splitHits: 0, splitFallbacks: 0 };
        machine.setOpcodeAabb({
            pc: split, pages: match.pages, stats,
            entries: [{ pc: split, run(pointer: number) {
                const next = kernelSplit(pointer, machine.guestLimit, machine.storeMap, match.loop, centre, value, half, split);
                if (next) stats.splitHits++; else stats.splitFallbacks++;
                return next;
            } }],
        } as never);
        for (const [i, [count, axis, cw, mode]] of cases.entries()) {
            seed = count * 131 + axis * 7 + cw + mode; setup(count, axis, cw, mode);
            expect(machine.run(cpu, split)).toBe(machine.stopAddress);
            expect(state()).toEqual(expected[i]);
        }
        timing("nativ");
        expect(stats.splitHits).toBe(cases.length);
        // A foreign vtable slot falls back without writes.
        seed = 5; setup(32, 1, 0x027f, 0);
        view.setUint32(vtable + 12, centre, true);
        const before = state();
        expect(kernelSplit(cpu, machine.guestLimit, machine.storeMap, match.loop, centre, value, half, split)).toBe(0);
        expect(state()).toEqual(before);
        console.log("Split-Replays bitgleich:", cases.length);
    } finally {
        machine.dispose();
    }
});
