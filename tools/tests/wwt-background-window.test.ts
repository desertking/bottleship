import { expect, test } from "bun:test";
import type { DemandCompileJob, DemandCompileResult } from "../../src/worker/wwt/demand-compiler";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const guestLimit = 4 << 20;
const code = 0x20000;
const codeEnd = 0x24000;
const stack = 0x54080;

test.each([false, true])("a split miss replaces its foreground window with the background window (bytes changed: %p)", async changed => {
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
        machine.canExecute = pc => pc >= code && pc < codeEnd;
        machine.canWriteCode = () => false;
        const jobs: [DemandCompileJob, (result: DemandCompileResult) => void][] = [];
        Object.assign(machine, { demandCompiler: {
            available: true,
            get hasIdleWorker() { return jobs.length === 0; },
            submit: (job: DemandCompileJob, complete: (result: DemandCompileResult) => void) => jobs.push([job, complete]),
            dispose() {},
        } });
        memory.fill(0xcc, code, codeEnd);
        // TEST ECX,ECX; JZ far; MOV EAX,1; RET.
        memory.set([0x85, 0xc9, 0x0f, 0x84, 0, 0, 0, 0, 0xb8, 1, 0, 0, 0, 0xc3], code);
        view.setInt32(code + 4, 0x800 - 8, true);
        // far: MOV EAX,2; RET.
        memory.set([0xb8, 2, 0, 0, 0, 0xc3], code + 0x800);
        const call = (ecx: number) => {
            registers.set([0, ecx, 0, 0, stack, 0, 0, 0]);
            view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
            view.setUint32(machine.tickAddr, 10, true);
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, code)).toBe(machine.stopAddress);
            return registers[0];
        };
        expect(call(1)).toBe(1);
        const stats = machine.translationStats;
        expect(jobs.length).toBe(1);
        const [[job, complete]] = jobs;
        expect(job.address).toBe(code);
        expect(job.code.length).toBeGreaterThan(0x800);
        const wasm = compiler.translate(job.code, job.address, job.known, job.guestLimit, false, job.opt);
        if (changed) memory[code + 0x801] = 3;
        complete({ module: new WebAssembly.Module(wasm), translateMs: 0, compileMs: 0 });
        expect(stats.demandPoolInstalled).toBe(changed ? 0 : 1);
        const compiled = stats.compiled;
        expect(call(0)).toBe(changed ? 3 : 2);
        expect(stats.compiled - compiled).toBe(changed ? 1 : 0);
    } finally {
        machine.dispose();
    }
});
