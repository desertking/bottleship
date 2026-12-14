import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { createOpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createStateExports } from "../../src/worker/modules/opengl32/state";
import { attribStackDepths, captureAttribStacks, restoreAttribStacks } from "../../src/worker/modules/opengl32/attrib-stack";
import { decodeValue, encodeValue, type SaveValue } from "../../src/worker/savestate/value-codec";

const GL_ALL_ATTRIB_BITS = 0x000fffff;
const GL_ENABLE_BIT = 0x2000;
const GL_COLOR_BUFFER_BIT = 0x4000;
const GL_CLIENT_ALL_ATTRIB_BITS = 0xffffffff;
const GL_LIGHTING = 0x0B50, GL_FOG = 0x0B60, GL_CULL_FACE = 0x0B44, GL_DEPTH_TEST = 0x0B71, GL_BLEND = 0x0BE2, GL_TEXTURE_2D = 0x0DE1;
const GL_SRC_ALPHA = 0x0302, GL_ONE_MINUS_SRC_ALPHA = 0x0303, GL_ONE = 1, GL_ZERO = 0;
const GL_STACK_UNDERFLOW = 0x0504, GL_STACK_OVERFLOW = 0x0503;

function fixture() {
    const mem = new Uint8Array(0x4000);
    Mem.bind(() => mem);
    const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const exports = createStateExports(ctx);
    const call = (name: string, ...args: number[]) => exports[name]!(null as never, mem, args);
    return { ctx, call };
}

function on(ctx: ReturnType<typeof fixture>["ctx"]): number[] {
    return [GL_LIGHTING, GL_FOG, GL_CULL_FACE, GL_DEPTH_TEST, GL_BLEND, GL_TEXTURE_2D].filter(cap => ctx.enableFlags.has(cap));
}

test("the MiniB3D handover: 2D state pushed, 3D state set, the pop brings the 2D state back", () => {
    const { ctx, call } = fixture();
    call("glEnable", GL_BLEND);
    call("glEnable", GL_TEXTURE_2D);
    call("glBlendFunc", GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    call("glPushAttrib", GL_ALL_ATTRIB_BITS);
    call("glPushClientAttrib", GL_CLIENT_ALL_ATTRIB_BITS);
    for (const cap of [GL_LIGHTING, GL_FOG, GL_CULL_FACE, GL_DEPTH_TEST]) call("glEnable", cap);
    call("glDisable", GL_BLEND);
    call("glBlendFunc", GL_ONE, GL_ZERO);
    call("glCullFace", 0x0404);
    ctx.lights[0]!.diffuse.set([0.1, 0.2, 0.3, 1]);
    ctx.fogColor.set([1, 0, 0, 1]);
    ctx.textureUnits[0]!.enabled2d = false;
    ctx.matrixMode = 0x1701;
    ctx.unpackAlignment = 1;
    expect(on(ctx)).toEqual([GL_LIGHTING, GL_FOG, GL_CULL_FACE, GL_DEPTH_TEST, GL_TEXTURE_2D]);
    expect(attribStackDepths(ctx)).toEqual({ server: 1, client: 1 });

    const saved = decodeValue(encodeValue(captureAttribStacks(ctx) as unknown as SaveValue));
    call("glPopClientAttrib");
    call("glPopAttrib");
    expect(on(ctx)).toEqual([GL_BLEND, GL_TEXTURE_2D]);
    expect([ctx.blendSrc, ctx.blendDst, ctx.cullFace, ctx.matrixMode, ctx.unpackAlignment]).toEqual([GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, 0x0405, 0x1700, 4]);
    expect([...ctx.lights[0]!.diffuse]).toEqual([1, 1, 1, 1]);
    expect([...ctx.fogColor]).toEqual([0, 0, 0, 0]);
    expect(ctx.textureUnits[0]!.enabled2d).toBe(true);
    expect(attribStackDepths(ctx)).toEqual({ server: 0, client: 0 });

    restoreAttribStacks(ctx, saved as never);
    expect(attribStackDepths(ctx)).toEqual({ server: 1, client: 1 });
    call("glPopAttrib");
    expect(ctx.blendSrc).toBe(GL_SRC_ALPHA);
});

test("a partial mask restores only its own groups", () => {
    const { ctx, call } = fixture();
    call("glPushAttrib", GL_ENABLE_BIT);
    call("glEnable", GL_DEPTH_TEST);
    call("glBlendFunc", GL_ONE, GL_ONE);
    call("glPopAttrib");
    expect(ctx.enableFlags.has(GL_DEPTH_TEST)).toBe(false);
    expect([ctx.blendSrc, ctx.blendDst]).toEqual([GL_ONE, GL_ONE]);
    call("glPushAttrib", GL_COLOR_BUFFER_BIT);
    call("glEnable", GL_BLEND);
    call("glEnable", GL_FOG);
    call("glPopAttrib");
    expect(on(ctx)).toEqual([GL_FOG]);
});

test("underflow and overflow raise the GL stack errors", () => {
    const { ctx, call } = fixture();
    call("glPopAttrib");
    expect(ctx.error).toBe(GL_STACK_UNDERFLOW);
    ctx.error = 0;
    for (let i = 0; i < 16; i++) call("glPushAttrib", GL_ENABLE_BIT);
    expect(ctx.error).toBe(0);
    call("glPushAttrib", GL_ENABLE_BIT);
    expect(ctx.error).toBe(GL_STACK_OVERFLOW);
    ctx.error = 0;
    call("glPopClientAttrib");
    expect(ctx.error).toBe(GL_STACK_UNDERFLOW);
});
