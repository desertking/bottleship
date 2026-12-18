import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { findOpcodeAabb } from "../../src/worker/wwt/opcode-aabb";
import { callDisplacement, callerHex, leafHex, loopOffset } from "../../src/worker/wwt/opcode-aabb/signature";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const caller = 0x21000;
const leaf = 0x23000;
const stack = 0x54000;
const builder = 0x60000;
const indices = 0x100000;
const boxes = 0x110000;
const output = 0x130000;
const readBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const callerBytes = readBytes(callerHex);
const leafBytes = readBytes(leafHex);
new DataView(callerBytes.buffer).setInt32(callDisplacement, leaf - caller - callDisplacement - 4, true);
const ranges = [{ start: caller, end: caller + callerBytes.length }, { start: leaf, end: leaf + leafBytes.length }];

function loadSignature(memory: Uint8Array) {
    memory.set(callerBytes, caller);
    memory.set(leafBytes, leaf);
}

test("OPCODE recognition verifies both routines and the relative call target", () => {
    const memory = new Uint8Array(0x40000);
    loadSignature(memory);
    expect(findOpcodeAabb(memory, ranges)).toEqual({
        pc: caller, target: leaf, loop: caller + loopOffset, pages: new Set([caller >>> 12, leaf >>> 12]),
    });
    memory[leaf + 58] ^= 1;
    expect(findOpcodeAabb(memory, ranges)).toBeUndefined();
    loadSignature(memory);
    memory[caller + callDisplacement] ^= 1;
    expect(findOpcodeAabb(memory, ranges)).toBeUndefined();
    loadSignature(memory);
    expect(findOpcodeAabb(memory, ranges.slice(0, 1))).toBeUndefined();
});

test("OPCODE prefix preserves i386 state and falls back without guest writes", async () => {
    const [compilerBytes, kernel] = await Promise.all([
        Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer(),
        Bun.file(new URL("../../src/worker/wwt/opcode-aabb/prefix.wasm", import.meta.url)).arrayBuffer(),
    ]);
    const compiler = await WwtCompiler.fromBytes(compilerBytes, true, false, true);
    const machine = new BottleShipMachine(compiler, 4 << 20);
    await machine.init();
    try {
        loadSignature(machine.bytes);
        machine.canWriteCode = () => true;
        const { loop, pages } = findOpcodeAabb(machine.bytes, ranges)!;
        for (const [low, high] of [[caller, caller + callerBytes.length], [loop, caller + callerBytes.length],
            [leaf, leaf + leafBytes.length]]) {
            const wasm = compiler.translate(machine.bytes.subarray(low, high), low, [], machine.guestLimit,
                false, 1, false, false, [], true);
            machine.loadModuleSync(wasm, "OPCODE reference");
        }
        const { instance } = await WebAssembly.instantiate(kernel, { env: { memory: machine.memory } });
        const prefix = instance.exports.prefix as (cpu: number, limit: number, map: number, header: number) => number;
        const cpu = machine.newCpu();
        const abi = machine.abi.cpu;
        const memory = machine.bytes;
        const view = new DataView(memory.buffer);
        const initial = memory.slice(cpu, cpu + 0x400);
        const setup = (count: number, tag: number, word: number, overlap: boolean) => {
            memory.set(initial, cpu);
            memory.fill(0x7d, stack - 128, stack + 16);
            memory.fill(0, builder, output + 24);
            view.setUint32(builder + 0x48, boxes, true);
            for (let i = 0; i < count; i++) {
                view.setUint32(indices + 4*i, i, true);
                const values = [(i % 3) - 5, i % 2 ? -0 : 0, -i, 6-i, 9+i, 7-i/2];
                values.forEach((value, k) => view.setFloat32(boxes + 24*i + 4*k, value, true));
            }
            view.setUint32(boxes + 24, word, true);
            [0x1245, builder, 0x231e, 0x11110, stack, 0x11120, 0x11130, 0x11140].forEach((value, reg) =>
                view.setUint32(cpu + abi.GPR + 4*reg, value, true));
            [machine.stopAddress, indices, count, overlap ? boxes : output].forEach((value, i) =>
                view.setUint32(stack + 4*i, value, true));
            view.setUint32(cpu + abi.FPU_TOP, 3, true);
            view.setUint8(cpu + abi.FPU_TAG, tag);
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
            extended: memory.slice(cpu + abi.FPU_EXT_HI, cpu + abi.FPU_EXT_HI + 32),
            exact: memory.slice(cpu + abi.FPU_I64, cpu + abi.FPU_I64_VALID + 1),
            frame: memory.slice(stack - 128, stack + 16),
            data: Buffer.from(memory.slice(builder, output + 24)).toString("base64"),
        });
        const counts = [4, 5, 32, 256, 257, 4096];
        const expected = counts.map(count => {
            setup(count, 1, 0x3f800000, false);
            expect(machine.run(cpu, caller)).toBe(machine.stopAddress);
            return state();
        });

        const stats = { active: true, hits: 0, fallbacks: 0 };
        const run = (pointer: number) => {
            if (!stats.active) return 0;
            const resume = prefix(pointer, machine.guestLimit, machine.storeMap, loop);
            if (resume) stats.hits++;
            return resume;
        };
        machine.setOpcodeAabb({ pc: caller, pages, stats, entries: [{ pc: caller, run }] } as never);
        for (const [i, count] of counts.entries()) {
            setup(count, 1, 0x3f800000, false);
            expect(machine.run(cpu, caller)).toBe(machine.stopAddress);
            expect(state()).toEqual(expected[i]);
        }
        expect(stats.hits).toBe(counts.length);

        for (const count of [0, 1, 2, 3]) {
            setup(count, 1, 0x3f800000, false);
            const before = state();
            expect(prefix(cpu, machine.guestLimit, machine.storeMap, loop)).toBe(0);
            expect(state()).toEqual(before);
        }

        for (const [tag, word, overlap] of [
            [1, 0x7fc00100, false], [1, 0x80000001, false], [1, 0x3f800000, true], [0xff, 0x3f800000, false],
        ] as const) {
            setup(32, tag, word, overlap);
            const before = state();
            expect(prefix(cpu, machine.guestLimit, machine.storeMap, loop)).toBe(0);
            expect(state()).toEqual(before);
        }

        machine.updateCodePermissions(leaf >>> 12, (leaf >>> 12) + 1);
        expect(stats.active).toBe(false);
    } finally {
        machine.dispose();
    }
});
