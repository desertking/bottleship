import { afterEach, expect, test } from "bun:test";
import { createOpenGLContext, GLCommandStream, GLDrawCommandType, CMD_I32, CI_MODE, CI_FLAGS, CI_VERT_COUNT, DF_ELEMENTS_INDEXED } from "../../src/worker/modules/opengl32/context";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { GLBufferNamespace } from "../../src/worker/modules/opengl32/buffer-objects";
import { createPersistentVboFrameView, createPersistentVboLayout, createPersistentVboLedger, EVENT_DATA, EVENT_SUBDATA_SNAPSHOT, PersistentVboFrame, type PersistentVboFrameTransfer } from "../../src/worker/modules/opengl32/deferred-vbo-frame";
import { tryEnqueueDeferredVboDraw, takeDeferredVboFrame, getDeferredVboGeometryStats } from "../../src/worker/modules/opengl32/deferred-vbo-geometry";
import { OpenGLRemoteExecutor } from "../../src/worker/modules/opengl32/remote-executor";
import type { OpenGLPacket } from "../../src/worker/modules/opengl32/render-packets";
import { DeferredVboReplaySession } from "../../src/worker/modules/opengl32/deferred-vbo-replay";
import { JOURNAL_MAX_NAMESPACE_BYTES, JOURNAL_ENTRY_BYTES, lookupJournalUnion, recordJournalSubData, reclaimJournal } from "../../src/worker/modules/opengl32/deferred-vbo-journal";

const flags = globalThis as { __openglDeferredVboSubDataJournal?: boolean; __openglDeferredVboSubDataRanges?: boolean };
afterEach(() => {
    flags.__openglDeferredVboSubDataJournal = undefined;
    flags.__openglDeferredVboSubDataRanges = undefined;
});
const indices = new Uint32Array([0, 1, 2]);
function fixture(bytes = 256, arenaBytes = 4096) {
    const memory = new Uint8Array(4096);
    memory.fill(23, 256, 512);
    const ctx = createOpenGLContext({ getCurrentMemory: () => memory, memory: { alloc: () => 2048, free: () => {} } } as never);
    const api = createContextBufferExports(ctx);
    const call = (name: keyof typeof api, ...args: number[]) => api[name](null as never, memory, args);
    call("glBindBuffer", 0x8892, 1);
    call("glBufferData", 0x8892, bytes, 0, 0x88e4);
    const bindings = peekBufferBindings(ctx)!;
    const obj = bindings.arrayBinding!;
    bindings.setAttributeBinding(0, obj);
    Object.assign(ctx.vertexArray, { enabled: true, size: 3, type: 0x1406, stride: 0, pointer: 0 });
    const frame = () => new PersistentVboFrame(createPersistentVboLayout({
        resourceByteLength: arenaBytes, indexWordLength: 128, maxEvents: 32, maxDraws: 16,
    }));
    const known = new Map<number, number>();
    const ledger = createPersistentVboLedger();
    const draw = (collector: PersistentVboFrame, command: number) => {
        const result = collector.addDrawAtomic(ctx, indices, 3, 0, 2, known, ledger);
        if (result.ok) collector.setDrawCommandIndex(result.index, command);
        return result;
    };
    return { memory, ctx, api, call, bindings, obj, known, ledger, frame, draw };
}
function take(collector: PersistentVboFrame) {
    const result = collector.takeTransfer();
    if (!result.ok) throw new Error(result.reason);
    const t = result.transfer;
    expect(t.resourceBytesUsed).toBe(t.mainDataBytes + t.mainSubDataBytes + t.journalHeaderBytes);
    return t;
}
function commands(count: number) {
    const result = new GLCommandStream();
    for (let i = 0; i < count; i++) {
        const at = result.alloc(GLDrawCommandType.DRAW) * CMD_I32;
        result.i32[at + CI_MODE] = 4;
        result.i32[at + CI_FLAGS] = DF_ELEMENTS_INDEXED;
        result.i32[at + CI_VERT_COUNT] = 3;
    }
    return result;
}
function replay(worker: DeferredVboReplaySession, t: PersistentVboFrameTransfer, count: number) {
    return worker.materializeFrame(commands(count), t, new Float32Array(0), undefined, undefined, undefined);
}
function words(a: Float32Array) { return Array.from(new Uint32Array(a.buffer, a.byteOffset, a.length)); }

test("nested overlap and unchanged gaps form one final atomic dirty union with native-identical bits and applied-byte receipts", () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const f = fixture();
    const sparse = f.frame(), full = f.frame();
    const fullKnown = new Map<number, number>(), fullLedger = createPersistentVboLedger();
    expect(f.draw(sparse, 0).ok).toBe(true);
    expect(full.addDrawAtomic(f.ctx, indices, 3, 0, 2, fullKnown, fullLedger).ok).toBe(true);
    full.setDrawCommandIndex(0, 0);
    for (const [offset, length] of [[4, 20], [8, 4], [2, 6], [60, 4], [16, 16]]) {
        f.call("glBufferSubData", 0x8892, offset, length, 256);
    }
    expect(f.draw(sparse, 1).ok).toBe(true);
    flags.__openglDeferredVboSubDataJournal = false;
    expect(full.addDrawAtomic(f.ctx, indices, 3, 0, 2, fullKnown, fullLedger).ok).toBe(true);
    full.setDrawCommandIndex(1, 1);
    const a = take(sparse), b = take(full);
    const view = createPersistentVboFrameView(a);
    expect(view.eventI32[8]).toBe(EVENT_SUBDATA_SNAPSHOT);
    expect(view.eventI32[10]).toBe(62); // [2,64), including unchanged gap [32,60).
    expect(view.eventI32[11]).toBe(2);
    expect(a.journalSnapshots).toBe(1);
    expect(a.journalRevisions).toBe(5);
    expect(a.mainSubDataBytes).toBe(62);
    expect(a.journalHeaderBytes).toBe(12);
    const left = replay(new DeferredVboReplaySession(), a, 2);
    const right = replay(new DeferredVboReplaySession(), b, 2);
    expect(left.errors).toBe(0);
    expect(right.errors).toBe(0);
    expect(left.workerDataBytes).toBe(a.mainDataBytes);
    expect(left.workerSubDataBytes).toBe(a.mainSubDataBytes);
    expect(words(left.vertArena)).toEqual(words(right.vertArena));
});

test("missing history, whole-store unions, BufferData/Map/reset and ring overflow fall back fully and can recover", () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const f = fixture();
    let collector = f.frame();
    expect(f.draw(collector, 0).ok).toBe(true);
    for (let i = 0; i < 129; i++) f.call("glBufferSubData", 0x8892, 0, 4, 256);
    expect(f.draw(collector, 1).ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 128, 256);
    f.call("glBufferSubData", 0x8892, 128, 128, 256);
    expect(f.draw(collector, 2).ok).toBe(true); // Union is not cheaper than full.
    f.call("glBufferData", 0x8892, 256, 0, 0x88e4);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    expect(f.draw(collector, 3).ok).toBe(true);
    f.call("glMapBuffer", 0x8892, 0x88ba);
    f.call("glUnmapBuffer", 0x8892);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    expect(f.draw(collector, 4).ok).toBe(true);
    const t = take(collector);
    expect(t.journalSnapshots).toBe(0);
    expect(t.mainDataBytes).toBe(5 * 256);
    expect(collector.acknowledgeReturned(t.buffer, t.frameId).ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 8, 4, 256);
    expect(f.draw(collector, 0).ok).toBe(true);
    expect(f.draw(collector, 1).ok).toBe(true); // Same epoch: no repeated snapshot.
    const recovered = take(collector);
    expect(recovered.journalSnapshots).toBe(1);
    expect(recovered.journalPayloadBytes).toBe(12);
    expect(recovered.mainDataBytes).toBe(0);
    expect(collector.acknowledgeReturned(recovered.buffer, recovered.frameId).ok).toBe(true);
    f.known.clear(); f.ledger.sizesBySerial.clear(); f.ledger.totalBytes = 0;
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    expect(f.draw(collector, 0).ok).toBe(true);
    expect(take(collector).mainDataBytes).toBe(256);
});

test("fault/zero updates, rebinding, aliased attributes and failed payload pressure preserve history and atomic preflight", () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const f = fixture(256, 280);
    f.bindings.setAttributeBinding(1, f.obj);
    Object.assign(f.ctx.colorArray, { enabled: true, size: 4, type: 0x1406, stride: 0, pointer: 0 });
    const collector = f.frame();
    expect(f.draw(collector, 0).ok).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 16, 4, 256);
    f.call("glBufferSubData", 0x8892, 0, 0, 4095);
    expect(() => f.call("glBufferSubData", 0x8892, 0, 4, 4095)).toThrow();
    f.call("glBindBuffer", 0x8892, 2);
    f.call("glBufferData", 0x8892, 64, 0, 0x88e4);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    const before = f.known.get(f.obj.serial);
    expect(f.draw(collector, 1).ok).toBe(false); // 256 + 12 header +20 union >280.
    expect(f.known.get(f.obj.serial)).toBe(before);
    const initial = take(collector);
    expect(initial.journalSnapshots).toBe(0);
    expect(collector.acknowledgeReturned(initial.buffer, initial.frameId).ok).toBe(true);
    expect(f.draw(collector, 0).ok).toBe(true); // Position/color still refer to object1.
    const next = take(collector);
    expect(next.journalSnapshots).toBe(1);
    expect(next.journalPayloadBytes).toBe(20);
    expect(next.journalRevisions).toBe(2);
});

test("receiver rejects bad predecessor/size/epoch/range without changing a byte, then accepts the validated snapshot", () => {
    for (const corrupt of ["predecessor", "size", "target", "oversizedJump", "range", "source"] as const) {
        flags.__openglDeferredVboSubDataJournal = true;
        const f = fixture(), collector = f.frame(), worker = new DeferredVboReplaySession();
        expect(f.draw(collector, 0).ok).toBe(true);
        const seed = take(collector);
        expect(replay(worker, seed, 1).errors).toBe(0);
        expect(collector.acknowledgeReturned(seed.buffer, seed.frameId).ok).toBe(true);
        const entry = worker.bindings.getAttributeBinding(0)!;
        const beforeBytes = entry.data.slice(), beforeEpoch = entry.contentEpoch;
        f.call("glBufferSubData", 0x8892, 0, 4, 256);
        f.call("glBufferSubData", 0x8892, 8, 4, 256);
        expect(f.draw(collector, 0).ok).toBe(true);
        const valid = take(collector);
        const bad = structuredClone(valid);
        const view = createPersistentVboFrameView(bad);
        const dv = new DataView(view.resourceU8.buffer, view.resourceU8.byteOffset, view.resourceBytesUsed);
        if (corrupt === "predecessor") dv.setFloat64(0, beforeEpoch + 1, true);
        if (corrupt === "size") dv.setUint32(8, 255, true);
        if (corrupt === "target") view.eventF64[1] = NaN;
        if (corrupt === "oversizedJump") view.eventF64[1] = beforeEpoch + 129;
        if (corrupt === "range") view.eventI32[3] = 255;
        if (corrupt === "source") view.eventI32[1] = view.resourceBytesUsed;
        expect(replay(worker, bad, 1).errors).toBeGreaterThan(0);
        expect(entry.contentEpoch).toBe(beforeEpoch);
        expect(entry.data).toEqual(beforeBytes);
        const applied = replay(worker, valid, 1);
        expect(applied.errors).toBe(0);
        expect(applied.workerSubDataBytes).toBe(valid.mainSubDataBytes);
        expect(entry.contentEpoch).toBe(f.obj.contentEpoch);
        expect(entry.data).toEqual(f.obj.data);
    }
});

test("journal budget is bounded, namespace-owned, reclaimed with objects and does not retain sparse payloads", () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const ns = new GLBufferNamespace(), other = new GLBufferNamespace();
    const count = JOURNAL_MAX_NAMESPACE_BYTES / JOURNAL_ENTRY_BYTES;
    const objects = [];
    const out = new Uint32Array(2);
    for (let i = 0; i <= count; i++) {
        const obj = ns.getOrCreateOnBind(i + 1);
        ns.checkAndApplyData(obj, 64, 0x88e4, new Uint8Array(64));
        obj.contentEpoch++;
        recordJournalSubData(ns, obj, 1, 2, 0, 4);
        objects.push(obj);
    }
    expect(lookupJournalUnion(objects[0], 1, out)).toBe(1);
    expect(lookupJournalUnion(objects[count], 1, out)).toBe(0);
    reclaimJournal(other, objects[0]); // Wrong namespace cannot release ownership.
    expect(lookupJournalUnion(objects[0], 1, out)).toBe(1);
    ns.deleteName(1);
    const last = objects[count];
    last.contentEpoch++;
    recordJournalSubData(ns, last, 2, 3, 8, 4);
    expect(lookupJournalUnion(last, 2, out)).toBe(1);
    expect(Array.from(out)).toEqual([8, 12]);
});

test("27 revisions in a 2MiB store stage only the bounded current union, preserving Float64 epochs", () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const f = fixture(2 * 1024 * 1024, 4 * 1024 * 1024), collector = f.frame();
    f.obj.contentEpoch = 2 ** 40;
    expect(f.draw(collector, 0).ok).toBe(true);
    for (let i = 0; i < 27; i++) f.call("glBufferSubData", 0x8892, i * 4, 4, 256);
    expect(f.draw(collector, 1).ok).toBe(true);
    const t = take(collector);
    expect(t.journalPayloadBytes).toBe(108);
    expect(t.journalHeaderBytes).toBe(12);
    expect(t.journalRevisions).toBe(27);
    const worker = new DeferredVboReplaySession();
    const result = replay(worker, t, 2);
    expect(result.errors).toBe(0);
    expect(result.workerSubDataBytes).toBe(108);
    expect(worker.bindings.getAttributeBinding(0)!.contentEpoch).toBe(2 ** 40 + 27);
});

test("journal payload and actual Worker ACK bytes survive FIFO transfer and owner return", async () => {
    flags.__openglDeferredVboSubDataJournal = true;
    const f = fixture();
    f.ctx.executor = { supportsDeferredVboGeometry: true } as never;
    expect(tryEnqueueDeferredVboDraw(f.ctx, 4, indices, 3, 0, 2)).toBe(true);
    f.call("glBufferSubData", 0x8892, 0, 4, 256);
    f.call("glBufferSubData", 0x8892, 8, 4, 256);
    expect(tryEnqueueDeferredVboDraw(f.ctx, 4, indices, 3, 0, 2)).toBe(true);
    const worker = new DeferredVboReplaySession();
    const client = { async packet(_kind: string, _slot: number, packet: OpenGLPacket, transfers: Transferable[]) {
        if (packet.type !== "frame") throw new Error("unexpected packet");
        const wire = structuredClone(packet, { transfer: transfers });
        const stream = new GLCommandStream();
        stream.restore(wire.count, wire.i32, wire.f32);
        const output = worker.materializeFrame(stream, wire.deferredGeometry ?? null, wire.vertices,
            wire.cubeDirections, wire.indices, wire.indexRanges, wire.cubeQ);
        expect(output.errors).toBe(0);
        expect(worker.bindings.getAttributeBinding(0)!.data).toEqual(f.obj.data);
        const receipt = { submitted: true, bitmap: null,
            deferredReply: { buffer: wire.deferredGeometry!.buffer, frameId: wire.deferredGeometry!.frameId,
                completedDraws: output.completedDraws, errors: output.errors,
                workerDataBytes: output.workerDataBytes, workerSubDataBytes: output.workerSubDataBytes },
            space: { guestW: 1920, guestH: 1200, renderW: 1920, renderH: 1200, scale: 1 }, rect: null };
        return structuredClone(receipt, { transfer: [receipt.deferredReply.buffer] });
    }};
    const executor = new OpenGLRemoteExecutor({ getCanvasSize: () => ({ width: 1920, height: 1200 }) } as never,
        Promise.resolve(client as never), () => true);
    const transfer = takeDeferredVboFrame(f.ctx)!;
    await executor.executeFrame({ commands: f.ctx.commands, vertArena: f.ctx.vertArena.data,
        usedVertices: f.ctx.vertArena.used, textures: f.ctx.textures,
        deferredGeometry: transfer, deferredContext: f.ctx }, undefined, false);
    expect(transfer.buffer.byteLength).toBe(0);
    expect(getDeferredVboGeometryStats(f.ctx)).toMatchObject({
        acceptedDraws: 2, completedDraws: 2, completedFrames: 1, errors: 0,
        mainDataBytes: 256, workerDataBytes: 256, mainSubDataBytes: 12, workerSubDataBytes: 12,
        journalSnapshots: 1, journalRevisions: 2, journalHeaderBytes: 12, journalPayloadBytes: 12,
        resourceBytes: 280,
    });
});
