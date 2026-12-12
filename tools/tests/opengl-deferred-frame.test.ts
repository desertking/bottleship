import { expect, test } from "bun:test";
import { createOpenGLContext, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { createPersistentVboFrameView, createPersistentVboLayout, PersistentVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-frame";

function fixture() {
    const memory = new Uint8Array(4096);
    const process = { getCurrentMemory: () => memory } as unknown as OpenGLContext["process"];
    const ctx = createOpenGLContext(process);
    const api = createContextBufferExports(ctx);
    api.glBindBuffer(null as never, memory, [0x8892, 1]);
    const bindings = peekBufferBindings(ctx)!;
    const object = bindings.arrayBinding!;
    const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
    bindings.namespace.checkAndApplyData(object, vertices.byteLength, 0x88e4, new Uint8Array(vertices.buffer));
    bindings.setAttributeBinding(0, object);
    Object.assign(ctx.vertexArray, { enabled: true, size: 3, type: 0x1406, stride: 0, pointer: 0 });
    return { ctx, object, bindings };
}

const indices = new Uint32Array([0, 1, 2, 2, 1, 3]);

function frame(resourceByteLength = 256, indexWordLength = 32) {
    return new PersistentVboFrame(createPersistentVboLayout({ resourceByteLength, indexWordLength,
        maxEvents: 16, maxDraws: 4 }));
}

test("deferred capture owns call-time VBO generations and reuses an unchanged epoch", () => {
    const { ctx, object } = fixture();
    const collector = frame();
    const epochs = new Map<number, number>();
    expect(collector.addDrawAtomic(ctx, indices, 6, 0, 3, epochs).ok).toBe(true);
    expect(collector.addDrawAtomic(ctx, indices, 6, 0, 3, epochs).ok).toBe(true);
    new Float32Array(object.data.buffer, object.data.byteOffset, 12)[0] = 9;
    object.contentEpoch++;
    expect(collector.addDrawAtomic(ctx, indices, 6, 0, 3, epochs).ok).toBe(true);
    const taken = collector.takeTransfer();
    expect(taken.ok).toBe(true);
    if (!taken.ok) return;
    const view = createPersistentVboFrameView(taken.transfer);
    expect(view.drawCount).toBe(3);
    expect(view.resourceBytesUsed).toBe(96);
    const copied = new DataView(view.resourceU8.buffer, view.resourceU8.byteOffset, view.resourceBytesUsed);
    expect(copied.getFloat32(0, true)).toBe(0);
    expect(copied.getFloat32(48, true)).toBe(9);
    const moved = structuredClone(taken.transfer.buffer, { transfer: [taken.transfer.buffer] });
    expect(collector.addDrawAtomic(ctx, indices, 6, 0, 3, epochs).ok).toBe(false);
    expect(collector.acknowledgeReturned(moved, taken.transfer.frameId).ok).toBe(true);
    expect(collector.hasPendingDraws()).toBe(false);
});

test("failed index/resource admission commits neither epochs nor frame events", () => {
    const { ctx } = fixture();
    for (const collector of [frame(32), frame(256, 4)]) {
        const epochs = new Map<number, number>();
        expect(collector.addDrawAtomic(ctx, indices, 6, 0, 3, epochs).ok).toBe(false);
        expect(epochs.size).toBe(0);
        expect(collector.hasPendingDraws()).toBe(false);
        const taken = collector.takeTransfer();
        expect(taken.ok).toBe(true);
        if (!taken.ok) continue;
        expect(taken.transfer.eventCount).toBe(0);
        expect(taken.transfer.resourceBytesUsed).toBe(0);
        expect(taken.transfer.indexWordsUsed).toBe(0);
    }
});
