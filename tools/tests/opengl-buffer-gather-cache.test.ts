import { describe, expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32/index";
import { getBufferDiagnostics, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import {
    _setGatherCacheHashOverrideForTest,
    getRawBufferGatherDiagnostics,
    resetRawBufferGatherCache,
    storeRawBufferGather,
    tryCopyRawBufferGather,
} from "../../src/worker/modules/opengl32/buffer-gather-cache";
import {
    GL_COLOR_ARRAY,
    GL_FLOAT,
    GL_NORMAL_ARRAY,
    GL_TEXTURE0,
    GL_TEXTURE1,
    GL_TEXTURE_COORD_ARRAY,
    GL_TRIANGLES,
    GL_UNSIGNED_SHORT,
    GL_VERTEX_ARRAY,
} from "../../src/worker/modules/opengl32/constants";

const GL_ARRAY_BUFFER = 0x8892;
const GL_STATIC_DRAW = 0x88E4;
const GL_WRITE_ONLY = 0x88B9;
const VERT_FLOATS = 18;

function f32Bits(v: number): number {
    const buf = new ArrayBuffer(4);
    new Float32Array(buf)[0] = v;
    return new Uint32Array(buf)[0] >>> 0;
}

function createHarness(memBytes = 512 * 1024) {
    const mem = new Uint8Array(memBytes);
    const dv = new DataView(mem.buffer);
    let nextAlloc = 0x1000;
    const glMod = new OpenGL32();
    const process: any = {
        getCurrentMemory: () => mem,
        memory: {
            alloc(size: number) {
                const ptr = nextAlloc;
                nextAlloc = (nextAlloc + Math.max(16, size) + 15) & ~15;
                return ptr;
            },
            free() {},
        },
        dispatcher: {
            registerWriteBufferThunk() {},
            registerFastPathThunk() {},
            registerPendingWriteBufferThunk() {},
        },
        getModule(name: string) {
            return name === "opengl32" ? glMod : undefined;
        },
    };
    glMod.initialize(process);
    const ctx = glMod.getContext()!;
    const call = (fn: string, ...args: number[]) => glMod.exports[fn]({} as any, mem as any, args);
    const writeF32 = (ptr: number, vals: number[]) => {
        for (let i = 0; i < vals.length; i++) dv.setFloat32(ptr + i * 4, vals[i], true);
    };
    const writeU32 = (ptr: number, vals: number[]) => {
        for (let i = 0; i < vals.length; i++) dv.setUint32(ptr + i * 4, vals[i] >>> 0, true);
    };
    const writeU16 = (ptr: number, vals: number[]) => {
        for (let i = 0; i < vals.length; i++) dv.setUint16(ptr + i * 2, vals[i], true);
    };
    const readU32 = (ptr: number) => dv.getUint32(ptr, true);
    return { glMod, ctx, mem, dv, call, writeF32, writeU32, writeU16, readU32, alloc: process.memory.alloc };
}

function setupDenseMesh(h: ReturnType<typeof createHarness>, vboBytes = 4096) {
    const ids = h.alloc(4);
    h.call("glGenBuffers", 1, ids);
    const vbo = h.readU32(ids);
    const dataPtr = h.alloc(vboBytes);
    h.call("glBindBuffer", GL_ARRAY_BUFFER, vbo);
    h.call("glBufferData", GL_ARRAY_BUFFER, vboBytes, dataPtr, GL_STATIC_DRAW);

    const idxPtr = h.alloc(64);
    // 6 triangles = 18 indices referencing 4 vertices [0..3]: 4*80 + 18*4 = 392 < 18*80*0.75 = 1080
    h.writeU16(idxPtr, [0, 1, 2, 0, 2, 3, 1, 2, 3, 0, 1, 3, 0, 2, 1, 1, 3, 2]);
    return { vbo, dataPtr, idxPtr, indexCount: 18, denseCount: 4 };
}

function snapshotArenaU32(ctx: any, vertexCount: number): Uint32Array {
    const f32 = ctx.vertArena.data as Float32Array;
    const u32 = new Uint32Array(f32.buffer, f32.byteOffset, vertexCount * VERT_FLOATS);
    return new Uint32Array(u32);
}

describe("opengl32 RAW VBO gather cache", () => {
    test("default flag OFF does not allocate cache or keys", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = false;
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            expect(getRawBufferGatherDiagnostics(h.ctx)).toBeNull();
            expect(getBufferDiagnostics(h.ctx)?.gatherCache).toBeNull();
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("bitwise U32 compare hit/miss with both TC arrays, arbitrary NaN payload, and -0", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            const mesh = setupDenseMesh(h);

            // Layout in VBO: pos (4 verts * 3 u32 @ 0), tc0 (4 verts * 2 u32 @ 64), tc1 (4 verts * 2 u32 @ 128)
            const posBits = [
                0x80000000, f32Bits(1.5), 0x7fc01234, // -0, 1.5, custom qNaN
                f32Bits(2), 0x7faabbcc, f32Bits(-3),  // custom sNaN
                f32Bits(4), f32Bits(5), 0x80000000,
                0x7ff12345, f32Bits(6), f32Bits(7),
            ];
            const tc0Bits = [
                0x80000000, 0x7fc0dead,
                f32Bits(0.25), f32Bits(0.5),
                f32Bits(0.75), 0x7f800001,
                f32Bits(1.0), 0x80000000,
            ];
            const tc1Bits = [
                0x7fc0beef, 0x80000000,
                f32Bits(1.25), f32Bits(1.5),
                0x7f999999, f32Bits(2.5),
                f32Bits(3.0), f32Bits(4.0),
            ];
            h.writeU32(mesh.dataPtr, posBits);
            h.writeU32(mesh.dataPtr + 64, tc0Bits);
            h.writeU32(mesh.dataPtr + 128, tc1Bits);
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 256, mesh.dataPtr);

            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
            h.call("glClientActiveTexture", GL_TEXTURE0);
            h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
            h.call("glTexCoordPointer", 2, GL_FLOAT, 0, 64);
            h.call("glClientActiveTexture", GL_TEXTURE1);
            h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
            h.call("glTexCoordPointer", 2, GL_FLOAT, 0, 128);

            // Miss
            h.ctx.commands.reset();
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const missBits = snapshotArenaU32(h.ctx, mesh.denseCount);

            // The existing transform may quiet NaNs or propagate them across position.
            // Compare actual complete pipeline outputs rather than assuming input bits.
            // Hit
            h.ctx.commands.reset();
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const hitBits = snapshotArenaU32(h.ctx, mesh.denseCount);

            expect(Array.from(hitBits)).toEqual(Array.from(missBits));
            const stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.lookups).toBe(2);
            expect(stats.eligible).toBe(2);
            expect(stats.misses).toBe(1);
            expect(stats.hits).toBe(1);
            expect(stats.hitVertices).toBe(mesh.denseCount);
            expect(stats.copyBytes).toBe(mesh.denseCount * 72);
            expect(stats.missStoreBytes).toBe(mesh.denseCount * 72);
            expect(stats.currentEntries).toBe(1);
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("currentColor and currentNormal mutations invalidate disabled-attr keys with exact U32 bits", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            h.call("glColor4f", f32Bits(0), f32Bits(0.5), f32Bits(0.25), f32Bits(1));
            h.call("glNormal3f", f32Bits(0), f32Bits(1), f32Bits(0));
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);

            // Mutate +0 -> -0 on currentColor[0]
            h.call("glColor4f", 0x80000000, f32Bits(0.5), f32Bits(0.25), f32Bits(1));
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const afterColorBits = snapshotArenaU32(h.ctx, mesh.denseCount);
            expect(afterColorBits[4]).toBe(0x80000000);

            // Mutate currentNormal
            h.call("glNormal3f", f32Bits(1), f32Bits(0), f32Bits(0));
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const afterNormBits = snapshotArenaU32(h.ctx, mesh.denseCount);
            expect(afterNormBits[8]).toBe(f32Bits(1));

            const stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.misses).toBe(3);
            expect(stats.hits).toBe(0);
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("Data/SubData/Map epochs, mapped ineligible, min/count/offset/layout changes, and client-array ineligible", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            // 1. Initial miss
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 2. Hit
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 3. glBufferSubData -> miss
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 16, mesh.dataPtr);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 4. glBufferData -> miss
            h.call("glBufferData", GL_ARRAY_BUFFER, 4096, mesh.dataPtr, GL_STATIC_DRAW);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 5. Mapped VBO -> ineligible
            h.call("glMapBuffer", GL_ARRAY_BUFFER, GL_WRITE_ONLY);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            h.call("glUnmapBuffer", GL_ARRAY_BUFFER);
            // 6. Unmap bumped epoch -> miss
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 7. Offset change -> miss
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 16);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 8. Stride/size layout change -> miss
            h.call("glVertexPointer", 2, GL_FLOAT, 16, 16);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // 9. min change -> miss
            const shiftedIdx = h.alloc(64);
            h.writeU16(shiftedIdx, [1, 2, 3, 1, 3, 4, 2, 3, 4, 1, 2, 4, 1, 3, 2, 2, 4, 3]);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, shiftedIdx);
            // 10. Client array enabled -> ineligible
            h.call("glBindBuffer", GL_ARRAY_BUFFER, 0);
            h.call("glEnableClientState", GL_COLOR_ARRAY);
            h.call("glColorPointer", 4, GL_FLOAT, 0, mesh.dataPtr);
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);

            const stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.hits).toBe(1);
            expect(stats.misses).toBe(7);
            expect(stats.ineligible).toBe(1); // mapped draw is rejected before cache lookup
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("mutation of destination arena after cache copy does not corrupt retained cache payload", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            h.writeF32(mesh.dataPtr, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 48, mesh.dataPtr);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            // Mutate destination arena in place after miss store
            h.ctx.vertArena.data.fill(999, 0, mesh.denseCount * VERT_FLOATS);

            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            expect(h.ctx.vertArena.data[0]).toBe(1);
            expect(h.ctx.vertArena.data[1]).toBe(2);
            expect(h.ctx.vertArena.data[2]).toBe(3);

            // Mutate destination arena again after hit copy
            h.ctx.vertArena.data.fill(-777, 0, mesh.denseCount * VERT_FLOATS);
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            expect(h.ctx.vertArena.data[0]).toBe(1);
            expect(getRawBufferGatherDiagnostics(h.ctx)!.hits).toBe(2);
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("destination arena growth refreshes cached destination U32 view", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            const vals = [11, 22, 33, 44, 55, 66, 77, 88, 99, 101, 102, 103];
            h.writeF32(mesh.dataPtr, vals);
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 48, mesh.dataPtr);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            // First miss on initial arena buffer
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const oldBuf = h.ctx.vertArena.data.buffer;

            // Force vertArena growth by reserving beyond current capacity
            const growCount = (h.ctx.vertArena.data.length / VERT_FLOATS) + 64;
            h.ctx.vertArena.reserve(growCount);
            expect(h.ctx.vertArena.data.buffer).not.toBe(oldBuf);

            // Second key miss into grown destination arena + subsequent hit
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 12);
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const missBits = snapshotArenaU32(h.ctx, mesh.denseCount);

            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            const hitBits = snapshotArenaU32(h.ctx, mesh.denseCount);
            expect(Array.from(hitBits)).toEqual(Array.from(missBits));
            expect(hitBits[0]).toBe(f32Bits(44));
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });

    test("forced hash collisions resolve via full 44-word key comparison", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            _setGatherCacheHashOverrideForTest(0xdeadbeef);
            const h = createHarness();
            const mesh = setupDenseMesh(h);
            h.writeF32(mesh.dataPtr, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 72, mesh.dataPtr);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            // Entry A (offset 0)
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);

            // Entry B (offset 12) with identical forced hash
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 12);
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);

            // Hit A
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            expect(h.ctx.vertArena.data[0]).toBe(1);

            // Hit B
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 12);
            h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            expect(h.ctx.vertArena.data[0]).toBe(4);

            const stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.misses).toBe(2);
            expect(stats.hits).toBe(2);
        } finally {
            _setGatherCacheHashOverrideForTest(null);
            flags.__openglVboGatherCache = prev;
        }
    });

    test("bounded 4096-entry FIFO ring, 32 MiB wrap, oversized reject, and reset", () => {
        const flags = globalThis as any;
        const prev = flags.__openglVboGatherCache;
        try {
            flags.__openglVboGatherCache = true;
            const h = createHarness();
            setupDenseMesh(h);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

            const dst = new Float32Array(256);
            for (let i = 0; i < 4100; i++) {
                expect(tryCopyRawBufferGather(h.ctx, i, 1, dst, 0)).toBe(false);
                dst[0] = i + 1;
                storeRawBufferGather(h.ctx, dst, 0, 1);
            }

            // Oldest 4 entries (0..3) were FIFO-evicted; entry 4 and 4099 remain
            expect(tryCopyRawBufferGather(h.ctx, 0, 1, dst, 0)).toBe(false);
            expect(tryCopyRawBufferGather(h.ctx, 4, 1, dst, 0)).toBe(true);
            expect(dst[0]).toBe(5);
            expect(tryCopyRawBufferGather(h.ctx, 4099, 1, dst, 0)).toBe(true);
            expect(dst[0]).toBe(4100);

            let stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.currentEntries).toBe(4096);
            expect(stats.evictions).toBe(4);
            expect(stats.policy).toBe("fifo-ring");
            expect(stats.capacityBytes).toBe(32 * 1024 * 1024);

            // Oversized (> 32 MiB)
            expect(tryCopyRawBufferGather(h.ctx, 0, 500_000, dst, 0)).toBe(false);
            expect(getRawBufferGatherDiagnostics(h.ctx)!.oversized).toBe(1);

            // Ring wrap with large entries (~10 MiB each -> 4 entries wrap 32 MiB)
            resetRawBufferGatherCache(h.ctx);
            const bigVerts = 140_000; // 140000 * 72 = 10.08 MB
            const bigDst = new Float32Array(bigVerts * VERT_FLOATS);
            for (let i = 0; i < 4; i++) {
                expect(tryCopyRawBufferGather(h.ctx, i, bigVerts, bigDst, 0)).toBe(false);
                bigDst[0] = 100 + i;
                storeRawBufferGather(h.ctx, bigDst, 0, bigVerts);
            }
            stats = getRawBufferGatherDiagnostics(h.ctx)!;
            expect(stats.evictions).toBeGreaterThanOrEqual(1);
            expect(tryCopyRawBufferGather(h.ctx, 0, bigVerts, bigDst, 0)).toBe(false);
            expect(tryCopyRawBufferGather(h.ctx, 3, bigVerts, bigDst, 0)).toBe(true);
            expect(bigDst[0]).toBe(103);

            resetRawBufferGatherCache(h.ctx);
            expect(getRawBufferGatherDiagnostics(h.ctx)).toBeNull();
        } finally {
            flags.__openglVboGatherCache = prev;
        }
    });
});


test("raw cache copies preserve arbitrary U32 payload before downstream math", () => {
    const flags = globalThis as any;
    const prev = flags.__openglVboGatherCache;
    try {
        flags.__openglVboGatherCache = true;
        const h = createHarness();
        setupDenseMesh(h);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        const out = new Float32Array(4 * VERT_FLOATS);
        const words = new Uint32Array(out.buffer);
        expect(tryCopyRawBufferGather(h.ctx, 0, 4, out, 0)).toBe(false);
        const values = [0x80000000, 0x7faabbcc, 0x7fc01234, 0xff800001];
        for (let i = 0; i < words.length; i++) words[i] = values[i % values.length];
        const expected = new Uint32Array(words);
        storeRawBufferGather(h.ctx, out, 0, 4);
        words.fill(0);
        expect(tryCopyRawBufferGather(h.ctx, 0, 4, out, 0)).toBe(true);
        expect(Array.from(words)).toEqual(Array.from(expected));
    } finally { flags.__openglVboGatherCache = prev; }
});

test("cached raw attributes still run changed MVP and both units TexGen/RQ freshly", () => {
    const flags = globalThis as any;
    const prev = flags.__openglVboGatherCache;
    try {
        flags.__openglVboGatherCache = true;
        const h = createHarness();
        const mesh = setupDenseMesh(h);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        h.call("glActiveTexture", GL_TEXTURE0);
        h.call("glEnable", 0x0de1);
        h.call("glTexGeni", 0x2003, 0x2500, 0x2401);
        const plane = h.alloc(16);
        h.writeF32(plane, [1, 0, 0, 1]);
        h.call("glTexGenfv", 0x2003, 0x2501, plane);
        h.call("glEnable", 0x0c63);
        h.call("glActiveTexture", GL_TEXTURE1);
        h.call("glEnable", 0x8513);
        h.call("glTexGeni", 0x2002, 0x2500, 0x2401);
        h.call("glTexGenfv", 0x2002, 0x2501, plane);
        h.call("glEnable", 0x0c62);
        const draw = () => {
            h.ctx.commands.reset(); h.ctx.vertArena.reset();
            h.call("glDrawElements", GL_TRIANGLES, mesh.indexCount, GL_UNSIGNED_SHORT, mesh.idxPtr);
            return {
                vertices: snapshotArenaU32(h.ctx, mesh.denseCount),
                sideband: new Uint32Array(h.ctx.vertArena.cubeDirections!.buffer).slice(0, mesh.denseCount * 2),
            };
        };
        draw(); // seed RAW, before changing downstream state
        h.writeF32(plane, [0, 1, 0, 7]);
        h.call("glActiveTexture", GL_TEXTURE0);
        h.call("glTexGenfv", 0x2003, 0x2501, plane);
        h.call("glActiveTexture", GL_TEXTURE1);
        h.call("glTexGenfv", 0x2002, 0x2501, plane);
        h.call("glMatrixMode", 0x1700);
        h.call("glTranslatef", f32Bits(3), f32Bits(-1), f32Bits(2));
        const hit = draw();
        expect(getRawBufferGatherDiagnostics(h.ctx)!.hits).toBe(1);
        flags.__openglVboGatherCache = false;
        const ordinary = draw();
        expect(Array.from(hit.vertices)).toEqual(Array.from(ordinary.vertices));
        expect(Array.from(hit.sideband)).toEqual(Array.from(ordinary.sideband));
    } finally { flags.__openglVboGatherCache = prev; }
});

test("full precision epochs cannot alias on truncation of hash words", () => {
    const flags = globalThis as any;
    const prev = flags.__openglVboGatherCache;
    try {
        flags.__openglVboGatherCache = true;
        const h = createHarness();
        setupDenseMesh(h);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        const out = new Float32Array(4 * VERT_FLOATS);
        expect(tryCopyRawBufferGather(h.ctx, 0, 4, out, 0)).toBe(false);
        storeRawBufferGather(h.ctx, out, 0, 4);
        const bindings = peekBufferBindings(h.ctx)!;
        bindings.getAttributeBinding(0)!.contentEpoch += 0x100000000;
        expect(tryCopyRawBufferGather(h.ctx, 0, 4, out, 0)).toBe(false);
    } finally { flags.__openglVboGatherCache = prev; }
});

test("ring reuse never overwrites still discoverable cached payloads", () => {
    const flags = globalThis as any;
    const prev = flags.__openglVboGatherCache;
    try {
        flags.__openglVboGatherCache = true;
        const h = createHarness();
        setupDenseMesh(h);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        const out = new Float32Array(4096 * VERT_FLOATS);
        const words = new Uint32Array(out.buffer);
        let rng = 1234567;
        const next = () => (rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0);
        for (let i = 0; i < 1800; i++) {
            const id = next() % 600;
            const count = 1 + (id * 73) % 4096;
            const expected = (0x80000000 | id) >>> 0;
            const hit = tryCopyRawBufferGather(h.ctx, id, count, out, 0);
            if (hit) {
                expect(words[0]).toBe(expected);
                expect(words[count * VERT_FLOATS - 1]).toBe(expected);
            } else {
                words.fill(expected, 0, count * VERT_FLOATS);
                storeRawBufferGather(h.ctx, out, 0, count);
            }
        }
        expect(getRawBufferGatherDiagnostics(h.ctx)!.evictions).toBeGreaterThan(0);
    } finally { flags.__openglVboGatherCache = prev; }
});
