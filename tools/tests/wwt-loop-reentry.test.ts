import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const stack = 0x54000;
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
