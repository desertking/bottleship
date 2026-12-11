import { describe, it, expect } from 'bun:test';
import { OpenGL32 } from '../../src/worker/modules/opengl32';
import { VERT_FLOATS } from '../../src/worker/modules/opengl32/context';
import {
    GL_COMPILE,
    GL_COMPILE_AND_EXECUTE,
    GL_EYE_PLANE,
    GL_MODELVIEW,
    GL_NO_ERROR,
    GL_OBJECT_LINEAR,
    GL_OBJECT_PLANE,
    GL_PROJECTION,
    GL_Q,
    GL_RENDER,
    GL_S,
    GL_T,
    GL_TEXTURE,
    GL_TEXTURE0,
    GL_TEXTURE_GEN_MODE,
} from '../../src/worker/modules/opengl32/constants';
import { createOpenGLContext, mat4Identity, type OpenGLContext } from '../../src/worker/modules/opengl32/context';
import { createMatrixExports } from '../../src/worker/modules/opengl32/matrix';
import { createStateExports } from '../../src/worker/modules/opengl32/state';
import {
    createListExports,
    RECORDED_LOAD_MATRIXF,
    RECORDED_TEX_GENFV,
} from '../../src/worker/modules/opengl32/lists';
import { recordOpenGLDisplayListCall } from '../../src/worker/modules/opengl32/index';
import { registerWriteBufferGLPointerStateFunctions } from '../../src/worker/modules/opengl32/pointer-state-wbuf';
import type {
    ThunkImplementation,
    WriteBufHandler,
    X86Context,
} from '../../src/worker/core/thunking/thunk-dispatcher';

function makeWrappedGL(mem: Uint8Array): {
    ctx: OpenGLContext;
    raw: Record<string, ThunkImplementation>;
    exports: Record<string, ThunkImplementation>;
    wbufHandlers: Map<string, WriteBufHandler>;
} {
    const exports: Record<string, ThunkImplementation> = {};
    const ctx = createOpenGLContext({
        getCurrentMemory: () => mem,
        getModule: (name: string) => name === 'opengl32' ? { exports } : undefined,
    } as never);
    Object.assign(exports, createMatrixExports(ctx), createStateExports(ctx), createListExports(ctx));
    exports['glActiveTexture'] = (_c, _m, args) => {
        ctx.activeTextureUnit = (args[0] >>> 0) - GL_TEXTURE0;
        return 0;
    };

    const listControl = new Set([
        'glNewList', 'glEndList', 'glDeleteLists', 'glGenLists', 'glIsList',
        'glSelectBuffer', 'glFeedbackBuffer', 'glRenderMode',
    ]);
    const raw: Record<string, ThunkImplementation> = { ...exports };
    for (const [name, impl] of Object.entries(exports)) {
        if (listControl.has(name)) continue;
        exports[name] = (sysCtx, m, args) => {
            if (ctx.replayingList) return impl(sysCtx, m, args);
            if (recordOpenGLDisplayListCall(ctx, name, args)) return 0;
            return impl(sysCtx, m, args);
        };
    }

    const wbufHandlers = new Map<string, WriteBufHandler>();
    const dispatcher = {
        registerStructCaptureWriteBufferFunction(
            _dll: string,
            funcName: string,
            _argCount: number,
            _ptrIdx: number,
            _dwords: number,
            handler: WriteBufHandler,
        ) {
            wbufHandlers.set(funcName, handler);
        },
    };
    registerWriteBufferGLPointerStateFunctions(dispatcher, exports, raw, ctx);

    return { ctx, raw, exports, wbufHandlers };
}

function f32Bits(v: number): number {
    const ab = new ArrayBuffer(4);
    const dv = new DataView(ab);
    dv.setFloat32(0, v, true);
    return dv.getUint32(0, true);
}

describe('OpenGL pointer-state display lists', () => {
    const dummy = null as unknown as X86Context;

    it('exposes no fake public GL exports for private recorded commands', () => {
        const mem = new Uint8Array(4096);
        const { exports } = makeWrappedGL(mem);
        expect(RECORDED_LOAD_MATRIXF in exports).toBe(false);
        expect(RECORDED_TEX_GENFV in exports).toBe(false);
        expect(typeof exports['glLoadMatrixf']).toBe('function');
        expect(typeof exports['glTexGenfv']).toBe('function');
    });

    it('GL_COMPILE records owned bits on both normal OUT and WBUF paths without executing, and replays after guest overwrite and ring reuse', () => {
        const mem = new Uint8Array(4096);
        const dv = new DataView(mem.buffer);
        const outGL = makeWrappedGL(mem);
        const wbufGL = makeWrappedGL(mem);

        const MAT_PTR = 0x100;
        const PLANE_PTR = 0x200;
        const matBits = Array.from({ length: 16 }, (_, i) => f32Bits(i + 1.5));
        matBits[0] = 0x80000000; // -0
        matBits[5] = 0x7FC12345; // noncanonical NaN payload
        const planeBits = [0x3F800000, 0x80000000, 0xC0400000, 0x40A00000];
        for (let i = 0; i < 16; i++) dv.setUint32(MAT_PTR + i * 4, matBits[i], true);
        for (let i = 0; i < 4; i++) dv.setUint32(PLANE_PTR + i * 4, planeBits[i], true);

        // Normal wrapped OUT path under GL_COMPILE
        outGL.exports.glNewList(dummy, mem, [1, GL_COMPILE]);
        outGL.exports.glLoadMatrixf(dummy, mem, [MAT_PTR]);
        outGL.exports.glTexGenfv(dummy, mem, [GL_S, GL_OBJECT_PLANE, PLANE_PTR]);
        outGL.exports.glEndList(dummy, mem, []);

        // Immediate state must remain identity / default planes during GL_COMPILE.
        expect(outGL.ctx.currentMatrix()[0]).toBe(1);
        expect(outGL.ctx.currentMatrix()[5]).toBe(1);
        expect([...outGL.ctx.textureUnits[0].texGen[0].objectPlane]).toEqual([1, 0, 0, 0]);

        // WBUF path under GL_COMPILE using a reusable ring buffer
        const ringMem8 = new Uint8Array(256);
        const ringMem32 = new Uint32Array(ringMem8.buffer);
        wbufGL.exports.glNewList(dummy, mem, [1, GL_COMPILE]);

        ringMem32[0] = MAT_PTR;
        for (let i = 0; i < 16; i++) ringMem32[1 + i] = matBits[i];
        wbufGL.wbufHandlers.get('glLoadMatrixf')!(ringMem8, ringMem32, 0);

        ringMem32[0] = GL_S;
        ringMem32[1] = GL_OBJECT_PLANE;
        ringMem32[2] = PLANE_PTR;
        for (let i = 0; i < 4; i++) ringMem32[3 + i] = planeBits[i];
        wbufGL.wbufHandlers.get('glTexGenfv')!(ringMem8, ringMem32, 0);

        wbufGL.exports.glEndList(dummy, mem, []);

        expect(wbufGL.ctx.currentMatrix()[0]).toBe(1);
        expect([...wbufGL.ctx.textureUnits[0].texGen[0].objectPlane]).toEqual([1, 0, 0, 0]);

        // Mutate guest pointers AND overwrite/reuse the ring buffer before replay.
        mem.fill(0x55, MAT_PTR, MAT_PTR + 64);
        mem.fill(0x77, PLANE_PTR, PLANE_PTR + 16);
        ringMem32.fill(0xDEADDEAD);

        // Verify recorded commands match between normal OUT and WBUF, and use private names.
        const outList = outGL.ctx.displayLists.get(1)!;
        const wbufList = wbufGL.ctx.displayLists.get(1)!;
        expect(wbufList.commands).toEqual(outList.commands);
        expect(outList.commands.map(c => c.fn)).toEqual([RECORDED_LOAD_MATRIXF, RECORDED_TEX_GENFV]);

        // Replay both (first pass builds prebake plan, second pass reuses prebake plan).
        outGL.exports.glCallList(dummy, mem, [1]);
        wbufGL.exports.glCallList(dummy, mem, [1]);
        wbufGL.exports.glCallList(dummy, mem, [1]);

        const assertF32Same = (a: Float32Array, b: Float32Array) => {
            expect(Array.from(new Uint32Array(a.buffer, a.byteOffset, a.length)))
                .toEqual(Array.from(new Uint32Array(b.buffer, b.byteOffset, b.length)));
        };
        assertF32Same(wbufGL.ctx.currentMatrix(), outGL.ctx.currentMatrix());
        expect(Object.is(wbufGL.ctx.currentMatrix()[0], -0)).toBe(true);
        expect(Number.isNaN(wbufGL.ctx.currentMatrix()[5])).toBe(true);
        assertF32Same(
            wbufGL.ctx.textureUnits[0].texGen[0].objectPlane,
            outGL.ctx.textureUnits[0].texGen[0].objectPlane,
        );
        expect(Object.is(wbufGL.ctx.textureUnits[0].texGen[0].objectPlane[1], -0)).toBe(true);
    });

    it('GL_COMPILE_AND_EXECUTE both records owned bits and mutates immediate state', () => {
        const mem = new Uint8Array(4096);
        const dv = new DataView(mem.buffer);
        const outGL = makeWrappedGL(mem);
        const wbufGL = makeWrappedGL(mem);

        const MAT_PTR = 0x100;
        const PLANE_PTR = 0x200;
        const matBits = Array.from({ length: 16 }, (_, i) => f32Bits(20 + i));
        const planeBits = [1, 2, 3, 4].map(f32Bits);
        for (let i = 0; i < 16; i++) dv.setUint32(MAT_PTR + i * 4, matBits[i], true);
        for (let i = 0; i < 4; i++) dv.setUint32(PLANE_PTR + i * 4, planeBits[i], true);

        outGL.exports.glNewList(dummy, mem, [2, GL_COMPILE_AND_EXECUTE]);
        outGL.exports.glLoadMatrixf(dummy, mem, [MAT_PTR]);
        outGL.exports.glTexGenfv(dummy, mem, [GL_T, GL_EYE_PLANE, PLANE_PTR]);
        outGL.exports.glEndList(dummy, mem, []);

        const ringMem8 = new Uint8Array(256);
        const ringMem32 = new Uint32Array(ringMem8.buffer);
        wbufGL.exports.glNewList(dummy, mem, [2, GL_COMPILE_AND_EXECUTE]);
        ringMem32[0] = MAT_PTR;
        for (let i = 0; i < 16; i++) ringMem32[1 + i] = matBits[i];
        wbufGL.wbufHandlers.get('glLoadMatrixf')!(ringMem8, ringMem32, 0);
        ringMem32[0] = GL_T;
        ringMem32[1] = GL_EYE_PLANE;
        ringMem32[2] = PLANE_PTR;
        for (let i = 0; i < 4; i++) ringMem32[3 + i] = planeBits[i];
        wbufGL.wbufHandlers.get('glTexGenfv')!(ringMem8, ringMem32, 0);
        wbufGL.exports.glEndList(dummy, mem, []);

        expect(outGL.ctx.currentMatrix()[0]).toBe(20);
        expect(wbufGL.ctx.currentMatrix()[0]).toBe(20);
        expect([...outGL.ctx.textureUnits[0].texGen[GL_T - GL_S].eyePlane]).toEqual([1, 2, 3, 4]);
        expect([...wbufGL.ctx.textureUnits[0].texGen[GL_T - GL_S].eyePlane]).toEqual([1, 2, 3, 4]);

        // Reset immediate state and overwrite guest RAM, then replay list 2.
        mat4Identity(wbufGL.ctx.currentMatrix());
        wbufGL.ctx.textureUnits[0].texGen[GL_T - GL_S].eyePlane.fill(0);
        mem.fill(0, MAT_PTR, PLANE_PTR + 16);

        wbufGL.exports.glCallList(dummy, mem, [2]);
        expect(wbufGL.ctx.currentMatrix()[0]).toBe(20);
        expect([...wbufGL.ctx.textureUnits[0].texGen[GL_T - GL_S].eyePlane]).toEqual([1, 2, 3, 4]);
    });

    it('keeps invalid coord/pname and GL_TEXTURE_GEN_MODE as raw commands and preserves legacy list replay', () => {
        const mem = new Uint8Array(4096);
        const dv = new DataView(mem.buffer);
        const { ctx, exports } = makeWrappedGL(mem);

        const MODE_PTR = 0x300;
        const MAT_PTR = 0x320;
        const PLANE_PTR = 0x380;
        dv.setFloat32(MODE_PTR, GL_OBJECT_LINEAR, true);
        for (let i = 0; i < 16; i++) dv.setFloat32(MAT_PTR + i * 4, 7 + i, true);
        for (let i = 0; i < 4; i++) dv.setFloat32(PLANE_PTR + i * 4, 3 + i, true);

        exports.glNewList(dummy, mem, [3, GL_COMPILE]);
        exports.glTexGenfv(dummy, mem, [GL_S, GL_TEXTURE_GEN_MODE, MODE_PTR]);
        exports.glTexGenfv(dummy, mem, [0x9999, GL_OBJECT_PLANE, 0]);
        exports.glTexGenfv(dummy, mem, [GL_S, 0x9999, 0]);
        exports.glLoadMatrixf(dummy, mem, [0]);
        exports.glEndList(dummy, mem, []);

        const list3 = ctx.displayLists.get(3)!;
        expect(list3.commands.map(c => c.fn)).toEqual([
            'glTexGenfv', 'glTexGenfv', 'glTexGenfv', 'glLoadMatrixf',
        ]);

        // Legacy saved list commands (raw fn + guest ptr) still replay via table[cmd.fn].
        ctx.displayLists.set(4, {
            commands: [
                { fn: 'glLoadMatrixf', args: [MAT_PTR] },
                { fn: 'glTexGenfv', args: [GL_Q, GL_OBJECT_PLANE, PLANE_PTR] },
            ],
            prebaked: null,
        });
        exports.glCallList(dummy, mem, [4]);
        expect(ctx.currentMatrix()[0]).toBe(7);
        expect([...ctx.textureUnits[0].texGen[GL_Q - GL_S].objectPlane]).toEqual([3, 4, 5, 6]);
        expect(ctx.error).toBe(GL_NO_ERROR);
    });
});


it('replays captured pointer state with a nested ordinary DrawList through cached plans and optional mesh fallback', () => {
    const flags = globalThis as {__glListMeshes?: boolean; __savestates?: boolean};
    const savedMesh = flags.__glListMeshes, savedSave = flags.__savestates;
    try {
        flags.__savestates = false;
        let reference: number[] | undefined;
        for (const mesh of [false, true]) {
            flags.__glListMeshes = mesh;
            const mem = new Uint8Array(4096);
            const handlers = new Map<string, WriteBufHandler>();
            const gl = new OpenGL32();
            gl.initialize({getCurrentMemory: () => mem, getModule: () => gl,
                dispatcher: {registerStructCaptureWriteBufferFunction: (_dll: string, name: string,
                    _argc: number, _pointer: number, _dwords: number, handler: WriteBufHandler) => handlers.set(name, handler)},
            } as never);
            const ctx = gl.getContext()!;
            const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
            const floats = (name: string, ...args: number[]) => call(name, ...args.map(f32Bits));
            call('glNewList', 2, GL_COMPILE);
            call('glBegin', 4);
            floats('glColor4f', 1, .25, .5, 1);
            floats('glVertex3f', -.25, 0, 0);
            floats('glVertex3f', .25, 0, 0);
            floats('glVertex3f', 0, .25, 0);
            call('glEnd');
            call('glEndList');

            const matrix = new Float32Array(16); mat4Identity(matrix); matrix[0] = 2;
            const ring = new Uint32Array(32), ring8 = new Uint8Array(ring.buffer);
            call('glNewList', 1, GL_COMPILE);
            ring[0] = 0x100;
            ring.set(new Uint32Array(matrix.buffer), 1);
            handlers.get('glLoadMatrixf')!(ring8, ring, 0);
            ring.set([GL_S, GL_OBJECT_PLANE, 0x200, f32Bits(3), 0, 0, f32Bits(1)]);
            handlers.get('glTexGenfv')!(ring8, ring, 0);
            call('glCallList', 2);
            call('glEndList');
            mem.fill(0x55); ring.fill(0xdeadbeef);

            for (let replay = 0; replay < 2; replay++) {
                const start = ctx.vertArena.used;
                call('glCallList', 1);
                expect(ctx.commands.listMeshes.size).toBe(0); // recorded state forbids a silently skipped mesh command
                expect(ctx.vertArena.used - start).toBe(3 * VERT_FLOATS);
                expect(ctx.vertArena.data[start]).toBe(-.5);
                expect([...ctx.textureUnits[0].texGen[0].objectPlane]).toEqual([3, 0, 0, 1]);
                const bits = Array.from(new Uint32Array(ctx.vertArena.data.buffer,
                    ctx.vertArena.data.byteOffset + start * 4, 3 * VERT_FLOATS));
                if (reference) expect(bits).toEqual(reference); else reference = bits;
                call('glLoadIdentity');
                ctx.textureUnits[0].texGen[0].objectPlane.fill(0);
            }
        }
    } finally { flags.__glListMeshes = savedMesh; flags.__savestates = savedSave; }
});
