import { describe, expect, it } from "bun:test";
import { createOpenGLContext, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { GL_FLOAT, GL_RENDER, GL_TRIANGLES } from "../../src/worker/modules/opengl32/constants";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import {
    createPersistentVboLayout,
    createPersistentVboLedger,
    PersistentVboFrame,
} from "../../src/worker/modules/opengl32/deferred-vbo-frame";
import {
    acknowledgeDeferredVboFrame,
    getDeferredVboGeometryStats,
    onDeferredVboTransportError,
    resetDeferredVboGeometry,
    takeDeferredVboFrame,
    tryEnqueueDeferredVboDraw,
} from "../../src/worker/modules/opengl32/deferred-vbo-geometry";

function setupContextWithVbo(byteLength: number, serial = 1, bindColorToo = false): { ctx: OpenGLContext; updateSize: (n: number, epoch: number) => void } {
    const ctx = createOpenGLContext({ getCurrentMemory: () => new Uint8Array(0) } as never);
    ctx.renderMode = GL_RENDER;
    ctx.executor = { supportsDeferredVboGeometry: true } as never;
    const exports = createContextBufferExports(ctx);
    const dummy = new Uint8Array(8);
    exports.glBindBuffer(ctx as never, dummy, [0x8892, 1] as never);
    exports.glBindBuffer(ctx as never, dummy, [0x8892, 0] as never);
    const bindings = peekBufferBindings(ctx)!;
    const obj = bindings.namespace.getOrCreateOnBind(serial);
    bindings.namespace.checkAndApplyData(obj, byteLength, 0x88e4, new Uint8Array(byteLength));
    obj.contentEpoch = 1;
    bindings.setAttributeBinding(0, obj);
    ctx.vertexArray = { enabled: true, size: 3, type: GL_FLOAT, stride: 12, pointer: 0 };
    if (bindColorToo) {
        bindings.setAttributeBinding(1, obj);
        ctx.colorArray = { enabled: true, size: 4, type: GL_FLOAT, stride: 16, pointer: 0 };
    }
    return {
        ctx,
        updateSize(nextLen: number, epoch: number) {
            bindings.namespace.checkAndApplyData(obj, nextLen, 0x88e4, new Uint8Array(nextLen));
            obj.contentEpoch = epoch;
        },
    };
}

describe("PersistentVboFrame ledger & deferred error latch", () => {
    const smallLayout = createPersistentVboLayout({ resourceByteLength: 4096, indexWordLength: 256, maxEvents: 64, maxDraws: 16 });
    const idx = new Uint32Array([0, 1, 2]);

    it("rejects persistent cap failure atomically with zero committed bytes, events, or epochs", () => {
        const { ctx } = setupContextWithVbo(128, 10);
        const frame = new PersistentVboFrame(smallLayout);
        const known = new Map<number, number>();
        const ledger = createPersistentVboLedger(64, 16);

        const res = frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger);
        expect(res.ok).toBe(false);
        expect(frame.hasPendingDraws()).toBe(false);
        expect(known.size).toBe(0);
        expect(ledger.totalBytes).toBe(0);
        expect(ledger.sizesBySerial.size).toBe(0);
        const t = frame.takeTransfer();
        expect(t.ok).toBe(true);
        if (t.ok) {
            expect(t.transfer.eventCount).toBe(0);
            expect(t.transfer.resourceBytesUsed).toBe(0);
        }
    });

    it("reuses same generation and does not double-count shared buffer across attributes", () => {
        const { ctx } = setupContextWithVbo(128, 20, true);
        const frame = new PersistentVboFrame(smallLayout);
        const known = new Map<number, number>();
        const ledger = createPersistentVboLedger(128, 1);

        expect(frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger).ok).toBe(true);
        expect(ledger.totalBytes).toBe(128);
        expect(ledger.sizesBySerial.size).toBe(1);
        expect(frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger).ok).toBe(true);
        const t = frame.takeTransfer();
        expect(t.ok).toBe(true);
        if (t.ok) {
            expect(t.transfer.resourceBytesUsed).toBe(128);
            expect(t.transfer.drawCount).toBe(2);
        }
    });

    it("rejects indices beyond the logical VBO size even when shadow bytes are available", () => {
        const { ctx } = setupContextWithVbo(64);
        const object = peekBufferBindings(ctx)!.getAttributeBinding(0)!;
        object.size = 24;
        const frame = new PersistentVboFrame(smallLayout);
        const known = new Map<number, number>();
        const ledger = createPersistentVboLedger(128, 1);

        expect(frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger).ok).toBe(false);
        expect(frame.hasPendingDraws()).toBe(false);
        expect(known.size).toBe(0);
        expect(ledger.totalBytes).toBe(0);
    });

    it("tracks changed-size delta and rejects when updated size exceeds persistent budget", () => {
        const { ctx, updateSize } = setupContextWithVbo(64, 30);
        const frame = new PersistentVboFrame(smallLayout);
        const known = new Map<number, number>();
        const ledger = createPersistentVboLedger(100, 16);

        expect(frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger).ok).toBe(true);
        expect(ledger.totalBytes).toBe(64);
        updateSize(112, 2);
        expect(frame.addDrawAtomic(ctx, idx, 3, 0, 2, known, ledger).ok).toBe(false);
        expect(ledger.totalBytes).toBe(64);
        expect([...known.values()]).toEqual([1]);
    });

    it("latches disabled on worker/foreign/transport error until explicit reset", () => {
        const { ctx } = setupContextWithVbo(64, 40);
        expect(tryEnqueueDeferredVboDraw(ctx, GL_TRIANGLES, idx, 3, 0, 2)).toBe(true);
        const t1 = takeDeferredVboFrame(ctx)!;
        expect(t1).not.toBeNull();

        acknowledgeDeferredVboFrame(ctx, new ArrayBuffer(8), t1.frameId + 99, 1, 0);
        expect(getDeferredVboGeometryStats(ctx).completedFrames).toBe(0);
        expect(getDeferredVboGeometryStats(ctx).errors).toBe(1);
        expect(tryEnqueueDeferredVboDraw(ctx, GL_TRIANGLES, idx, 3, 0, 2)).toBe(false);

        acknowledgeDeferredVboFrame(ctx, t1.buffer, t1.frameId, 1, 1);
        expect(getDeferredVboGeometryStats(ctx).completedFrames).toBe(1);
        expect(getDeferredVboGeometryStats(ctx).errors).toBe(2);
        expect(tryEnqueueDeferredVboDraw(ctx, GL_TRIANGLES, idx, 3, 0, 2)).toBe(false);

        onDeferredVboTransportError(ctx);
        expect(getDeferredVboGeometryStats(ctx).errors).toBe(3);

        resetDeferredVboGeometry(ctx);
        expect(tryEnqueueDeferredVboDraw(ctx, GL_TRIANGLES, idx, 3, 0, 2)).toBe(true);
        resetDeferredVboGeometry(ctx);
    });
});
