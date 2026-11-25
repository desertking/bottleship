import assert from "node:assert/strict";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { ThunkBoundaryKind } from "../../src/worker/core/scheduler/types";
import { System } from "../../src/worker/core/system";
import { ThunkDispatcher, type ThunkImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";
import { registerPaintingDcStateExports } from "../../src/worker/modules/gdi32/painting-dc-state";
import { exports as locale } from "../../src/worker/modules/kernel32/locale";
import { exports as sync } from "../../src/worker/modules/kernel32/sync";
import { exports as time } from "../../src/worker/modules/kernel32/time/time";
import { exports as tls } from "../../src/worker/modules/kernel32/tls";
import { createInputExports } from "../../src/worker/modules/user32/input";
import { windows, type WindowInfo } from "../../src/worker/modules/user32/shared-state";
import { createWindowExports } from "../../src/worker/modules/user32/window";
import { registerWin32FastDispatch } from "../../src/worker/modules/win32-fast-dispatch";
import { registerWinmmJoystickExports } from "../../src/worker/modules/winmm-joystick";
import { TimeService } from "../../src/worker/runtime/time";
import { INPUT_BUFFER_SIZE } from "../../src/input/sab-layout";

const esp = 0x2000;
const out = 0x3000;
const returnAddress = 0x102000;
const ipAtOut = 0x105000;
const mem = new Uint8Array(0x110000);
const view = new DataView(mem.buffer);
const words = new Uint32Array(mem.buffer);
const regs = new Int32Array(mem.buffer, 64, 8);
const flags = new Int32Array(mem.buffer, 120, 1);
const ip = new Int32Array(mem.buffer, 556, 1);
const system = System.getInstance();
const scheduler = system.scheduler;
const clock = TimeService.getInstance();
const control = globalThis as { __win32FastDispatch?: boolean; __checkCalleeSaved?: boolean };
const lock = (out >>> 2) + 1;
const owners = new Map<number, number>();
const tlsValue = 0xfeed;
let lastError = 0;
let entered = 0;
let boundaries = 0;
let lastBoundary: [ThunkBoundaryKind, number];
let contextReads = 0;
const cpu = {
    reg32: regs, flags, instruction_pointer: ip,
    get_eflags: () => { contextReads++; return flags[0]; },
};
Object.assign(scheduler, {
    getCurrentThreadId: () => 1,
    getThreadStateById: (thread: number) => thread <= 2 ? { state: 0, stateName: "fixture" } : null,
    onThunkEnter: () => { entered++; },
    onThunkBoundary: (_cpu: unknown, kind: ThunkBoundaryKind, bytes: number) => {
        boundaries++;
        lastBoundary[0] = kind;
        lastBoundary[1] = bytes;
    },
    getCriticalSectionOwner: (address: number) => owners.get(address) ?? null,
    registerCriticalSectionOwner: (address: number, owner: number) => owners.set(address, owner),
    clearCriticalSectionOwner: (address: number) => owners.delete(address),
    setLastError: (error: number) => { lastError = error; },
    tlsGetValue: (index: number) => index === 3 ? tlsValue : 0,
});
lastBoundary = [ThunkBoundaryKind.GUEST_CODE, 0];
Mem.bind(() => mem, (address, size) => address > 0 && address + size <= mem.length);

const hwnd = system.windowManager.createWindow("Perf", "", 0x90000000, 0, 10, 20, 320, 200, 0, 0, 0, 0);
const child = 0x44000;
const geometry = { title: "Perf", width: 320, height: 200, visible: true, style: 0x90000000 };
windows.set(hwnd, { ...geometry, handle: hwnd, x: 10, y: 20, children: [child] } as WindowInfo);
windows.set(child, { ...geometry, handle: child, style: 0x50000000, x: 5, y: 7, parent: hwnd, children: [] } as WindowInfo);
const event = scheduler.createEvent(true, true);
system.inputManager.setInputBuffer(new SharedArrayBuffer(INPUT_BUFFER_SIZE));
system.inputManager.injectGamepadPresence(true);
system.inputManager.poll(true);

const gdi: Record<string, ThunkImplementation> = {};
const mm: Record<string, ThunkImplementation> = {};
registerPaintingDcStateExports(gdi);
registerWinmmJoystickExports(mm);
const modules: Record<string, Record<string, ThunkImplementation>> = {
    kernel32: { ...sync, ...time, ...tls, ...locale },
    user32: { ...createWindowExports(), ...createInputExports() },
    gdi32: gdi,
    winmm: mm,
};

const cases = [
    ["user32", "GetClientRect", [child, out], 1],
    ["user32", "ClientToScreen", [child, out], 1],
    ["kernel32", "GetLocalTime", [out], 0],
    ["user32", "GetWindowRect", [child, out], 1],
    ["kernel32", "GetSystemTime", [out], 0],
    ["gdi32", "GdiFlush", [], 1],
    ["kernel32", "ResetEvent", [event], 1],
    ["kernel32", "TryEnterCriticalSection", [out], 0],
    ["winmm", "joyGetPosEx", [0, out], 0],
    ["user32", "ScreenToClient", [child, out], 1],
    ["user32", "WindowFromPoint", [11, 21], hwnd],
    ["user32", "GetWindowThreadProcessId", [hwnd, out], 1],
    ["kernel32", "GetThreadLocale", [], undefined],
    ["kernel32", "InterlockedExchangeAdd", [out, 0], 52],
    ["kernel32", "TlsGetValue", [3], tlsValue],
] as const;
const stubs = cases.map(([dllName, functionName, args], i) => ({
    functionId: 100 + i, dllName, functionName, argCount: args.length, stackCleanupBytes: args.length * 4,
}));
const generator = {
    findStubsByName: (dll: string, name: string) => stubs.filter(s => s.dllName === dll && s.functionName === name),
    getStubById: (id: number) => stubs.find(s => s.functionId === id),
    getAllStubs: () => stubs,
};

function dispatcher(fast: boolean): any {
    const d = new ThunkDispatcher({ add_listener: () => {}, stop: () => {} } as never, generator as never) as any;
    Object.assign(d, {
        cachedMem8: mem, cachedDataView: view, cachedReg32Raw: regs, cachedIpRaw: ip,
        cachedFlagsRaw: flags, cachedMem32: words, cachedWasmBuffer: mem.buffer,
        cachedCpu: cpu, cachedScheduler: scheduler, memLength: mem.length,
    });
    for (const stub of stubs) {
        const { functionId: id, dllName, functionName } = stub;
        d.namesTable[id] = `${dllName}:${functionName}`;
        d.argCountsTable[id] = stub.argCount;
        d.stackCleanupTable[id] = stub.stackCleanupBytes;
        d.dispatchTable[id] = modules[dllName]![functionName]!;
        assert.equal(typeof d.dispatchTable[id], "function", d.namesTable[id]);
    }
    d.markHleRegistrationComplete();
    d._reportInvalidReturnCrash = () => {};
    if (fast) control.__win32FastDispatch = true;
    else control.__win32FastDispatch = false;
    registerWin32FastDispatch(d);
    for (const { dllName, functionName } of stubs) assert.equal(d.hasFastPath(dllName, functionName), fast);
    return d;
}

const before = dispatcher(false);
const after = dispatcher(true);
control.__win32FastDispatch = false;
registerWin32FastDispatch(after);
for (const { dllName, functionName } of stubs) assert.equal(after.hasFastPath(dllName, functionName), false);
control.__win32FastDispatch = true;
registerWin32FastDispatch(after);

function prepare(args: readonly number[], ret = returnAddress): void {
    mem[returnAddress] = 0xc3;
    view.setUint32(esp, ret, true);
    args.forEach((arg, i) => view.setUint32(esp + 4 + i * 4, arg, true));
    words.fill(0, out >>> 2, (out + 64) >>> 2);
    words[out >>> 2] = 52; // joystick header, POINT x, interlocked initial value
    words.set([0, 1, 2], lock); // contended critical section
    owners.clear();
    lastError = 123;
}

function call(d: any, id: number): number {
    regs[0] = id;
    regs[4] = esp;
    ip[0] = ipAtOut;
    d.handlePortWrite(id);
    return regs[0] >>> 0;
}

function snapshot(d: any, id: number) {
    const countBefore = boundaries;
    const enteredBefore = entered;
    const value = call(d, id);
    assert.equal(boundaries - countBefore, 1);
    assert.equal(entered - enteredBefore, 1);
    return {
        value, esp: regs[4], expectedEsp: d.lastExpectedEspAfterReturn, boundary: [...lastBoundary],
        out: [...mem.subarray(out, out + 64)], lastError, owner: owners.get(out),
    };
}

const nowUnixMs = clock.nowUnixMs;
clock.nowUnixMs = () => 1795510200123; // byte parity at a common clock instant
for (const [index, [, name, args, expected]] of cases.entries()) {
    const id = stubs[index]!.functionId;
    prepare(args);
    const slow = snapshot(before, id);
    if (expected !== undefined) assert.equal(slow.value, expected, name);
    prepare(args);
    const reads = contextReads;
    assert.deepEqual(snapshot(after, id), slow, name);
    assert.equal(contextReads, reads, `${name} materialized the CPU context`);
    assert.deepEqual(lastBoundary, [ThunkBoundaryKind.THUNK_STUB, args.length * 4]);
}
clock.nowUnixMs = nowUnixMs;

function idOf(name: string): number {
    return stubs.find(stub => stub.functionName === name)!.functionId;
}

for (const [name, args, ret] of [
    ["GetClientRect", [child, out], 0],
    ["GetSystemTime", [mem.length - 4]],
    ["ClientToScreen", [child, esp]],
    ["InterlockedExchangeAdd", [esp, 1]],
] as const) {
    const id = idOf(name);
    prepare(args, ret);
    before.lastExpectedEspAfterReturn = after.lastExpectedEspAfterReturn = 0;
    const slow = snapshot(before, id);
    prepare(args, ret);
    assert.deepEqual(snapshot(after, id), slow, `${name} fallback`);
    assert.equal(view.getUint32(esp, true), name === "ClientToScreen" ? returnAddress + 15 :
        name === "InterlockedExchangeAdd" ? returnAddress + 1 : ret ?? returnAddress);
}

for (const [lockWords, owner] of [
    [[0xffffffff, 0, 0], null], [[0, 1, 1], 1], [[0, 0, 0], null], [[0, 1, 3], null],
] as const) {
    const id = idOf("TryEnterCriticalSection");
    const seed = () => {
        prepare([out]);
        words.set(lockWords, lock);
        if (owner !== null) owners.set(out, owner);
    };
    seed();
    const slow = snapshot(before, id);
    seed();
    assert.deepEqual(snapshot(after, id), slow);
}

prepare([1088]);
assert.equal(call(after, idOf("TlsGetValue")), 0);
assert.equal(lastError, 87);
prepare([3]);
assert.equal(call(after, idOf("TlsGetValue")), tlsValue);
assert.equal(lastError, 0);

prepare([event]);
assert.equal(scheduler.setEvent(event), true);
assert.equal(call(after, idOf("ResetEvent")), 1);
assert.equal(scheduler.tryConsumeWait(event, 1), false);

prepare([child, out]);
control.__checkCalleeSaved = true;
const reads = contextReads;
assert.equal(call(after, idOf("GetClientRect")), 1);
assert.equal(contextReads, reads + 1);
delete control.__checkCalleeSaved;

// An OUT reached via stub+5 has a stale EAX ID. Only the corrected target may run.
prepare([out]);
const stubStart = ipAtOut - 11;
const clockId = idOf("GetSystemTime");
mem[stubStart] = 0xb8;
view.setUint32(stubStart + 1, clockId, true);
mem[stubStart + 5] = 0xba;
mem[stubStart + 10] = 0xef;
assert.equal(call(after, idOf("GdiFlush")), 0);
assert.notEqual(view.getUint16(out, true), 52);
assert.deepEqual(lastBoundary, [ThunkBoundaryKind.THUNK_STUB, 4]);
mem.fill(0, stubStart, ipAtOut);

// A thrown fast handler completes one failed thunk and never runs again through the fallback.
const hitTest = system.windowManager.windowFromPoint;
let hitTests = 0;
system.windowManager.windowFromPoint = () => { hitTests++; throw new Error("fixture"); };
prepare([11, 21]);
assert.equal(snapshot(after, idOf("WindowFromPoint")).value, 0);
assert.equal(hitTests, 1);
assert.deepEqual(lastBoundary, [ThunkBoundaryKind.THUNK_STUB, 8]);
system.windowManager.windowFromPoint = hitTest;

function median(samples: number[]): number {
    return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
}

const calls = 100_000;
const rounds = 7;
if (!process.argv.includes("--check-only")) {
    for (const [index, [dll, name, args, expected]] of cases.entries()) {
        const id = stubs[index]!.functionId;
        const measure = (d: any, count: number): number => {
            prepare(args);
            let sum = 0;
            const start = performance.now();
            for (let i = 0; i < count; i++) sum += call(d, id);
            const elapsed = performance.now() - start;
            if (expected !== undefined) assert.equal(sum, expected * count, name);
            return elapsed * 1000 / count;
        };
        for (const d of [before, after]) measure(d, calls / 2);
        const prev: number[] = [], next: number[] = [];
        for (let i = 0; i < rounds; i++) {
            if (i % 2 === 0) {
                prev.push(measure(before, calls));
                next.push(measure(after, calls));
            } else {
                next.push(measure(after, calls));
                prev.push(measure(before, calls));
            }
        }
        console.log(JSON.stringify({ api: `${dll}:${name}`, calls, rounds,
            beforeUs: median(prev), afterUs: median(next), beforeSamplesUs: prev, afterSamplesUs: next }));
    }
}
console.log("Win32 OUT parity checks passed");
