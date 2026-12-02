import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const ram = 4 << 20;
const stack = 0x54000;

test.each([
    { start: 0x20000, tail: 0x20007, wide: false, writable: false, inWindow: true },
    { start: 0x20ff9, tail: 0x21000, wide: true, writable: false, inWindow: true },
    { start: 0x20ff9, tail: 0x21000, wide: true, writable: true, inWindow: true },
    { start: 0x20000, tail: 0x27000, wide: true, writable: false, inWindow: true },
    { start: 0x20000, tail: 0x28000, wide: true, writable: false, inWindow: false },
])("demand superblocks retain x86 state across a compiled tail: %j", async ({ start, tail, wide, writable, inWindow }) => {
    const tailOffset = tail - start;
    const code = new Uint8Array(tailOffset + 13);
    // NOP; JMP tail; ADD EAX,3; XOR ESI,EAX; DEC ECX; JNZ start; RET.
    code.set([0x66, 0x90, 0xe9], 0);
    code.set([0x83, 0xc0, 3, 0x31, 0xc6, 0x49, 0x0f, 0x85], tailOffset);
    code[tailOffset + 12] = 0xc3;
    const relative = new DataView(code.buffer);
    relative.setInt32(3, tailOffset - 7, true);
    relative.setInt32(tailOffset + 8, -tailOffset - 12, true);
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const flags = globalThis as { __wwtDemandSuperblocks?: boolean; __wwtWideDemandSuperblocks?: boolean };
    const prior = flags.__wwtDemandSuperblocks;
    const priorWide = flags.__wwtWideDemandSuperblocks;

    async function run(superblocks: boolean) {
        flags.__wwtDemandSuperblocks = superblocks && !wide;
        flags.__wwtWideDemandSuperblocks = superblocks && wide;
        let machine: BottleShipMachine;
        try {
            machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
        } finally {
            flags.__wwtDemandSuperblocks = prior;
            flags.__wwtWideDemandSuperblocks = priorWide;
        }
        try {
            await machine.init();
            machine.canWriteCode = address => writable && address === tail;
            machine.codeEnd = () => start + code.length;
            const cpu = machine.newCpu();
            const memory = new Uint8Array(machine.memory.buffer);
            const view = new DataView(memory.buffer);
            const { GPR, PREEMPT_AT } = machine.abi.cpu;
            memory.set(code, start);
            const execute = (pc: number, repeat: number) => {
                new Uint32Array(memory.buffer, cpu + GPR, 8).set([0, repeat, 0, 0, stack, 0, 0, 0]);
                view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
                view.setUint32(stack, machine.stopAddress, true);
                expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
                return {
                    registers: [...new Uint32Array(memory.buffer, cpu + GPR, 8)],
                    flags: machine.eflags(cpu),
                    stack: view.getUint32(stack, true),
                };
            };
            execute(tail, 1);
            const first = execute(start, 9);
            const joined = superblocks && !writable && inWindow;
            expect(machine.translationStats.demandSuperblocks).toBe(Number(joined));
            expect(machine.translationStats.wideDemandSuperblocks).toBe(Number(joined && wide));
            expect(first.registers[0]).toBe(27);
            memory[tail + 2] = 5;
            expect(machine.invalidateTranslationPages(tail >>> 12, (tail >>> 12) + 1)).toBe(true);
            if (!wide || joined) expect(machine.lookup(start)).toBe(0);
            expect(machine.lookup(tail)).toBe(0);
            execute(tail, 1);
            const second = execute(start, 9);
            expect(second.registers[0]).toBe(45);
            return { first, second };
        } finally {
            machine.dispose();
        }
    }

    expect(await run(true)).toEqual(await run(false));
});
