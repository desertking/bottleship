import { armGLFrameCapture, cancelGLFrameCapture } from "../../src/worker/modules/opengl32/frame-capture";
import { armGLWorkDigest, offGLWorkDigest } from "../../src/worker/modules/opengl32/work-digest";
import { OpenGLRemoteExecutor } from "../../src/worker/modules/opengl32/remote-executor";
import type { OpenGLPacket } from "../../src/worker/modules/opengl32/render-packets";
import { expect, test } from "bun:test";
import { createOpenGLContext, GLCommandStream, CMD_I32, CI_VERT_OFFSET, CI_VERT_COUNT, CI_FLAGS, DF_THIRD_TEXTURE, DF_GPU_VBO, DF_VERTEX_REUSED, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createArrayExports } from "../../src/worker/modules/opengl32/arrays";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { acknowledgeDeferredVboFrame, getDeferredVboGeometryStats, takeDeferredVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-geometry";
import { GL_VBO_GPU_DRAW_WORDS, OpenGLVboGpuFrameBuilder } from "../../src/worker/modules/opengl32/deferred-vbo-gpu-frame";
import { DeferredVboReplaySession } from "../../src/worker/modules/opengl32/deferred-vbo-replay";

function render(deferred: boolean, thirdTexture = false, defaultCubeCoordinate = false) {
    const memory = new Uint8Array(16384);
    const process = { getCurrentMemory: () => memory } as unknown as OpenGLContext["process"];
    const ctx = createOpenGLContext(process);
    const buffers = createContextBufferExports(ctx);
    buffers.glBindBuffer(null as never, memory, [0x8892, 1]);
    const binding = peekBufferBindings(ctx)!;
    const vertices = new Float32Array(64 * 3);
    for (let i = 0; i < 64; i++) vertices.set([(i % 8) * 0.1, Math.floor(i / 8) * 0.1, 0], i * 3);
    binding.namespace.checkAndApplyData(binding.arrayBinding!, vertices.byteLength, 0x88e4, new Uint8Array(vertices.buffer));
    binding.setAttributeBinding(0, binding.arrayBinding);
    Object.assign(ctx.vertexArray, { enabled: true, size: 3, type: 0x1406, stride: 0, pointer: 0 });
    ctx.textureUnits[0].enabled2d = true;
    ctx.textureUnits[0].texGenMask = 8;
    ctx.textureUnits[0].texGen[3].mode = 0x2401;
    ctx.textureUnits[0].texGen[3].objectPlane.set([1, 0, 0, 1]);
    ctx.textureUnits[1].enabledCube = true;
    ctx.currentTexCoord[1].set([0, 0, defaultCubeCoordinate ? 0 : 1, 1]);
    const index = new Uint16Array(memory.buffer, 4096, 62 * 3);
    for (let i = 0; i < 62; i++) index.set([0, i + 1, i + 2], i * 3);
    ctx.executor = { supportsDeferredVboGeometry: true } as unknown as OpenGLContext["executor"];
    const api = createArrayExports(ctx);
    const flags = globalThis as { __openglDeferredVboGeometry?: boolean; __openglVboEnabled?: boolean };
    const old = flags.__openglDeferredVboGeometry, oldVbo = flags.__openglVboEnabled;
    flags.__openglDeferredVboGeometry = deferred;
    flags.__openglVboEnabled = true;
    try {
        api.glDrawElements(null as never, memory, [4, index.length, 0x1403, 4096]);
        if (deferred) expect(ctx.vertArena.used).toBe(0);
        if (thirdTexture) {
            ctx.textureUnits[2].enabled2d = true;
            ctx.textureUnits[2].texGenMask = 9;
            ctx.textureUnits[2].texGen[0].mode = 0x2401;
            ctx.textureUnits[2].texGen[0].objectPlane.set([0, 0.25, 0, 0.5]);
            ctx.textureUnits[2].texGen[3].mode = 0x2401;
            ctx.textureUnits[2].texGen[3].objectPlane.set([0, 0, 0, 2]);
            api.glDrawElements(null as never, memory, [4, index.length, 0x1403, 4096]);
            ctx.textureUnits[2].enabled2d = false;
        } else {
            api.glDrawElements(null as never, memory, [0, index.length, 0x1403, 4096]);
        }
        api.glDrawElements(null as never, memory, [4, index.length, 0x1403, 4096]);
    } finally { flags.__openglDeferredVboGeometry = old; flags.__openglVboEnabled = oldVbo; }
    return ctx;
}

function words(data: Float32Array) {
    return Array.from(new Uint32Array(data.buffer, data.byteOffset, data.length));
}

test("worker materialization preserves a native third-texture draw between two deferred draws", () => {
    const flags = globalThis as { __openglThirdTextureUnit?: boolean };
    const previous = flags.__openglThirdTextureUnit;
    flags.__openglThirdTextureUnit = true;
    try {
        const native = render(false, true), mixed = render(true, true);
        const transfer = takeDeferredVboFrame(mixed)!;
        expect(transfer.drawCount).toBe(2);
        const coords = mixed.vertArena.thirdTexCoords!.subarray(0, mixed.vertArena.thirdTexCoordUsed);
        const nativeCoords = native.vertArena.thirdTexCoords!.subarray(0, native.vertArena.thirdTexCoordUsed);
        expect(words(coords)).toEqual(words(nativeCoords));
        const session = new DeferredVboReplaySession();
        const output = session.materializeFrame(mixed.commands, transfer,
            mixed.vertArena.data.subarray(0, mixed.vertArena.used), mixed.vertArena.cubeDirections ?? undefined,
            mixed.commands.indices, mixed.commands.indexRanges, mixed.vertArena.cubeQ ?? undefined);
        expect(output.errors).toBe(0);
        expect(output.completedDraws).toBe(2);
        expect(words(output.vertArena)).toEqual(words(native.vertArena.data.subarray(0, native.vertArena.used)));
        expect(mixed.commands.i32[CMD_I32 + CI_FLAGS] & DF_THIRD_TEXTURE).toBe(DF_THIRD_TEXTURE);
        expect(mixed.commands.thirdTextures?.get(1)).toMatchObject({ coordOffset: 0 });
        expect(words(coords)).toEqual(words(nativeCoords));
    } finally {
        flags.__openglThirdTextureUnit = previous;
    }
});

test("GPU preparation preserves CPU clip positions and keeps fallback draws in the same frame", () => {
    const native = render(false, false, true), deferred = render(true, false, true);
    const transfer = takeDeferredVboFrame(deferred)!;
    const commands = deferred.commands;
    const inputVertices = deferred.vertArena.data.subarray(0, deferred.vertArena.used);
    const inputDirections = deferred.vertArena.cubeDirections ?? undefined;
    const range = commands.indexRanges.slice(0, commands.count * 2);
    const index = commands.indices.slice(0, commands.indexUsed);
    const output = new DeferredVboReplaySession().materializeFrame(commands, transfer, inputVertices,
        inputDirections, index, range, deferred.vertArena.cubeQ ?? undefined, undefined, true);
    expect(output.errors).toBe(0);
    expect(output.completedDraws).toBe(2);
    expect(commands.i32[CI_FLAGS] & DF_GPU_VBO).toBe(DF_GPU_VBO);
    expect(commands.i32[CMD_I32 + CI_FLAGS] & DF_GPU_VBO).toBe(0);
    expect(commands.i32[2 * CMD_I32 + CI_FLAGS] & DF_GPU_VBO).toBe(DF_GPU_VBO);
    const clip = output.gpuFrame!.clip;
    expect(clip.length).toBe(128 * 4);
    const base = native.commands.i32[CI_VERT_OFFSET];
    for (let vertex = 0; vertex < 64; vertex++) {
        const expectClip = words(native.vertArena.data.subarray(base + vertex * 18, base + vertex * 18 + 4));
        expect(words(clip.subarray(vertex * 4, vertex * 4 + 4))).toEqual(expectClip);
        expect(words(clip.subarray((vertex + 64) * 4, (vertex + 64) * 4 + 4))).toEqual(expectClip);
    }
});

test("resident GPU sources reuse only submitted versions and preserve earlier draws after mutations", () => {
    const ctx = render(false, false, true);
    const bindings = peekBufferBindings(ctx)!;
    const object = bindings.getAttributeBinding(0)!;
    const builder = new OpenGLVboGpuFrameBuilder(true);
    const byteCount = object.data.byteLength;
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const first = builder.frame()!;
    expect(first.sourceWriteOffset).toBe(0);
    expect(first.source.byteLength).toBe(byteCount);

    builder.reset();
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    expect(builder.frame()!.source.byteLength).toBe(byteCount);
    builder.commitSourceWrites();
    builder.reset();

    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    expect(builder.frame()!.source.byteLength).toBe(0);
    const updated = object.data.slice();
    new Float32Array(updated.buffer)[0] = 0.25;
    bindings.namespace.checkAndApplyData(object, byteCount, object.usage, updated);
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const mixed = builder.frame()!;
    expect(mixed.sourceWriteOffset).toBe(byteCount);
    expect(mixed.source.byteLength).toBe(byteCount);
    expect(mixed.draws[0]).toBe(0);
    expect(mixed.draws[GL_VBO_GPU_DRAW_WORDS]).toBe(byteCount / 4);
    expect(mixed.clip[0]).toBe(0);
    expect(mixed.clip[64 * 4]).toBe(0.25);

    builder.commitSourceWrites();
    builder.reset();
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const resident = builder.frame()!;
    expect(resident.source.byteLength).toBe(0);
    expect(resident.draws[0]).toBe(byteCount / 4);
    expect(resident.clip[0]).toBe(0.25);
});

test("GPU clip preparation shares exact source and transform without sharing draw state", () => {
    const ctx = render(false, false, true);
    const bindings = peekBufferBindings(ctx)!;
    const builder = new OpenGLVboGpuFrameBuilder(true, true);
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    ctx.currentColor.set([0, 0, 1, 1]);
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const stride = GL_VBO_GPU_DRAW_WORDS;
    const first = builder.frame()!;
    expect(first.draws[3]).toBe(0);
    expect(first.draws[stride + 3]).toBe(0);
    expect(first.clip.length).toBe(64 * 4);
    expect(first.reusedClipVertices).toBe(64);
    ctx.projectionStack.stack[0][12] = 0.125;
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const changed = builder.frame()!;
    expect(changed.draws[2 * stride + 3]).toBe(64);
    expect(changed.clip.length).toBe(128 * 4);
    expect(changed.clip[0]).toBe(0);
    expect(changed.clip[64 * 4]).toBe(0.125);
    const object = bindings.getAttributeBinding(0)!;
    const updated = object.data.slice();
    new Float32Array(updated.buffer)[0] = 0.25;
    bindings.namespace.checkAndApplyData(object, updated.byteLength, object.usage, updated);
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    const revision = builder.frame()!;
    expect(revision.draws[3 * stride + 3]).toBe(128);
    expect(revision.clip[128 * 4]).toBe(0.375);
    builder.commitSourceWrites();
    builder.reset();
    expect(builder.tryAdd(ctx, bindings, 64)).not.toBeNull();
    expect(builder.frame()!.reusedClipVertices).toBe(0);
});

test("real array API skips Main prep and mixed Worker output matches native with Q and dedup", () => {
    const native = render(false), deferred = render(true);
    expect(getDeferredVboGeometryStats(deferred).acceptedDraws).toBe(2);
    expect(getDeferredVboGeometryStats(deferred).fallbackDraws).toBe(1);
    const transfer = takeDeferredVboFrame(deferred);
    expect(transfer).not.toBeNull();
    if (!transfer) return;
    const inputVertices = deferred.vertArena.data.slice(0, deferred.vertArena.used);
    const inputDirections = deferred.vertArena.cubeDirections?.slice(0, deferred.vertArena.used / 18 * 2);
    const inputQ = deferred.vertArena.cubeQ?.slice(0, deferred.vertArena.used / 18 * 2);
    const inputIndices = deferred.commands.indices.slice(0, deferred.commands.indexUsed);
    const inputRanges = deferred.commands.indexRanges.slice(0, deferred.commands.count * 2);
    const session = new DeferredVboReplaySession();
    const result = session.materializeFrame(deferred.commands, transfer, inputVertices,
        inputDirections, inputIndices, inputRanges, inputQ);
    expect(result.errors).toBe(0);
    expect(result.completedDraws).toBe(2);
    expect(result.usedVertices).toBe(native.vertArena.used);
    expect(result.vertArena.length).toBe(result.usedVertices);
    expect(words(result.vertArena)).toEqual(words(native.vertArena.data.subarray(0, native.vertArena.used)));
    expect(words(result.cubeDirections!)).toEqual(words(native.vertArena.cubeDirections!.subarray(0, native.vertArena.used / 18 * 2)));
    expect(Array.from(deferred.commands.i32.subarray(0, deferred.commands.count * CMD_I32)))
        .toEqual(Array.from(native.commands.i32.subarray(0, native.commands.count * CMD_I32)));
    expect(Array.from(deferred.commands.indices.subarray(0, deferred.commands.indexUsed)))
        .toEqual(Array.from(native.commands.indices.subarray(0, native.commands.indexUsed)));
    expect(deferred.commands.i32[2 * CMD_I32 + 4] & DF_VERTEX_REUSED).not.toBe(0);
    expect(deferred.commands.i32[2 * CMD_I32 + CI_VERT_OFFSET]).toBe(0);
    expect(deferred.commands.i32[2 * CMD_I32 + CI_VERT_COUNT]).toBe(64);
});


test("real remote FIFO transfers ownership, completes receipts, and reuses Worker generations", async () => {
    const ctx = render(true);
    const worker = new DeferredVboReplaySession();
    const seen: Array<{ draws: number; resourceBytes: number; bits: number[] }> = [];
    const client = { async packet(_kind: string, _slot: number, packet: OpenGLPacket, transfer: Transferable[]) {
        expect(packet.type).toBe("frame");
        if (packet.type !== "frame") throw new Error("unexpected packet");
        const wire = structuredClone(packet, { transfer });
        const commands = new GLCommandStream();
        commands.restore(wire.count, wire.i32, wire.f32);
        const out = worker.materializeFrame(commands, wire.deferredGeometry ?? null, wire.vertices,
            wire.cubeDirections, wire.indices, wire.indexRanges, wire.cubeQ);
        expect(out.errors).toBe(0);
        seen.push({ draws: out.completedDraws, resourceBytes: wire.deferredGeometry?.resourceBytesUsed ?? 0,
            bits: words(out.vertArena) });
        const reply = { submitted: true, bitmap: null,
            deferredReply: { buffer: wire.deferredGeometry?.buffer, frameId: wire.deferredGeometry?.frameId,
                completedDraws: out.completedDraws, errors: 0,
                workerDataBytes: out.workerDataBytes, workerSubDataBytes: out.workerSubDataBytes },
            space: { guestW: 1920, guestH: 1200, renderW: 1920, renderH: 1200, scale: 1 }, rect: null };
        return structuredClone(reply, { transfer: reply.deferredReply.buffer ? [reply.deferredReply.buffer] : [] });
    }};
    const backend = { getCanvasSize: () => ({ width: 1920, height: 1200 }) };
    const executor = new OpenGLRemoteExecutor(backend as never, Promise.resolve(client as never), () => true);
    ctx.executor = executor;
    const first = takeDeferredVboFrame(ctx)!;
    expect(first.drawCount).toBe(2);
    const sourceBuffer = first.buffer;
    await executor.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data,
        usedVertices: ctx.vertArena.used, cubeDirections: ctx.vertArena.cubeDirections,
        cubeQ: ctx.vertArena.cubeQ, textures: ctx.textures,
        deferredGeometry: first, deferredContext: ctx }, undefined, false);
    expect(sourceBuffer.byteLength).toBe(0);
    let receipt = getDeferredVboGeometryStats(ctx);
    expect(receipt.completedDraws).toBe(2);
    expect(receipt.submittedFrames).toBe(1);
    expect(receipt.completedFrames).toBe(1);
    expect(receipt.queueHighWaterMark).toBe(1);
    expect(receipt.errors).toBe(0);

    ctx.commands.reset(); ctx.vertArena.reset();
    const flags = globalThis as { __openglDeferredVboGeometry?: boolean };
    flags.__openglDeferredVboGeometry = true;
    try {
        createArrayExports(ctx).glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
    } finally { flags.__openglDeferredVboGeometry = undefined; }
    const second = takeDeferredVboFrame(ctx)!;
    expect(second.drawCount).toBe(1);
    expect(second.resourceBytesUsed).toBe(0);
    await executor.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data,
        usedVertices: ctx.vertArena.used, cubeDirections: ctx.vertArena.cubeDirections,
        cubeQ: ctx.vertArena.cubeQ, textures: ctx.textures,
        deferredGeometry: second, deferredContext: ctx }, undefined, false);
    receipt = getDeferredVboGeometryStats(ctx);
    expect(receipt.acceptedDraws).toBe(3);
    expect(receipt.completedDraws).toBe(3);
    expect(receipt.completedFrames).toBe(2);
    expect(receipt.mainDataBytes).toBe(768);
    expect(receipt.workerDataBytes).toBe(768);
    expect(receipt.workerSubDataBytes).toBe(0);
    expect(receipt.errors).toBe(0);
    expect(seen.map(frame => frame.draws)).toEqual([2, 1]);
    expect(seen.map(frame => frame.resourceBytes)).toEqual([64 * 3 * 4, 0]);
});


test("captures reject pending placeholders and armed observers keep later draws native", () => {
    const pending = render(true);
    expect(() => armGLFrameCapture({}, pending)).toThrow("Deferred geometry already accepted");
    expect(() => armGLWorkDigest(pending)).toThrow("Deferred geometry already accepted");
    takeDeferredVboFrame(pending);
    const ctx = render(false), api = createArrayExports(ctx);
    const flags = globalThis as { __openglDeferredVboGeometry?: boolean };
    flags.__openglDeferredVboGeometry = true;
    try {
        armGLFrameCapture({}, ctx);
        api.glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
        expect(getDeferredVboGeometryStats(ctx).acceptedDraws).toBe(0);
        cancelGLFrameCapture();
        armGLWorkDigest(ctx, { frames: 1 });
        api.glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
        expect(getDeferredVboGeometryStats(ctx).acceptedDraws).toBe(0);
    } finally { flags.__openglDeferredVboGeometry = undefined; cancelGLFrameCapture(); offGLWorkDigest(); }
});

test("synchronous array bounds errors occur before deferred admission", () => {
    for (const deferred of [false, true]) {
        const ctx = render(deferred), api = createArrayExports(ctx);
        const accepted = getDeferredVboGeometryStats(ctx).acceptedDraws;
        ctx.vertexArray.pointer = 100000;
        const flags = globalThis as { __openglDeferredVboGeometry?: boolean };
        flags.__openglDeferredVboGeometry = deferred;
        try {
            api.glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
            expect(ctx.error).toBe(0x0502);
            expect(getDeferredVboGeometryStats(ctx).acceptedDraws).toBe(accepted);
        } finally { flags.__openglDeferredVboGeometry = undefined; }
        if (deferred) takeDeferredVboFrame(ctx);
    }
});

test("queued nonpresent native fallback and readback retain FIFO and completion coverage", async () => {
    const ctx = render(true), worker = new DeferredVboReplaySession();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const order: string[] = [];
    let frames = 0;
    const client = { async packet(_kind: string, _slot: number, packet: OpenGLPacket, transfer: Transferable[]) {
        order.push(packet.type);
        if (packet.type === "read") return new Uint8Array([1, 2, 3, 4]);
        if (packet.type !== "frame") throw new Error("unexpected packet");
        if (++frames === 1) await gate;
        const wire = structuredClone(packet, { transfer });
        const commands = new GLCommandStream(); commands.restore(wire.count, wire.i32, wire.f32);
        const result = worker.materializeFrame(commands, wire.deferredGeometry ?? null, wire.vertices,
            wire.cubeDirections, wire.indices, wire.indexRanges, wire.cubeQ);
        expect(result.errors).toBe(0);
        const reply = { submitted: true, bitmap: null,
            deferredReply: { buffer: wire.deferredGeometry?.buffer, frameId: wire.deferredGeometry?.frameId,
                completedDraws: result.completedDraws, errors: 0,
                workerDataBytes: result.workerDataBytes, workerSubDataBytes: result.workerSubDataBytes },
            space: { guestW: 1920, guestH: 1200, renderW: 1920, renderH: 1200, scale: 1 }, rect: null };
        return structuredClone(reply, { transfer: reply.deferredReply.buffer ? [reply.deferredReply.buffer] : [] });
    }};
    const executor = new OpenGLRemoteExecutor({ getCanvasSize: () => ({ width: 1920, height: 1200 }) } as never,
        Promise.resolve(client as never), () => true);
    ctx.executor = executor;
    const first = executor.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data,
        usedVertices: ctx.vertArena.used, cubeDirections: ctx.vertArena.cubeDirections, cubeQ: ctx.vertArena.cubeQ,
        textures: ctx.textures, deferredGeometry: takeDeferredVboFrame(ctx), deferredContext: ctx }, undefined, false);
    ctx.commands.reset(); ctx.vertArena.reset();
    const flags = globalThis as { __openglDeferredVboGeometry?: boolean };
    flags.__openglDeferredVboGeometry = true;
    try {
        createArrayExports(ctx).glDrawElements(null as never, ctx.process.getCurrentMemory(), [0, 186, 0x1403, 4096]);
    } finally { flags.__openglDeferredVboGeometry = undefined; }
    expect(ctx.vertArena.used).toBe(186 * 18);
    expect(takeDeferredVboFrame(ctx)).toBeNull();
    const second = executor.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data,
        usedVertices: ctx.vertArena.used, cubeDirections: ctx.vertArena.cubeDirections, cubeQ: ctx.vertArena.cubeQ,
        textures: ctx.textures, deferredContext: ctx }, undefined, false);
    const readback = executor.readPixels(0, 0, 1, 1);
    expect(getDeferredVboGeometryStats(ctx).queueHighWaterMark).toBe(2);
    release();
    await Promise.all([first, second]);
    expect(Array.from((await readback)!)).toEqual([1, 2, 3, 4]);
    expect(order).toEqual(["frame", "frame", "read"]);
    const receipt = getDeferredVboGeometryStats(ctx);
    expect(receipt.acceptedDraws).toBe(2);
    expect(receipt.completedDraws).toBe(2);
    expect(receipt.fallbackDraws).toBe(2);
    expect(receipt.submittedFrames).toBe(2);
    expect(receipt.completedFrames).toBe(2);
    expect(receipt.errors).toBe(0);
});


test("three bounded pools retain unique ownership tokens before native capacity fallback", () => {
    const ctx = render(true), api = createArrayExports(ctx);
    const frames = [takeDeferredVboFrame(ctx)!];
    const flags = globalThis as { __openglDeferredVboGeometry?: boolean };
    flags.__openglDeferredVboGeometry = true;
    try {
        for (let i = 0; i < 2; i++) {
            ctx.commands.reset(); ctx.vertArena.reset();
            api.glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
            expect(ctx.vertArena.used).toBe(0);
            frames.push(takeDeferredVboFrame(ctx)!);
        }
        expect(frames.map(frame => frame.poolId)).toEqual([0, 1, 2]);
        expect(new Set(frames.map(frame => frame.frameId)).size).toBe(3);
        ctx.commands.reset(); ctx.vertArena.reset();
        api.glDrawElements(null as never, ctx.process.getCurrentMemory(), [4, 186, 0x1403, 4096]);
        expect(ctx.vertArena.used).toBe(64 * 18);
        expect(takeDeferredVboFrame(ctx)).toBeNull();
        for (const frame of frames) {
            const returned = structuredClone(frame.buffer, { transfer: [frame.buffer] });
            acknowledgeDeferredVboFrame(ctx, returned, frame.frameId, frame.drawCount, 0, frame.poolId);
        }
        expect(getDeferredVboGeometryStats(ctx).errors).toBe(0);
        expect(getDeferredVboGeometryStats(ctx).acceptedDraws).toBe(4);
        expect(getDeferredVboGeometryStats(ctx).completedDraws).toBe(4);
    } finally { flags.__openglDeferredVboGeometry = undefined; }
});
