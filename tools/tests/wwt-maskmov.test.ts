import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const pc = 0x20000;
const stack = 0x54000;
const dst = 0x31000;

const cases: Array<[string, number[], number, number]> = [
    ["maskmovdqu xmm0, xmm1", [0x66, 0x0f, 0xf7, 0xc1, 0xc3], 16, 0],
    ["maskmovq mm0, mm1", [0x0f, 0xf7, 0xc1, 0xc3], 8, 1],
];

for (const [compilerFile, flat] of [["wwt_abi11.wasm", true], ["wwt_wasm.wasm", false]] as const) {
    for (const [name, code, size, mmx] of cases) {
        test(`${compilerFile}: ${name} stores only the selected bytes at EDI`, async () => {
            const dir = process.env.WWT_PROVIDER_DIR;
            const bytes = await Bun.file(dir ? `${dir}/${compilerFile}` : new URL(`../../public/wwt-provider/${compilerFile}`, import.meta.url)).arrayBuffer();
            const machine = new BottleShipMachine(await WwtCompiler.fromBytes(bytes, flat), 4 << 20);
            await machine.init();
            const cpu = machine.newCpu();
            const memory = new Uint8Array(machine.memory.buffer);
            const words = new Uint32Array(machine.memory.buffer);
            const A = machine.abi.cpu;
            const data = Array.from({ length: size }, (_, k) => 0x10 + k);
            const mask = Array.from({ length: size }, (_, k) => (k % 3 === 0 ? 0x80 : k % 3 === 1 ? 0x7f : 0xff));
            const regs = mmx ? A.MMX : A.XMM;
            memory.set(data, cpu + regs);
            memory.set(mask, cpu + regs + size);
            memory.fill(0xee, dst, dst + 32);
            memory.set(code, pc);
            words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
            words[(cpu + A.GPR + 28) >>> 2] = dst;
            words[(cpu + A.GPR + 16) >>> 2] = stack;
            words[stack >>> 2] = machine.stopAddress;
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            const expected = data.map((d, k) => (mask[k] & 0x80 ? d : 0xee));
            expect([...memory.subarray(dst, dst + size)]).toEqual(expected);
            expect(memory[dst + size]).toBe(0xee);
        });
    }
}

test("fast MASKMOVDQU invalidates translated bytes written by selected lanes", async () => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(bytes, true), 4 << 20);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const memory = new Uint8Array(machine.memory.buffer);
        const words = new Uint32Array(machine.memory.buffer);
        const A = machine.abi.cpu;
        const immediate = pc + 5;
        memory.set([0x66, 0x0f, 0xf7, 0xc1, 0xb8, 0x34, 0x12, 0, 0, 0xc3], pc);
        memory[cpu + A.XMM] = 0x68;
        memory[cpu + A.XMM + 16] = 0x80;
        machine.canWriteCode = address => address === pc;
        machine.codeEnd = () => pc + 10;
        words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
        words[(cpu + A.GPR + 28) >>> 2] = immediate;
        words[(cpu + A.GPR + 16) >>> 2] = stack;
        words[stack >>> 2] = machine.stopAddress;

        expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
        expect(words[(cpu + A.GPR) >>> 2]).toBe(0x1268);
    } finally {
        machine.dispose();
    }
});
