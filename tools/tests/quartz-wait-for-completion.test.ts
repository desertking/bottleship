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
