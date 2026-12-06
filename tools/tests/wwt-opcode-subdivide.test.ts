import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { findOpcodeSubdivide } from "../../src/worker/wwt/opcode-aabb";
import { centreHex, splitHex, subdivideHex, validateHex, valueHex, valuesHex } from "../../src/worker/wwt/opcode-aabb/signature";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const subdivide = 0x743690;
const split = 0x743610;
const centre = 0x72e5a0;
const value = 0x747370;
const values = 0x7473a0;
const validate = 0x72e5c0;
const half = 0xb03504;
const bias = 0xb02600;
const stack = 0x154000;
const builder = 0x160000;
const vtable = 0x160800;
const node = 0x161000;
const primitives = 0x162000;
const boxes = 0x170000;
const pool = 0x1a0000;
const bytesOf = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

test.skipIf(!process.env.SLENDER_TEXT)("OPCODE Subdivide splatter prefix matches guest execution bit for bit", async () => {
    const [compilerBytes, kernel, text] = await Promise.all([
        Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer(),
        Bun.file(new URL("../../src/worker/wwt/opcode-aabb/prefix.wasm", import.meta.url)).arrayBuffer(),
        Bun.file(process.env.SLENDER_TEXT!).arrayBuffer(),
    ]);
    const compiler = await WwtCompiler.fromBytes(compilerBytes, true, false, true);
    const machine = new BottleShipMachine(compiler, 16 << 20);
    await machine.init();
    try {
        const memory = machine.bytes;
        const view = new DataView(memory.buffer);
        const image = new Uint8Array(text);
        const code = (address: number, length: number) => memory.set(image.subarray(address - 0x401000, address - 0x401000 + length), address);
        code(subdivide, 1417);
        expect(Buffer.from(memory.subarray(subdivide, subdivide + 0x201)).toString("hex").length).toBe(subdivideHex.length);
        code(split, splitHex.length / 2);
        code(centre, centreHex.length / 2);
        code(value, valueHex.length / 2);
        code(values, valuesHex.length / 2);
        code(validate, validateHex.length / 2);
        view.setFloat32(half, 0.5, true);
        view.setFloat32(bias, 4294967296, true);
        machine.canWriteCode = () => true;
        const ranges = [{ start: 0x72e000, end: 0x748000 }];
        const match = findOpcodeSubdivide(memory, ranges)!;
        expect(match.pc).toBe(subdivide);
        expect(match.half).toBe(half);
        for (const [low, high] of [[subdivide, subdivide + 1417], [subdivide + 0x1a7, subdivide + 1417],
            [split, split + 0x73], [centre, centre + 24], [value, value + 33], [values, values + 90], [validate, validate + 14]]) {
            machine.loadModuleSync(compiler.translate(memory.subarray(low, high), low, [], machine.guestLimit,
                false, 1, false, false, [], true), "OPCODE Subdivide reference");
        }
        const { instance } = await WebAssembly.instantiate(kernel, { env: { memory: machine.memory } });
        const kernelSubdivide = instance.exports.subdivide as (...args: number[]) => number;
        const cpu = machine.newCpu();
        const abi = machine.abi.cpu;
        const initial = memory.slice(cpu, cpu + 0x400);
        let seed = 1;
        const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
        const setup = (count: number, cw: number, scale: number, top: number) => {
            memory.set(initial, cpu);
            memory.fill(0x7d, stack - 256, stack + 16);
            memory.fill(0, builder, pool + 0x1000);
            view.setUint32(builder, vtable, true);
            view.setUint32(builder + 4, 1, true);
            view.setUint32(builder + 8, 2, true);
            view.setUint32(builder + 0x1c, pool, true);
            view.setUint32(builder + 0x48, boxes, true);
            [0x72eae0, 0x7472f0, centre, value, values, validate].forEach((fn, i) => view.setUint32(vtable + 4 * i, fn, true));
            view.setUint32(node + 0x20, primitives, true);
            view.setUint32(node + 0x24, count, true);
            for (let i = 0; i < count; i++) {
                view.setUint32(primitives + 4 * i, (i * 7 + 3) % count, true);
                for (let k = 0; k < 3; k++) {
                    const lo = (random() - 0.5) * scale;
                    view.setFloat32(boxes + 24 * i + 4 * k, lo, true);
                    view.setFloat32(boxes + 24 * i + 12 + 4 * k, lo + random() * scale / 8, true);
                }
            }
            [0x1245, node, 0x231e, 0x11110, stack, 0x11120, 0x11130, 0x11140].forEach((v, reg) =>
                view.setUint32(cpu + abi.GPR + 4 * reg, v, true));
            [machine.stopAddress, builder].forEach((v, i) => view.setUint32(stack + 4 * i, v, true));
            view.setUint32(cpu + abi.FPU_TOP, top, true);
            view.setUint8(cpu + abi.FPU_TAG, 1 << top);
            for (let p = 0; p < 8; p++) view.setFloat64(cpu + abi.FPU_ST + 8 * p, p + 0.25, true);
            view.setUint16(cpu + abi.FPU_CW, cw, true);
            view.setUint16(cpu + abi.FPU_SW, 0x20, true);
            view.setUint32(cpu + abi.PREEMPT_AT, 0x70000000, true);
        };
        const state = () => ({
            registers: memory.slice(cpu + abi.GPR, cpu + abi.GPR + 32),
            flags: machine.eflags(cpu),
            top: view.getUint32(cpu + abi.FPU_TOP, true),
            status: view.getUint16(cpu + abi.FPU_SW, true),
            tag: view.getUint8(cpu + abi.FPU_TAG),
            x87: memory.slice(cpu + abi.FPU_ST, cpu + abi.FPU_ST + 64),
            extended: memory.slice(cpu + abi.FPU_EXT_HI, cpu + abi.FPU_EXT_HI + 32),
            exact: memory.slice(cpu + abi.FPU_I64, cpu + abi.FPU_I64_VALID + 1),
            frame: Buffer.from(memory.slice(stack - 256, stack + 16)).toString("hex"),
            data: Buffer.from(memory.slice(builder, pool + 0x1000)).toString("base64"),
        });
        const cases: [number, number, number, number][] = [];
        for (const count of [2, 3, 17, 256]) for (const cw of [0x007f, 0x027f, 0x037f]) for (const scale of [64, 1e5]) for (const top of [0, 7]) cases.push([count, cw, scale, top]);
        const run = ([count, cw, scale, top]: [number, number, number, number]) => {
            seed = count * 131 + cw + scale + top; setup(count, cw, scale, top);
            expect(machine.run(cpu, subdivide)).toBe(machine.stopAddress);
            return state();
        };
        const expected = cases.map(run);
        const stats = { active: true, hits: 0, fallbacks: 0 };
        machine.setOpcodeAabb({
            pc: subdivide, pages: match.pages, stats,
            entries: [{ pc: subdivide, run(pointer: number) {
                const next = kernelSubdivide(pointer, machine.guestLimit, machine.storeMap, subdivide, validate, values, half);
                if (next) stats.hits++; else stats.fallbacks++;
                return next;
            } }],
        } as never);
        for (const [i, c] of cases.entries()) {
            const actual = run(c);
            expect(actual).toEqual(expected[i]);
        }
        expect(stats.hits).toBe(cases.length);
        for (const flags of [1, 0, 3]) {
            seed = 3; setup(17, 0x027f, 64, 0);
            view.setUint32(builder + 8, flags, true);
            const before = state();
            expect(kernelSubdivide(cpu, machine.guestLimit, machine.storeMap, subdivide, validate, values, half)).toBe(0);
            expect(state()).toEqual(before);
        }
        console.log("Subdivide-Replays bitgleich:", cases.length);
    } finally {
        machine.dispose();
    }
});
