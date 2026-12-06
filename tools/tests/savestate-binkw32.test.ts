import { describe, expect, spyOn, test } from "bun:test";
import { VideoEngine } from "../../src/video/video-engine";
import { encodeValue, type SaveValue } from "../../src/worker/savestate/value-codec";
import { BinkW32, BINKW32_FIELDS, type BinkW32State } from "../../src/worker/modules/binkw32";
import { CaptureRefusal } from "../../src/worker/savestate/object-codecs";
import { savestateParticipants } from "../../src/worker/savestate/participant";

const bytes = (v: unknown) => {
    const e = encodeValue(v as SaveValue);
    return JSON.stringify({ json: e.json, blobs: e.blobs.map(b => [...b]) });
};

type Internals = Record<string, unknown>;

function bink(): BinkW32 & Internals {
    const b = new BinkW32() as BinkW32 & Internals;
    b.lastSurfaceBpp = 2;
    b.ddPrimary = 0x5fb00490;
    b.pendingIoSize = 0x20000;
    return b;
}

describe("binkw32 participant", () => {
    test("with no movie open, the surface type, the primary surface and the IO size survive a restore", async () => {
        const first = bink().captureSavestate();
        const fresh = new BinkW32() as BinkW32 & Internals;
        (fresh.sessions as Map<number, unknown>).set(1, {});
        (fresh.apiCallLog as Map<number, number>).set(1, 3);
        await fresh.restoreSavestate(structuredClone(first));
        expect(bytes(fresh.captureSavestate())).toBe(bytes(first));
        expect((fresh.sessions as Map<number, unknown>).size).toBe(0);
        expect((fresh.apiCallLog as Map<number, number>).size).toBe(0);
        expect(fresh.buildResolution).toBeNull();
    });

    test("every instance field has a policy; every saved field reaches the capture and survives a restore", async () => {
        expect(Object.keys(new BinkW32()).sort()).toEqual(Object.keys(BINKW32_FIELDS).sort());
        const base = bink().captureSavestate();
        const values: BinkW32State = { ...base, lastSurfaceBpp: 4, ddPrimary: 0x5fb00500, pendingIoSize: 0x8000 };
        expect(Object.keys(values).sort()).toEqual(Object.keys(base).sort());
        for (const [field, value] of Object.entries(values) as Array<[keyof BinkW32State, BinkW32State[keyof BinkW32State]]>) {
            const fresh = new BinkW32();
            await fresh.restoreSavestate({ ...base, [field]: value });
            expect({ field, value: fresh.captureSavestate()[field] }).toEqual({ field, value });
        }
    });

    test("refuses untracked decoder handles and preserves BinkBuffer guest pointers", async () => {
        const b = bink();
        (b.sessions as Map<number, unknown>).set(0x7000, {}).set(0x7100, {});
        expect(() => b.captureSavestate()).toThrow("2 open Bink file(s)");
        (b.sessions as Map<number, unknown>).clear();
        (b.binkBuffers as Map<number, unknown>).set(0x7200, {
            handle: 0x7200, hwnd: 3, width: 640, height: 480, flags: 0, locked: true,
            lastBlitAtMs: 1200, pixels: 0x9000, pitch: 2560, bytesPerPixel: 4, destX: 1, destY: 2,
        });
        const saved = b.captureSavestate();
        const restored = bink();
        await restored.restoreSavestate(structuredClone(saved));
        expect(restored.captureSavestate()).toEqual(saved);
        expect((restored.binkBuffers as Map<number, unknown>).has(0x7200)).toBe(true);
    });

    test("older Bink sections migrate without inventing open streams or buffers", async () => {
        const b = bink();
        const undo = b.registerSavestate();
        try {
            const v1 = { lastSurfaceBpp: 2, ddPrimary: 3, pendingIoSize: 64 };
            const v2 = { ...v1, finishedSessions: [], layout: null };
            expect(savestateParticipants.canMigrate("binkw32", 1, 3, "c59f0330c1e29a8c")).toBe(true);
            expect(savestateParticipants.canMigrate("binkw32", 2, 3, "093bfee0f4c07044")).toBe(true);
            for (const [version, saved] of [v1, v2].entries()) {
                const state = savestateParticipants.migrate("binkw32", version + 1, saved);
                await b.restoreSavestate(state as unknown as BinkW32State);
                expect(b.captureSavestate()).toEqual({ ...v2, activeSessions: [], buffers: [] });
            }
        } finally {
            undo();
        }
    });

    test("the registered participant covers binkw32, refuses with a CaptureRefusal and has a pinned schema", () => {
        const b = bink();
        const undo = b.registerSavestate();
        try {
            expect(savestateParticipants.coveredModules().has("binkw32")).toBe(true);
            expect(savestateParticipants.schemas().binkw32).toEqual({ version: 3, schemaHash: "468dbc09929ed797" });
            (b.sessions as Map<number, unknown>).set(0x7000, {});
            expect(() => savestateParticipants.all().find(p => p.id === "binkw32")!.capture({} as never)).toThrow(CaptureRefusal);
        } finally {
            undo();
        }
        expect(savestateParticipants.coveredModules().has("binkw32")).toBe(false);
    });
});


test("reopens a WASM decoder at its saved position and leaves unrelated sessions blocked", async () => {
    const wasm = Bun.file(new URL("../../public/video-decoder.wasm", import.meta.url));
    const fixture = Bun.file(new URL("../../fixtures/video/gradient-mjpeg.avi", import.meta.url));
    const clip = new Uint8Array(await fixture.arrayBuffer());
    const fetchWasm = spyOn(globalThis, "fetch").mockImplementation(async () =>
        new Response(wasm, { headers: { "Content-Type": "application/wasm" } }));
    const live = new VideoEngine();
    const restored = new VideoEngine();
    try {
        const handle = await live.open(clip);
        await live.open(clip);
        expect(live.unsavedSessionCount()).toBe(2);
        live.enableBinkSavestate(handle);
        expect(live.unsavedSessionCount()).toBe(1);
        expect(live.doFrame(handle)).toBe(true);
        live.gotoFrame(handle, 0);
        const snapshot = live.captureBink(handle, false)!;
        const frame = live.getFrameBgra(handle)!.slice();
        const restoredHandle = await restored.restoreBink(clip, snapshot);
        expect(restored.unsavedSessionCount()).toBe(0);
        expect(restored.getFrameBgra(restoredHandle)).toEqual(frame);
        expect(restored.getInfo(restoredHandle)?.currentFrame).toBe(live.getInfo(handle)?.currentFrame);
        expect(restored.doFrame(restoredHandle)).toBe(live.doFrame(handle));
        expect(restored.getFrameBgra(restoredHandle)).toEqual(live.getFrameBgra(handle)!);
    } finally {
        live.closeAll();
        restored.closeAll();
        fetchWasm.mockRestore();
    }
});
