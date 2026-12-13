import { expect, test } from "bun:test";
import {
    CI_FLAGS, CI_VERT_COUNT, CI_VERT_OFFSET, CMD_I32, createOpenGLContext,
    DF_ELEMENTS_INDEXED, DF_THIRD_TEXTURE, GLCommandStream, VERT_FLOATS, type OpenGLContext,
} from "../../src/worker/modules/opengl32/context";
import { createArrayExports } from "../../src/worker/modules/opengl32/arrays";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { getDeferredVboGeometryStats, takeDeferredVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-geometry";
import { DeferredVboReplaySession } from "../../src/worker/modules/opengl32/deferred-vbo-replay";
import { PersistentVboFrame } from "../../src/worker/modules/opengl32/deferred-vbo-frame";
import { generateThirdTextureCoordinates, MAX_THIRD_COORD_WORDS } from "../../src/worker/modules/opengl32/third-texture";
import { OpenGLRemoteExecutor } from "../../src/worker/modules/opengl32/remote-executor";
import type { OpenGLPacket } from "../../src/worker/modules/opengl32/render-packets";

const flags = globalThis as {
    __openglThirdTextureUnit?: boolean;
    __openglDeferredVboGeometry?: boolean;
    __openglDeferredThirdTexture?: boolean;
    __openglVboEnabled?: boolean;
    __openglDeferredVboSubDataJournal?: boolean;
    __openglDeferSparseVboTriangles?: boolean;
    __openglExpandVboTrianglesOnWorker?: boolean;
};

function words(data: Float32Array): number[] {
    return Array.from(new Uint32Array(data.buffer, data.byteOffset, data.length));
}

function scene(deferred: boolean, thirdDeferred: boolean, epoch = 1, updateGeometry = false, sparser = false) {
    const old = {
        __openglThirdTextureUnit: flags.__openglThirdTextureUnit,
        __openglDeferredVboGeometry: flags.__openglDeferredVboGeometry,
        __openglDeferredThirdTexture: flags.__openglDeferredThirdTexture,
        __openglVboEnabled: flags.__openglVboEnabled,
    };
    flags.__openglThirdTextureUnit = true;
    flags.__openglDeferredVboGeometry = deferred;
    flags.__openglDeferredThirdTexture = thirdDeferred;
    flags.__openglVboEnabled = true;
    try {
        const memory = new Uint8Array(16 * 1024);
        const ctx = createOpenGLContext({ getCurrentMemory: () => memory } as never);
        const buffers = createContextBufferExports(ctx);
        buffers.glBindBuffer(null as never, memory, [0x8892, 1]);
        const bindings = peekBufferBindings(ctx)!;
        const vertices = new Float32Array(64 * 4);
        for (let i = 0; i < 64; i++) vertices.set([i % 8 / 8, Math.floor(i / 8) / 8, -0, 1], i * 4);
        bindings.namespace.checkAndApplyData(bindings.arrayBinding!, vertices.byteLength, 0x88e4, new Uint8Array(vertices.buffer));
        bindings.setAttributeBinding(0, bindings.arrayBinding);
        bindings.arrayBinding!.contentEpoch = epoch;
        Object.assign(ctx.vertexArray, { enabled: true, size: 4, type: 0x1406, stride: 0, pointer: 0 });
        const triangleCount = sparser ? 21 : 56;
        const index = new Uint16Array(memory.buffer, 4096, triangleCount * 3);
        for (let i = 0; i < triangleCount; i++) index.set([5, i + 6, i + 7], i * 3);
        if (sparser) index[index.length - 1] = 62;
        ctx.executor = { supportsDeferredVboGeometry: true } as never;
        const api = createArrayExports(ctx);
        const draw = () => api.glDrawElements(null as never, memory, [4, index.length, 0x1403, 4096]);
        ctx.textureUnits[0].enabled2d = true;
        ctx.textureUnits[0].texGenMask = 8;
        ctx.textureUnits[0].texGen[3].mode = 0x2401;
        ctx.textureUnits[0].texGen[3].objectPlane.set([0.75, 0, 0, 1]);
        ctx.textureUnits[1].enabledCube = true;
        ctx.currentTexCoord[1].set([0, 0, 1, 1]);
        const third = ctx.textureUnits[2];
        third.enabled2d = true;
        third.boundTexture = 77;
        third.envColor.set([0.25, 0.5, 0.75, 1]);
        third.texGenMask = 9;
        third.texGen[0].mode = 0x2401;
        third.texGen[0].objectPlane.set([0.5, -0, 0, 0.125]);
        third.texGen[3].mode = 0x2401;
        third.texGen[3].objectPlane.set([0.9, 0, 0, 1]);
        ctx.currentTexCoord[2].set([0, 0.5, 0, 1]);
        draw();
        if (deferred && thirdDeferred) {
            expect(ctx.vertArena.used).toBe(0);
            expect(ctx.vertArena.thirdTexCoordUsed).toBe(0);
            const expanded = sparser && flags.__openglExpandVboTrianglesOnWorker !== false && flags.__openglDeferSparseVboTriangles === false;
            expect(ctx.vertArena.deferredThirdTexCoordUsed).toBe((expanded ? index.length : 58) * 3);
        }
        if (updateGeometry) {
            new Float32Array(memory.buffer, 1024, 2).set([0.375, -0.5]);
            buffers.glBufferSubData(null as never, memory, [0x8892, 5 * 16, 4, 1024]);
            buffers.glBufferSubData(null as never, memory, [0x8892, 5 * 16 + 8, 4, 1028]);
        }
        // Force one otherwise eligible third draw through the ordinary native route.
        ctx.executor = { supportsDeferredVboGeometry: false } as never;
        third.boundTexture = 78;
        third.texGen[3].objectPlane.set([0, 0, 0, 1]);
        draw();
        ctx.executor = { supportsDeferredVboGeometry: true } as never;
        third.boundTexture = 79;
        third.envColor.set([0.75, 0.25, 0.5, 1]);
        third.texGenMask = 3;
        third.texGen[1].mode = 0x2400;
        third.texGen[1].eyePlane.set([0.125, 0.25, 0, -0]);
        ctx.modelviewStack.stack[0][12] = 2;
        ctx.projectionStack.stack[0][3] = 0.125;
        ctx.currentTexCoord[2][3] = 2;
        draw();
        third.enabled2d = false;
        draw();
        third.enabled2d = true;
        third.texGenMask = 9;
        third.texGen[3].objectPlane.set([0.9, 0, 0, 1]);
        draw();
        // These are deliberately after all draws: replay must not read final state.
        third.boundTexture = 999;
        third.envColor.fill(0);
        third.texGen[0].objectPlane.fill(NaN);
        ctx.modelviewStack.stack[0].fill(NaN);
        return { ctx, index };
    } finally {
        for (const key of ["__openglThirdTextureUnit", "__openglDeferredVboGeometry", "__openglDeferredThirdTexture", "__openglVboEnabled"] as const) {
            flags[key] = old[key];
        }
    }
}

function materialize(ctx: OpenGLContext, session = new DeferredVboReplaySession()) {
    return session.materializeFrame(ctx.commands, takeDeferredVboFrame(ctx),
        ctx.vertArena.data.subarray(0, ctx.vertArena.used), ctx.vertArena.cubeDirections ?? undefined,
        ctx.commands.indices, ctx.commands.indexRanges, ctx.vertArena.cubeQ ?? undefined,
        ctx.vertArena.thirdTexCoords?.subarray(0, ctx.vertArena.thirdTexCoordUsed));
}

function compare(native: OpenGLContext, replayed: OpenGLContext, output: ReturnType<typeof materialize>) {
    expect(output.errors).toBe(0);
    expect(words(output.vertArena)).toEqual(words(native.vertArena.data.subarray(0, native.vertArena.used)));
    expect(words(output.cubeDirections!)).toEqual(words(native.vertArena.cubeDirections!.subarray(0, native.vertArena.used / 18 * 2)));
    expect(Array.from(replayed.commands.indices.subarray(0, replayed.commands.indexUsed)))
        .toEqual(Array.from(native.commands.indices.subarray(0, native.commands.indexUsed)));
    for (let i = 0; i < native.commands.count; i++) {
        const at = i * CMD_I32;
        for (const word of [CI_FLAGS, CI_VERT_OFFSET, CI_VERT_COUNT]) {
            expect(replayed.commands.i32[at + word]).toBe(native.commands.i32[at + word]);
        }
        const wanted = native.commands.thirdTextures?.get(i);
        const got = replayed.commands.thirdTextures?.get(i);
        if (!wanted) { expect(got).toBeUndefined(); continue; }
        expect(got).toBeDefined();
        expect({ ...got, coordOffset: 0 }).toEqual({ ...wanted, coordOffset: 0 });
        const n = native.commands.i32[at + CI_VERT_COUNT] * 3;
        expect(words(output.thirdTexCoords!.subarray(got!.coordOffset, got!.coordOffset + n)))
            .toEqual(words(native.vertArena.thirdTexCoords!.subarray(wanted.coordOffset, wanted.coordOffset + n)));
    }
}

test("deferred third S/T/Q preserves mixed native offsets, call-time Object/Eye/current state and CPU clip bits", () => {
    const native = scene(false, false).ctx;
    const mixed = scene(true, true).ctx;
    const session = new DeferredVboReplaySession();
    const output = materialize(mixed, session);
    expect(output.completedDraws).toBe(4);
    expect(getDeferredVboGeometryStats(mixed)).toMatchObject({
        acceptedDraws: 4, acceptedThirdDraws: 3, acceptedThirdVertices: 3 * 58,
    });
    compare(native, mixed, output);
    // Native prefix is copied once, its command offset remains zero.
    expect(mixed.commands.thirdTextures?.get(1)?.coordOffset).toBe(0);
    expect(mixed.commands.thirdTextures?.get(0)?.coordOffset).toBe(58 * 3);
    expect(output.thirdTexCoords!.length).toBe(4 * 58 * 3);
    expect(output.thirdGeometry).toEqual({
        completedDraws: 3, completedVertices: 3 * 58,
        nativeCopiedBytes: 58 * 3 * 4, nativeForwardedBytes: 0,
    });
    expect(output.thirdTexCoords!.buffer).not.toBe(mixed.vertArena.thirdTexCoords!.buffer);
    const next = scene(true, true, 2).ctx;
    const second = materialize(next, session);
    compare(native, next, second);
    expect(words(second.thirdTexCoords!)).toEqual(words(output.thirdTexCoords!));
});

test("a sparse VBO union preserves each third-coordinate draw around the changed revision", () => {
    const previous = flags.__openglDeferredVboSubDataJournal;
    flags.__openglDeferredVboSubDataJournal = true;
    try {
        const native = scene(false, false, 1, true).ctx;
        const mixed = scene(true, true, 1, true).ctx;
        const output = materialize(mixed);
        compare(native, mixed, output);
        expect(output.workerSubDataBytes).toBe(12);
        expect(output.thirdGeometry.completedDraws).toBe(3);
        expect(getDeferredVboGeometryStats(mixed)).toMatchObject({
            journalSnapshots: 1, journalHeaderBytes: 12, journalPayloadBytes: 12, journalRevisions: 2,
        });
    } finally {
        flags.__openglDeferredVboSubDataJournal = previous;
    }
});

test("the looser worker threshold preserves referenced triangles while the native fallback still expands them", () => {
    const previous = flags.__openglDeferSparseVboTriangles;
    flags.__openglDeferSparseVboTriangles = true;
    try {
        const native = scene(false, false, 1, false, true).ctx;
        const mixed = scene(true, true, 1, false, true).ctx;
        const output = materialize(mixed);
        expect(output.errors).toBe(0);
        expect(output.completedDraws).toBe(4);
        expect(getDeferredVboGeometryStats(mixed)).toMatchObject({ acceptedSparseDraws: 4, acceptedSparseVertices: 4 * 58 });
        expect(native.commands.count).toBe(mixed.commands.count);
        for (let draw = 0; draw < native.commands.count; draw++) {
            const at = draw * CMD_I32;
            const referenceBase = native.commands.i32[at + CI_VERT_OFFSET];
            const replayBase = mixed.commands.i32[at + CI_VERT_OFFSET];
            const count = native.commands.i32[at + CI_VERT_COUNT];
            const indexed = (mixed.commands.i32[at + CI_FLAGS] & DF_ELEMENTS_INDEXED) !== 0;
            const indicesBase = mixed.commands.indexRanges[draw * 2];
            expect(indexed).toBe(draw !== 1);
            expect(mixed.commands.i32[at + CI_FLAGS] & ~DF_ELEMENTS_INDEXED).toBe(native.commands.i32[at + CI_FLAGS]);
            for (let index = 0; index < count; index++) {
                const vertex = indexed ? mixed.commands.indices[indicesBase + index] : index;
                const replayAt = replayBase + vertex * VERT_FLOATS;
                const referenceAt = referenceBase + index * VERT_FLOATS;
                expect(words(output.vertArena.subarray(replayAt, replayAt + VERT_FLOATS)))
                    .toEqual(words(native.vertArena.data.subarray(referenceAt, referenceAt + VERT_FLOATS)));
                const wanted = native.commands.thirdTextures?.get(draw);
                const got = mixed.commands.thirdTextures?.get(draw);
                if (!wanted || !got) continue;
                expect(words(output.thirdTexCoords!.subarray(got.coordOffset + vertex * 3, got.coordOffset + vertex * 3 + 3)))
                    .toEqual(words(native.vertArena.thirdTexCoords!.subarray(wanted.coordOffset + index * 3, wanted.coordOffset + index * 3 + 3)));
            }
        }
    } finally {
        flags.__openglDeferSparseVboTriangles = previous;
    }
});

test("the render worker can expand sparse triangles with the native output order and coordinates", () => {
    const previous = flags.__openglExpandVboTrianglesOnWorker;
    const prevSparse = flags.__openglDeferSparseVboTriangles;
    flags.__openglExpandVboTrianglesOnWorker = true;
    flags.__openglDeferSparseVboTriangles = false;
    try {
        const native = scene(false, false, 1, false, true).ctx;
        const mixed = scene(true, true, 1, false, true).ctx;
        const output = materialize(mixed);
        expect(output.completedDraws).toBe(4);
        expect(output.thirdGeometry.completedVertices).toBe(3 * 63);
        expect(getDeferredVboGeometryStats(mixed)).toMatchObject({
            acceptedExpandedDraws: 4, acceptedExpandedVertices: 4 * 63,
        });
        compare(native, mixed, output);
    } finally {
        flags.__openglExpandVboTrianglesOnWorker = previous;
        flags.__openglDeferSparseVboTriangles = prevSparse;
    }
});

test("third deferred opt-in OFF preserves native third preparation and supports native-only replay", () => {
    const native = scene(false, false).ctx;
    const mixed = scene(true, false).ctx;
    const output = materialize(mixed);
    expect(output.completedDraws).toBe(1);
    expect(output.thirdTexCoords!.buffer).toBe(mixed.vertArena.thirdTexCoords!.buffer);
    expect(output.thirdGeometry).toEqual({
        completedDraws: 0, completedVertices: 0,
        nativeCopiedBytes: 0, nativeForwardedBytes: 4 * 58 * 3 * 4,
    });
    compare(native, mixed, output);
    const onlyNative = scene(false, false).ctx;
    const noTransfer = materialize(onlyNative);
    compare(native, onlyNative, noTransfer);
});

test("third admission is bounded and fail-atomic for unsupported arrays, modes, matrix, cube and aggregate capacity", () => {
    const ctx = scene(false, false).ctx;
    ctx.modelviewStack.stack[0].fill(0);
    const third = ctx.textureUnits[2];
    third.enabled2d = true;
    third.texGenMask = 1;
    third.texGen[0].mode = 0x2401;
    const old = flags.__openglDeferredThirdTexture;
    flags.__openglDeferredThirdTexture = true;
    try {
        const idx = new Uint32Array([5, 6, 7]);
        const rejected = () => {
            const frame = new PersistentVboFrame();
            const known = new Map<number, number>();
            expect(frame.addDrawAtomic(ctx, idx, 3, 5, 7, known).ok).toBe(false);
            expect(known.size).toBe(0);
            expect(frame.hasPendingDraws()).toBe(false);
        };
        ctx.texCoordArrays[2].enabled = true; rejected();
        ctx.texCoordArrays[2].enabled = false;
        third.enabledCube = true; rejected();
        third.enabledCube = false;
        third.texGen[0].mode = 0x8512; rejected();
        third.texGen[0].mode = 0x2401;
        third.textureStack = { stack: [new Float32Array(16)], top: 0, maxDepth: 32 }; rejected();
        third.textureStack = null;
        ctx.vertArena.deferredThirdTexCoordUsed = MAX_THIRD_COORD_WORDS - ctx.vertArena.thirdTexCoordUsed - 8;
        rejected();
        expect(() => generateThirdTextureCoordinates(ctx, 4, 0, 3, false)).toThrow("coordinate arena cap");
        ctx.vertArena.reset();
        expect(ctx.vertArena.deferredThirdTexCoordUsed).toBe(0);
        expect(new PersistentVboFrame().addDrawAtomic(ctx, idx, 3, 5, 7, new Map()).ok).toBe(true);
    } finally { flags.__openglDeferredThirdTexture = old; }
});

test("third coordinates and call-time GPU metadata survive actual packet ownership transfer", async () => {
    const native = scene(false, false).ctx;
    const ctx = scene(true, true).ctx;
    const worker = new DeferredVboReplaySession();
    const client = { async packet(_kind: string, _slot: number, packet: OpenGLPacket, transfers: Transferable[]) {
        if (packet.type !== "frame") throw new Error("unexpected packet");
        const wire = structuredClone(packet, { transfer: transfers });
        const commands = new GLCommandStream();
        commands.restore(wire.count, wire.i32, wire.f32);
        commands.thirdTextures = wire.thirdTextures ? new Map(wire.thirdTextures) : undefined;
        const out = worker.materializeFrame(commands, wire.deferredGeometry ?? null, wire.vertices,
            wire.cubeDirections, wire.indices, wire.indexRanges, wire.cubeQ, wire.thirdTexCoords);
        compare(native, { commands } as OpenGLContext, out);
        const reply = { submitted: true, bitmap: null, thirdTextureDraws: 4, thirdGeometry: out.thirdGeometry,
            deferredReply: { buffer: wire.deferredGeometry!.buffer, frameId: wire.deferredGeometry!.frameId,
                poolId: wire.deferredGeometry!.poolId, completedDraws: out.completedDraws, errors: out.errors },
            space: { guestW: 1920, guestH: 1200, renderW: 1920, renderH: 1200, scale: 1 }, rect: null };
        return structuredClone(reply, { transfer: [reply.deferredReply.buffer] });
    }};
    const executor = new OpenGLRemoteExecutor({ getCanvasSize: () => ({ width: 1920, height: 1200 }) } as never,
        Promise.resolve(client as never), () => true);
    const frame = takeDeferredVboFrame(ctx)!;
    await executor.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data,
        usedVertices: ctx.vertArena.used, cubeDirections: ctx.vertArena.cubeDirections,
        cubeQ: ctx.vertArena.cubeQ, thirdTexCoords: ctx.vertArena.thirdTexCoords?.subarray(0, ctx.vertArena.thirdTexCoordUsed),
        textures: ctx.textures, deferredGeometry: frame, deferredContext: ctx }, undefined, false);
    expect(frame.buffer.byteLength).toBe(0);
    expect(executor.getRenderedThirdTextureDraws()).toBe(4);
    expect(getDeferredVboGeometryStats(ctx)).toMatchObject({
        completedThirdDraws: 3, completedThirdVertices: 3 * 58,
        nativeThirdCopiedBytes: 58 * 3 * 4, nativeThirdForwardedBytes: 0,
    });
});

test("deferred third marker and descriptor disagreement fails closed", () => {
    const ctx = scene(true, true).ctx;
    const transfer = takeDeferredVboFrame(ctx)!;
    transfer.thirdDrawCount = 0;
    const output = new DeferredVboReplaySession().materializeFrame(ctx.commands, transfer,
        ctx.vertArena.data.subarray(0, ctx.vertArena.used), ctx.vertArena.cubeDirections ?? undefined,
        ctx.commands.indices, ctx.commands.indexRanges, ctx.vertArena.cubeQ ?? undefined,
        ctx.vertArena.thirdTexCoords?.subarray(0, ctx.vertArena.thirdTexCoordUsed));
    expect(output.errors).toBeGreaterThan(0);
    expect(output.thirdGeometry.nativeCopiedBytes).toBe(0);
});
