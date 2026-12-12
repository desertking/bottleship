import { afterEach, expect, test } from "bun:test";
import { createOpenGLContext, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { createPersistentVboLayout, createPersistentVboLedger, PersistentVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-frame";
import { tryEnqueueDeferredVboDraw, takeDeferredVboFrame, getDeferredVboGeometryStats,
    acknowledgeDeferredVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-geometry";
import { SNAPSHOT_REASON_NAMES } from "../../src/worker/modules/opengl32/buffer-snapshot-census";

const flags = globalThis as {
    __openglDeferredVboFullSnapshotCensus?: boolean;
    __openglDeferredVboSubDataRanges?: boolean;
};
afterEach(() => {
    flags.__openglDeferredVboFullSnapshotCensus = undefined;
    flags.__openglDeferredVboSubDataRanges = undefined;
});

function setup() {
    const memory = new Uint8Array(4096);
    memory.fill(123, 256, 320);
    const ctx = createOpenGLContext({ getCurrentMemory: () => memory,
        memory: { alloc: () => 2048, free: () => {} } } as never);
    const api = createContextBufferExports(ctx);
    const call = (name: keyof typeof api, ...args: number[]) => api[name](null as never, memory, args);
    call("glBindBuffer", 0x8892, 1);
    call("glBufferData", 0x8892, 64, 256, 0x88e4);
    const bindings = peekBufferBindings(ctx)!;
    const obj = bindings.arrayBinding!;
    bindings.setAttributeBinding(0, obj);
    bindings.setAttributeBinding(1, obj);
    Object.assign(ctx.vertexArray, { enabled: true, size: 3, type: 0x1406, stride: 0, pointer: 0 });
    Object.assign(ctx.colorArray, { enabled: true, size: 4, type: 0x1406, stride: 0, pointer: 0 });
    const collector = new PersistentVboFrame(createPersistentVboLayout({
        resourceByteLength: 2048, indexWordLength: 64, maxEvents: 32, maxDraws: 16,
    }));
    const known = new Map<number, number>();
    const ledger = createPersistentVboLedger(4096, 16);
    const idx = new Uint32Array([0, 1, 2]);
    const draw = () => collector.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger);
    return { memory, ctx, obj, api, call, collector, known, ledger, idx, draw };
}

function totals(collector: PersistentVboFrame) {
    const taken = collector.takeTransfer();
    if (!taken.ok) throw new Error(taken.reason);
    const flat = taken.transfer.fullSnapshotCensus!;
    const rows = SNAPSHOT_REASON_NAMES.map((reason, i) => ({
        reason, events: flat[i * 3], bytes: flat[i * 3 + 1], revisions: flat[i * 3 + 2],
    }));
    expect(rows.reduce((n, row) => n + row.bytes, 0)).toBe(taken.transfer.mainDataBytes);
    expect(rows.reduce((n, row) => n + row.events, 0)).toBe(taken.transfer.subDataFallbacks);
    return { taken: taken.transfer, rows, row: (reason: string) => rows.find(row => row.reason === reason)! };
}

test("metadata census separates initial, source/null BufferData, pure SubData gaps and intervening store replacement", () => {
    flags.__openglDeferredVboFullSnapshotCensus = true;
    const f = setup();
    expect(f.draw().ok).toBe(true); // Initial, duplicate position/color binding counts once.
    expect(f.draw().ok).toBe(true); // Identical epoch: no resource event.
    f.call("glBufferData", 0x8892, 64, 256, 0x88e4);
    expect(f.draw().ok).toBe(true);
    f.call("glBufferData", 0x8892, 64, 0, 0x88e4);
    expect(f.draw().ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 4, 4, 256);
    expect(f.draw().ok).toBe(true); // Pure gap of two SubData revisions.
    f.call("glBufferData", 0x8892, 64, 0, 0x88e4);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 4, 4, 256);
    expect(f.draw().ok).toBe(true); // Last is SubData, but a full replacement intervened.
    f.call("glBufferSubData", 0x8892, 8, 4, 256);
    expect(f.draw().ok).toBe(true); // Range off: one otherwise eligible revision.
    const t = totals(f.collector);
    for (const reason of ["noKnownEpoch", "lastBufferDataSource", "lastBufferDataNull", "subDataEpochGap", "subDataAcrossBarrier", "subDataSingleRevision"]) {
        expect(t.row(reason).events).toBe(1);
        expect(t.row(reason).bytes).toBe(64);
    }
    expect(t.row("subDataEpochGap").revisions).toBe(2);
    expect(t.row("subDataAcrossBarrier").revisions).toBe(3);
    expect(t.row("unknown").events).toBe(0);
    expect(t.taken.mainDataBytes).toBe(384);
});

test("zero/fault calls do not change provenance; Map/Unmap, missed observation, and ledger mismatch remain conservative", () => {
    flags.__openglDeferredVboFullSnapshotCensus = true;
    const f = setup();
    expect(f.draw().ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 0, 0, 256);
    f.call("glBufferSubData", 0x8892, 63, 4, 256); // Invalid range.
    expect(() => f.call("glBufferSubData", 0x8892, 0, 4, 4095)).toThrow();
    expect(f.draw().ok).toBe(true);
    f.call("glMapBuffer", 0x8892, 0x88ba);
    expect(f.draw().ok).toBe(false); // Admission failure: not staged or counted.
    f.call("glUnmapBuffer", 0x8892);
    expect(f.draw().ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.ledger.sizesBySerial.set(f.obj.serial, 63);
    expect(f.draw().ok).toBe(true);
    flags.__openglDeferredVboFullSnapshotCensus = false;
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    flags.__openglDeferredVboFullSnapshotCensus = true;
    expect(f.draw().ok).toBe(true); // Unobserved successful epoch is unknown.
    const t = totals(f.collector);
    expect(t.row("subDataSingleRevision").events).toBe(1);
    expect(t.row("mapOrUnmap").events).toBe(1);
    expect(t.row("subDataInvariant").events).toBe(1);
    expect(t.row("unknown").events).toBe(1);
});

test("successful EVENT_SUBDATA is not a full snapshot; failed preflight and reset preserve census atomicity", () => {
    flags.__openglDeferredVboFullSnapshotCensus = true;
    flags.__openglDeferredVboSubDataRanges = true;
    const f = setup();
    expect(f.draw().ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    expect(f.draw().ok).toBe(true);
    const t = totals(f.collector);
    expect(t.taken.mainSubDataBytes).toBe(4);
    expect(t.row("noKnownEpoch").events).toBe(1);
    expect(t.row("subDataSingleRevision").events).toBe(0);
    expect(f.collector.acknowledgeReturned(t.taken.buffer, t.taken.frameId).ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 4, 4, 256);
    expect(f.collector.addDrawAtomic(f.ctx, f.idx, 3, 0, 100, f.known, f.ledger).ok).toBe(false);
    expect(f.draw().ok).toBe(true);
    const next = totals(f.collector);
    expect(next.row("noKnownEpoch").events).toBe(0);
    expect(next.row("subDataEpochGap").events).toBe(1);
    expect(next.taken.mainDataBytes).toBe(64);
});

test("census OFF does not allocate or expose diagnostic counters", () => {
    const f = setup();
    expect(f.draw().ok).toBe(true);
    const taken = f.collector.takeTransfer();
    if (!taken.ok) throw new Error(taken.reason);
    expect(taken.transfer.fullSnapshotCensus).toBeUndefined();
});

test("public geometry getter aggregates only submitted frames and returns independent reason rows", () => {
    flags.__openglDeferredVboFullSnapshotCensus = true;
    const f = setup();
    f.ctx.executor = { supportsDeferredVboGeometry: true } as never;
    expect(tryEnqueueDeferredVboDraw(f.ctx, 4, f.idx, 3, 0, 2)).toBe(true);
    expect(getDeferredVboGeometryStats(f.ctx).mainDataBytes).toBe(0);
    expect(getDeferredVboGeometryStats(f.ctx).fullSnapshotCensus).toBeUndefined();
    const first = takeDeferredVboFrame(f.ctx)!;
    const a = getDeferredVboGeometryStats(f.ctx);
    expect(a.mainDataBytes).toBe(64);
    expect(a.fullSnapshotCensus!.reduce((n, row) => n + row.bytes, 0)).toBe(64);
    a.fullSnapshotCensus![0].bytes = 9999;
    expect(getDeferredVboGeometryStats(f.ctx).fullSnapshotCensus![0].bytes).toBe(64);
    acknowledgeDeferredVboFrame(f.ctx, first.buffer, first.frameId, 1, 0, first.poolId);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 4, 4, 256);
    expect(tryEnqueueDeferredVboDraw(f.ctx, 4, f.idx, 3, 0, 2)).toBe(true);
    expect(getDeferredVboGeometryStats(f.ctx).mainDataBytes).toBe(64);
    takeDeferredVboFrame(f.ctx);
    const b = getDeferredVboGeometryStats(f.ctx);
    expect(b.mainDataBytes).toBe(128);
    expect(b.fullSnapshotCensus!.reduce((n, row) => n + row.bytes, 0)).toBe(128);
    expect(b.fullSnapshotCensus!.find(row => row.reason === "subDataEpochGap")!.bytes).toBe(64);
});
