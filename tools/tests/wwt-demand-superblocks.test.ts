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

const start = 0x20000, caller = start + 0x40, loop = caller + 2;
const provider = new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url);
test.each([false, true])("a resumed loop links its backwards callee only on read-only pages (writable=%p)", async writable => {
    const compiler = await WwtCompiler.fromBytes(await Bun.file(provider).arrayBuffer(), true);
    const m = new BottleShipMachine(compiler, 4<<20, 0x40000, 0);
    await m.init();
    try {
        m.setParkExit(0x70000, () => {});
        m.canExecute = pc => pc >= start && pc < caller+11;
        m.codeEnd = () => caller+11;
        m.canWriteCode = () => writable;
        const translated: number[][] = [];
        const original = compiler.translate.bind(compiler);
        compiler.translate = (...args) => {
            const out = original(...args);
            const mod = new WebAssembly.Module(out);
            if (args[1] === loop) translated.push([...new Uint32Array(WebAssembly.Module.customSections(mod,m.abi.funcs_section)[0])].slice(1));
            return out;
        };
        const cpu = m.newCpu();
        const ram = new Uint8Array(m.memory.buffer);
        const view = new DataView(ram.buffer);
        const regs = new Uint32Array(ram.buffer,cpu+m.abi.cpu.GPR,8);
        ram.set([0x40,0xc3], start); // INC EAX; RET
        ram.set([0x31,0xc0,0xe8,0,0,0,0,0x49,0x75,0xf8,0xc3],caller);
        view.setInt32(loop+1,start-(loop+5),true);
        regs[4] = stack;
        view.setUint32(stack,m.stopAddress,true);
        view.setUint32(cpu+m.abi.cpu.PREEMPT_AT,0x7fffffff,true);
        expect(m.run(cpu, start)).toBe(m.stopAddress);
        regs[4] = stack; regs[1] = 5;
        view.setUint32(cpu+m.abi.cpu.PREEMPT_AT,0,true);
        let resume: number | undefined;
        m.onPreempt = (_cpu, pc) => {resume=pc;return true;};
        expect(m.run(cpu, caller)).toBe(m.yieldAddress);
        expect(resume).toBe(loop);
        view.setUint32(cpu+m.abi.cpu.PREEMPT_AT,0x7fffffff,true);
        expect(m.run(cpu, loop)).toBe(m.stopAddress);
        expect([regs[0], regs[4]]).toEqual([5, stack + 4]);

        expect(translated.some(entries => entries.includes(start))).toBe(!writable);
        expect(m.invalidateTranslationPages(start >>> 12, (start >>> 12) + 1)).toBe(true);
        expect(m.lookup(loop)).toBe(0);
    } finally {m.dispose();}
});
