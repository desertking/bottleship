import { expect, spyOn, test } from "bun:test";
import { hypercallDataManager, HypercallDataManager } from "../../src/worker/core/cpu/hypercall-data";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { SystemResourceProvider } from "../../src/worker/core/resources/system-resource-provider";
import { Scheduler } from "../../src/worker/core/scheduler/scheduler";
import { createInitialContext } from "../../src/worker/core/scheduler/scheduler-context";
import { TARGET_INSN_PER_MS } from "../../src/worker/core/scheduler/timing";
import {
    DEFAULT_SCHEDULER_CONFIG, INFINITE, ThreadState, WAIT_IO_COMPLETION, WAIT_OBJECT_0, WAIT_TIMEOUT,
    type CpuContext, type Thread, type V86Cpu,
} from "../../src/worker/core/scheduler/types";
import { System } from "../../src/worker/core/system";
import type { FastPathImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";
import { exports as time } from "../../src/worker/modules/kernel32/time/time";
import { TimeService } from "../../src/worker/runtime/time";

const MAIN = 1;
const CODE = 0x401000;
const LOCK = 0x400;
const LOCK_OWNER_OFFSET = 12;
const STEP = 512;
const POLL_STEP = 128;
let fixtureId = 0;

async function withScheduler<T>(enabled: boolean, run: (fixture: {
    scheduler: Scheduler;
    threads: Thread[];
    sync: typeof import("../../src/worker/modules/kernel32/sync").exports;
    current: () => number;
    retire: (count: number) => void;
    boundary: () => void;
    call: (exports: typeof time, name: string, args: number[]) => unknown;
    fast: (name: string, address: number) => unknown;
    now: () => number;
    owner: () => number;
}) => T): Promise<T> {
    const system = System.getInstance();
    const saved = { scheduler: system.scheduler, process: system.process, resourceProvider: system.resourceProvider };
    const bindings = Mem as unknown as Record<string, unknown>;
    const savedMem = Object.fromEntries(
        ["memoryGetter", "validateRange", "getRegion", "dataRoutes"].map(key => [key, bindings[key]]));
    const probes = hypercallDataManager as unknown as { quitPendingProbe: (() => boolean) | null };
    const savedProbe = probes.quitPendingProbe;
    const scheduler = new Scheduler({ pollBackoff: enabled });
    const clock = new TimeService();
    clock.setManualTime(0, 0);
    const memory = new Uint8Array(0x10000);
    const view = new DataView(memory.buffer);
    const words = new Uint32Array(memory.buffer);
    const reg32 = new Int32Array(8);
    const instructionCounter = new Int32Array(1);
    const cpu = {
        reg32, instruction_counter: instructionCounter, instruction_pointer: new Int32Array([CODE]),
        flags: new Int32Array([0x202]), sreg: new Int16Array(8), segment_offsets: new Int32Array(8),
    } as unknown as V86Cpu;
    const resources = SystemResourceProvider.getInstance();
    const threads = [1, 2, 3, 4].map((id): Thread => ({
        id, handle: resources.registerKernelObject({ kind: "thread", threadId: id }),
        state: id === MAIN ? ThreadState.RUNNING : ThreadState.READY,
        context: id === MAIN ? null : createInitialContext(CODE, id * 0x1000),
        stackBase: id * 0x1000 - 0x800, stackSize: 0x1000, stackTop: id * 0x1000 + 0x800,
        startAddress: CODE, parameter: 0, waitInfo: null, exitCode: null, tlsValues: new Map(),
        lastError: 0, suspendCount: 0, priority: 0, lastSwitchTime: 0, lastSwitchInsn: 0,
        tebAddress: 0, kernelPinCount: 0, apcQueue: [], quitPosted: false, quitExitCode: 0, asyncParkGeneration: 0,
    }));
    const process = { id: 1, v86: { cpu }, getCurrentMemory: () => memory, getModule: () => undefined };
    Object.assign(scheduler, {
        process, timeService: clock, threads: new Map(threads.map(thread => [thread.id, thread])),
        currentThreadId: MAIN, mainThreadId: MAIN, runQueue: [2, 3, 4],
    });
    Object.assign(system, { scheduler, process, resourceProvider: resources });
    reg32[4] = 0x1000;
    Mem.bind(() => memory);

    try {
        const { exports: sync, registerFastPathSyncFunctions } =
            await import(`../../src/worker/modules/kernel32/sync.ts?poll-backoff=${fixtureId++}`);
        const fastPaths = new Map<string, FastPathImplementation>();
        registerFastPathSyncFunctions({
            registerFastPath: (_dll: string, name: string, fn: FastPathImplementation) => fastPaths.set(name, fn),
        } as never);
        const retire = (count: number) => {
            instructionCounter[0] += count;
            clock.setManualTime((instructionCounter[0] >>> 0) / TARGET_INSN_PER_MS, 0);
        };
        const context = (): CpuContext => ({
            ...createInitialContext(CODE, reg32[4] - 32),
            eflags: 0x202,
        });
        scheduler.getThreadRetiredInsns();
        return run({
            scheduler, threads, sync,
            current: () => scheduler.getCurrentThreadId(),
            retire,
            boundary: () => scheduler.preemptAtTickBoundary(cpu),
            call: (exports, name, args) => {
                if (enabled) scheduler.noteThunkWork(`kernel32:${name}`);
                const ctx = context();
                view.setUint32(ctx.esp, CODE, true);
                return exports[name](ctx, memory, args);
            },
            fast: (name, address) => {
                if (enabled) scheduler.noteThunkWork(`kernel32:${name}`);
                const { esp } = context();
                view.setUint32(esp + 4, address, true);
                return fastPaths.get(name)!(esp, view, memory, words, cpu);
            },
            now: () => clock.nowMs(),
            owner: () => view.getUint32(LOCK + LOCK_OWNER_OFFSET, true),
        });
    } finally {
        const lockEvent = view.getUint32(LOCK + 16, true);
        if (lockEvent !== 0) scheduler.syncObjects.closeEvent(lockEvent);
        for (const thread of threads) resources.unregisterKernelObject(thread.handle);
        Object.assign(system, saved);
        Object.assign(Mem, savedMem);
        probes.quitPendingProbe = savedProbe;
    }
}

function stuckWait(result: unknown): boolean {
    return (result as { blockedNoSwitch?: boolean })?.blockedNoSwitch === true;
}

function switchTo(threadId: number, scheduler: Scheduler, current: () => number, boundary: () => void): void {
    for (let turns = 0; current() !== threadId && turns < 8; turns++) {
        scheduler.requestSwitch();
        boundary();
    }
    expect(current()).toBe(threadId);
}

async function measure(enabled: boolean) {
    return withScheduler(enabled, ({ scheduler, sync, current, retire, boundary, call, fast, now }) => {
        const event = scheduler.createEvent(false, false);
        const dispatches = [0, 0, 0, 0, 0];
        const maxGap = [0, 0, 0, 0, 0];
        const lastDispatch = [0, 0, 0, 0, 0];
        let previous = 0;
        let sleepCount = 0;
        try {
            while (now() < 500) {
                const tid = current();
                if (tid !== previous) {
                    dispatches[tid]++;
                    maxGap[tid] = Math.max(maxGap[tid], now() - lastDispatch[tid]);
                    lastDispatch[tid] = now();
                    previous = tid;
                }
                switch (tid) {
                    case MAIN:
                        retire(STEP);
                        break;
                    case 2:
                        retire(POLL_STEP);
                        call(time, "Sleep", [0]);
                        break;
                    case 3:
                        retire(POLL_STEP);
                        if (sleepCount++ % 2 === 0) call(time, "Sleep", [1]);
                        else call(time, "SleepEx", [1, 1]);
                        break;
                    case 4:
                        retire(POLL_STEP);
                        if (fast("EnterCriticalSection", LOCK) !== 0) throw new Error("Could not acquire test lock");
                        retire(POLL_STEP);
                        if (fast("LeaveCriticalSection", LOCK) !== 0) throw new Error("Could not release test lock");
                        if (dispatches[tid] % 4 === 0) {
                            call(sync, "ResetEvent", [event]);
                            if (call(sync, "WaitForSingleObject", [event, 0]) !== WAIT_TIMEOUT) {
                                throw new Error("Unsignaled test event did not return WAIT_TIMEOUT");
                            }
                        }
                        break;
                    default:
                        throw new Error(`Unexpected current thread ${tid}`);
                }
                boundary();
            }
            for (const tid of [2, 3, 4]) {
                maxGap[tid] = Math.max(maxGap[tid], now() - lastDispatch[tid]);
            }
            const totals = scheduler.getThreadRetiredInsns();
            const total = Object.values(totals).reduce((sum, count) => sum + count, 0);
            expect(total).toBe(Math.round(now() * TARGET_INSN_PER_MS));
            return { share: totals[MAIN] / total, main: totals[MAIN], dispatches, maxGap };
        } finally {
            scheduler.syncObjects.closeEvent(event);
        }
    });
}

test("poll backoff gives the computing thread more retired instructions and keeps each helper running", async () => {
    expect(DEFAULT_SCHEDULER_CONFIG.pollBackoff).toBe(false);
    const baseline = await measure(false);
    const backoff = await measure(true);
    console.info(`scheduler poll backoff: main ${(baseline.share * 100).toFixed(2)}% (${baseline.main}) -> ${(backoff.share * 100).toFixed(2)}% (${backoff.main})`);
    console.info(`helper dispatches: ${baseline.dispatches.slice(2)} -> ${backoff.dispatches.slice(2)}; max virtual gaps: ${backoff.maxGap.slice(2).map(ms => ms.toFixed(2))} ms`);
    expect(backoff.share - baseline.share).toBeGreaterThan(0.10);
    expect(backoff.main).toBeGreaterThan(baseline.main);
    for (const tid of [2, 3, 4]) {
        expect(backoff.dispatches[tid]).toBeGreaterThan(10);
        expect(backoff.maxGap[tid]).toBeLessThan(35);
    }
});

test("Sleep and SleepEx with a real delay keep their exact virtual deadline", async () => {
    for (const [name, args] of [["Sleep", [2]], ["Sleep", [17]], ["SleepEx", [8, 1]]] as const) {
        await withScheduler(true, ({ scheduler, threads, current, retire, boundary, call }) => {
            switchTo(2, scheduler, current, boundary);
            for (let i = 0; i < 3; i++) {
                call(time, "Sleep", [0]);
                boundary();
                switchTo(2, scheduler, current, boundary);
            }
            expect(stuckWait(call(time, name, [...args]))).toBe(true);
            boundary();
            retire(args[0] * TARGET_INSN_PER_MS - 1);
            boundary();
            expect(threads[1].state).toBe(ThreadState.WAITING);
            retire(1);
            boundary();
            expect(threads[1].state).not.toBe(ThreadState.WAITING);
            expect(threads[1].context?.eax ?? 0).toBe(0);
        });
    }
});

test("a signaled event serves both a polling consumer and a blocking consumer", async () => {
    await withScheduler(true, ({ scheduler, sync, threads, current, boundary, call }) => {
        const event = scheduler.createEvent(false, false);
        try {
            for (let turn = 0; turn < 2; turn++) {
                switchTo(2, scheduler, current, boundary);
                expect(call(sync, "ResetEvent", [event])).toBe(1);
                expect(call(sync, "WaitForSingleObject", [event, 0])).toBe(WAIT_TIMEOUT);
                boundary();
            }
            switchTo(MAIN, scheduler, current, boundary);
            expect(call(sync, "SetEvent", [event])).toBe(1);
            scheduler.requestSwitch();
            boundary();
            expect(current()).toBe(2);
            expect(call(sync, "WaitForSingleObject", [event, 0])).toBe(WAIT_OBJECT_0);
            expect(stuckWait(call(sync, "WaitForSingleObject", [event, INFINITE]))).toBe(true);
            boundary();
            expect(threads[1].state).toBe(ThreadState.WAITING);
            expect(call(sync, "SetEvent", [event])).toBe(1);
            expect(threads[1].state).toBe(ThreadState.READY);
            expect(threads[1].context?.eax).toBe(WAIT_OBJECT_0);
            expect(scheduler.tryConsumeWait(event, MAIN)).toBe(false);
        } finally {
            scheduler.syncObjects.closeEvent(event);
        }
    });
});

test("a mirrored zero-timeout event probe stays immediate and shortens only repeated polling bursts", async () => {
    await withScheduler(true, ({ scheduler, sync, current, boundary, retire, now, call }) => {
        const event = scheduler.createEvent(false, false);
        const nativeProbe = spyOn(hypercallDataManager, "wouldHandleWaitProbe")
            .mockImplementation((handle, threadId) => handle === event && threadId === 2);
        try {
            for (const budget of [2, 1, 0.5]) {
                switchTo(2, scheduler, current, boundary);
                const start = now();
                for (let step = 0; current() === 2 && step < 400; step++) {
                    retire(STEP);
                    if (call(sync, "WaitForSingleObject", [event, 0]) !== WAIT_TIMEOUT) {
                        throw new Error("Mirrored probe did not time out immediately");
                    }
                    boundary();
                }
                expect(current()).not.toBe(2);
                expect(now() - start).toBeGreaterThanOrEqual(budget);
                expect(now() - start).toBeLessThan(budget + STEP / TARGET_INSN_PER_MS + 1e-9);
            }
        } finally {
            nativeProbe.mockRestore();
            scheduler.syncObjects.closeEvent(event);
        }
    });
});

test("a critical-section release wakes an equal-priority realtime waiter without preempting the owner", async () => {
    await withScheduler(true, ({ scheduler, sync, threads, current, retire, boundary, call, fast, owner }) => {
        scheduler.setProcessPriorityClass(0x100);
        scheduler.requestSwitch();
        boundary();
        expect(current()).toBe(2);
        for (let i = 0; i < 8; i++) {
            expect(fast("EnterCriticalSection", LOCK)).toBe(0);
            retire(POLL_STEP);
            expect(fast("LeaveCriticalSection", LOCK)).toBe(0);
        }

        expect(fast("EnterCriticalSection", LOCK)).toBe(0);
        scheduler.requestSwitch();
        boundary();
        expect(current()).toBe(3);
        expect(fast("EnterCriticalSection", LOCK)).toBeNull();
        expect(stuckWait(call(sync, "EnterCriticalSection", [LOCK]))).toBe(true);
        boundary();
        expect(threads[2].state).toBe(ThreadState.WAITING);
        switchTo(2, scheduler, current, boundary);

        expect(fast("LeaveCriticalSection", LOCK)).toBeNull();
        call(sync, "LeaveCriticalSection", [LOCK]);
        expect(owner()).toBe(0);
        expect(threads[2].state).toBe(ThreadState.READY);
        boundary();
        expect(current()).toBe(2);
        expect(fast("EnterCriticalSection", LOCK)).toBe(0);
        expect(owner()).toBe(2);
    });
});

for (const stop of ["suspend", "terminate"] as const) {
    test(`the next critical-section waiter wakes when a ready waiter is stopped by ${stop}`, async () => {
        await withScheduler(true, ({ scheduler, sync, threads, current, boundary, call, owner }) => {
            call(sync, "EnterCriticalSection", [LOCK]);
            for (const id of [2, 3]) {
                switchTo(id, scheduler, current, boundary);
                expect(stuckWait(call(sync, "EnterCriticalSection", [LOCK]))).toBe(true);
                boundary();
                expect(threads[id - 1].state).toBe(ThreadState.WAITING);
            }
            switchTo(MAIN, scheduler, current, boundary);
            call(sync, "LeaveCriticalSection", [LOCK]);
            expect(threads[1].state).toBe(ThreadState.READY);
            expect(threads[2].state).toBe(ThreadState.WAITING);

            if (stop === "suspend") {
                expect(scheduler.suspendThread(threads[1].handle)).toBe(0);
            } else {
                expect(scheduler.terminateThreadByHandle(threads[1].handle, 0)).toBe(true);
            }
            expect(threads[2].state).toBe(ThreadState.READY);
            expect(owner()).toBe(0);
            switchTo(3, scheduler, current, boundary);
            expect(owner()).toBe(3);
        });
    });
}

test("a repeated short sleeper is passed over once while an elevated-priority sleeper keeps its turn", async () => {
    for (const priority of [0, 1]) {
        await withScheduler(true, ({ scheduler, threads, current, boundary, call }) => {
            if (priority > 0) expect(scheduler.setThreadPriority(threads[1].handle, priority)).toBe(true);
            for (let turn = 0; turn < 3; turn++) {
                switchTo(2, scheduler, current, boundary);
                call(time, "Sleep", [0]);
                boundary();
            }
            if (priority === 0) switchTo(MAIN, scheduler, current, boundary);
            scheduler.requestSwitch();
            boundary();
            expect(current()).toBe(priority === 0 ? 3 : 2);
            if (priority === 0) {
                scheduler.requestSwitch();
                boundary();
                expect(current()).toBe(2);
            }
        });
    }
});

test("guest work, a work thunk and a queued APC each end a short-sleep streak", async () => {
    for (const progress of ["guest", "thunk", "apc"]) {
        await withScheduler(true, ({ scheduler, threads, current, boundary, retire, call }) => {
            for (let turn = 0; turn < 3; turn++) {
                switchTo(2, scheduler, current, boundary);
                if (turn === 2) {
                    if (progress === "guest") retire(10_000);
                    if (progress === "thunk") scheduler.noteThunkWork("dsound:Unlock");
                }
                call(time, "Sleep", [0]);
                boundary();
            }
            switchTo(MAIN, scheduler, current, boundary);
            if (progress === "apc") expect(scheduler.queueUserApcByHandle(threads[1].handle, CODE, 0)).toBe(true);
            scheduler.requestSwitch();
            boundary();
            expect(current()).toBe(2);
            if (progress === "apc") {
                expect(scheduler.sleepWithContext(1, CODE, 0x2000, createInitialContext(CODE, 0x2000), true))
                    .toBe(WAIT_IO_COMPLETION);
            }
        });
    }
});

test("WASM dispatch exposes the selected probes only when poll backoff is enabled", () => {
    const buffer = new ArrayBuffer(0x10000);
    const view = new DataView(buffer);
    const manager = new HypercallDataManager();
    const hpBase = 0x1000;
    Object.assign(manager, { cpu: { wasm_memory: { buffer } }, wasmMemory: buffer, view, hpBase, initialized: true });
    const dispatch = manager as unknown as { dispatchEntryOffset(id: number): number };
    const bindings = ["EnterCriticalSection", "LeaveCriticalSection", "WaitForSingleObject", "Sleep", "SetEvent"];
    const handler = (index: number) => view.getUint8(hpBase + dispatch.dispatchEntryOffset(index + 1));
    bindings.forEach((name, index) => manager.registerFunction("kernel32", name, index + 1));
    const baseline = bindings.map((_name, index) => handler(index));
    expect(baseline.every(id => id > 0)).toBe(true);
    manager.setPollBackoff(true);
    expect(bindings.map((_name, index) => handler(index))).toEqual([0, 0, 0, baseline[3], baseline[4]]);
    manager.registerFunction("kernel32", "LeaveCriticalSection", 6);
    expect(handler(5)).toBe(0);
    manager.setPollBackoff(false);
    expect(bindings.map((_name, index) => handler(index))).toEqual(baseline);
    expect(handler(5)).toBe(baseline[1]);
});
