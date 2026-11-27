import { describe, expect, test } from "bun:test";
import { TimeService } from "../../src/worker/runtime/time";

describe("restored guest clock", () => {
    test("the guest clock continues from the saved time when the guest resumes, not when the state was read", async () => {
        const t = TimeService.getInstance();
        t.resetForGameSwitch();
        const saved = t.captureClock();
        t.restoreClock({ nowMs: saved.nowMs + 1000 });
        await new Promise(r => setTimeout(r, 120));
        expect(t.resumeRestoredClock()).toBe(true);
        const first = t.nowMs();
        expect(first).toBeGreaterThanOrEqual(saved.nowMs + 1000);
        expect(first - (saved.nowMs + 1000)).toBeLessThan(60);
        expect(t.resumeRestoredClock()).toBe(false);
        t.resetForGameSwitch();
    });

    test("without a pending restore, resuming leaves the clock alone", () => {
        const t = TimeService.getInstance();
        t.resetForGameSwitch();
        const a = t.nowMs();
        expect(t.resumeRestoredClock()).toBe(false);
        expect(t.nowMs()).toBeGreaterThanOrEqual(a);
    });
});
