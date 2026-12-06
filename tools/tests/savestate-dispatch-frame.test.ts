import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { CallbackManager } from "../../src/worker/core/thunking/callback-manager";
import { registerCallbackResume, callbackResumeFor } from "../../src/worker/core/thunking/callback-resume";

const system = System.getInstance();
const saved = { process: system.process, scheduler: system.scheduler, isExiting: system.isExiting };
const ENTRY = 0xc000, RETURN = 0x1000, WNDPROC = 0x1200;
let finished: Array<[string, number, number]>;

registerCallbackResume("test.dispatch", (data) => (ret) => { finished.push(["resumed", Number(data.message), ret]); return (ret + Number(data.message)) >>> 0; });

function world() {
    const mem = new Uint8Array(0x10000);
    const cpu: any = { reg32: new Int32Array(8), instruction_pointer: new Int32Array(1), is_jumping: false };
    cpu.reg32[4] = ENTRY;
    cpu.reg32[3] = 0x1111; cpu.reg32[5] = 0x2222; cpu.reg32[6] = 0x3333; cpu.reg32[7] = 0x4444;
    new DataView(mem.buffer).setUint32(ENTRY, RETURN, true);
    const manager = new CallbackManager({ cpu }, {} as any, () => mem);
    manager.initialize({ getRegions: () => ({ callbackStubPoolBase: 0x4000, callbackStubPoolSize: 0x4000 }) } as any);
    return { mem, cpu, manager };
}

function bind(w: ReturnType<typeof world>) {
    Mem.bind(() => w.mem);
}

function dispatchInFlight(w: ReturnType<typeof world>): number {
    bind(w);
    const frameId = w.manager.saveSuspendedThunkContext({ esp: ENTRY, returnAddr: RETURN }, 4, "DispatchMessageW");
    const resume = { kind: "test.dispatch", data: { message: 0x0f } };
    const r = w.manager.invokeCallback(WNDPROC, [0x10005, 0x0f, 0, 0], 0, callbackResumeFor(resume)!, false, "DispatchMessageW", frameId);
    w.manager.getPendingCallback(r.callbackId)!.resume = resume;
    return r.callbackId;
}

function guestRuns(w: ReturnType<typeof world>, steps: number): void {
    const view = new DataView(w.mem.buffer);
    for (let i = 0; i < steps; i++) view.setUint32(0x8000 + 4 * i, (i * 2654435761) >>> 0, true);
}

function returnFromWndProc(w: ReturnType<typeof world>, id: number, value: number): void {
    bind(w);
    const call = w.manager.getPendingCallback(id)!;
    w.cpu.reg32[4] = call.espBeforeInvoke! - 4;
    new DataView(w.mem.buffer).setUint32(w.cpu.reg32[4], value, true);
    w.manager.handleCallbackReturn(id);
}

const observe = (w: ReturnType<typeof world>) => ({
    regs: [...w.cpu.reg32], eip: w.cpu.instruction_pointer[0], mem: Buffer.from(w.mem).toString("base64"),
    pending: w.manager.getPendingCount(), frames: w.manager.suspendedFrames(),
});

beforeEach(() => {
    (globalThis as { __savestateDispatchFrame?: boolean }).__savestateDispatchFrame = true;
    finished = [];
    system.scheduler = {
        getCurrentThreadId: () => 1, getThreadStackBounds: () => ({ base: 0xa000, top: 0xd000 }),
        wakeThreadForAsyncCompletion: () => true, requestSwitchToThread: () => {}, wakeEarlyFromIdleYield: () => false,
        wakeCurrentThreadForCallbackDispatch: () => true, pinCurrentThread: () => {}, unpinThread: () => {},
    } as any;
    system.process = { resetGeneration: 0, addressSpace: { validateRange: (p: number, n: number) => p > 0 && p + n <= 0x10000 } } as any;
    system.isExiting = false;
});
afterEach(() => {
    delete (globalThis as { __savestateDispatchFrame?: boolean }).__savestateDispatchFrame;
    system.process = saved.process;
    system.scheduler = saved.scheduler;
    system.isExiting = saved.isExiting;
});

describe("a DispatchMessage frame saved as data", () => {
    test("save in the dispatch, load into a fresh manager, and the rest runs exactly like a run without saving", () => {
        const plain = world();
        const id = dispatchInFlight(plain);
        guestRuns(plain, 64);

        const original = world();
        const id2 = dispatchInFlight(original);
        guestRuns(original, 32);
        expect(original.manager.inFlightRefusal()).toBeNull();
        const stubs = original.manager.captureState();
        const inflight = structuredClone(original.manager.captureInFlight());
        const memory = original.mem.slice();
        const regs = original.cpu.reg32.slice();
        const eip = original.cpu.instruction_pointer[0];

        const loaded = world();
        loaded.mem.set(memory);
        loaded.cpu.reg32.set(regs);
        loaded.cpu.instruction_pointer[0] = eip;
        loaded.manager.restoreState(stubs);
        loaded.manager.restoreInFlight(inflight);
        expect(loaded.manager.captureInFlight()).toEqual(inflight);
        guestRuns(loaded, 64);

        finished = [];
        returnFromWndProc(plain, id, 5);
        const a = observe(plain);
        const doneA = finished;
        finished = [];
        returnFromWndProc(loaded, id2, 5);
        const b = observe(loaded);
        expect(finished).toEqual(doneA);
        expect(finished).toEqual([["resumed", 0x0f, 5]]);
        expect(b).toEqual(a);
        expect(b.pending).toBe(0);
        expect(b.eip).toBe(RETURN);
        expect(b.regs[0] >>> 0).toBe(5 + 0x0f);
        expect(b.regs[4] >>> 0).toBe(ENTRY + 8);
    });

    test("a callback without a saved form refuses by name", () => {
        const w = world();
        bind(w);
        const frameId = w.manager.saveSuspendedThunkContext({ esp: ENTRY, returnAddr: RETURN }, 4, "DialogBoxParamA");
        w.manager.invokeCallback(WNDPROC, [1, 2, 3, 4], 0, () => null, false, "DialogBoxParamA", frameId);
        expect(w.manager.inFlightRefusal()).toContain("no saved form");
        expect(() => w.manager.captureInFlight()).toThrow("no saved form");
    });

    test("an unknown kind refuses the load before anything is written", () => {
        const w = world();
        const id = dispatchInFlight(w);
        const inflight = structuredClone(w.manager.captureInFlight());
        inflight.callbacks[0]!.resume.kind = "nope";
        const fresh = world();
        fresh.manager.restoreState(w.manager.captureState());
        expect(() => fresh.manager.restoreInFlight(inflight)).toThrow("no handler");
        expect(fresh.manager.getPendingCount()).toBe(0);
        expect(id).not.toBe(0);
    });
});
