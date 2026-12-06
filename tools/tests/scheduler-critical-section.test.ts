import { expect, test } from "bun:test";
import { hypercallDataManager } from "../../src/worker/core/cpu/hypercall-data";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { Scheduler } from "../../src/worker/core/scheduler/scheduler";
import { createInitialContext } from "../../src/worker/core/scheduler/scheduler-context";
import { ThreadState, ThunkBoundaryKind, type V86Cpu } from "../../src/worker/core/scheduler/types";
import { System } from "../../src/worker/core/system";
import type { ThunkImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";

const SECTION = 0x200;
const RETURN_A = 0x401000;
const RETURN_B = 0x402000;
const STACK_A = 0x8000;
const STACK_B = 0x9000;

let fixtureId = 0;

async function withThreads(run: (fixture: {
    scheduler: Scheduler;
    boundary: () => void;
    schedule: () => void;
    call: (name: string, ...args: number[]) => ReturnType<ThunkImplementation>;
    owner: () => number;
    cpu: V86Cpu;
}) => void) {
    const system = System.getInstance();
    const savedScheduler = system.scheduler;
    const savedProcess = system.process;
    const bindings = Mem as unknown as Record<string, unknown>;
    const savedMem = Object.fromEntries(
        ["memoryGetter", "validateRange", "getRegion", "dataRoutes"].map(key => [key, bindings[key]]));
    const probes = hypercallDataManager as unknown as { quitPendingProbe: (() => boolean) | null };
    const savedProbe = probes.quitPendingProbe;
    const scheduler = new Scheduler();
    const internal = scheduler as any;
    const memory = new Uint8Array(0x10000);
    const cpu = {
        reg32: new Int32Array(8),
        instruction_pointer: new Int32Array([RETURN_A]),
        flags: new Int32Array([0x202]),
        segment_offsets: new Int32Array(8),
        instruction_counter: new Int32Array(1),
    } as unknown as V86Cpu;
    cpu.reg32[4] = STACK_A;
    const process = { v86: { cpu }, getCurrentMemory: () => memory };
    internal.process = process;
    const makeThread = (id: number, stack: number, context: ReturnType<typeof createInitialContext> | null) => ({
        id, handle: id, state: context ? ThreadState.READY : ThreadState.RUNNING, context,
        stackBase: stack - 0x1000, stackTop: stack + 0x100, stackSize: 0x1100,
        suspendCount: 0, priority: 0, tebAddress: 0, lastError: 0, waitInfo: null,
        lastSwitchTime: 0, lastSwitchInsn: 0, kernelPinCount: 0, apcQueue: [],
    });
    internal.threads.set(1, makeThread(1, STACK_A, null));
    internal.threads.set(2, makeThread(2, STACK_B, createInitialContext(RETURN_B, STACK_B)));
    internal.currentThreadId = 1;
    internal.runQueue.push(2);
    system.scheduler = scheduler;
    (system as any).process = process;
    Mem.bind(() => memory);
    try {
        const sync = await import(`../../src/worker/modules/kernel32/sync.ts?critical-section-test=${fixtureId++}`) as typeof import("../../src/worker/modules/kernel32/sync");
        const call = (name: string, ...args: number[]) => {
            const esp = cpu.reg32[4];
            const eip = cpu.instruction_pointer[0];
            Mem.writeUint32(esp, eip);
            return sync.exports[name](createInitialContext(eip, esp), memory, args);
        };
        const boundary = () => scheduler.onThunkBoundary(cpu, ThunkBoundaryKind.GUEST_CODE, 0);
        const schedule = () => {
            scheduler.requestSwitch();
            boundary();
        };
        call("InitializeCriticalSection", SECTION);
        run({ scheduler, boundary, schedule, call, owner: () => Mem.readUint32(SECTION + 12)!, cpu });
    } finally {
        scheduler.reset();
        (system as any).process = savedProcess;
        system.scheduler = savedScheduler;
        Object.assign(Mem, savedMem);
        probes.quitPendingProbe = savedProbe;
    }
}

test("equal realtime priorities still allow the releasing thread to reenter before a waiter", async () => {
    await withThreads(({ scheduler, boundary, schedule, call, owner, cpu }) => {
        scheduler.setProcessPriorityClass(0x100);
        call("EnterCriticalSection", SECTION);
        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(call("EnterCriticalSection", SECTION)).toMatchObject({ blockedNoSwitch: true });
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(1);

        call("LeaveCriticalSection", SECTION);
        expect(owner()).toBe(0);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.READY);
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(1);
        call("EnterCriticalSection", SECTION);
        expect(owner()).toBe(1);

        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(1);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.WAITING);
        expect(owner()).toBe(1);

        call("LeaveCriticalSection", SECTION);
        expect(owner()).toBe(0);
        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(owner()).toBe(2);
        expect(cpu.instruction_pointer[0]).toBe(RETURN_B);
        expect(cpu.reg32[4]).toBe(STACK_B + 8);
    });
});

test("a mutex waiter owns the mutex as soon as its wait is satisfied", async () => {
    await withThreads(({ scheduler, schedule, boundary, cpu }) => {
        const mutex = scheduler.createMutex(true);
        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        const context = createInitialContext(cpu.instruction_pointer[0], cpu.reg32[4]);
        scheduler.waitForObjectsWithContext([mutex], false, 0xffffffff, context.eip, context.esp, context);
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(1);
        expect(scheduler.releaseMutex(mutex)).toBe(true);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.READY);
        expect(scheduler.tryConsumeWait(mutex, 1)).toBe(false);
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(scheduler.releaseMutex(mutex)).toBe(true);
    });
});

test("a signaled condition-variable wait returns only after reacquiring its critical section", async () => {
    const cv = 0x300;
    await withThreads(({ scheduler, schedule, boundary, call, owner, cpu }) => {
        schedule();
        call("EnterCriticalSection", SECTION);
        expect(call("SleepConditionVariableCS", cv, SECTION, 0xffffffff)).toMatchObject({ blockedNoSwitch: true });
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(1);
        call("EnterCriticalSection", SECTION);
        call("WakeConditionVariable", cv);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.READY);

        schedule();
        expect(owner()).toBe(1);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.WAITING);

        call("LeaveCriticalSection", SECTION);
        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(owner()).toBe(2);
        expect(cpu.reg32[0]).toBe(1);
        expect(cpu.reg32[4]).toBe(STACK_B + 16);
    });
});

test("release boosts a critical-section waiter above the releasing thread for dispatch", async () => {
    await withThreads(({ scheduler, boundary, schedule, call, owner }) => {
        call("EnterCriticalSection", SECTION);
        schedule();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(call("EnterCriticalSection", SECTION)).toMatchObject({ blockedNoSwitch: true });
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(1);
        expect(scheduler.setThreadPriority(0xfffffffe, 5)).toBe(true);

        call("LeaveCriticalSection", SECTION);
        expect(scheduler.getThreadStateById(2)?.state).toBe(ThreadState.READY);
        expect(owner()).toBe(0);
        boundary();
        expect(scheduler.getCurrentThreadId()).toBe(2);
        expect(owner()).toBe(2);
    });
});
