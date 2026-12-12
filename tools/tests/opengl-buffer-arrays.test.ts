import { peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { OpenGL32 } from "../../src/worker/modules/opengl32/index";
import { Process } from "../../src/worker/core/process";
import { MemoryAllocationError } from "../../src/worker/core/memory/allocation-error";
import { GL_BUFFER_CONSTANTS } from "../../src/worker/modules/opengl32/buffer-objects";
import { opengl32Module } from "../../src/worker/api/opengl32.api";
import {
    GL_COLOR_ARRAY, GL_COMPILE, GL_FLOAT, GL_INVALID_OPERATION, GL_NO_ERROR,
    GL_NORMAL_ARRAY, GL_T2F_C4UB_V3F, GL_TEXTURE0, GL_TEXTURE1,
    GL_TEXTURE_COORD_ARRAY, GL_TEXTURE_CUBE_MAP, GL_TRIANGLES,
    GL_UNSIGNED_BYTE, GL_UNSIGNED_SHORT, GL_VERTEX_ARRAY,
} from "../../src/worker/modules/opengl32/constants";

interface StubHarness {
    gl: OpenGL32;
    mem: Uint8Array;
    dv: DataView;
    call(name: string, ...args: number[]): number;
    writeF32(addr: number, vals: number[]): void;
    writeU32(addr: number, vals: number[]): void;
    writeU16(addr: number, vals: number[]): void;
    writeU8(addr: number, vals: number[]): void;
}

function createHarness(memSize = 1024 * 1024): StubHarness {
    const mem = new Uint8Array(memSize);
    const dv = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    let heapPtr = 0x20000;
    const allocations = new Map<number, number>();

    const dispatcher = new Proxy({}, {
        get: () => () => {},
    });

    const stubProcess = {
        getCurrentMemory: () => mem,
        memory: {
            alloc(size: number, _tag?: string, _hint?: number, align = 16): number {
                const mask = Math.max(1, align) - 1;
                const ptr = (heapPtr + mask) & ~mask;
                if (ptr + size > memSize) throw new MemoryAllocationError("OOM");
                heapPtr = ptr + size;
                allocations.set(ptr, size);
                return ptr;
            },
            free(ptr: number): void {
                allocations.delete(ptr >>> 0);
            },
        },
        addressSpace: {
            regionGeneration: 1,
            validateRange(ptr: number, size: number): boolean {
                return ptr >= 0x1000 && ptr + size <= memSize;
            },
            getRegion(addr: number): { perms: string } | null {
                return addr >= 0x1000 && addr < memSize ? { perms: "rwx" } : { perms: "noaccess" };
            },
        },
        dispatcher,
        getModule: () => undefined,
    } as unknown as Process;

    const gl = new OpenGL32();
    gl.initialize(stubProcess);

    return {
        gl,
        mem,
        dv,
        call(name: string, ...args: number[]): number {
            const fn = gl.exports[name];
            assert.ok(fn, `Missing export ${name}`);
            return fn(null as never, mem, args);
        },
        writeF32(addr: number, vals: number[]): void {
            for (let i = 0; i < vals.length; i++) dv.setFloat32(addr + i * 4, vals[i], true);
        },
        writeU32(addr: number, vals: number[]): void {
            for (let i = 0; i < vals.length; i++) dv.setUint32(addr + i * 4, vals[i], true);
        },
        writeU16(addr: number, vals: number[]): void {
            for (let i = 0; i < vals.length; i++) dv.setUint16(addr + i * 2, vals[i], true);
        },
        writeU8(addr: number, vals: number[]): void {
            for (let i = 0; i < vals.length; i++) mem[addr + i] = vals[i];
        },
    };
}

function snapshotArena(h: StubHarness): { verts: Float32Array; cmdCount: number } {
    const ctx = h.gl.getContext()!;
    const verts = new Float32Array(ctx.vertArena.used);
    verts.set(ctx.vertArena.data.subarray(0, ctx.vertArena.used));
    return { verts, cmdCount: ctx.commands.count };
}

describe("Stage 2A VBO -> CPU gather integration", () => {
    it("exposes all 22 ARB/core buffer functions and API descriptors without lazy state allocation", () => {
        const h = createHarness();
        assert.equal(h.gl.getBufferDiagnostics(), null);

        const expected = [
            "glBindBuffer", "glBindBufferARB",
            "glGenBuffers", "glGenBuffersARB",
            "glDeleteBuffers", "glDeleteBuffersARB",
            "glIsBuffer", "glIsBufferARB",
            "glBufferData", "glBufferDataARB",
            "glBufferSubData", "glBufferSubDataARB",
            "glGetBufferSubData", "glGetBufferSubDataARB",
            "glMapBuffer", "glMapBufferARB",
            "glUnmapBuffer", "glUnmapBufferARB",
            "glGetBufferParameteriv", "glGetBufferParameterivARB",
            "glGetBufferPointerv", "glGetBufferPointervARB",
        ];
        const apiNames = new Set(opengl32Module.functions.map((f) => f.name));
        for (const name of expected) {
            assert.equal(typeof h.gl.exports[name], "function", `Missing runtime export ${name}`);
            assert.ok(apiNames.has(name), `Missing API descriptor ${name}`);
        }
        // Client array calls without buffer API must not allocate WeakMap state.
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0x2000);
        assert.equal(h.gl.getBufferDiagnostics(), null);
    });

    it("VBO position offset 0 + client indices matches ordinary client path including NaN and -0", () => {
        const positions = [
            1, 2, 3,
            -0, 4, 5,
            Number.NaN, -1, 0.5,
        ];
        const indices = [2, 0, 1];

        const client = createHarness();
        client.writeF32(0x2000, positions);
        client.writeU16(0x3000, indices);
        client.call("glEnableClientState", GL_VERTEX_ARRAY);
        client.call("glVertexPointer", 3, GL_FLOAT, 0, 0x2000);
        client.call("glDrawElements", GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0x3000);
        const clientSnap = snapshotArena(client);

        const vbo = createHarness();
        vbo.writeF32(0x2000, positions);
        vbo.writeU16(0x3000, indices);
        vbo.call("glGenBuffers", 1, 0x4000);
        const bufId = vbo.dv.getUint32(0x4000, true);
        vbo.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, bufId);
        vbo.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, positions.length * 4, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        vbo.call("glEnableClientState", GL_VERTEX_ARRAY);
        vbo.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        vbo.call("glDrawElements", GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0x3000);
        const vboSnap = snapshotArena(vbo);

        assert.equal(vboSnap.cmdCount, clientSnap.cmdCount);
        assert.equal(vboSnap.verts.length, clientSnap.verts.length);
        assert.deepEqual(
            Array.from(new Uint32Array(vboSnap.verts.buffer)),
            Array.from(new Uint32Array(clientSnap.verts.buffer)),
            "all float payload bits, including NaN and signed zero, must match",
        );

        const diag = vbo.gl.getBufferDiagnostics()!;
        assert.equal(diag.drawCounters.vboDraws, 1);
        assert.equal(diag.drawCounters.vboVertices, 3);
        assert.equal(diag.drawCounters.clientIndexBytes, 6);
    });

    it("retains captured attribute buffer A after binding buffer B", () => {
        const h = createHarness();
        h.writeF32(0x2000, [10, 20, 30, 40, 50, 60, 70, 80, 90]);
        h.writeF32(0x2100, [-1, -2, -3, -4, -5, -6, -7, -8, -9]);

        h.call("glGenBuffers", 2, 0x4000);
        const bufA = h.dv.getUint32(0x4000, true);
        const bufB = h.dv.getUint32(0x4004, true);

        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, bufA);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 36, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        // Bind B after PointerA; source for vertex must remain A.
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, bufB);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 36, 0x2100, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);

        const ctx = h.gl.getContext()!;
        assert.equal(ctx.vertArena.data[0], 10);
        assert.equal(ctx.vertArena.data[1], 20);
        assert.equal(ctx.vertArena.data[2], 30);
    });

    it("handles mixed VBO/client attributes, two TexUnits R/Q sidebands, and BufferSubData updates", () => {
        const h = createHarness();
        h.writeF32(0x2000, [0, 0, 0, 1, 0, 0, 0, 1, 0]); // client positions
        h.writeF32(0x2200, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]); // TC0 4-comp in VBO
        h.writeF32(0x2400, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.1, 1.2, 1.3]); // TC1 4-comp in client

        h.call("glGenBuffers", 1, 0x4000);
        const tc0Buf = h.dv.getUint32(0x4000, true);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, tc0Buf);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 48, 0x2200, GL_BUFFER_CONSTANTS.DYNAMIC_DRAW);

        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 0);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0x2000);

        h.call("glClientActiveTexture", GL_TEXTURE0);
        h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, tc0Buf);
        h.call("glTexCoordPointer", 4, GL_FLOAT, 0, 0);

        h.call("glClientActiveTexture", GL_TEXTURE1);
        h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 0);
        h.call("glTexCoordPointer", 4, GL_FLOAT, 0, 0x2400);

        // Enable cube map on both units so sideband R and Q are gathered.
        h.call("glActiveTexture", GL_TEXTURE0);
        h.call("glEnable", GL_TEXTURE_CUBE_MAP);
        h.call("glActiveTexture", GL_TEXTURE1);
        h.call("glEnable", GL_TEXTURE_CUBE_MAP);

        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        const ctx = h.gl.getContext()!;
        assert.ok(ctx.vertArena.cubeDirections);
        assert.ok(ctx.vertArena.cubeQ);
        assert.equal(ctx.vertArena.cubeDirections[0], 3);
        assert.equal(ctx.vertArena.cubeQ[0], 4);
        assert.ok(Math.abs(ctx.vertArena.cubeDirections[1] - 0.3) < 1e-5);
        assert.ok(Math.abs(ctx.vertArena.cubeQ[1] - 0.4) < 1e-5);

        // Update TC0 via BufferSubData and verify next draw observes updated R/Q.
        h.writeF32(0x2600, [99, 88]);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, tc0Buf);
        h.call("glBufferSubData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 8, 8, 0x2600);
        const baseAfter = ctx.vertArena.used;
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        const dirOffset = (baseAfter / 18) * 2;
        assert.equal(ctx.vertArena.cubeDirections[dirOffset], 99);
        assert.equal(ctx.vertArena.cubeQ[dirOffset], 88);
    });

    it("supports VBO element buffer at offset 0 and rejects mapped element buffer", () => {
        const h = createHarness();
        h.writeF32(0x2000, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        h.writeU16(0x2100, [2, 1, 0]);

        h.call("glGenBuffers", 2, 0x4000);
        const vbo = h.dv.getUint32(0x4000, true);
        const ibo = h.dv.getUint32(0x4004, true);

        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 36, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER, ibo);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER, 6, 0x2100, GL_BUFFER_CONSTANTS.STATIC_DRAW);

        h.call("glDrawElements", GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0);
        const ctx = h.gl.getContext()!;
        assert.equal(ctx.vertArena.data[0], 7);
        assert.equal(ctx.vertArena.data[18], 4);
        assert.equal(ctx.vertArena.data[36], 1);

        // Mapped element buffer must fail with GL_INVALID_OPERATION.
        const mappedPtr = h.call("glMapBuffer", GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER, GL_BUFFER_CONSTANTS.READ_ONLY);
        assert.notEqual(mappedPtr, 0);
        h.call("glDrawElements", GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0);
        assert.equal(h.call("glGetError"), GL_INVALID_OPERATION);
        assert.equal(h.call("glUnmapBuffer", GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER), 1);
    });

    it("rejects mapped enabled attribute but allows disabled mapped attribute", () => {
        const h = createHarness();
        h.writeF32(0x2000, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        h.writeU8(0x2100, [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);

        h.call("glGenBuffers", 2, 0x4000);
        const posBuf = h.dv.getUint32(0x4000, true);
        const colBuf = h.dv.getUint32(0x4004, true);

        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, posBuf);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 36, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, colBuf);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 12, 0x2100, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glColorPointer", 4, GL_UNSIGNED_BYTE, 0, 0);

        // colBuf is mapped, but GL_COLOR_ARRAY is disabled -> draw succeeds.
        assert.notEqual(h.call("glMapBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, GL_BUFFER_CONSTANTS.WRITE_ONLY), 0);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        assert.equal(h.call("glGetError"), GL_NO_ERROR);

        // Enable GL_COLOR_ARRAY while mapped -> draw fails with GL_INVALID_OPERATION.
        h.call("glEnableClientState", GL_COLOR_ARRAY);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        assert.equal(h.call("glGetError"), GL_INVALID_OPERATION);
        assert.equal(h.call("glUnmapBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER), 1);
    });

    it("captures VBO binding for interleaved arrays and updates only updated formats", () => {
        const h = createHarness();
        // GL_T2F_C4UB_V3F: 2 floats TC, 4 ubytes color, 3 floats pos = 24 bytes/vert.
        for (let i = 0; i < 3; i++) {
            const base = 0x2000 + i * 24;
            h.writeF32(base, [0.25 * (i + 1), 0.5]);
            h.writeU8(base + 8, [255, 128, 0, 255]);
            h.writeF32(base + 12, [i + 1, i + 2, i + 3]);
        }
        h.call("glGenBuffers", 1, 0x4000);
        const vbo = h.dv.getUint32(0x4000, true);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 72, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glInterleavedArrays", GL_T2F_C4UB_V3F, 0, 0);

        const diag = h.gl.getBufferDiagnostics()!;
        assert.equal(diag.attributeBindings[0], vbo);
        assert.equal(diag.attributeBindings[1], vbo);
        assert.equal(diag.attributeBindings[2], undefined);
        assert.equal(diag.attributeBindings[3], vbo);

        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        const ctx = h.gl.getContext()!;
        assert.equal(ctx.vertArena.data[0], 1);
        assert.equal(ctx.vertArena.data[11], 0.25);
    });

    it("bypasses CVA cache for VBO slots so BufferSubData updates are visible", () => {
        const h = createHarness();
        h.writeF32(0x2000, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        h.call("glGenBuffers", 1, 0x4000);
        const vbo = h.dv.getUint32(0x4000, true);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 36, 0x2000, GL_BUFFER_CONSTANTS.DYNAMIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        h.call("glLockArraysEXT", 0, 3);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        const ctx = h.gl.getContext()!;
        assert.equal(ctx.vertArena.data[0], 1);

        h.writeF32(0x2100, [42, 43, 44]);
        h.call("glBufferSubData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 0, 12, 0x2100);
        const baseAfter = ctx.vertArena.used;
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        assert.equal(ctx.vertArena.data[baseAfter], 42);
        h.call("glUnlockArraysEXT");
    });

    it("rejects VBO source bounds overflow with GL_INVALID_OPERATION", () => {
        const h = createHarness();
        h.writeF32(0x2000, [1, 2, 3, 4, 5, 6]); // only 2 vertices (24 bytes)
        h.call("glGenBuffers", 1, 0x4000);
        const vbo = h.dv.getUint32(0x4000, true);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 24, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        assert.equal(h.call("glGetError"), GL_INVALID_OPERATION);
    });

    it("executes all buffer API commands immediately inside GL_COMPILE without recording", () => {
        const h = createHarness();
        h.writeF32(0x2000, [1, 2, 3]);
        h.call("glNewList", 1, GL_COMPILE);
        h.call("glGenBuffersARB", 1, 0x4000);
        const vbo = h.dv.getUint32(0x4000, true);
        assert.notEqual(vbo, 0);
        h.call("glBindBufferARB", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, vbo);
        assert.equal(h.call("glIsBufferARB", vbo), 1);
        h.call("glBufferDataARB", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 12, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glGetBufferParameterivARB", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, GL_BUFFER_CONSTANTS.BUFFER_SIZE, 0x4010);
        assert.equal(h.dv.getInt32(0x4010, true), 12);
        h.call("glEndList");

        const ctx = h.gl.getContext()!;
        assert.equal(ctx.displayLists.get(1)?.commands.length ?? 0, 0);
    });
});


it("equal-size BufferData reuse invalidates raw cache while preserving queued converted vertices", () => {
    const flags = globalThis as any;
    const previousReuse = flags.__openglVboReuseDataStore;
    const previousCache = flags.__openglVboGatherCache;
    try {
        flags.__openglVboReuseDataStore = true;
        flags.__openglVboGatherCache = true;
        const h = createHarness();
        h.writeF32(0x2000, [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
        h.writeU16(0x3000, [0, 1, 2, 2, 1, 3]);
        h.call("glBindBuffer", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 11);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 48, 0x2000, GL_BUFFER_CONSTANTS.STATIC_DRAW);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        const ctx = h.gl.getContext()!;
        h.call("glDrawElements", GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 0x3000);
        h.call("glDrawElements", GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 0x3000);
        assert.equal(h.gl.getBufferDiagnostics()!.gatherCache!.hits, 1);
        const object = peekBufferBindings(ctx)!.getAttributeBinding(0)!;
        const data = object.data;
        h.writeF32(0x2000, [3, 0, 0]);
        h.call("glBufferData", GL_BUFFER_CONSTANTS.ARRAY_BUFFER, 48, 0x2000, GL_BUFFER_CONSTANTS.DYNAMIC_DRAW);
        assert.equal(object.data, data);
        assert.equal(ctx.vertArena.data[0], 0); // previous draw owns its converted values
        ctx.commands.reset(); ctx.vertArena.reset();
        h.call("glDrawElements", GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 0x3000);
        assert.equal(ctx.vertArena.data[0], 3);
        assert.equal(h.gl.getBufferDiagnostics()!.gatherCache!.misses, 2);
        assert.equal(h.gl.getBufferDiagnostics()!.counters.reusedUploads, 1);
    } finally {
        flags.__openglVboReuseDataStore = previousReuse;
        flags.__openglVboGatherCache = previousCache;
    }
});
