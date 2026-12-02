import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const ram = 4 << 20;
const start = 0x20000;
const tail = start + 2;
const stack = 0x54000;

test("demand superblocks retain x86 state and invalidate a joined, previously compiled tail", async () => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const flags = globalThis as { __wwtDemandSuperblocks?: boolean };
    const prior = flags.__wwtDemandSuperblocks;

    async function run(superblocks: boolean) {
        flags.__wwtDemandSuperblocks = superblocks;
        let machine: BottleShipMachine;
        try {
            machine = new BottleShipMachine(compiler, ram);
        } finally {
            flags.__wwtDemandSuperblocks = prior;
        }
        try {
            await machine.init();
            machine.canWriteCode = () => false;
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
            expect(machine.translationStats.demandSuperblocks).toBe(Number(superblocks));
            expect(first.registers[0]).toBe(27);
            memory[tail + 2] = 5;
            expect(machine.invalidateTranslationPages(tail >>> 12, (tail >>> 12) + 1)).toBe(true);
            expect(machine.lookup(start)).toBe(0);
            expect(machine.lookup(tail)).toBe(0);
            execute(tail, 1);
            const second = execute(start, 9);
            expect(second.registers[0]).toBe(45);
            return { first, second };
        } finally {
            machine.dispose();
        }
    }

    // NOP; ADD EAX,3; XOR ESI,EAX; DEC ECX; JNZ start; RET.
    const code = Uint8Array.of(0x66, 0x90, 0x83, 0xc0, 3, 0x31, 0xc6, 0x49, 0x75, 0xf6, 0xc3);
    expect(await run(true)).toEqual(await run(false));
});
