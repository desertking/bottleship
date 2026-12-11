import { expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { createOpenGLContext, VERT_FLOATS, DF_GPU_LIGHTING, CI_FLAGS, type OpenGLContext, textureStackForUnit } from "../../src/worker/modules/opengl32/context";
import { createArrayExports } from "../../src/worker/modules/opengl32/arrays";
import { gatherArenaTextureSideband, gatherCubeQ, gatherVertices, sequentialIndices } from "../../src/worker/modules/opengl32/client-arrays";
import { arenaReserve, emitArenaDraw } from "../../src/worker/modules/opengl32/immediate";
import { armGLFrameCapture, captureGLFrameIfArmed, takeGLFrameCapture } from "../../src/worker/modules/opengl32/frame-capture";
import * as GL from "../../src/worker/modules/opengl32/constants";

function fixture() {
    const mem = new Uint8Array(0x10000);
    const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const vertices = new Float32Array(mem.buffer, 0x1000, 9);
    vertices.set([-1, 0, 0, 1, 0, 0, 0, 1, 0]);
    Object.assign(ctx.vertexArray, { enabled: true, pointer: 0x1000, size: 3, type: GL.GL_FLOAT });
    for (let unit = 0; unit < 2; unit++) {
        const address = 0x2000 + unit * 0x100;
        new Float32Array(mem.buffer, address, 12).set([.65, .5, -1, .25, .65, .5, 1, NaN, .65, .5, 0, -0]);
        Object.assign(ctx.texCoordArrays[unit], { enabled: true, pointer: address, size: 4, type: GL.GL_FLOAT });
        const texture = ctx.textureUnits[unit];
        texture.enabled2d = true;
        texture.texGenMask = 8;
        texture.texGen[3].mode = GL.GL_OBJECT_LINEAR;
        texture.texGen[3].objectPlane.set([.9, 0, 0, 1]);
        texture.texGen[3].eyePlane.set([0, .5, 0, 1]);
    }
    return { ctx, mem };
}
function draw(ctx: OpenGLContext, elide: boolean) {
    const idx = sequentialIndices(0, 3);
    const base = arenaReserve(ctx, 3);
    gatherVertices(ctx, idx, 3, ctx.vertArena.data, base, true);
    gatherArenaTextureSideband(ctx, idx, 3, base, elide);
    emitArenaDraw(ctx, GL.GL_TRIANGLES, base, 3);
}
function words(v: Float32Array | null, length?: number) {
    return v ? [...new Uint32Array(v.buffer, v.byteOffset, length ?? v.length)] : null;
}
function output(ctx: OpenGLContext) {
    return {
        vertices: words(ctx.vertArena.data, ctx.vertArena.used),
        q: words(ctx.vertArena.cubeQ, ctx.vertArena.used / VERT_FLOATS * 2),
        sideband: words(ctx.vertArena.cubeDirections, ctx.vertArena.used / VERT_FLOATS * 2),
        i32: [...ctx.commands.i32.slice(0, ctx.commands.count * 37)],
        f32: words(ctx.commands.f32, ctx.commands.count * 20),
        lighting: words(ctx.commands.lightingData, ctx.commands.lightingUsed),
    };
}

test("direct Q gather elides only coordinates overwritten before final emission", () => {
    for (const mode of [GL.GL_OBJECT_LINEAR, GL.GL_EYE_LINEAR]) {
        for (const cube of [false, true]) {
            for (const mask of [0, 1, 2, 3]) {
                const a = fixture(), b = fixture();
                for (const { ctx } of [a, b]) {
                    for (let unit = 0; unit < 2; unit++) {
                        ctx.textureUnits[unit].texGenMask = mask & (1 << unit) ? 8 : 0;
                        ctx.textureUnits[unit].texGen[3].mode = unit ? mode : GL.GL_OBJECT_LINEAR;
                    }
                    ctx.textureUnits[1].enabledCube = cube;
                    // Cube matrix consumes Q in its translation, before sampling.
                    textureStackForUnit(ctx, 1).stack[0][12] = 2;
                }
                draw(a.ctx, false);
                draw(b.ctx, true);
                expect(output(b.ctx)).toEqual(output(a.ctx));
            }
        }
    }
});

test("raw Q gather and ArrayElement retain input while direct contract skips generated values", () => {
    const { ctx } = fixture();
    const idx = sequentialIndices(0, 3);
    const raw = gatherCubeQ(ctx, idx, 3)!;
    expect(raw[0]).toBe(.25);
    expect(Number.isNaN(raw[2])).toBe(true);
    expect(Object.is(raw[4], -0)).toBe(true);
    const base = arenaReserve(ctx, 3);
    gatherArenaTextureSideband(ctx, idx, 3, base, true);
    expect(ctx.vertArena.cubeQ).toBeNull();
    const api = createArrayExports(ctx);
    api.glArrayElement(null as never, null as never, [0]);
    expect(ctx.immediateCubeQ![0]).toBe(.25);
});

test("Q disable, current coordinates, mixed modes, and reused range preserve exact output", () => {
    const a = fixture(), b = fixture();
    for (let step = 0; step < 4; step++) {
        for (const { ctx } of [a, b]) {
            ctx.textureUnits[0].texGenMask = step & 1 ? 0 : 8;
            ctx.textureUnits[1].texGen[0].mode = GL.GL_SPHERE_MAP;
            ctx.textureUnits[1].texGenMask = step === 1 ? 1 : 9;
            ctx.texCoordArrays[1].enabled = step !== 2;
            ctx.currentTexCoord[1][3] = .125;
            if (step === 3) { ctx.vertArena.reset(); ctx.commands.reset(); }
        }
        draw(a.ctx, false);
        draw(b.ctx, true);
        expect(output(b.ctx)).toEqual(output(a.ctx));
    }
});

test("capture and GPU lighting see the same post-generator values", () => {
    for (const projective of [false, true]) {
        const captures = [];
        const results = [];
        for (const elide of [false, true]) {
            const { ctx } = fixture();
            ctx.executor = { supportsGpuLighting: () => true } as never;
            ctx.enableFlags.add(GL.GL_LIGHTING);
            for (const unit of ctx.textureUnits) unit.texGen[3].objectPlane.set([0, 0, 0, projective ? 2 : 1]);
            armGLFrameCapture({ drawState: true }, ctx);
            draw(ctx, elide);
            expect(!!(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING)).toBe(!projective);
            captureGLFrameIfArmed(ctx, 640, 480);
            captures.push(takeGLFrameCapture());
            results.push(output(ctx));
        }
        expect(captures[1]).toEqual(captures[0]);
        expect(results[1]).toEqual(results[0]);
    }
});

test("unreadable full four-component array remains rejected before Q elision", () => {
    const { ctx, mem } = fixture();
    ctx.texCoordArrays[0].pointer = mem.length - 4;
    const api = createArrayExports(ctx);
    api.glDrawArrays(null as never, mem, [GL.GL_TRIANGLES, 0, 3]);
    expect(ctx.error).toBe(GL.GL_INVALID_OPERATION);
    expect(ctx.commands.count).toBe(0);
});


test("display-list array replay retains raw Q when call-time TexGen is disabled", () => {
    const mem = new Uint8Array(0x10000);
    const gl = new OpenGL32();
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    new Float32Array(mem.buffer, 0x1000, 9).set([-1, 0, 0, 1, 0, 0, 0, 1, 0]);
    new Float32Array(mem.buffer, 0x2000, 12).set([.65, .5, 0, .25, .65, .5, 0, .5, .65, .5, 0, .75]);
    call("glVertexPointer", 3, GL.GL_FLOAT, 0, 0x1000);
    call("glTexCoordPointer", 4, GL.GL_FLOAT, 0, 0x2000);
    call("glEnableClientState", GL.GL_VERTEX_ARRAY);
    call("glEnableClientState", GL.GL_TEXTURE_COORD_ARRAY);
    call("glEnable", GL.GL_TEXTURE_2D);
    ctx.textureUnits[0].texGenMask = 8;
    call("glNewList", 1, GL.GL_COMPILE);
    call("glDrawArrays", GL.GL_TRIANGLES, 0, 3);
    call("glEndList");
    // The generator can change between recording and replay; raw gather stays available.
    ctx.textureUnits[0].texGenMask = 0;
    call("glCallList", 1);
    expect([ctx.vertArena.cubeDirections![0], ctx.vertArena.cubeDirections![2], ctx.vertArena.cubeDirections![4]])
        .toEqual([.25, .5, .75]);
});

test("indexed and subsequent array draws publish generated Q at independent offsets", () => {
    const { ctx, mem } = fixture();
    const api = createArrayExports(ctx);
    mem.set([2, 0, 1], 0x3000);
    api.glDrawElements(null as never, mem, [GL.GL_TRIANGLES, 3, GL.GL_UNSIGNED_BYTE, 0x3000]);
    ctx.textureUnits[1].texGenMask = 0;
    api.glDrawArrays(null as never, mem, [GL.GL_TRIANGLES, 0, 3]);
    const stream = ctx.vertArena.cubeDirections!;
    expect([stream[0], stream[2], stream[4]]).toEqual([1, Math.fround(1 - Math.fround(.9)), Math.fround(1 + Math.fround(.9))]);
    expect([stream[6], stream[8], stream[10]]).toEqual([Math.fround(1 - Math.fround(.9)), Math.fround(1 + Math.fround(.9)), 1]);
    expect(stream[7]).toBe(.25);
    expect(Number.isNaN(stream[9])).toBe(true);
    expect(Object.is(stream[11], -0)).toBe(true);
    // Adjacent compatible draws retain the existing command merge.
    expect(ctx.commands.count).toBe(1);
});

test("selection and unsupported Q modes retain the unmodified raw gather", () => {
    for (const selecting of [false, true]) {
        const { ctx } = fixture();
        ctx.renderMode = selecting ? GL.GL_SELECT : GL.GL_RENDER;
        ctx.textureUnits[0].texGen[3].mode = GL.GL_SPHERE_MAP;
        const idx = sequentialIndices(0, 3);
        gatherArenaTextureSideband(ctx, idx, 3, 0, true);
        expect(ctx.vertArena.cubeQ![0]).toBe(.25);
        expect(Number.isNaN(ctx.vertArena.cubeQ![2])).toBe(true);
        expect(Object.is(ctx.vertArena.cubeQ![4], -0)).toBe(true);
        if (selecting) expect(ctx.vertArena.cubeQ![1]).toBe(.25);
    }
});
