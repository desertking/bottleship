import { afterEach, describe, expect, test } from "bun:test";
import { createPlayerMouseCapture } from "../../src/app/player-mouse-capture";

const g = globalThis as { document?: unknown };
const saved = g.document;
afterEach(() => { g.document = saved; });

function rig(mode: string | undefined, playing = true, held = false) {
    const doc = { documentElement: { dataset: { bsPointerLock: mode } }, pointerLockElement: null as unknown };
    g.document = doc;
    let requests = 0;
    const canvas = {
        focus: () => {},
        requestPointerLock: () => { requests++; doc.pointerLockElement = canvas; return Promise.resolve(); },
    } as unknown as HTMLCanvasElement;
    const capture = createPlayerMouseCapture({ isPlaying: () => playing, isHostHeld: () => held });
    const click = (over: Partial<PointerEvent> = {}) =>
        capture.request(canvas, { isTrusted: true, pointerType: "mouse", button: 0, ...over } as PointerEvent);
    return { doc, canvas, capture, click, requests: () => requests };
}

describe("click pointer-lock mode", () => {
    test("a trusted left click locks the canvas and the capture owns the lock", () => {
        const r = rig("click");
        r.click();
        expect(r.requests()).toBe(1);
        expect(r.capture.owns(r.canvas)).toBe(true);
    });
    test("without the page opt-in nothing is requested", () => {
        const r = rig(undefined);
        r.click();
        expect(r.requests()).toBe(0);
    });
    test("touch, right button, untrusted, not playing and a host hold never lock", () => {
        for (const [ev, playing, held] of [
            [{ pointerType: "touch" }, true, false], [{ button: 2 }, true, false], [{ isTrusted: false }, true, false],
            [{}, false, false], [{}, true, true],
        ] as const) {
            const r = rig("click", playing, held);
            r.click(ev as Partial<PointerEvent>);
            expect(r.requests()).toBe(0);
        }
    });
    test("the guest taking over drops the capture's ownership", () => {
        const r = rig("click");
        r.click();
        r.capture.update(r.canvas, true);
        expect(r.capture.owns(r.canvas)).toBe(false);
    });
});
