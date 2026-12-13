import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { preserveGlobals } from "./helpers/scoped-globals";

preserveGlobals("__wwtSplitDemandBudget");

const GUEST_LIMIT = 4 << 20;
const CODE = 0x100000;
const STACK = 0x18000;

test("a demand window stops at zero padding after a call that does not return", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    const cpu = machine.newCpu();
    const view = new DataView(machine.memory.buffer);
    const ram = new Uint8Array(machine.memory.buffer);
    const { GPR, PREEMPT_AT } = machine.abi.cpu;
    ram.fill(0, CODE, CODE + 0x41000);
    ram.set([0x85, 0xc0, 0x75, 0x01, 0xc3, 0xe8, 0xf6, 0xff, 0xff, 0xff], CODE);
    view.setUint32(cpu + GPR, 0, true);
    view.setUint32(cpu + GPR + 4 * 4, STACK, true);
    view.setUint32(STACK, machine.stopAddress, true);
    view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
    expect(machine.run(cpu, CODE)).toBe(machine.stopAddress);
    expect(machine.translationStats.wasmBytes).toBeLessThan(1 << 20);
});

test("fast demand translation limits dynamic code and invalidates straddling instructions", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const ram = new Uint8Array(machine.memory.buffer);
        const words = new Uint32Array(machine.memory.buffer);
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const target = CODE + 4093;
        const writer = CODE + 0x60000;
        // The high byte of the return value lives on the next page.
        ram.fill(0x90, target, target + 0x40000);
        ram.set([0xb8, 42, 0, 0, 0, 0xc3], target);
        const captured: number[] = [];
        const translate = compiler.translate.bind(compiler);
        compiler.translate = (bytes, ...args) => {
            if (args[0] === target) captured.push(bytes.length);
            return translate(bytes, ...args);
        };
        const call = (pc: number) => {
            words[(cpu + PREEMPT_AT) >>> 2] = 0x70000000;
            words[(cpu + GPR + 16) >>> 2] = STACK;
            words[STACK >>> 2] = machine.stopAddress;
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return words[(cpu + GPR) >>> 2];
        };
        expect(call(target)).toBe(42);
        const oldSlot = machine.lookup(target);
        ram.set([0xc6, 0x05, 0, 0, 0, 0, 1, 0xc3], writer);
        new DataView(ram.buffer).setUint32(writer + 2, target + 4, true);
        call(writer);
        expect(machine.lookup(target)).toBe(0);
        expect(machine.table.get(oldSlot)).toBeNull();
        expect(call(target)).toBe(0x0100002a);
        expect(captured).toEqual([17, 17]);
    } finally {
        machine.dispose();
    }
});

test.each([
    { override: undefined, pool: "busy", bounded: false },
    { override: undefined, pool: "idle", bounded: false },
    { override: false, pool: "busy", bounded: false },
    { override: true, pool: "busy", bounded: true },
    { override: true, pool: "idle", bounded: true },
    { override: undefined, pool: "unavailable", bounded: false },
])("a demand miss uses the selected foreground policy: %j", async ({ override, pool, bounded }) => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const flags = globalThis as { __wwtSplitDemandBudget?: boolean };
    const previous = flags.__wwtSplitDemandBudget;
    flags.__wwtSplitDemandBudget = override;
    let machine: BottleShipMachine;
    try {
        machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    } finally {
        flags.__wwtSplitDemandBudget = previous;
    }
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const callee = CODE + 0x80;
        machine.codeEnd = () => CODE + 0x2000;
        machine.canWriteCode = () => false;
        const submitted: number[] = [];
        Object.assign(machine, { demandCompiler: {
            available: pool !== "unavailable",
            hasIdleWorker: pool === "idle",
            submit: ({ address }: { address: number }) => submitted.push(address),
            dispose() {},
        } });
        memory.set([0xb8, 41, 0, 0, 0, 0xc3], callee);
        memory.set([0xe8, 0, 0, 0, 0, 0x40, 0xc3], CODE);
        view.setInt32(CODE + 1, callee - (CODE + 5), true);
        const call = (pc: number) => {
            view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
            view.setUint32(cpu + GPR + 16, STACK, true);
            view.setUint32(STACK, machine.stopAddress, true);
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return view.getUint32(cpu + GPR, true);
        };
        expect(call(callee)).toBe(41);
        submitted.length = 0;

        const foreground: number[][] = [];
        const translate = compiler.translate.bind(compiler);
        compiler.translate = (bytes, ...args) => {
            if (args[0] === CODE) foreground.push([bytes.length, args[4]]);
            return translate(bytes, ...args);
        };
        const skipped = machine.translationStats.demandPoolSkippedBusy;
        expect(call(CODE)).toBe(42);
        expect(foreground).toEqual(bounded ? [[1024, 0]] : [[4096, 1]]);
        expect(machine.translationStats.bundledCallRegions).toBe(bounded ? 0 : 1);
        expect(submitted).toEqual(bounded && pool === "idle" ? [CODE] : []);
        expect(machine.translationStats.demandPoolSkippedBusy - skipped).toBe(bounded && pool === "busy" ? 1 : 0);
    } finally {
        machine.dispose();
    }
});

test("a browser compilation failure retries demand translation with a smaller window", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const ram = new Uint8Array(machine.memory.buffer);
        const words = new Uint32Array(machine.memory.buffer);
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        machine.codeEnd = () => CODE + 0x40000;
        ram.set([0xb8, 42, 0, 0, 0, 0xc3], CODE);
        words[(cpu + PREEMPT_AT) >>> 2] = 0x70000000;
        words[(cpu + GPR + 16) >>> 2] = STACK;
        words[STACK >>> 2] = machine.stopAddress;

        const captured: number[] = [];
        const translate = compiler.translate.bind(compiler);
        compiler.translate = (bytes, ...args) => {
            captured.push(bytes.length);
            // A non-Wasm response triggers the browser's CompileError at the
            // same boundary as a module that exceeds an engine size limit.
            return bytes.length > 4096 ? Uint8Array.of(0) : translate(bytes, ...args);
        };
        expect(machine.run(cpu, CODE)).toBe(machine.stopAddress);
        expect(words[(cpu + GPR) >>> 2]).toBe(42);
        expect(captured).toEqual([0x40000, 4096]);
        expect(machine.translationStats.compiled).toBe(1);
    } finally {
        machine.dispose();
    }
});
