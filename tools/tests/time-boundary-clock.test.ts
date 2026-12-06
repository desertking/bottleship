import { describe, expect, test } from "bun:test";
import { TimeService } from "../../src/worker/runtime/time";

const spin = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) continue; };

describe("TimeService boundary clock", () => {
    test("one wall reading serves a whole thunk boundary", () => {
        const ts = new (TimeService as unknown as { new(): TimeService })();
        ts.openBoundaryClock();
        const first = ts.nowMs();
        spin(2);
        expect(ts.nowMs()).toBe(first);
        ts.openBoundaryClock();
        expect(ts.nowMs()).toBe(first);
        ts.closeBoundaryClock();
        expect(ts.nowMs()).toBe(first);
        ts.closeBoundaryClock();
        expect(ts.nowMs()).toBeGreaterThan(first);
    });

    test("a fresh boundary reads the clock again", () => {
        const ts = new (TimeService as unknown as { new(): TimeService })();
        ts.openBoundaryClock();
        const first = ts.nowMs();
        ts.closeBoundaryClock();
        spin(2);
        ts.openBoundaryClock();
        expect(ts.nowMs()).toBeGreaterThan(first);
        ts.closeBoundaryClock();
    });

    test("virtual and manual time are never held", () => {
        const ts = new (TimeService as unknown as { new(): TimeService })();
        ts.setManualTime(1000);
        ts.openBoundaryClock();
        expect(ts.nowMs()).toBe(1000);
        ts.advanceByMs(5);
        expect(ts.nowMs()).toBe(1005);
        ts.closeBoundaryClock();
        ts.setMode("realtime");
        ts.enableVirtualTime();
        ts.openBoundaryClock();
        const before = ts.nowMs();
        ts.advanceVirtualTime(3);
        expect(ts.nowMs()).toBeGreaterThanOrEqual(before + 3);
        ts.closeBoundaryClock();
    });

    test("a changed wall offset is read fresh", () => {
        const ts = new (TimeService as unknown as { new(): TimeService })();
        ts.openBoundaryClock();
        const first = ts.nowMs();
        ts.restoreClock({ nowMs: first + 500 });
        expect(ts.nowMs()).toBeGreaterThanOrEqual(first + 500);
        ts.closeBoundaryClock();
    });
});
