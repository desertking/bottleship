import { expect, test } from "bun:test";
import type { DemandCompileJob, DemandCompileResult } from "../../src/worker/wwt/demand-compiler";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const guestLimit = 4 << 20;
const caller = 0x20000;
const callee = 0x22000;
const codeEnd = 0x24000;
const stack = 0x54080;

test.each([true, false])("a yield hands the pending return address to the background pool (prefetched: %p)", async prefetched => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const machine = new BottleShipMachine(compiler, guestLimit, 0x40000, 0);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const registers = new Uint32Array(memory.buffer, cpu + GPR, 8);
        machine.codeEnd = () => codeEnd;
        machine.canExecute = pc => pc >= caller && pc < codeEnd;
        machine.canWriteCode = () => false;
        const jobs: [DemandCompileJob, (result: DemandCompileResult) => void][] = [];
        Object.assign(machine, { demandCompiler: {
            available: true,
            hasIdleWorker: true,
            submit: (job: DemandCompileJob, complete: (result: DemandCompileResult) => void) => jobs.push([job, complete]),
            dispose() {},
        } });
        memory.fill(0xcc, caller, codeEnd);
        // caller: CALL callee; ADD EAX,1; RET
        memory.set([0xe8, 0, 0, 0, 0, 0x83, 0xc0, 0x01, 0xc3], caller);
        view.setInt32(caller + 1, callee - (caller + 5), true);
        // callee: loop: DEC ECX; JNZ loop; MOV EAX,41; RET
        memory.set([0x49, 0x75, 0xfd, 0xb8, 41, 0, 0, 0, 0xc3], callee);
        let resume = 0;
        machine.onPreempt = (_cpu, pc) => { resume = pc; return true; };
        registers.set([0, 5, 0, 0, stack, 0, 0, 0]);
        view.setUint32(stack, machine.stopAddress, true);
        view.setUint32(cpu + PREEMPT_AT, 0, true);
        view.setUint32(machine.tickAddr, 10, true);
        expect(machine.run(cpu, caller)).toBe(machine.yieldAddress);
        const ret = caller + 5;
        const returnJobs = jobs.filter(([job]) => job.address === ret);
        expect(returnJobs.length).toBe(1);
        expect(machine.lookup(ret)).toBe(0);
        if (prefetched) {
            const [[job, complete]] = returnJobs;
            const wasm = compiler.translate(job.code, job.address, job.known, job.guestLimit, false, job.opt);
            complete({ module: new WebAssembly.Module(wasm), translateMs: 0, compileMs: 0 });
            expect(machine.lookup(ret)).toBeGreaterThan(0);
        }
        const compiled = machine.translationStats.compiled;
        view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
        expect(machine.run(cpu, resume)).toBe(machine.stopAddress);
        expect(registers[0]).toBe(42);
        expect(machine.translationStats.compiled - compiled).toBe(prefetched ? 0 : 1);
    } finally {
        machine.dispose();
    }
});

test("return scanning skips out-of-range words and stops when the last worker is assigned", async () => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url)).arrayBuffer();
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(bytes, true), guestLimit);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const memory = new Uint8Array(machine.memory.buffer);
        words[(cpu + machine.abi.cpu.GPR + 16) >>> 2] = stack;
        const returns = [caller + 5, callee + 5];
        for (const ret of returns) memory[ret - 5] = 0xe8;
        words.set([0, guestLimit, 0xffffffff, ...returns], (stack >>> 2) + 59);
        const jobs: number[] = [];
        let checks = 0;
        machine.codeEnd = () => codeEnd;
        machine.canWriteCode = () => false;
        Object.assign(machine, { demandCompiler: {
            available: true,
            get hasIdleWorker() { checks++; return jobs.length === 0; },
            submit(job: DemandCompileJob) { jobs.push(job.address); },
            dispose() {},
        } });
        machine["prefetchReturns"](cpu);
        expect(jobs).toEqual([returns[0]]);
        expect(checks).toBe(2);
        expect(machine["idleReturnScanUntil"]).toBe(0);
    } finally {
        machine.dispose();
    }
});
