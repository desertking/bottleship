import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const ram = 4 << 20;
const target = 0x30000;
const replacement = target + 0x20;
const stack = 0x54000;

test.each([false, true])("guest stores invalidate overlapping jump aliases (indexed=%s)", async (indexed) => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const flags = globalThis as { __wwtIndexedJumpAliases?: boolean };
    const previous = flags.__wwtIndexedJumpAliases;
    flags.__wwtIndexedJumpAliases = indexed;
    let machine: BottleShipMachine;
    try {
        machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    } finally {
        flags.__wwtIndexedJumpAliases = previous;
    }

    try {
        await machine.init();
        const cpu = machine.newCpu();
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        machine.codeEnd = pc => pc + 16;
        const call = (pc: number) => {
            view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
            view.setUint32(cpu + GPR + 16, stack, true);
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return view.getUint32(cpu + GPR, true);
        };
        memory.set([0xb8, 42, 0, 0, 0, 0xc3], target);
        memory.set([0xb8, 69, 0, 0, 0, 0xc3], replacement);
        const aliases = Array.from({ length: 12 }, (_, i) => 0x20000 + i * 0x20);
        for (const pc of aliases) {
            memory[pc] = 0xe9;
            view.setInt32(pc + 1, target - (pc + 5), true);
            expect(call(pc)).toBe(42);
            expect(machine.lookup(pc)).toBe(machine.lookup(target));
        }
        expect(machine.translationStats.jumpAliases).toBe(aliases.length);

        const [changed, untouched] = aliases;
        const targetSlot = machine.lookup(target);
        const writer = 0x40000;
        const runStore = (address: number, value: number, pc: number) => {
            memory.set([0xc7, 0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0xc3], pc);
            view.setUint32(pc + 2, address, true);
            view.setInt32(pc + 6, value, true);
            call(pc);
        };
        runStore(changed + 5, 0x11223344, writer);
        expect(machine.lookup(changed)).toBe(targetSlot);
        runStore(changed + 1, replacement - (changed + 5), writer + 0x20);
        expect(machine.lookup(changed)).toBe(0);
        expect(machine.lookup(untouched)).toBe(targetSlot);
        expect(machine.lookup(target)).toBe(targetSlot);
        expect(call(changed)).toBe(69);
        expect(call(untouched)).toBe(42);
    } finally {
        machine.dispose();
    }
});
