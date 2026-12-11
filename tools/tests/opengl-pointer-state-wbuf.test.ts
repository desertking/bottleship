import { describe, it, expect } from 'bun:test';
import {
    GL_COMPILE,
    GL_EYE_PLANE,
    GL_INVALID_ENUM,
    GL_MODELVIEW,
    GL_NO_ERROR,
    GL_OBJECT_LINEAR,
    GL_OBJECT_PLANE,
    GL_PROJECTION,
    GL_Q,
    GL_R,
    GL_RENDER,
    GL_S,
    GL_T,
    GL_TEXTURE,
    GL_TEXTURE0,
    GL_TEXTURE_GEN_MODE,
} from '../../src/worker/modules/opengl32/constants';
import { createOpenGLContext, type OpenGLContext } from '../../src/worker/modules/opengl32/context';
import { createMatrixExports } from '../../src/worker/modules/opengl32/matrix';
import { createStateExports } from '../../src/worker/modules/opengl32/state';
import {
    GL_TEXGENFV_GUARDS,
    registerWriteBufferGLPointerStateFunctions,
} from '../../src/worker/modules/opengl32/pointer-state-wbuf';
import {
    ThunkDispatcher,
    type ThunkImplementation,
    type WriteBufHandler,
    type X86Context,
} from '../../src/worker/core/thunking/thunk-dispatcher';
import type { StructCaptureScalarGuard } from '../../src/worker/modules/d3d9/capture-trampolines';

interface RegisteredCapture {
    dllName: string;
    funcName: string;
    argCount: number;
    ptrArgIndex: number;
    payloadDwords: number;
    handler: WriteBufHandler;
    guards?: readonly StructCaptureScalarGuard[];
}

function makeTestGLContext(mem: Uint8Array): {
    ctx: OpenGLContext;
    exports: Record<string, ThunkImplementation>;
} {
    const exports: Record<string, ThunkImplementation> = {};
    const ctx = createOpenGLContext({
        getCurrentMemory: () => mem,
        getModule: (name: string) => name === 'opengl32' ? { exports } : undefined,
    } as never);
    Object.assign(exports, createMatrixExports(ctx), createStateExports(ctx));
    exports['glActiveTexture'] = (_c, _m, args) => {
        ctx.activeTextureUnit = (args[0] >>> 0) - GL_TEXTURE0;
        return 0;
    };
    return { ctx, exports };
}

function makeSpyDispatcher() {
    const registrations = new Map<string, RegisteredCapture>();
    return {
        registrations,
        registerStructCaptureWriteBufferFunction(
            dllName: string,
            funcName: string,
            argCount: number,
            ptrArgIndex: number,
            payloadDwords: number,
            handler: WriteBufHandler,
            guards?: readonly StructCaptureScalarGuard[],
        ): void {
            registrations.set(funcName, {
                dllName,
                funcName,
                argCount,
                ptrArgIndex,
                payloadDwords,
                handler,
                guards,
            });
        },
    };
}

function makeTransportSlice(dwords: number[]): { mem8: Uint8Array; mem32: Uint32Array; dataPtr: number } {
    // Non-zero byteOffset verifies DataView / mem32 offset handling on copied transport buffers.
    const backing = new ArrayBuffer((16 + dwords.length) * 4);
    const byteOffset = 32;
    const mem8 = new Uint8Array(backing, byteOffset, (dwords.length + 4) * 4);
    const mem32 = new Uint32Array(backing, byteOffset, dwords.length + 4);
    const dataPtr = 8; // dword index 2 inside slice
    const base = dataPtr >> 2;
    for (let i = 0; i < dwords.length; i++) mem32[base + i] = dwords[i] >>> 0;
    return { mem8, mem32, dataPtr };
}

function f32Bits(v: number): number {
    const ab = new ArrayBuffer(4);
    const dv = new DataView(ab);
    dv.setFloat32(0, v, true);
    return dv.getUint32(0, true);
}

describe('OpenGL pointer-state WBUF', () => {
    it('registers only glLoadMatrixf and guarded glTexGenfv and honors both killswitches', () => {
        const mem = new Uint8Array(4096);
        const { ctx, exports } = makeTestGLContext(mem);
        const g = globalThis as { __noGlPointerStateWbuf?: boolean; __noGlStateWbuf?: boolean };
        const prevPtr = g.__noGlPointerStateWbuf;
        const prevState = g.__noGlStateWbuf;

        try {
            delete g.__noGlPointerStateWbuf;
            delete g.__noGlStateWbuf;

            const d1 = makeSpyDispatcher();
            registerWriteBufferGLPointerStateFunctions(d1, exports, exports, ctx);
            expect([...d1.registrations.keys()].sort()).toEqual(['glLoadMatrixf', 'glTexGenfv']);

            const matReg = d1.registrations.get('glLoadMatrixf')!;
            expect(matReg.argCount).toBe(1);
            expect(matReg.ptrArgIndex).toBe(0);
            expect(matReg.payloadDwords).toBe(16);
            expect(matReg.guards).toBeUndefined();

            const tgReg = d1.registrations.get('glTexGenfv')!;
            expect(tgReg.argCount).toBe(3);
            expect(tgReg.ptrArgIndex).toBe(2);
            expect(tgReg.payloadDwords).toBe(4);
            expect(tgReg.guards).toEqual(GL_TEXGENFV_GUARDS);

            g.__noGlPointerStateWbuf = true;
            const d2 = makeSpyDispatcher();
            registerWriteBufferGLPointerStateFunctions(d2, exports, exports, ctx);
            expect(d2.registrations.size).toBe(0);

            delete g.__noGlPointerStateWbuf;
            g.__noGlStateWbuf = true;
            const d3 = makeSpyDispatcher();
            registerWriteBufferGLPointerStateFunctions(d3, exports, exports, ctx);
            expect(d3.registrations.size).toBe(0);
        } finally {
            if (prevPtr === undefined) delete g.__noGlPointerStateWbuf;
            else g.__noGlPointerStateWbuf = prevPtr;
            if (prevState === undefined) delete g.__noGlStateWbuf;
            else g.__noGlStateWbuf = prevState;
        }
    });

    it('reads provided transport mem8/mem32 copy rather than overwritten live guest memory', () => {
        const guestMem = new Uint8Array(4096);
        const guestDv = new DataView(guestMem.buffer);
        const { ctx, exports } = makeTestGLContext(guestMem);
        const dispatcher = makeSpyDispatcher();
        registerWriteBufferGLPointerStateFunctions(dispatcher, exports, exports, ctx);

        const MAT_PTR = 0x100;
        const PLANE_PTR = 0x200;
        const expectedMat = Array.from({ length: 16 }, (_, i) => i + 1.25);
        const expectedPlane = [0.5, -1.5, 2.25, -0.0];

        // Overwrite guest memory with poison values before drain runs.
        for (let i = 0; i < 16; i++) guestDv.setFloat32(MAT_PTR + i * 4, -999, true);
        for (let i = 0; i < 4; i++) guestDv.setFloat32(PLANE_PTR + i * 4, -888, true);

        const matRing = makeTransportSlice([MAT_PTR, ...expectedMat.map(f32Bits)]);
        dispatcher.registrations.get('glLoadMatrixf')!.handler(matRing.mem8, matRing.mem32, matRing.dataPtr);

        const planeRing = makeTransportSlice([GL_Q, GL_OBJECT_PLANE, PLANE_PTR, ...expectedPlane.map(f32Bits)]);
        dispatcher.registrations.get('glTexGenfv')!.handler(planeRing.mem8, planeRing.mem32, planeRing.dataPtr);

        const actualMat = ctx.currentMatrix();
        for (let i = 0; i < 16; i++) expect(actualMat[i]).toBe(Math.fround(expectedMat[i]));
        const qPlane = ctx.textureUnits[0].texGen[GL_Q - GL_S].objectPlane;
        expect(qPlane[0]).toBe(0.5);
        expect(qPlane[1]).toBe(-1.5);
        expect(qPlane[2]).toBe(2.25);
        expect(Object.is(qPlane[3], -0)).toBe(true);
    });

    it('preserves FIFO ordering across glMatrixMode/glActiveTexture, two units, float32 ±0/NaN, and EYE_PLANE', () => {
        const guestMem = new Uint8Array(4096);
        const guestDv = new DataView(guestMem.buffer);
        const { ctx: wbufCtx, exports: wbufExports } = makeTestGLContext(guestMem);
        const { ctx: outCtx, exports: outExports } = makeTestGLContext(guestMem);
        const dispatcher = makeSpyDispatcher();
        registerWriteBufferGLPointerStateFunctions(dispatcher, wbufExports, wbufExports, wbufCtx);

        const matHandler = dispatcher.registrations.get('glLoadMatrixf')!.handler;
        const planeHandler = dispatcher.registrations.get('glTexGenfv')!.handler;

        const mProjBits = Array.from({ length: 16 }, (_, i) => f32Bits((i + 1) * 0.5));
        mProjBits[0] = 0x80000000; // -0
        mProjBits[1] = 0x00000000; // +0
        mProjBits[2] = 0x7FC12345; // noncanonical NaN payload

        const mTex0Bits = Array.from({ length: 16 }, (_, i) => f32Bits(10 + i));
        const mTex1Bits = Array.from({ length: 16 }, (_, i) => f32Bits(30 + i));
        const mMvBits = [
            2, 0, 0, 0,
            0, 2, 0, 0,
            0, 0, 2, 0,
            5, 6, 7, 1,
        ].map(f32Bits);
        const plane0Bits = [0x3F800000, 0x80000000, 0x7FC00000, 0xC0000000];
        const plane1Bits = [0x40000000, 0x40400000, 0x40800000, 0x40A00000];

        const writeWords = (addr: number, words: number[]) => {
            for (let i = 0; i < words.length; i++) guestDv.setUint32(addr + i * 4, words[i], true);
        };
        const P_PROJ = 0x100, P_TEX0 = 0x200, P_TEX1 = 0x300, P_MV = 0x400, P_PL0 = 0x500, P_PL1 = 0x600;
        writeWords(P_PROJ, mProjBits);
        writeWords(P_TEX0, mTex0Bits);
        writeWords(P_TEX1, mTex1Bits);
        writeWords(P_MV, mMvBits);
        writeWords(P_PL0, plane0Bits);
        writeWords(P_PL1, plane1Bits);

        const dummyX86 = null as unknown as X86Context;

        // Run exact same sequence on normal OUT path...
        outExports.glMatrixMode(dummyX86, guestMem, [GL_PROJECTION]);
        outExports.glLoadMatrixf(dummyX86, guestMem, [P_PROJ]);
        outExports.glMatrixMode(dummyX86, guestMem, [GL_MODELVIEW]);
        outExports.glLoadMatrixf(dummyX86, guestMem, [P_MV]);
        outExports.glMatrixMode(dummyX86, guestMem, [GL_TEXTURE]);
        outExports.glActiveTexture(dummyX86, guestMem, [GL_TEXTURE0]);
        outExports.glLoadMatrixf(dummyX86, guestMem, [P_TEX0]);
        outExports.glTexGenfv(dummyX86, guestMem, [GL_R, GL_OBJECT_PLANE, P_PL0]);
        outExports.glActiveTexture(dummyX86, guestMem, [GL_TEXTURE0 + 1]);
        outExports.glLoadMatrixf(dummyX86, guestMem, [P_TEX1]);
        outExports.glTexGenfv(dummyX86, guestMem, [GL_T, GL_EYE_PLANE, P_PL1]);

        // ...and via WBUF ring FIFO (with guest memory overwritten right after capture).
        const rProj = makeTransportSlice([P_PROJ, ...mProjBits]);
        const rMv = makeTransportSlice([P_MV, ...mMvBits]);
        const rTex0 = makeTransportSlice([P_TEX0, ...mTex0Bits]);
        const rPl0 = makeTransportSlice([GL_R, GL_OBJECT_PLANE, P_PL0, ...plane0Bits]);
        const rTex1 = makeTransportSlice([P_TEX1, ...mTex1Bits]);
        const rPl1 = makeTransportSlice([GL_T, GL_EYE_PLANE, P_PL1, ...plane1Bits]);
        guestMem.fill(0xAA, 0x100, 0x700);

        wbufExports.glMatrixMode(dummyX86, guestMem, [GL_PROJECTION]);
        matHandler(rProj.mem8, rProj.mem32, rProj.dataPtr);
        wbufExports.glMatrixMode(dummyX86, guestMem, [GL_MODELVIEW]);
        matHandler(rMv.mem8, rMv.mem32, rMv.dataPtr);
        wbufExports.glMatrixMode(dummyX86, guestMem, [GL_TEXTURE]);
        wbufExports.glActiveTexture(dummyX86, guestMem, [GL_TEXTURE0]);
        matHandler(rTex0.mem8, rTex0.mem32, rTex0.dataPtr);
        planeHandler(rPl0.mem8, rPl0.mem32, rPl0.dataPtr);
        wbufExports.glActiveTexture(dummyX86, guestMem, [GL_TEXTURE0 + 1]);
        matHandler(rTex1.mem8, rTex1.mem32, rTex1.dataPtr);
        planeHandler(rPl1.mem8, rPl1.mem32, rPl1.dataPtr);

        const assertF32Same = (a: Float32Array, b: Float32Array) => {
            expect(Array.from(new Uint32Array(a.buffer, a.byteOffset, a.length)))
                .toEqual(Array.from(new Uint32Array(b.buffer, b.byteOffset, b.length)));
        };

        assertF32Same(wbufCtx.projectionStack.stack[0], outCtx.projectionStack.stack[0]);
        expect(Object.is(wbufCtx.projectionStack.stack[0][0], -0)).toBe(true);
        expect(Object.is(wbufCtx.projectionStack.stack[0][1], 0)).toBe(true);
        expect(Number.isNaN(wbufCtx.projectionStack.stack[0][2])).toBe(true);
        assertF32Same(wbufCtx.modelviewStack.stack[0], outCtx.modelviewStack.stack[0]);
        assertF32Same(wbufCtx.textureStack.stack[0], outCtx.textureStack.stack[0]);
        assertF32Same(wbufCtx.textureUnits[1].textureStack!.stack[0], outCtx.textureUnits[1].textureStack!.stack[0]);
        assertF32Same(wbufCtx.textureUnits[0].texGen[GL_R - GL_S].objectPlane, outCtx.textureUnits[0].texGen[GL_R - GL_S].objectPlane);
        assertF32Same(wbufCtx.textureUnits[1].texGen[GL_T - GL_S].eyePlane, outCtx.textureUnits[1].texGen[GL_T - GL_S].eyePlane);

        // EYE_PLANE keeps direct float copy without inverse-modelview transformation.
        expect([...wbufCtx.textureUnits[1].texGen[GL_T - GL_S].eyePlane]).toEqual([2, 3, 4, 5]);

        // Normal OUT GL_TEXTURE_GEN_MODE at ramEnd - 4 works without reading 16 bytes.
        const modePtr = guestMem.length - 4;
        guestDv.setFloat32(modePtr, GL_OBJECT_LINEAR, true);
        outExports.glTexGenfv(dummyX86, guestMem, [GL_S, GL_TEXTURE_GEN_MODE, modePtr]);
        expect(outCtx.textureUnits[1].texGen[0].mode).toBe(GL_OBJECT_LINEAR);
        expect(outCtx.error).toBe(GL_NO_ERROR);

        outExports.glTexGenfv(dummyX86, guestMem, [0x9999, GL_OBJECT_PLANE, 0]);
        expect(outCtx.error).toBe(GL_INVALID_ENUM);
    });

    it('ThunkDispatcher clones guard metadata and preserves guards through pending rebind', () => {
        const fake = Object.create(ThunkDispatcher.prototype) as any;
        fake.pendingWriteBufRegistrations = new Map();
        fake.writeBufControlAddr = 0;

        const callerGuards = GL_TEXGENFV_GUARDS.map(g => ({ ...g }));
        const handler: WriteBufHandler = () => {};
        ThunkDispatcher.prototype.registerStructCaptureWriteBufferFunction.call(
            fake,
            'opengl32',
            'glTexGenfv',
            3,
            2,
            4,
            handler,
            callerGuards,
        );

        callerGuards[0].min = 0xBEEF;
        callerGuards.push({ argIndex: 1, min: 0, max: 0 });

        const pending = fake.pendingWriteBufRegistrations.get('opengl32:gltexgenfv');
        expect(pending).toBeDefined();
        expect(pending.structCapture.guards).toEqual(GL_TEXGENFV_GUARDS);

        // Rebind via applyPendingWriteBufferForStub once WBUF ring & stub allocator exist.
        const mem = new Uint8Array(0x40000);
        let bump = 0x1000;
        let patchedTramp = 0;
        let boundId = -1;
        fake.writeBufControlAddr = 0x20000;
        fake.writeBufDataBase = 0x20010;
        fake.writeBufCapacity = 0x4000;
        fake.getMemory = () => mem;
        fake.thunkMemoryManager = {
            stubAllocator: {
                alloc(size: number) {
                    const addr = bump;
                    bump = (bump + size + 15) & ~15;
                    return addr;
                },
            },
        };
        fake.patchStubToTrampoline = (_dll: string, _fn: string, trampAddr: number) => {
            patchedTramp = trampAddr;
            return 17;
        };
        fake.setWriteBufHandler = (id: number) => { boundId = id; };
        fake.noteWriteBufTransportSafety = () => {};
        fake.writeBufArgCountTable = new Uint8Array(64);
        fake.writeBufCoalesceMaskTable = new Uint32Array(64);
        fake.writeBufBarrierTable = new Uint8Array(64);

        fake.applyPendingWriteBufferForStub({
            dllName: 'opengl32',
            functionName: 'glTexGenfv',
            address: 0x3000,
            functionId: 17,
        });

        expect(patchedTramp).toBe(0x1000);
        expect(bump - 0x1000).toBeGreaterThan(224);
        expect(boundId).toBe(17);
        expect(fake.writeBufArgCountTable[17]).toBe(7);
        expect(fake.writeBufBarrierTable[17]).toBe(0);
    });

    it('ignores GL_COMPILE execution during WBUF drain', () => {
        const mem = new Uint8Array(4096);
        const { ctx, exports } = makeTestGLContext(mem);
        const dispatcher = makeSpyDispatcher();
        registerWriteBufferGLPointerStateFunctions(dispatcher, exports, exports, ctx);

        ctx.compilingList = 1;
        ctx.compilingListMode = GL_COMPILE;
        const ring = makeTransportSlice([0x100, ...Array.from({ length: 16 }, () => f32Bits(9))]);
        dispatcher.registrations.get('glLoadMatrixf')!.handler(ring.mem8, ring.mem32, ring.dataPtr);
        expect(ctx.currentMatrix()[0]).toBe(1); // identity untouched during GL_COMPILE
        expect(ctx.compilingCommands.length).toBe(1);
    });
});


it('keeps invalid-coordinate rejection before even borrowing guest memory on the OUT fallback', () => {
    const mem = new Uint8Array(4096);
    const {ctx, exports} = makeTestGLContext(mem);
    let borrows = 0;
    ctx.process.getCurrentMemory = () => { borrows++; throw new Error('memory must not be borrowed'); };
    expect(() => exports.glTexGenfv(null as never, mem, [0x9999, GL_OBJECT_PLANE, 0xfffffff0])).not.toThrow();
    expect(ctx.error).toBe(GL_INVALID_ENUM);
    expect(borrows).toBe(0);
});
