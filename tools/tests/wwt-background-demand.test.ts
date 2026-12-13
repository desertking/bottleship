import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtDemandCompiler, type DemandCompileJob } from "../../src/worker/wwt/demand-compiler";
import { WwtCompiler } from "../../src/worker/wwt/translator";

test("the foreground demand budget applies only to a recent graphics frame", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, 4 << 20);
    try {
        let frame = 0;
        machine.setGraphicsPresentClock(() => frame);
        const stats = machine.translationStats;
        stats.compilerMs = 100;
        expect(machine["frameDemandBudgetReached"](110)).toBe(false);

        frame = 120;
        expect(machine["frameDemandBudgetReached"](130)).toBe(false);
        stats.compilerMs += 19;
        stats.installMs += 5;
        expect(machine["frameDemandBudgetReached"](154)).toBe(false);
        stats.installMs++;
        expect(machine["frameDemandBudgetReached"](155)).toBe(true);

        frame = 200;
        expect(machine["frameDemandBudgetReached"](210)).toBe(false);
        stats.compilerMs += 50;
        expect(machine["frameDemandBudgetReached"](1200)).toBe(false);
        expect(stats.frameBudgetMisses).toBe(1);
    } finally {
        machine.dispose();
    }
});

test.each([false, true])("short foreground code preserves a distant branch and retries the regular window: %p", async rejectShort => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const flags = globalThis as { __wwtSplitDemandBudget?: boolean };
    const previous = flags.__wwtSplitDemandBudget;
    flags.__wwtSplitDemandBudget = true;
    const machine = new BottleShipMachine(compiler, 4 << 20);
    flags.__wwtSplitDemandBudget = previous;
    await machine.init();
    try {
        const address = 0x100000, tail = address + 768, stack = 0x200000;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        memory.set([0x66, 0x90, 0xe9], address); // NOP; JMP to a target outside 512 bytes.
        view.setInt32(address + 3, tail - address - 7, true);
        memory.set([0xb8, 42, 0, 0, 0, 0xc3], tail);
        machine.codeEnd = () => address + 2048;
        const queued: DemandCompileJob[] = [];
        machine["demandCompiler"] = new WwtDemandCompiler(compiler, () => ({
            postMessage: (job: DemandCompileJob) => { if (job.address !== undefined) queued.push(job); },
            terminate: () => {},
        }) as unknown as Worker, 1);
        const translate = compiler.translate.bind(compiler);
        const inputs: number[] = [];
        compiler.translate = (...args) => {
            if (args[1] === address) {
                inputs.push(args[0].length);
                if (rejectShort && args[0].length === 512) throw new WebAssembly.CompileError("synthetic retry");
            }
            return translate(...args);
        };
        const cpu = machine.newCpu();
        const gpr = new Uint32Array(memory.buffer, cpu + machine.abi.cpu.GPR, 8);
        gpr[4] = stack;
        view.setUint32(stack, machine.stopAddress, true);
        view.setUint32(cpu + machine.abi.cpu.PREEMPT_AT, 0x7fffffff, true);
        expect(machine.run(cpu, address)).toBe(machine.stopAddress);
        expect(gpr[0]).toBe(42);
        expect(inputs).toEqual(rejectShort ? [512, 1024] : [512]);
        expect(machine.translationStats.budgetedShortRetries).toBe(Number(rejectShort));
        expect(queued[0]?.code.byteLength).toBe(2048);
    } finally { machine.dispose(); }
});

test("a background demand result installs only missing entries and rejects stale guest bytes", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const guestLimit = 4 << 20;
    const address = 0x100000;
    const machine = new BottleShipMachine(compiler, guestLimit);
    await machine.init();
    try {
        const ram = new Uint8Array(machine.memory.buffer);
        const snapshot = Uint8Array.of(0xb8, 42, 0, 0, 0, 0xc3);
        const wasm = compiler.translate(snapshot, address, [], guestLimit, false, 1);
        const result = { module: new WebAssembly.Module(wasm), translateMs: 0, compileMs: 0 };
        ram.set(snapshot, address);
        ram[address + 1] = 17;

        machine["installBackgroundDemand"](address, snapshot, result);
        expect(machine.lookup(address)).toBe(0);
        expect(machine.translationStats.demandPoolInstalled).toBe(0);

        ram.set(snapshot, address);
        machine["installBackgroundDemand"](address, snapshot, result);
        const slot = machine.lookup(address);
        expect(slot).toBeGreaterThan(0);
        expect(machine.translationStats.demandPoolInstalled).toBe(1);

        machine["installBackgroundDemand"](address, snapshot, result);
        expect(machine.lookup(address)).toBe(slot);
        expect(machine.translationStats.demandPoolInstalled).toBe(1);
    } finally {
        machine.dispose();
    }
});
