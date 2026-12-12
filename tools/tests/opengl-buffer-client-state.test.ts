import type { WriteBufHandler } from "../../src/worker/core/thunking/thunk-dispatcher";
import { recordDenseBufferCensus, getDenseBufferCensus } from "../../src/worker/modules/opengl32/buffer-census";
import { describe, expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32/index";
import { getBufferDiagnostics, isBufferFeatureActive, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import {
    GL_COLOR_ARRAY, GL_COMPILE, GL_COMPILE_AND_EXECUTE,
    GL_EXTENSIONS, GL_FALSE, GL_FLOAT, GL_INVALID_ENUM, GL_INVALID_VALUE, GL_INVALID_OPERATION, GL_MODELVIEW, GL_NORMAL_ARRAY,
    GL_PACK_ALIGNMENT, GL_PACK_ROW_LENGTH, GL_TEXTURE0, GL_TEXTURE1, GL_TEXTURE_2D,
    GL_TEXTURE_COORD_ARRAY, GL_TRIANGLES, GL_TRUE, GL_UNPACK_ALIGNMENT, GL_UNSIGNED_BYTE,
    GL_VERTEX_ARRAY,
} from "../../src/worker/modules/opengl32/constants";

const GL_ARRAY_BUFFER = 0x8892;
const GL_ELEMENT_ARRAY_BUFFER = 0x8893;

const GL_CLIENT_PIXEL_STORE_BIT = 0x00000001;
const GL_CLIENT_VERTEX_ARRAY_BIT = 0x00000002;
const GL_STACK_OVERFLOW = 0x0503;
const GL_STACK_UNDERFLOW = 0x0504;
const GL_CLIENT_ATTRIB_STACK_DEPTH = 0x0BB1;
const GL_MAX_CLIENT_ATTRIB_STACK_DEPTH = 0x0D3B;
const GL_ARRAY_BUFFER_BINDING = 0x8894;
const GL_ELEMENT_ARRAY_BUFFER_BINDING = 0x8895;
const GL_VERTEX_ARRAY_BUFFER_BINDING = 0x8896;
const GL_NORMAL_ARRAY_BUFFER_BINDING = 0x8897;
const GL_COLOR_ARRAY_BUFFER_BINDING = 0x8898;
const GL_TEXTURE_COORD_ARRAY_BUFFER_BINDING = 0x889A;
const GL_VERTEX_ARRAY_POINTER = 0x808E;
const GL_NORMAL_ARRAY_POINTER = 0x808F;
const GL_COLOR_ARRAY_POINTER = 0x8090;
const GL_TEXTURE_COORD_ARRAY_POINTER = 0x8092;
const GL_STATIC_DRAW = 0x88E4;
const GL_TEXTURE_CUBE_MAP = 0x8513;

function f32Bits(v: number): number {
    const buf = new ArrayBuffer(4);
    new Float32Array(buf)[0] = v;
    return new Uint32Array(buf)[0] >>> 0;
}

function createHarness(
    registerWriteBufferFunction?: (dll: string, name: string, argCount: number, handler: WriteBufHandler) => void,
) {
    const mem = new Uint8Array(256 * 1024);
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
            registerWriteBufferFunction,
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
    const readU32 = (ptr: number) => dv.getUint32(ptr, true);
    const readF32 = (ptr: number) => dv.getFloat32(ptr, true);
    const readF64 = (ptr: number) => dv.getFloat64(ptr, true);
    const readCString = (ptr: number) => {
        let out = "";
        for (let i = ptr; mem[i] !== 0 && i < mem.length; i++) out += String.fromCharCode(mem[i]);
        return out;
    };
    return { glMod, ctx, mem, dv, call, writeF32, readU32, readF32, readF64, readCString, alloc: process.memory.alloc };
}

test("buffer bindings drain in order with array pointers and execute during list compilation", () => {
    const flags = globalThis as { __openglVboEnabled?: boolean; __openglVboBindWbuf?: boolean };
    const saved = [flags.__openglVboEnabled, flags.__openglVboBindWbuf] as const;
    const ring = new Map<string, { size: number; handle: WriteBufHandler }>();
    try {
        flags.__openglVboEnabled = true;
        flags.__openglVboBindWbuf = false;
        const register = (_dll: string, name: string, size: number, handle: WriteBufHandler) =>
            ring.set(name, { size, handle });
        createHarness(register);
        expect(ring.has("glBindBuffer")).toBe(false);
        expect(ring.has("glBindBufferARB")).toBe(false);
        flags.__openglVboBindWbuf = true;
        const h = createHarness(register);
        const words = new Uint32Array(h.mem.buffer);
        const drain = (name: string, ...args: number[]) => {
            const entry = ring.get(name)!;
            expect(entry.size).toBe(args.length);
            words.set(args);
            entry.handle(h.mem, words, 0);
        };

        const list = h.call("glGenLists", 1);
        h.call("glNewList", list, GL_COMPILE);
        drain("glBindBufferARB", GL_ARRAY_BUFFER, 1);
        drain("glVertexPointer", 3, GL_FLOAT, 0, 0);
        drain("glBindBuffer", GL_ARRAY_BUFFER, 2);
        drain("glBindBuffer", 0xFFFF, 3);
        expect(h.call("glGetError")).toBe(GL_INVALID_ENUM);
        expect(h.ctx.compilingCommands).toEqual([]);
        h.call("glEndList");

        const bindings = peekBufferBindings(h.ctx)!;
        expect(bindings.getAttributeBinding(0)?.name).toBe(1);
        expect(bindings.getBinding(GL_ARRAY_BUFFER)?.name).toBe(2);
        h.call("glCallList", list);
        expect(bindings.getAttributeBinding(0)?.name).toBe(1);
        expect(bindings.getBinding(GL_ARRAY_BUFFER)?.name).toBe(2);
    } finally {
        [flags.__openglVboEnabled, flags.__openglVboBindWbuf] = saved;
    }
});

describe("opengl32 Stage 2B client state, queries, and VBO list snapshots", () => {
    test("ClientAttribStack retains deleted buffer data, preserves identity on name reuse, and handles masks/errors", () => {
        const h = createHarness();
        const bufPtr = h.alloc(16);
        h.call("glGenBuffers", 2, bufPtr);
        const bufA = h.readU32(bufPtr);
        const bufB = h.readU32(bufPtr + 4);

        const dataA = h.alloc(32);
        h.writeF32(dataA, [1, 2, 3, 4, 5, 6]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, bufA);
        h.call("glBufferData", GL_ARRAY_BUFFER, 24, dataA, GL_STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        h.call("glPixelStorei", GL_PACK_ALIGNMENT, 2);

        h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);

        const dataB = h.alloc(32);
        h.writeF32(dataB, [9, 8, 7, 6, 5, 4]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, bufB);
        h.call("glBufferData", GL_ARRAY_BUFFER, 24, dataB, GL_STATIC_DRAW);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 12);
        h.call("glPixelStorei", GL_PACK_ALIGNMENT, 8);

        // Delete A while it is retained on the client attrib stack.
        const delPtr = h.alloc(4);
        h.dv.setUint32(delPtr, bufA, true);
        h.call("glDeleteBuffers", 1, delPtr);
        expect(h.call("glIsBuffer", bufA)).toBe(GL_FALSE);

        // Reusing name A creates a distinct buffer object; pop must restore original A object.
        const dataA2 = h.alloc(16);
        h.writeF32(dataA2, [99, 99, 99, 99]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, bufA);
        h.call("glBufferData", GL_ARRAY_BUFFER, 16, dataA2, GL_STATIC_DRAW);

        h.call("glPopClientAttrib");
        expect(h.ctx.vertexArray.pointer).toBe(0);
        expect(h.ctx.packAlignment).toBe(8); // pixel bit was not pushed

        const vboA = peekBufferBindings(h.ctx)!.getAttributeBinding(0)!;
        expect(vboA).not.toBeNull();
        expect(vboA.deleted).toBe(true);
        expect(new Float32Array(vboA.data.buffer, vboA.data.byteOffset, 3)).toEqual(new Float32Array([1, 2, 3]));
        expect(h.call("glIsBuffer", bufA)).toBe(GL_TRUE); // name A refers to the new object, not popped zombie

        // Pixel bit mask push/pop
        h.call("glPixelStorei", GL_PACK_ROW_LENGTH, 64);
        h.call("glPixelStorei", GL_UNPACK_ALIGNMENT, 1);
        h.call("glPushClientAttrib", GL_CLIENT_PIXEL_STORE_BIT);
        h.call("glPixelStorei", GL_PACK_ROW_LENGTH, 128);
        h.call("glPixelStorei", GL_UNPACK_ALIGNMENT, 8);
        h.call("glPopClientAttrib");
        expect(h.ctx.packRowLength).toBe(64);
        expect(h.ctx.unpackAlignment).toBe(1);

        // Underflow, overflow, and Begin/End errors
        h.call("glPopClientAttrib");
        expect(h.call("glGetError")).toBe(GL_STACK_UNDERFLOW);
        for (let i = 0; i < 16; i++) h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);
        expect(h.call("glGetError")).toBe(0);
        h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);
        expect(h.call("glGetError")).toBe(GL_STACK_OVERFLOW);
        for (let i = 0; i < 16; i++) h.call("glPopClientAttrib");

        h.call("glBegin", GL_TRIANGLES);
        h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);
        expect(h.call("glGetError")).toBe(GL_INVALID_OPERATION);
        h.call("glPopClientAttrib");
        expect(h.call("glGetError")).toBe(GL_INVALID_OPERATION);
        h.call("glEnd");
    });

    test("Legacy PushClientAttrib without buffer APIs does not allocate VBO state and extensions stay unchanged", () => {
        const h = createHarness();
        expect(isBufferFeatureActive(h.ctx)).toBe(false);
        h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);
        h.call("glPopClientAttrib");
        expect(peekBufferBindings(h.ctx)).toBeNull();
        expect(getBufferDiagnostics(h.ctx)).toBeNull();

        const extPtr = h.call("glGetString", GL_EXTENSIONS);
        const ext = h.readCString(extPtr);
        expect(ext).not.toContain("GL_ARB_vertex_buffer_object");
    });

    test("Buffer/stack queries convert across all 4 Get types and glGetPointerv validates guest writes", () => {
        const h = createHarness();
        const out = h.alloc(16);

        const ids = h.alloc(8);
        h.call("glGenBuffers", 2, ids);
        const b1 = h.readU32(ids);
        const b2 = h.readU32(ids + 4);

        h.call("glBindBuffer", GL_ARRAY_BUFFER, b1);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0x40);
        h.call("glClientActiveTexture", GL_TEXTURE1);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, b2);
        h.call("glTexCoordPointer", 4, GL_FLOAT, 0, 0x80);
        h.call("glBindBuffer", GL_ELEMENT_ARRAY_BUFFER, b1);
        h.call("glPushClientAttrib", GL_CLIENT_VERTEX_ARRAY_BIT);

        h.call("glGetIntegerv", GL_VERTEX_ARRAY_BUFFER_BINDING, out);
        expect(h.readU32(out)).toBe(b1);
        h.call("glGetFloatv", GL_TEXTURE_COORD_ARRAY_BUFFER_BINDING, out);
        expect(h.readF32(out)).toBe(b2);
        h.call("glGetDoublev", GL_ELEMENT_ARRAY_BUFFER_BINDING, out);
        expect(h.readF64(out)).toBe(b1);
        h.call("glGetIntegerv", GL_CLIENT_ATTRIB_STACK_DEPTH, out);
        expect(h.readU32(out)).toBe(1);
        h.call("glGetIntegerv", GL_MAX_CLIENT_ATTRIB_STACK_DEPTH, out);
        expect(h.readU32(out)).toBe(16);
        h.call("glGetIntegerv", GL_ARRAY_BUFFER_BINDING, out);
        expect(h.readU32(out)).toBe(b2);
        h.call("glGetIntegerv", GL_NORMAL_ARRAY_BUFFER_BINDING, out);
        expect(h.readU32(out)).toBe(0);
        h.call("glGetIntegerv", GL_COLOR_ARRAY_BUFFER_BINDING, out);
        expect(h.readU32(out)).toBe(0);

        // Booleanv writes 1 byte only and preserves adjacent bytes
        h.mem[out] = 0x55;
        h.mem[out + 1] = 0xAA;
        h.call("glGetBooleanv", GL_ARRAY_BUFFER_BINDING, out);
        expect(h.mem[out]).toBe(1);
        expect(h.mem[out + 1]).toBe(0xAA);

        // glGetPointerv returns original offset/pointer
        h.call("glGetPointerv", GL_VERTEX_ARRAY_POINTER, out);
        expect(h.readU32(out)).toBe(0x40);
        h.call("glGetPointerv", GL_TEXTURE_COORD_ARRAY_POINTER, out);
        expect(h.readU32(out)).toBe(0x80);

        // Checked guest write rejects OOB
        expect(() => h.call("glGetPointerv", GL_NORMAL_ARRAY_POINTER, h.mem.length - 2)).toThrow();

        h.call("glPopClientAttrib");
        expect(h.glMod.getBufferDiagnostics()?.scope).toBe("singleContext/noAB2");
    });

    test("Display list snapshots VBO/client arrays at compile call, applies MVP and disabled attrs at CallList", () => {
        const h = createHarness();
        const bufPtr = h.alloc(4);
        h.call("glGenBuffers", 1, bufPtr);
        const vbo = h.readU32(bufPtr);

        const verts = h.alloc(64);
        h.writeF32(verts, [
            0, 0, 0,
            1, 0, 0,
            0, 1, 0,
        ]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_ARRAY_BUFFER, 36, verts, GL_STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        const listId = h.call("glGenLists", 1);
        h.call("glNewList", listId, GL_COMPILE);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);

        // Mutate VBO BEFORE glEndList — earlier recorded draw must retain old vertices
        const mut = h.alloc(36);
        h.writeF32(mut, [9, 9, 9, 9, 9, 9, 9, 9, 9]);
        h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 36, mut);
        h.call("glEndList");

        // Mutate VBO AFTER glEndList too
        h.writeF32(mut, [7, 7, 7, 7, 7, 7, 7, 7, 7]);
        h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 36, mut);

        // Disabled color/normal inherit call-time current values; MVP applies at CallList
        h.call("glColor4f", f32Bits(0.25), f32Bits(0.5), f32Bits(0.75), f32Bits(1));
        h.call("glNormal3f", f32Bits(0), f32Bits(1), f32Bits(0));
        h.call("glMatrixMode", GL_MODELVIEW);
        h.call("glLoadIdentity");
        h.call("glTranslatef", f32Bits(10), f32Bits(20), f32Bits(0));

        h.ctx.commands.reset();
        h.ctx.vertArena.reset();
        h.call("glCallList", listId);

        expect(h.ctx.commands.count).toBeGreaterThan(0);
        expect(h.ctx.currentColor[0]).toBeCloseTo(0.25, 5);
        expect(h.ctx.currentNormal[1]).toBeCloseTo(1, 5);
        // Check first emitted vertex position was translated by (10, 20, 0) from original (0, 0, 0)
        const arena = h.ctx.vertArena.data;
        expect(arena[0]).toBeCloseTo(10, 5);
        expect(arena[1]).toBeCloseTo(20, 5);
        expect(arena[4]).toBeCloseTo(0.25, 5);
    });

    test("Display list captures two TC arrays R/Q when Cube/2D are OFF at compile, then replays with Cube ON", () => {
        const h = createHarness();
        const ids = h.alloc(4);
        h.call("glGenBuffers", 1, ids);
        const vbo = h.readU32(ids);

        const tcData = h.alloc(128);
        // 3 vertices * 4 floats for unit 0, followed by 3 vertices * 4 floats for unit 1
        h.writeF32(tcData, [
            0.1, 0.2, 0.3, 2.0,
            0.4, 0.5, 0.6, 3.0,
            0.7, 0.8, 0.9, 4.0,
            1.0, 2.0, 3.0, 5.0,
            1.1, 2.1, 3.1, 6.0,
            1.2, 2.2, 3.2, 7.0,
        ]);
        const posData = h.alloc(64);
        h.writeF32(posData, [0, 0, 0, 1, 0, 0, 0, 1, 0]);

        h.call("glBindBuffer", GL_ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_ARRAY_BUFFER, 96, tcData, GL_STATIC_DRAW);

        h.call("glClientActiveTexture", GL_TEXTURE0);
        h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
        h.call("glTexCoordPointer", 4, GL_FLOAT, 0, 0);

        h.call("glClientActiveTexture", GL_TEXTURE1);
        h.call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
        h.call("glTexCoordPointer", 4, GL_FLOAT, 0, 48);

        h.call("glBindBuffer", GL_ARRAY_BUFFER, 0);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, posData);

        const listId = h.call("glGenLists", 1);
        h.call("glNewList", listId, GL_COMPILE);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        h.call("glEndList");

        // Enable cube map on unit 0 and 2D on unit 1 only at replay time
        h.call("glActiveTexture", GL_TEXTURE0);
        h.call("glEnable", GL_TEXTURE_CUBE_MAP);
        h.call("glActiveTexture", GL_TEXTURE1);
        h.call("glEnable", GL_TEXTURE_2D);

        h.ctx.commands.reset();
        h.ctx.vertArena.reset();
        h.call("glCallList", listId);

        expect(h.ctx.commands.count).toBeGreaterThan(0);
        expect(h.ctx.vertArena.cubeDirections).not.toBeNull();
        expect(h.ctx.vertArena.cubeDirections![0]).toBeCloseTo(0.3, 5);
        // Unit 1 is projective 2D: the final sideband carries Q, not cube R.
        expect(h.ctx.currentTexCoord[1][2]).toBeCloseTo(3.2, 5);
        expect(h.ctx.vertArena.cubeDirections![1]).toBeCloseTo(5.0, 5);
        expect(h.ctx.vertArena.cubeQ).not.toBeNull();
        expect(h.ctx.vertArena.cubeQ![0]).toBeCloseTo(2.0, 5);
        expect(h.ctx.vertArena.cubeQ![1]).toBeCloseTo(5.0, 5);
    });

    test("glArrayElement inside and outside glBegin in display list and COMPILE_AND_EXECUTE", () => {
        const h = createHarness();
        const ids = h.alloc(4);
        h.call("glGenBuffers", 1, ids);
        const vbo = h.readU32(ids);

        const data = h.alloc(64);
        h.writeF32(data, [
            1, 2, 3,
            4, 5, 6,
            7, 8, 9,
        ]);
        const cols = h.alloc(64);
        h.writeF32(cols, [
            0.2, 0.4, 0.6, 1.0,
            0.1, 0.2, 0.3, 1.0,
            0.8, 0.7, 0.6, 1.0,
        ]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_ARRAY_BUFFER, 36, data, GL_STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, 0);
        h.call("glEnableClientState", GL_COLOR_ARRAY);
        h.call("glColorPointer", 4, GL_FLOAT, 0, cols);

        const listId = h.call("glGenLists", 1);
        h.call("glNewList", listId, GL_COMPILE);
        // Outside glBegin: updates currentColor only, no vertex emitted
        h.call("glArrayElement", 2);
        h.call("glDisableClientState", GL_COLOR_ARRAY);
        h.call("glBegin", GL_TRIANGLES);
        h.call("glArrayElement", 0);
        h.call("glArrayElement", 1);
        h.call("glArrayElement", 2);
        h.call("glEnd");
        h.call("glEndList");

        h.ctx.commands.reset();
        h.ctx.vertArena.reset();
        h.call("glCallList", listId);

        expect(h.ctx.commands.count).toBeGreaterThan(0);
        expect(h.ctx.currentColor[0]).toBeCloseTo(0.8, 5);
        expect(h.ctx.vertArena.data[0]).toBeCloseTo(1, 5);
        expect(h.ctx.vertArena.data[4]).toBeCloseTo(0.8, 5);

        // Direct glArrayElement outside glBegin updates currentColor without emitting a vertex
        h.call("glEnableClientState", GL_COLOR_ARRAY);
        const prevImmediateCount = h.ctx.immediateFlatCount;
        h.call("glArrayElement", 1);
        expect(h.ctx.immediateFlatCount).toBe(prevImmediateCount);
        expect(h.ctx.currentColor[0]).toBeCloseTo(0.1, 5);

        // COMPILE_AND_EXECUTE executes draw immediately and records
        const list2 = h.call("glGenLists", 1);
        h.ctx.commands.reset();
        h.call("glNewList", list2, GL_COMPILE_AND_EXECUTE);
        h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
        h.call("glEndList");
        expect(h.ctx.commands.count).toBeGreaterThan(0);
    });

    test("Element buffer indexed draw in display list captures snapshot at compile time", () => {
        const h = createHarness();
        const ids = h.alloc(8);
        h.call("glGenBuffers", 2, ids);
        const vbo = h.readU32(ids);
        const ebo = h.readU32(ids + 4);

        const verts = h.alloc(64);
        h.writeF32(verts, [0, 0, 0, 2, 0, 0, 0, 2, 0]);
        h.call("glBindBuffer", GL_ARRAY_BUFFER, vbo);
        h.call("glBufferData", GL_ARRAY_BUFFER, 36, verts, GL_STATIC_DRAW);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);

        const idxPtr = h.alloc(4);
        h.mem[idxPtr] = 2;
        h.mem[idxPtr + 1] = 1;
        h.mem[idxPtr + 2] = 0;
        h.call("glBindBuffer", GL_ELEMENT_ARRAY_BUFFER, ebo);
        h.call("glBufferData", GL_ELEMENT_ARRAY_BUFFER, 3, idxPtr, GL_STATIC_DRAW);

        const listId = h.call("glGenLists", 1);
        h.call("glNewList", listId, GL_COMPILE);
        h.call("glDrawElements", GL_TRIANGLES, 3, GL_UNSIGNED_BYTE, 0);
        h.call("glEndList");

        h.ctx.commands.reset();
        h.ctx.vertArena.reset();
        h.call("glCallList", listId);
        expect(h.ctx.vertArena.data[0]).toBeCloseTo(0, 5);
        expect(h.ctx.vertArena.data[1]).toBeCloseTo(2, 5);
    });
});


describe("private VBO diagnostic gates and bounded metadata census", () => {
    test("extension is absent by default and requires one current context", () => {
        const flags = globalThis as any;
        const previous = flags.__openglVboEnabled;
        try {
            flags.__openglVboEnabled = false;
            const off = createHarness();
            expect(off.readCString(off.call("glGetString", GL_EXTENSIONS))).not.toContain("GL_ARB_vertex_buffer_object");
            flags.__openglVboEnabled = true;
            const absent = createHarness();
            expect(absent.readCString(absent.call("glGetString", GL_EXTENSIONS))).not.toContain("GL_ARB_vertex_buffer_object");
            const on = createHarness();
            const wgl = (on.glMod as any).wgl;
            wgl.contexts.set(1, {}); wgl.currentHglrc = 1;
            expect(on.readCString(on.call("glGetString", GL_EXTENSIONS))).toContain("GL_ARB_vertex_buffer_object");
        } finally { flags.__openglVboEnabled = previous; }
    });

    test("metadata reuse respects writes, range, layout, constants and frame identity", () => {
        const flags = globalThis as any;
        const previous = flags.__openglVboCensus;
        try {
            flags.__openglVboCensus = true;
            const h = createHarness();
            h.call("glBindBuffer", GL_ARRAY_BUFFER, 1);
            h.call("glBufferData", GL_ARRAY_BUFFER, 1024, 0, GL_STATIC_DRAW);
            h.call("glEnableClientState", GL_VERTEX_ARRAY);
            h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            h.ctx.frameId++;
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            const data = h.alloc(4);
            h.call("glBufferSubData", GL_ARRAY_BUFFER, 0, 4, data);
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            h.ctx.currentColor[0] = -0;
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            h.ctx.vertexArray.stride = 16;
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            recordDenseBufferCensus(h.ctx, 1, 4, 6);
            const stats = getDenseBufferCensus(h.ctx)!;
            expect(stats.hitDraws).toBe(2);
            expect(stats.hitGatherBytes).toBe(2 * 4 * 72);
            expect(stats.sameFrameHits).toBe(1);
            expect(stats.acrossFrameHits).toBe(1);
            expect(stats.misses).toBe(5);
            expect(stats.modelBytes).toBe(5 * 4 * 72);
            expect(stats.metadataOnly).toBe(true);
            h.call("glEnableClientState", GL_COLOR_ARRAY);
            h.call("glBindBuffer", GL_ARRAY_BUFFER, 0);
            h.call("glColorPointer", 4, GL_FLOAT, 0, data);
            recordDenseBufferCensus(h.ctx, 0, 4, 6);
            expect(getDenseBufferCensus(h.ctx)!.mixedSourceDraws).toBe(1);
            expect(getBufferDiagnostics(h.ctx)!.counters.nullDataUploads).toBe(1);
        } finally { flags.__openglVboCensus = previous; }
    });
});


test("list draw snapshot rejects invalid and oversized inputs before scratch allocation", () => {
    const h = createHarness();
    h.call("glBindBuffer", GL_ARRAY_BUFFER, 1);
    const list = h.call("glGenLists", 1);
    h.call("glNewList", list, GL_COMPILE);
    h.call("glDrawArrays", GL_TRIANGLES, 0, -1);
    expect(h.call("glGetError")).toBe(GL_INVALID_VALUE);
    h.call("glDrawArrays", GL_TRIANGLES, -1, 3);
    expect(h.call("glGetError")).toBe(GL_INVALID_VALUE);
    h.call("glDrawArrays", 100, 0, 3);
    expect(h.call("glGetError")).toBe(GL_INVALID_ENUM);
    h.call("glDrawArrays", GL_TRIANGLES, 0, 0x7fffffff);
    expect(h.call("glGetError")).toBe(0x0505);
    expect(h.ctx.compilingCommands.length).toBe(0);
    h.call("glBegin", GL_TRIANGLES);
    h.call("glDrawArrays", GL_TRIANGLES, 0, 3);
    expect(h.call("glGetError")).toBe(GL_INVALID_OPERATION);
    h.call("glEnd"); h.call("glEndList");
});

test("metadata census enforces entry and modeled byte limits without touching source bytes", () => {
    const flags = globalThis as any;
    const previous = flags.__openglVboCensus;
    try {
        flags.__openglVboCensus = true;
        const h = createHarness();
        h.call("glBindBuffer", GL_ARRAY_BUFFER, 1);
        h.call("glEnableClientState", GL_VERTEX_ARRAY);
        h.call("glVertexPointer", 3, GL_FLOAT, 0, 0);
        // Metadata helper deliberately reads no source payload; callers validate draws first.
        for (let i = 0; i < 4100; i++) recordDenseBufferCensus(h.ctx, i, 1, 3);
        recordDenseBufferCensus(h.ctx, 0, 1024 * 1024, 3 * 1024 * 1024);
        const s = getDenseBufferCensus(h.ctx)!;
        expect(s.entries).toBe(4096);
        expect(s.evictions).toBe(4);
        expect(s.oversized).toBe(1);
        expect(s.modelBytes).toBeLessThanOrEqual(s.maxModelBytes);
        flags.__openglVboCensus = false;
        recordDenseBufferCensus(h.ctx, 5, 1, 3);
        expect(getDenseBufferCensus(h.ctx)!.calls).toBe(4101);
    } finally { flags.__openglVboCensus = previous; }
});

test("private VBO replay getter requires explicit flag and one current context", () => {
    const flags = globalThis as any;
    const previous = flags.__openglVboReplayProbe;
    try {
        const h = createHarness();
        h.call("glBindBuffer", GL_ARRAY_BUFFER, 1);
        flags.__openglVboReplayProbe = false;
        expect(h.glMod.getVboProbeBindings()).toBeNull();
        flags.__openglVboReplayProbe = true;
        expect(h.glMod.getVboProbeBindings()).toBeNull();
        const wgl = (h.glMod as any).wgl;
        wgl.contexts.set(1, {}); wgl.currentHglrc = 1;
        expect(h.glMod.getVboProbeBindings()).toBe(peekBufferBindings(h.ctx));
        wgl.contexts.set(2, {});
        expect(h.glMod.getVboProbeBindings()).toBeNull();
        wgl.contexts.delete(2); wgl.currentHglrc = 0;
        expect(h.glMod.getVboProbeBindings()).toBeNull();
    } finally { flags.__openglVboReplayProbe = previous; }
});
