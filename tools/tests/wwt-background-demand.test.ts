import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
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

test("a background demand result checks only the guest bytes it decoded", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const guestLimit = 4 << 20;
    const address = 0x100000;
    const machine = new BottleShipMachine(compiler, guestLimit);
    await machine.init();
    try {
        const ram = new Uint8Array(machine.memory.buffer);
        const snapshot = new Uint8Array(64).fill(0xcc);
        snapshot.set([0xb8, 42, 0, 0, 0, 0xc3]);
        const wasm = compiler.translate(snapshot, address, [], guestLimit, false, 1);
        const result = { module: new WebAssembly.Module(wasm), translateMs: 0, compileMs: 0 };
        ram.set(snapshot, address);
        ram[address + 40] = 0x90;
        machine["installBackgroundDemand"](address, snapshot, result);
        expect(machine.lookup(address)).toBeGreaterThan(0);
        expect(machine.translationStats.demandPoolInstalled).toBe(1);
    } finally {
        machine.dispose();
    }
});
