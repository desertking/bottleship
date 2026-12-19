import { afterEach, describe, expect, test } from "bun:test";
import { decodeValue, encodeValue, type SaveValue } from "../../src/worker/savestate/value-codec";
import { CaptureRefusal, newObjectGraph, restoreObjectGraph, type ObjectGraph } from "../../src/worker/savestate/object-codecs";
import { savestateParticipants, type Participant } from "../../src/worker/savestate/participant";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { Glu32 } from "../../src/worker/modules/glu32";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import { gammaService } from "../../src/worker/core/gamma-service";
import { OpenGLBackendExecutor } from "../../src/worker/backends/webgpu/opengl/opengl-backend-executor";
import { CF_POLYGON_OFFSET_FACTOR, CF_POLYGON_OFFSET_UNITS, CI_FLAGS, CMD_F32, createOpenGLContext, DF_GPU_LIGHTING, VERT_FLOATS, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createCvaState } from "../../src/worker/modules/opengl32/client-arrays";
import { createWglState } from "../../src/worker/modules/opengl32/wgl";
import {
    GL_ARRAY_POINTER_FIELDS, GL_CVA_ATTRIB_FIELDS, GL_CVA_FIELDS, GL_DISPLAY_LIST_FIELDS, GL_LIGHT_FIELDS,
    GL_MATRIX_STACK_FIELDS, GL_TEXGEN_FIELDS, GL_TEXTURE_FIELDS, GL_TEXTURE_UNIT_FIELDS, OPENGL_CONTEXT_FIELDS,
    WGL_BINDING_FIELDS, WGL_CONTEXT_FIELDS, WGL_STATE_FIELDS,
} from "../../src/worker/modules/opengl32/savestate";
import { preserveMemBinding } from "./helpers/scoped-process-state";

preserveMemBinding();

const GL_TRIANGLES = 4;
const GL_QUADS = 7;
const GL_COMPILE = 0x1300;
const GL_DEPTH_TEST = 0x0B71;
const GL_TEXTURE_2D = 0x0DE1;
const GL_RGBA = 0x1908;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_MODELVIEW = 0x1700;
const GL_PROJECTION = 0x1701;
const GL_VIEWPORT = 0x0BA2;
const GL_MODELVIEW_MATRIX = 0x0BA6;
const GL_TEXTURE_MIN_FILTER = 0x2801;
const GL_LINEAR = 0x2601;
const GL_LIGHT0 = 0x4000;
const GL_SPOT_EXPONENT = 0x1205;
const HDC = 0x1234;
const PIX = 0x2000;
const PIX_SUB = 0x3000;
const OUT = 0x100;

const bits = (x: number): number => {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setFloat32(0, x, true);
    return dv.getUint32(0, true);
};

const bytes = (v: unknown) => {
    const e = encodeValue(v as SaveValue);
    return JSON.stringify({ json: e.json, blobs: e.blobs.map(b => [...b]) });
};

const throughCodec = (v: SaveValue): SaveValue => decodeValue(encodeValue(v));

type Internals = { wgl: ReturnType<typeof createWglState>; restoreDebt: { executorOwed: boolean; colorSeed: unknown } };

interface Rig {
    gl: OpenGL32;
    mem: Uint8Array;
    ctx: OpenGLContext;
    call(name: string, ...args: number[]): number;
    participant: Participant;
    off(): void;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
    delete (globalThis as { __savestates?: boolean }).__savestates;
});

function makeRig(mem: Uint8Array = new Uint8Array(1 << 20)): Rig {
    Mem.bind(() => mem);
    const gl = new OpenGL32();
    const glu = new Glu32();
    const process = {
        getCurrentMemory: () => mem,
        dispatcher: {},
        getModule: (name: string) => (name === "opengl32" ? gl : name === "glu32" ? glu : undefined),
    };
    gl.initialize(process as never);
    const off = gl.registerSavestate();
    const participant = savestateParticipants.all().find(p => p.id === "opengl32")!;
    cleanups.push(off);
    return {
        gl, mem, ctx: gl.getContext()!, participant, off,
        call: (name, ...args) => gl.exports[name]!(null as never, mem, args as never) as number,
    };
}

function buildScene(r: Rig): void {
    const { call, mem } = r;
    mem.fill(0x11, PIX, PIX + 64);
    for (let i = 0; i < 64; i++) mem[PIX + i] = (i * 7 + 3) & 0xff;
    mem.fill(0xee, PIX_SUB, PIX_SUB + 16);
    const h = call("wglCreateContext", HDC);
    call("wglMakeCurrent", HDC, h);
    call("glViewport", 0, 0, 320, 240);
    call("glClearColor", bits(0.25), bits(0.5), bits(0.75), bits(1));
    call("glEnable", GL_DEPTH_TEST);
    call("glEnable", GL_TEXTURE_2D);
    call("glMatrixMode", GL_PROJECTION);
    call("glLoadIdentity");
    call("glMatrixMode", GL_MODELVIEW);
    call("glTranslatef", bits(1), bits(2), bits(3));
    call("glPushMatrix");
    call("glScalef", bits(2), bits(2), bits(2));
    call("glLightf", GL_LIGHT0, GL_SPOT_EXPONENT, bits(7));
    call("glGenTextures", 2, 0x400);
    const first = new DataView(mem.buffer).getUint32(0x400, true);
    call("glBindTexture", GL_TEXTURE_2D, first);
    call("glTexImage2D", GL_TEXTURE_2D, 0, GL_RGBA, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, PIX);
    call("glTexParameteri", GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    call("glTexSubImage2D", GL_TEXTURE_2D, 0, 1, 1, 2, 2, GL_RGBA, GL_UNSIGNED_BYTE, PIX_SUB);
    call("glNewList", 1, GL_COMPILE);
    call("glBegin", GL_TRIANGLES);
    call("glVertex3f", bits(0), bits(0), bits(0));
    call("glVertex3f", bits(1), bits(0), bits(0));
    call("glVertex3f", bits(0), bits(1), bits(0));
    call("glEnd");
    call("glEnableClientState", 0x8074);
    call("glEndList");
    call("glBegin", GL_TRIANGLES);
    call("glVertex3f", bits(0), bits(0), bits(1));
    call("glVertex3f", bits(1), bits(0), bits(1));
    call("glVertex3f", bits(0), bits(1), bits(1));
    call("glEnd");
    call("glCallList", 1);
    call("glBegin", GL_QUADS);
    call("glVertex3f", bits(5), bits(5), bits(5));
    call("glVertex3f", bits(6), bits(6), bits(6));
}

function capture(r: Rig, graph: ObjectGraph = newObjectGraph()): { saved: SaveValue; graph: ObjectGraph } {
    const saved = r.participant.capture(graph as never);
    return { saved: throughCodec(saved), graph };
}

function restoreInto(target: Rig, saved: SaveValue, graph: ObjectGraph): void {
    void target.participant.restore(throughCodec(saved), restoreObjectGraph([], graph.blobs));
}

function readInts(r: Rig, pname: number, n: number): number[] {
    new Uint8Array(r.mem.buffer, OUT, 64).fill(0);
    r.call("glGetIntegerv", pname, OUT);
    const dv = new DataView(r.mem.buffer);
    return Array.from({ length: n }, (_, i) => dv.getInt32(OUT + i * 4, true));
}

function readFloats(r: Rig, pname: number, n: number): number[] {
    new Uint8Array(r.mem.buffer, OUT, 128).fill(0);
    r.call("glGetFloatv", pname, OUT);
    const dv = new DataView(r.mem.buffer);
    return Array.from({ length: n }, (_, i) => dv.getFloat32(OUT + i * 4, true));
}

describe("texture coordinate generation", () => {
    const texture0 = 0x84c0;
    const texture1 = 0x84c1;
    const genS = 0x0c60;
    const genT = 0x0c61;
    const genMode = 0x2500;
    const sphereMap = 0x2402;

    test("sphere mapping on the second unit preserves the first unit's coordinates across restore", () => {
        const a = makeRig();
        a.call("glActiveTexture", texture1);
        a.call("glTexGeni", 0x2000, genMode, sphereMap);
        a.call("glTexGeni", 0x2001, genMode, sphereMap);
        a.call("glEnable", genS);
        a.call("glEnable", genT);
        a.call("glActiveTexture", texture0);
        const { saved, graph } = capture(a);
        const b = makeRig();
        restoreInto(b, saved, graph);

        for (const { call, ctx } of [a, b]) {
            call("glTexCoord2f", bits(0.125), bits(0.25));
            call("glBegin", GL_TRIANGLES);
            call("glVertex3f", bits(0), bits(0), bits(-1));
            call("glVertex3f", bits(1), bits(0), bits(-1));
            call("glVertex3f", bits(0), bits(1), bits(-1));
            call("glEnd");
            expect(Array.from(ctx.vertArena.data.subarray(11, 15))).toEqual([0.125, 0.25, 0.5, 0.5]);
            expect(ctx.vertArena.data[VERT_FLOATS + 13]).toBeGreaterThan(0.5);
            expect(call("glIsEnabled", genS)).toBe(0);
            call("glActiveTexture", texture1);
            expect(call("glIsEnabled", genS)).toBe(1);
            call("glDisable", genS);
            expect(call("glIsEnabled", genS)).toBe(0);
            expect(call("glIsEnabled", genT)).toBe(1);
        }
    });

    test("restores shared texgen from older snapshots onto the first unit", () => {
        const a = makeRig();
        const { saved, graph } = capture(a);
        const { context } = saved as { context: Record<string, SaveValue> };
        const units = context.textureUnits as Array<Record<string, SaveValue>>;
        const [s, t, r, q] = units[0].texGen as SaveValue[];
        Object.assign(context, { texGenS: s, texGenT: t, texGenR: r, texGenQ: q, enableFlags: [genT] });
        for (const unit of units) {
            delete unit.texGen;
            delete unit.texGenMask;
        }
        const b = makeRig();
        expect(savestateParticipants.canMigrate("opengl32", 4, 8, "ca0bccc7148e42a1")).toBe(true);
        restoreInto(b, savestateParticipants.migrate("opengl32", 4, saved), graph);
        expect(b.call("glIsEnabled", genT)).toBe(1);
        b.call("glActiveTexture", texture1);
        expect(b.call("glIsEnabled", genT)).toBe(0);
        b.call("glBegin", GL_TRIANGLES);
        b.call("glVertex3f", bits(0), bits(0.25), bits(-1));
        b.call("glVertex3f", bits(1), bits(0), bits(-1));
        b.call("glVertex3f", bits(0), bits(1), bits(-1));
        b.call("glEnd");
        expect(b.ctx.vertArena.data[12]).toBeCloseTo(0.25);
        expect(b.ctx.vertArena.data[14]).toBe(0);
    });
});

describe("opengl32 savestate participant", () => {
    test("selection resumes with an already written record and a pending depth interval", () => {
        const a = makeRig();
        a.call("glSelectBuffer", 16, OUT); a.call("glRenderMode", 0x1c02);
        a.call("glPushName", 5); a.call("glRasterPos3f", bits(0), bits(0), bits(-.5));
        a.call("glLoadName", 6); a.call("glRasterPos3f", bits(0), bits(0), bits(.5));
        const {saved, graph} = capture(a);
        const b = makeRig(a.mem.slice()); restoreInto(b, saved, graph);
        expect(b.call("glRenderMode", 0x1c00)).toBe(2);
        expect(a.call("glRenderMode", 0x1c00)).toBe(2);
        expect(b.mem.slice(OUT, OUT + 32)).toEqual(a.mem.slice(OUT, OUT + 32));
        expect(Array.from(new Uint32Array(b.mem.buffer, OUT, 8))).toEqual([1,1073741824,1073741824,5,1,3221225471,3221225471,6]);
    });
    test("selection client commands execute while compiling a display list", () => {
        const r = makeRig();
        r.call("glNewList", 1, GL_COMPILE);
        r.call("glSelectBuffer", 16, OUT); r.call("glRenderMode", 0x1c02);
        expect(r.ctx.renderMode).toBe(0x1c02);
        r.call("glPushName", 7); r.call("glRasterPos3f", bits(0), bits(0), bits(0));
        r.call("glEndList");
        expect(r.ctx.nameStackTop).toBe(-1);
        r.call("glCallList", 1);
        expect(r.call("glRenderMode", 0x1c00)).toBe(1);
        expect(new Uint32Array(r.mem.buffer, OUT, 4)[3]).toBe(7);
    });
    test("capture, restore into a fresh module and capture again is byte-identical", () => {
        const a = makeRig();
        buildScene(a);
        expect(a.ctx.commands.count).toBeGreaterThan(0);
        expect(a.ctx.immediateMode).toBe(true);
        const first = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, first.saved, first.graph);
        const second = capture(b);
        expect(bytes(second.saved)).toBe(bytes(first.saved));
        expect([...second.graph.blobs.keys()].sort()).toEqual([...first.graph.blobs.keys()].sort());
        expect(b.ctx.commands.count).toBe(a.ctx.commands.count);
    });

    test("real queries on the restored module answer what the original answered", () => {
        const a = makeRig();
        buildScene(a);
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        expect(b.call("wglGetCurrentContext")).toBe(a.call("wglGetCurrentContext"));
        expect(b.call("wglGetCurrentContext")).not.toBe(0);
        expect(b.call("wglGetCurrentDC")).toBe(HDC);
        expect(b.call("glIsEnabled", GL_DEPTH_TEST)).toBe(1);
        expect(b.call("glIsEnabled", GL_TEXTURE_2D)).toBe(1);
        expect(b.call("glIsEnabled", 0x0B44)).toBe(0);
        expect(b.call("glIsTexture", 1)).toBe(1);
        expect(b.call("glIsTexture", 99)).toBe(0);
        expect(b.call("glIsList", 1)).toBe(1);
        expect(readInts(b, GL_VIEWPORT, 4)).toEqual(readInts(a, GL_VIEWPORT, 4));
        expect(readInts(b, GL_VIEWPORT, 4)).toEqual([0, 0, 320, 240]);
        expect(readFloats(b, GL_MODELVIEW_MATRIX, 16)).toEqual(readFloats(a, GL_MODELVIEW_MATRIX, 16));
        expect(readFloats(b, GL_MODELVIEW_MATRIX, 16)[0]).toBe(2);
        expect(b.ctx.textures.get(1)!.data).toEqual(a.ctx.textures.get(1)!.data);
        expect(b.ctx.textures.get(1)!.data).not.toBe(a.ctx.textures.get(1)!.data);
        expect(b.ctx.textures.get(1)!.dirty).toBe(true);
        expect(b.ctx.lights[0]!.spotExponent).toBe(7);
    });

    test("the same further calls on the original and the restored module end in the same state", () => {
        const a = makeRig();
        buildScene(a);
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        const before = b.ctx.commands.count;
        for (const r of [a, b]) {
            r.call("glVertex3f", bits(7), bits(7), bits(7));
            r.call("glVertex3f", bits(8), bits(7), bits(7));
            r.call("glEnd");
            r.call("glCallList", 1);
            r.call("glTexSubImage2D", GL_TEXTURE_2D, 0, 0, 0, 2, 2, GL_RGBA, GL_UNSIGNED_BYTE, PIX);
        }
        expect(b.ctx.commands.count).toBeGreaterThan(before);
        expect(b.ctx.commands.count).toBe(a.ctx.commands.count);
        System.getInstance().services.render.setActive(a.ctx.presenter);
        const fromA = bytes(capture(a).saved);
        System.getInstance().services.render.setActive(b.ctx.presenter);
        expect(bytes(capture(b).saved)).toBe(fromA);
        System.getInstance().services.render.setActive(null);
    });

    test("every field of a fresh context and of its records has a policy", () => {
        const fake = { getCurrentMemory: () => new Uint8Array(16) };
        const ctx = createOpenGLContext(fake as never);
        expect(Object.keys(ctx).sort()).toEqual(Object.keys(OPENGL_CONTEXT_FIELDS).sort());
        expect(Object.keys(ctx.modelviewStack).sort()).toEqual(Object.keys(GL_MATRIX_STACK_FIELDS).sort());
        expect(Object.keys(ctx.textureUnits[0]!).sort()).toEqual(Object.keys(GL_TEXTURE_UNIT_FIELDS).sort());
        expect(Object.keys(ctx.lights[0]!).sort()).toEqual(Object.keys(GL_LIGHT_FIELDS).sort());
        expect(Object.keys(ctx.vertexArray).sort()).toEqual(Object.keys(GL_ARRAY_POINTER_FIELDS).sort());
        expect(Object.keys(ctx.textureUnits[0].texGen[0]).sort()).toEqual(Object.keys(GL_TEXGEN_FIELDS).sort());
        expect(Object.keys(ctx.cva).sort()).toEqual(Object.keys(GL_CVA_FIELDS).sort());
        expect(Object.keys(createCvaState().attribs[0]!).sort()).toEqual(Object.keys(GL_CVA_ATTRIB_FIELDS).sort());
        expect(Object.keys(createWglState()).sort()).toEqual(Object.keys(WGL_STATE_FIELDS).sort());

        const r = makeRig();
        buildScene(r);
        expect(Object.keys(r.ctx.textures.get(1)!).sort()).toEqual(Object.keys(GL_TEXTURE_FIELDS).sort());
        expect(Object.keys(r.ctx.displayLists.get(1)!).sort()).toEqual(Object.keys(GL_DISPLAY_LIST_FIELDS).sort());
        const wgl = (r.gl as unknown as Internals).wgl;
        expect(Object.keys([...wgl.contexts.values()][0]!).sort()).toEqual(Object.keys(WGL_CONTEXT_FIELDS).sort());
        expect(Object.keys({ hglrc: 1, hdc: 2 }).sort()).toEqual(Object.keys(WGL_BINDING_FIELDS).sort());
        for (const value of Object.values(OPENGL_CONTEXT_FIELDS)) {
            expect(["save", "derive", "host", "transient"]).toContain(value);
        }
    });

    test("texture pixels are copied once per version and never alias the guest-visible array", () => {
        const r = makeRig();
        buildScene(r);
        const seen: Uint8Array[] = [];
        const io = { blob: (b: Uint8Array) => { seen.push(b); return newObjectGraph().blob(b); } };
        const pixelBlobs = () => seen.filter(b => b.length === 64);

        r.participant.capture(io as never);
        expect(pixelBlobs()).toHaveLength(1);
        const firstCopy = pixelBlobs()[0]!;
        const firstBytes = [...firstCopy];
        expect(firstCopy).not.toBe(r.ctx.textures.get(1)!.data);

        seen.length = 0;
        r.participant.capture(io as never);
        expect(pixelBlobs()).toHaveLength(1);
        expect(pixelBlobs()[0]).toBe(firstCopy);

        r.call("glTexSubImage2D", GL_TEXTURE_2D, 0, 0, 0, 2, 2, GL_RGBA, GL_UNSIGNED_BYTE, PIX);
        r.ctx.textures.get(1)!.data![60] ^= 0xff;
        expect([...firstCopy]).toEqual(firstBytes);

        seen.length = 0;
        r.participant.capture(io as never);
        expect(pixelBlobs()).toHaveLength(1);
        expect(pixelBlobs()[0]).not.toBe(firstCopy);
    });

    test("the command stream and the vertex arena are saved trimmed and come back as owned copies", () => {
        const a = makeRig();
        buildScene(a);
        const { saved, graph } = capture(a);
        const state = saved as { context: { commands: { count: number; i32: string }; vertArena: { used: number; data: string } } };
        expect(state.context.commands.count).toBe(a.ctx.commands.count);
        expect(graph.blobs.get(state.context.commands.i32)!.length).toBe(a.ctx.commands.count * 37 * 4);
        expect(graph.blobs.get(state.context.vertArena.data)!.length).toBe(a.ctx.vertArena.used * 4);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        expect(b.ctx.vertArena.used).toBe(a.ctx.vertArena.used);
        expect([...b.ctx.vertArena.data.subarray(0, b.ctx.vertArena.used)]).toEqual([...a.ctx.vertArena.data.subarray(0, a.ctx.vertArena.used)]);
        const stored = graph.blobs.get(state.context.vertArena.data)!;
        const snapshot = [...stored];
        b.ctx.vertArena.data.fill(12345);
        b.ctx.commands.i32.fill(7);
        expect([...stored]).toEqual(snapshot);
    });

    test("queued GPU-lit draws preserve the referenced lighting packets across restore", () => {
        const a = makeRig();
        a.ctx.executor = { supportsGpuLighting: () => true } as OpenGLBackendExecutor;
        a.call("glEnable", 0x0b50);
        a.call("glEnable", GL_LIGHT0);
        for (let i = 0; i < 2; i++) {
            a.call("glTranslatef", 0, 0, bits(.1));
            a.call("glBegin", GL_TRIANGLES);
            a.call("glVertex2f", 0, 0);
            a.call("glVertex2f", bits(1), 0);
            a.call("glVertex2f", 0, bits(1));
            a.call("glEnd");
        }
        expect(a.ctx.commands.count).toBe(1);
        expect(a.ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        const { lightingData, lightingUsed } = b.ctx.commands;
        expect(lightingUsed).toBe(a.ctx.commands.lightingUsed);
        expect(lightingData.slice(0, lightingUsed)).toEqual(a.ctx.commands.lightingData.slice(0, lightingUsed));
        expect(b.ctx.vertArena.data.slice(0, b.ctx.vertArena.used)).toEqual(a.ctx.vertArena.data.slice(0, a.ctx.vertArena.used));
        expect(bytes(capture(b).saved)).toBe(bytes(saved));
    });

    test("the immediate-mode buffer is saved only while a primitive is open", () => {
        const r = makeRig();
        buildScene(r);
        const open = capture(r).saved as { context: { immediateFlatBuf: unknown } };
        expect(typeof open.context.immediateFlatBuf).toBe("string");
        r.call("glEnd");
        const closed = capture(r).saved as { context: { immediateFlatBuf: unknown } };
        expect(closed.context.immediateFlatBuf).toBeNull();
    });

    test("fifty capture and restore rounds do not grow anything", () => {
        const r = makeRig();
        buildScene(r);
        const wgl = (r.gl as unknown as Internals).wgl;
        const sizes = () => [r.ctx.textures.size, r.ctx.displayLists.size, wgl.contexts.size, wgl.threadBindings.size, r.ctx.enableFlags.size, r.ctx.commands.count, r.ctx.vertArena.used];
        const start = sizes();
        const registered = savestateParticipants.all().length;
        let firstBytes = "";
        for (let i = 0; i < 50; i++) {
            const { saved, graph } = capture(r);
            if (i === 0) firstBytes = bytes(saved);
            restoreInto(r, saved, graph);
            expect(sizes()).toEqual(start);
        }
        expect(bytes(capture(r).saved)).toBe(firstBytes);
        expect(savestateParticipants.all().length).toBe(registered);
    });

    test("without savestates enabled initialize registers nothing, however often it runs", () => {
        const before = savestateParticipants.all().map(p => p.id);
        for (let i = 0; i < 50; i++) {
            const gl = new OpenGL32();
            gl.initialize({ getCurrentMemory: () => new Uint8Array(16), dispatcher: {}, getModule: () => undefined } as never);
            gl.reset();
        }
        expect(savestateParticipants.all().map(p => p.id)).toEqual(before);
    });

    test("with savestates enabled initialize registers the participant", () => {
        (globalThis as { __savestates?: boolean }).__savestates = true;
        const gl = new OpenGL32();
        gl.initialize({ getCurrentMemory: () => new Uint8Array(16), dispatcher: {}, getModule: () => undefined } as never);
        const p = savestateParticipants.all().find(x => x.id === "opengl32");
        expect(p).toBeDefined();
        expect(p!.covers).toEqual(["opengl32", "glu32"]);
        cleanups.push(gl.registerSavestate());
    });

    test("a value the encoder does not know is refused by name", () => {
        const r = makeRig();
        class Opaque { x = 1; }
        r.ctx.hints.set(1, new Opaque() as never);
        expect(() => r.participant.capture(newObjectGraph() as never)).toThrow(CaptureRefusal);
        expect(() => r.participant.capture(newObjectGraph() as never)).toThrow(/context\.hints\[1\]: Opaque/);
        r.ctx.hints.clear();
        (r.ctx as unknown as { currentColor: unknown }).currentColor = new Uint8ClampedArray(4);
        expect(() => r.participant.capture(newObjectGraph() as never)).toThrow(/context\.currentColor: Uint8ClampedArray/);
    });

    test("quadrics and the WGL name counter survive", () => {
        const a = makeRig();
        const glu = new Glu32();
        glu.initialize({ getCurrentMemory: () => a.mem, getModule: () => undefined } as never);
        glu.reset();
        const q1 = glu.exports["gluNewQuadric"]!(null as never, a.mem, [] as never) as number;
        glu.exports["gluQuadricTexture"]!(null as never, a.mem, [q1, 1] as never);
        buildScene(a);
        const { saved, graph } = capture(a);
        glu.reset();
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        const q2 = glu.exports["gluNewQuadric"]!(null as never, a.mem, [] as never) as number;
        expect(q2).toBe(q1 + 1);
        expect(b.call("wglCreateContext", HDC)).toBe((a.gl as unknown as Internals).wgl.nextHglrc);
        glu.reset();
    });

    test("a colour target that cannot be read back refuses the save by name, once", async () => {
        const a = makeRig();
        buildScene(a);
        a.ctx.executor = { getDrawableSize: () => [2, 2], readPixels: async () => { throw new Error("device lost"); } } as never;
        await a.participant.prepare!();
        expect(() => capture(a)).toThrow(CaptureRefusal);
        a.ctx.executor = { getDrawableSize: () => [2, 2], readPixels: async () => null } as never;
        await a.participant.prepare!();
        expect(capture(a).saved).toHaveProperty("color", null);
    });

    test("the executor and the colour target are owed until a backend exists, then settled", async () => {
        const a = makeRig();
        buildScene(a);
        const rgba = new Uint8Array(4 * 2 * 2).map((_, i) => i * 5 + 1);
        a.ctx.executor = { getDrawableSize: () => [2, 2], readPixels: async () => rgba } as never;
        await a.participant.prepare!();
        const { saved, graph } = capture(a);
        const color = (saved as { color: { width: number; height: number; pixels: string } }).color;
        expect([color.width, color.height]).toEqual([2, 2]);
        expect([...graph.blobs.get(color.pixels)!]).toEqual([...rgba]);
        expect(capture(a).saved).toHaveProperty("color", null);

        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        const debt = (b.gl as unknown as Internals).restoreDebt;
        expect(debt.executorOwed).toBe(true);
        expect(b.ctx.executor).toBeNull();
        expect(System.getInstance().services.render.getActive()).toBe(b.ctx.presenter);

        b.gl.setBackend({} as never);
        expect(b.ctx.executor).toBeInstanceOf(OpenGLBackendExecutor);
        expect(debt.executorOwed).toBe(false);
        expect(debt.colorSeed).toBeNull();
        const seed = (b.ctx.executor as unknown as { colorSeed: { rgba: Uint8Array; width: number } }).colorSeed;
        expect([...seed.rgba]).toEqual([...rgba]);
        expect(seed.width).toBe(2);

        const c = makeRig(a.mem);
        c.ctx.backend = {} as never;
        restoreInto(c, saved, graph);
        expect(c.ctx.executor).toBeInstanceOf(OpenGLBackendExecutor);
        System.getInstance().services.render.setActive(null);
    });

    test("nothing is owed when no context was current and the presenter was idle", () => {
        const a = makeRig();
        a.call("glEnable", GL_DEPTH_TEST);
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        expect((b.gl as unknown as Internals).restoreDebt.executorOwed).toBe(false);
        b.gl.setBackend({} as never);
        expect(b.ctx.executor).toBeNull();
    });

    test("eye-space lights, back materials and color-material tracking survive restore", () => {
        const a = makeRig();
        const put = (values: number[]) => {
            const dv = new DataView(a.mem.buffer);
            values.forEach((v, i) => dv.setFloat32(0x500 + i * 4, v, true));
            return 0x500;
        };
        a.call("glTranslatef", bits(10), bits(20), bits(30));
        a.call("glLightfv", GL_LIGHT0, 0x1203, put([1,2,3,1]));
        a.call("glLoadIdentity");
        a.call("glMaterialfv", 0x0405, 0x1200, put([0.25,0.5,0.75,1]));
        a.call("glMaterialfv", 0x0405, 0x1201, put([0.5,0.25,0.75,0.5]));
        a.call("glMaterialfv", 0x0405, 0x1202, put([1,0.5,0.25,1]));
        a.call("glMaterialf", 0x0405, 0x1601, bits(42));
        a.call("glLightModeli", 0x0B51, 1);
        a.call("glLightModeli", 0x0B52, 1);
        a.call("glLightModeli", 0x81F8, 0x81FA);
        a.call("glColorMaterial", 0x0405, 0x1600);
        a.call("glColor4f", bits(0.5), bits(0.25), bits(1), bits(0.75));
        a.call("glEnable", 0x0B57);
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        expect([...b.ctx.lights[0]!.position]).toEqual([11,22,33,1]);
        for (const key of ["materialBackAmbient","materialBackDiffuse","materialBackSpecular","materialBackEmission"] as const) {
            expect([...b.ctx[key]]).toEqual([...a.ctx[key]]);
            expect(b.ctx[key]).not.toBe(a.ctx[key]);
        }
        expect(b.ctx.materialBackShininess).toBe(42);
        expect(b.ctx.hints.get(0x0B51)).toBe(1);
        expect(b.ctx.hints.get(0x0B52)).toBe(1);
        expect(b.ctx.hints.get(0x81F8)).toBe(0x81FA);
        b.call("glColor4f", bits(0.25), bits(0.75), bits(0.5), bits(1));
        expect([...b.ctx.materialBackEmission]).toEqual([0.25,0.75,0.5,1]);
        expect([...a.ctx.materialBackEmission]).toEqual([0.5,0.25,1,0.75]);
    });

    test("a mid-primitive restore retains the material used by every earlier vertex", () => {
        const a = makeRig();
        const put = (values: number[]) => {
            const dv = new DataView(a.mem.buffer);
            values.forEach((v, i) => dv.setFloat32(0x500 + i * 4, v, true));
            return 0x500;
        };
        a.call("glEnable", 0x0B50);
        a.call("glLightModelfv", 0x0B53, put([0,0,0,1]));
        a.call("glMaterialfv", 0x0404, 0x1600, put([1,0,0,1]));
        a.call("glBegin", 0); // points always use front material
        a.call("glVertex3f", bits(0), bits(0), bits(0));
        a.call("glMaterialfv", 0x0404, 0x1600, put([0,1,0,1]));
        a.call("glVertex3f", bits(0.25), bits(0), bits(0));
        const { saved, graph } = capture(a);
        const b = makeRig(a.mem);
        restoreInto(b, saved, graph);
        for (const r of [a,b]) {
            const dv = new DataView(r.mem.buffer);
            [0,0,1,1].forEach((v,i) => dv.setFloat32(0x500+i*4,v,true));
            r.call("glMaterialfv", 0x0404, 0x1600, 0x500);
            r.call("glVertex3f", bits(0.5), bits(0), bits(0));
            r.call("glEnd");
            const colors = [0,1,2].map(i => [...r.ctx.vertArena.data.subarray(i*VERT_FLOATS+4,i*VERT_FLOATS+8)]);
            expect(colors).toEqual([[1,0,0,1],[0,1,0,1],[0,0,1,1]]);
        }
        expect([...b.ctx.vertArena.data.subarray(0,b.ctx.vertArena.used)])
            .toEqual([...a.ctx.vertArena.data.subarray(0,a.ctx.vertArena.used)]);
    });

    test("module reset clears the saved immediate material history", () => {
        const r = makeRig();
        r.call("glEnable", 0x0B50);
        r.call("glBegin", 0);
        r.call("glVertex3f", bits(0), bits(0), bits(0));
        r.call("glMaterialf", 0x0404, 0x1601, bits(16));
        expect(capture(r).saved).toHaveProperty("immediateMaterials.index", 1);
        r.gl.reset();
        expect(r.ctx.immediateMode).toBe(false);
        expect(capture(r).saved).toHaveProperty("immediateMaterials", null);
    });

    test("v5 migration preserves queued 2D vertices and pixels while adding absent cube state", () => {
        const a = makeRig(); buildScene(a);
        const { saved, graph } = capture(a);
        const context = (saved as { context: Record<string, SaveValue> }).context;
        delete context.immediateCubeDirections;
        for (const unit of context.textureUnits as Array<Record<string, SaveValue>>) {
            for (const key of ["boundTexture1d", "boundTexture3d", "boundTextureCube", "enabledCube"]) delete unit[key];
        }
        for (const pair of context.textures as SaveValue[][]) {
            const texture = pair[1] as Record<string, SaveValue>;
            delete texture.target; delete texture.cubeImages;
        }
        const vertices = bytes(context.vertArena), commands = bytes(context.commands);
        const b = makeRig();
        expect(savestateParticipants.canMigrate("opengl32", 5, 8, "bb8044ebb5fc4461")).toBe(true);
        expect(savestateParticipants.canMigrate("opengl32", 5, 8, "wrong")).toBe(false);
        const migrated = savestateParticipants.migrate("opengl32", 5, saved);
        const next = (migrated as { context: Record<string, SaveValue> }).context;
        expect(bytes(next.vertArena)).toBe(vertices); expect(bytes(next.commands)).toBe(commands);
        restoreInto(b, migrated, graph);
        expect(b.ctx.vertArena.cubeDirections).toBeNull();
        expect(b.ctx.immediateCubeDirections).toBeNull();
        expect(b.ctx.textureUnits[0].enabledCube).toBe(false);
        expect(b.ctx.textureUnits[0].boundTextureCube).toBe(0);
        expect(b.ctx.textures.get(1)!.data).toEqual(a.ctx.textures.get(1)!.data);
        expect(b.ctx.textures.get(1)!.target).toBe(GL_TEXTURE_2D);
    });

    test("the schema is version 8 with a pinned hash", () => {
        const r = makeRig();
        expect(r.participant.version).toBe(8);
        expect(savestateParticipants.schemas().opengl32).toEqual({ version: 8, schemaHash: "97a91ef48ee13eda" });
    });
});

test("filled polygon offset is stored per draw and stops when disabled", () => {
    const r = makeRig();
    const offsetFill = 0x8037;
    const draw = () => {
        r.call("glBegin", GL_TRIANGLES);
        r.call("glVertex3f", bits(0), bits(0), bits(0));
        r.call("glVertex3f", bits(1), bits(0), bits(0));
        r.call("glVertex3f", bits(0), bits(1), bits(0));
        r.call("glEnd");
    };
    r.call("glEnable", offsetFill);
    r.call("glPolygonOffset", bits(-1), bits(-2));
    draw();
    r.call("glDisable", offsetFill);
    draw();
    expect(r.ctx.commands.count).toBe(2);
    expect(r.ctx.commands.f32[CF_POLYGON_OFFSET_FACTOR]).toBe(-1);
    expect(r.ctx.commands.f32[CF_POLYGON_OFFSET_UNITS]).toBe(-2);
    expect(r.ctx.commands.f32[CMD_F32 + CF_POLYGON_OFFSET_FACTOR]).toBe(0);
    expect(r.ctx.commands.f32[CMD_F32 + CF_POLYGON_OFFSET_UNITS]).toBe(0);
});


test("the active OpenGL display gamma ramp survives an image restore", () => {
    const rig = makeRig();
    const render = System.getInstance().services.render;
    const previous = render.getActive();
    const gammaBefore = gammaService.captureRamp();
    cleanups.push(() => {
        render.setActive(previous);
        gammaService.restoreRamp(gammaBefore);
    });
    render.setActive(rig.ctx.presenter);
    const ramp = {
        red: new Float32Array(256).fill(0.25), green: new Float32Array(256).fill(0.5),
        blue: new Float32Array(256).fill(0.75), isIdentity: false,
    };
    gammaService.restoreRamp(ramp);
    const {saved, graph} = capture(rig);
    gammaService.restoreRamp(null);
    restoreInto(rig, saved, graph);
    expect(gammaService.captureRamp()).toEqual(ramp);
});

test("the public GL client stack round-trips through the v1 attribute participant", () => {
    const r = makeRig();
    const attrib = savestateParticipants.all().find(p => p.id === "opengl32-attrib")!;
    r.call("glPixelStorei", 0x0CF5, 1);
    r.call("glVertexPointer", 3, 0x1406, 12, 0x400);
    r.call("glPushClientAttrib", 3);
    r.call("glPixelStorei", 0x0CF5, 8);
    r.call("glVertexPointer", 2, 0x1406, 8, 0x800);
    r.call("glPushClientAttrib", 1);
    const saved = throughCodec(attrib.capture(newObjectGraph() as never));
    r.call("glPopClientAttrib");
    r.call("glPopClientAttrib");
    r.call("glPixelStorei", 0x0CF5, 4);
    r.call("glVertexPointer", 2, 0x1406, 8, 0x900);
    attrib.restore(saved, {} as never);
    r.call("glPopClientAttrib");
    expect(r.ctx.unpackAlignment).toBe(8);
    expect(r.ctx.vertexArray.pointer).toBe(0x900);
    r.call("glPopClientAttrib");
    expect(r.ctx.unpackAlignment).toBe(1);
    expect(r.ctx.vertexArray.pointer).toBe(0x400);
    expect(r.call("glGetError")).toBe(0);
});
