import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

test("the ABI 11 page check invalidates a write that starts on a page without code", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_page_bits.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, 4 << 20);
    await machine.init();
    try {
        const target = 0x32000;
        const writer = 0x34000;
        const stack = 0x54000;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const cpu = machine.newCpu();
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const previousPage = machine.storeMap + (target >>> 12) - 1;
        machine.codeEnd = pc => pc >= writer ? pc + 11 : target + 6;

        const call = (pc: number) => {
            view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
            view.setUint32(cpu + GPR + 16, stack, true);
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return view.getUint32(cpu + GPR, true);
        };
        const writeDword = (pc: number, address: number, value: number) => {
            memory.set([0xc7, 0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0xc3], pc);
            view.setUint32(pc + 2, address, true);
            view.setUint32(pc + 6, value, true);
            call(pc);
        };

        memory.set([0xb8, 42, 0, 0, 0, 0xc3], target); // mov eax, 42; ret
        expect(call(target)).toBe(42);
        expect(memory[previousPage]).toBe(4); // Only the following page holds code.
        const slot = machine.lookup(target);

        writeDword(writer, target - 4, 0x11223344);
        expect(machine.lookup(target)).toBe(slot);

        writeDword(writer + 32, target - 1, 0x0045b800);
        expect(machine.lookup(target)).toBe(0);
        expect(machine.table.get(slot)).toBeNull();
        expect(memory[previousPage]).toBe(0);
        expect(call(target)).toBe(69);
        expect(memory[previousPage]).toBe(4);

        const newSlot = machine.lookup(target);
        writeDword(writer + 64, target + 1, 69);
        expect(machine.lookup(target)).toBe(newSlot);
        writeDword(writer + 96, target + 1, 42);
        expect(machine.lookup(target)).toBe(0);
        expect(call(target)).toBe(42);

        const alias = 0x36000;
        const previousAliasPage = machine.storeMap + (alias >>> 12) - 1;
        memory[alias] = 0xe9; // jmp target
        view.setInt32(alias + 1, target - (alias + 5), true);
        expect(call(alias)).toBe(42);
        expect(machine.lookup(alias)).toBe(machine.lookup(target));
        expect(memory[previousAliasPage]).toBe(4);

        writeDword(writer + 128, alias + 1, 0);
        expect(machine.lookup(alias)).toBe(0);
        expect(memory[previousAliasPage]).toBe(0);
        expect(call(target)).toBe(42);
    } finally {
        machine.dispose();
    }
});
