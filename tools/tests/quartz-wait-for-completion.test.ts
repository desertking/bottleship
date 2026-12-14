// IMediaEvent::WaitForCompletion timeout semantics: 0 polls, null (INFINITE) blocks until
// EC_COMPLETE, a finite timeout reports expiry instead of pretending completion.
import { describe, it, expect } from "bun:test";
import "../../src/worker/core/system";
import { FilterGraphObject } from "../../src/worker/modules/quartz/com-objects";
import { newObjectGraph, restoreObjectGraph } from "../../src/worker/savestate/object-codecs";
import { EC_COMPLETE, FilterState } from "../../src/worker/modules/quartz/constants";

function runningGraph(): FilterGraphObject {
    const fg = new FilterGraphObject(0);
    fg.state = FilterState.RUNNING;
    return fg;
}

describe("FilterGraphObject.waitForCompletion", () => {
    it("timeout 0 polls instead of waiting forever", async () => {
        expect(await runningGraph().waitForCompletion(0)).toBe(false);
    });

    it("a finite timeout expires as not-completed", async () => {
        expect(await runningGraph().waitForCompletion(5)).toBe(false);
    });

    it("an already-completed graph answers at once", async () => {
        const fg = runningGraph();
        fg.markCompleted();
        expect(await fg.waitForCompletion(0)).toBe(true);
    });

    it("an infinite wait resolves on completion", async () => {
        const fg = runningGraph();
        const wait = fg.waitForCompletion(null);
        fg.markCompleted();
        expect(await wait).toBe(true);
    });
});

it("preserves the reference, interface pointers and unread completion event", async () => {
    FilterGraphObject.registerSavestateCodec();
    const graph = new FilterGraphObject(0x1000);
    graph.subObjects.set("media-event", 0x1040);
    graph.markCompleted();
    const capture = newObjectGraph();
    const ref = capture.ref(graph, "quartz");
    const restored = restoreObjectGraph(capture.objects, capture.blobs).object(ref) as FilterGraphObject;
    expect(restored.handle).toBe(graph.handle);
    expect(restored.vtableAddress).toBe(0x1000);
    expect(restored.subObjects.get("media-event")).toBe(0x1040);
    expect(await restored.waitForCompletion(0)).toBe(true);
    expect(restored.dequeueEvent()?.code).toBe(EC_COMPLETE);
    expect(restored.dequeueEvent()).toBeNull();
});

it("saves playing encoded music and resumes it at the saved position", async () => {
    const { System } = await import("../../src/worker/core/system");
    const system = System.getInstance() as any;
    const originalProcess = system.process;
    const originalPost = (globalThis as any).postMessage;
    const posted: any[] = [];
    (globalThis as any).postMessage = (message: any) => posted.push(message);
    system.process = { getModule: () => ({ allocateAudioId: () => 0x51000077 }) };
    try {
        FilterGraphObject.registerSavestateCodec();
        const graph = new FilterGraphObject(0x1000);
        graph.prepareAudio(Uint8Array.from([0xff, 0xfb, 1, 2]), "audio/mpeg", 44100, 21);
        graph.setAudioVolume(-500);
        graph.startPlayback();
        graph.handleAudioStarted(0x51000077);
        graph.handleAudioPosition(0x51000077, 44100 * 7.5);
        const capture = newObjectGraph();
        const ref = capture.ref(graph, "quartz");
        posted.length = 0;
        const restored = restoreObjectGraph(capture.objects, capture.blobs).object(ref) as FilterGraphObject;
        expect(restored.state).toBe(FilterState.RUNNING);
        expect(restored.audioVolume).toBe(-500);
        await restored.resumeAfterRestore();
        expect(posted[0]).toMatchObject({ type: "audio_play_encoded", payload: { id: 0x51000077, mimeType: "audio/mpeg" } });
        expect([...new Uint8Array(posted[0].payload.data)]).toEqual([0xff, 0xfb, 1, 2]);
        restored.handleAudioStarted(0x51000077);
        expect(posted[1]).toMatchObject({ type: "audio_seek", payload: { id: 0x51000077 } });
        expect(posted[1].payload.timeMs).toBeGreaterThanOrEqual(7500);
        expect(posted[1].payload.timeMs).toBeLessThan(8500);
        expect(await restored.waitForCompletion(0)).toBe(false);
    } finally {
        system.process = originalProcess;
        (globalThis as any).postMessage = originalPost;
    }
});

it("still refuses a capture while a completion wait is pending", () => {
    FilterGraphObject.registerSavestateCodec();
    const graph = runningGraph();
    void graph.waitForCompletion(null);
    expect(() => newObjectGraph().ref(graph, "quartz")).toThrow(/completion wait/);
});
