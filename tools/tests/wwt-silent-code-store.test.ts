import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

test("code stores retain identical translations and reuse a previous variant only when its decoded bytes return", async () => {
    const ramSize = 4 << 20;
    const compilerPath = process.env.BOTTLESHIP_TEST_WWT_FAST_COMPILER ??
        new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url);
    const compiler = await WwtCompiler.fromBytes(await Bun.file(compilerPath).arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, ramSize);
    await machine.init();
    machine.canWriteCode = () => true;
    machine.codeEnd = () => ramSize - 0x1000;
    const cpu = machine.newCpu();
    const memory = new Uint8Array(machine.memory.buffer);
    const words = new Uint32Array(machine.memory.buffer);
    const abi = machine.abi.cpu;
    const stack = 0x54000;

    const call = (entry: number) => {
        words[(cpu + abi.PREEMPT_AT) >>> 2] = 0x70000000;
        words[(cpu + abi.GPR + 16) >>> 2] = stack;
        words[stack >>> 2] = machine.stopAddress;
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        return words[(cpu + abi.GPR) >>> 2];
    };
    const littleEndian = (value: number, width: number) =>
        Array.from({ length: width }, (_, index) => (value >>> (8 * index)) & 0xff);

    try {
        for (const [index, width] of [1, 2, 4].entries()) {
            const target = 0x20000 + index * 0x10000;
            const writer = target + 0x8000;
            const storePrefix = width === 1 ? [0xc6, 0x05]
                : width === 2 ? [0x66, 0xc7, 0x05] : [0xc7, 0x05];
            const store = (address: number, value: number) =>
                memory.set([...storePrefix, ...littleEndian(target + 1, 4), ...littleEndian(value, width), 0xc3], address);

            memory.set([0xb8, 42, 0, 0, 0, 0xc3], target); // mov eax, 42; ret
            store(writer, 42);
            store(writer + 32, 69);

            expect(call(target)).toBe(42);
            const originalSlot = machine.lookup(target);
            expect(originalSlot).toBeGreaterThan(1);

            call(writer);
            expect(machine.lookup(target)).toBe(originalSlot);
            expect(call(target)).toBe(42);

            call(writer + 32);
            expect(machine.lookup(target)).toBe(0);
            expect(call(target)).toBe(69);

            store(writer + 64, 21);
            call(writer + 64);
            expect(machine.lookup(target)).toBe(0);
            expect(call(target)).toBe(21);
            call(writer + 32);
            expect(machine.lookup(target)).toBe(0);

            // The input window also covers unrelated bytes beyond the decoded routine.
            memory[target + 12] ^= 0xff;
            const compiled = machine.translationStats.compiled;
            const reused = machine.translationStats.reusedDemandModules;
            expect(call(target)).toBe(69);
            expect(machine.translationStats.compiled).toBe(compiled);
            expect(machine.translationStats.reusedDemandModules).toBe(reused + 1);
        }
    } finally {
        machine.dispose();
    }
});
