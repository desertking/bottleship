import { afterEach, describe, expect, test } from "bun:test";
import { TimerKind } from "../../src/worker/core/scheduler/types";
import { TimerWheel } from "../../src/worker/core/scheduler/timer-wheel";
import { TimeService } from "../../src/worker/runtime/time";
import { System } from "../../src/worker/core/system";
import { WinMM } from "../../src/worker/modules/winmm";

const system = System.getInstance();
const saved = { scheduler: system.scheduler };
const flags = globalThis as { __winmmTimerCoalesce?: boolean; __winmmPrecisePeriodicTimers?: boolean };
const timeService = TimeService.getInstance();
const savedResolution = timeService.timerResolutionMs;
afterEach(() => {
    Object.assign(system, saved);
    delete flags.__winmmTimerCoalesce;
    delete flags.__winmmPrecisePeriodicTimers;
    timeService.setTimerResolutionMs(savedResolution);
});

function rig() {
    const events: Array<[string, number]> = [];
    const wheel = new TimerWheel();
    Object.assign(system, {
        scheduler: {
            setEvent: (h: number) => { events.push(["set", h]); return true; },
            resetEvent: (h: number) => { events.push(["reset", h]); return true; },
            timerWheel: wheel,
        },
    });
    const winmm = new WinMM() as unknown as {
        onTimerFire(timer: object): void;
        armTimerWheel(timer: { wheelId: number }, delayMs: number, periodic: boolean, now: number): void;
        pendingQueueLength(): number;
        shiftPendingCallback(): { sourceTimer?: object } | undefined;
        dbgTimerStats: { coalescedPeriods: number; fireFunc: number };
    };
    const timer = (mode: string, periodic: boolean, id = 1) => ({
        wTimerID: id, mode, isPeriodic: periodic, delayMs: 4, callbackOrEvent: 0x4826e0, dwUser: 0x1234,
        collapsedSelfRearm: false, rearmArmed: false, wheelId: id,
    });
    return { winmm, timer, events, wheel };
}

describe("winmm periodic timer coalescing", () => {
    test("off: every missed period of a periodic callback timer is queued", () => {
        flags.__winmmTimerCoalesce = false;
        const { winmm, timer } = rig();
        const t = timer("function", true);
        for (let i = 0; i < 12; i++) winmm.onTimerFire(t);
        expect(winmm.pendingQueueLength()).toBe(12);
    });

    test("on: a periodic callback timer keeps at most one queued callback", () => {
        const { winmm, timer } = rig();
        flags.__winmmTimerCoalesce = true;
        const t = timer("function", true);
        for (let i = 0; i < 12; i++) winmm.onTimerFire(t);
        expect(winmm.pendingQueueLength()).toBe(1);
        expect(winmm.dbgTimerStats.fireFunc).toBe(12);
        expect(winmm.dbgTimerStats.coalescedPeriods).toBe(11);
        expect(winmm.shiftPendingCallback()?.sourceTimer).toBe(t);
        winmm.onTimerFire(t);
        expect(winmm.pendingQueueLength()).toBe(1);
    });

    test("on: two periodic timers each keep their own queued callback", () => {
        const { winmm, timer } = rig();
        flags.__winmmTimerCoalesce = true;
        const a = timer("function", true, 1), b = timer("function", true, 2);
        for (let i = 0; i < 5; i++) { winmm.onTimerFire(a); winmm.onTimerFire(b); }
        expect(winmm.pendingQueueLength()).toBe(2);
    });

    test("on: one-shot callback timers are never coalesced", () => {
        const { winmm, timer } = rig();
        flags.__winmmTimerCoalesce = true;
        for (let i = 0; i < 3; i++) winmm.onTimerFire(timer("function", false, 10 + i));
        expect(winmm.pendingQueueLength()).toBe(3);
    });

    test("on: event timers still signal on every fire", () => {
        const { winmm, timer, events } = rig();
        flags.__winmmTimerCoalesce = true;
        const set = timer("event_set", true, 5), pulse = timer("event_pulse", true, 6);
        for (let i = 0; i < 4; i++) { winmm.onTimerFire(set); winmm.onTimerFire(pulse); }
        expect(events.filter(([k]) => k === "set").length).toBe(8);
        expect(events.filter(([k]) => k === "reset").length).toBe(4);
        expect(winmm.pendingQueueLength()).toBe(0);
    });
});

describe("winmm precise periodic timers", () => {
    test.each([
        [false, true, 1, "function", true, 5],
        [true, false, 1, "function", true, 5],
        [true, true, 1, "function", true, 4],
        [true, true, 4, "function", true, 4],
        [true, true, 5, "function", true, 5],
        [true, true, 1, "function", false, 5],
        [true, true, 1, "event_set", true, 5],
        [true, true, 1, "event_pulse", true, 5],
    ] as const)("precise=%s coalesce=%s resolution=%sms %s periodic=%s → %sms",
        (precise, coalesce, resolution, mode, periodic, expected) => {
            const { winmm, timer, wheel } = rig();
            flags.__winmmPrecisePeriodicTimers = precise;
            flags.__winmmTimerCoalesce = coalesce;
            timeService.setTimerResolutionMs(resolution);

            winmm.armTimerWheel(timer(mode, periodic), 4, periodic, 0);
            expect(wheel.nextFireIn(0)).toBe(expected);
            wheel.bind(TimerKind.WINMM_TIMER, () => {});
            expect(wheel.poll(expected)).toBe(1);
            expect(wheel.nextFireIn(expected)).toBe(periodic ? expected : Infinity);
        });
});
