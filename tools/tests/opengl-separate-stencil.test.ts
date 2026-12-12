import { expect, test } from "bun:test";
import {
    CI_STENCIL_FAIL, CI_STENCIL_FUNC, CI_STENCIL_ZFAIL, CI_STENCIL_ZPASS,
    CMD_F32, CMD_I32, createOpenGLContext, DF_STENCIL_SEPARATE,
} from "../../src/worker/modules/opengl32/context";
import { drawFlags, drawRecordMatches, writeDrawRecord } from "../../src/worker/modules/opengl32/immediate";
import { createStateExports } from "../../src/worker/modules/opengl32/state";
import * as GL from "../../src/worker/modules/opengl32/constants";

test("ATI stencil state preserves the other face and prevents incompatible draw merging", () => {
    const mem = new Uint8Array(4096);
    const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const api = createStateExports(ctx);
    const call = (name: string, ...args: number[]) => api[name]!(null as never, mem, args);
    call("glEnable", GL.GL_STENCIL_TEST);
    call("glStencilFuncSeparateATI", GL.GL_EQUAL, GL.GL_NEVER, 999, 0x7F);
    call("glStencilOpSeparateATI", GL.GL_FRONT, GL.GL_INVERT, GL.GL_INCR_WRAP, GL.GL_DECR_WRAP);
    call("glStencilOpSeparateATI", GL.GL_BACK, GL.GL_ZERO, GL.GL_REPLACE, GL.GL_KEEP);
    expect(ctx.stencilRef).toBe(255);
    expect(ctx.stencilMask).toBe(0x7F);

    const flags = drawFlags(ctx);
    expect(flags & DF_STENCIL_SEPARATE).toBe(DF_STENCIL_SEPARATE);
    const words = new Int32Array(CMD_I32);
    const floats = new Float32Array(CMD_F32);
    writeDrawRecord(ctx, words, floats, 0, 0, GL.GL_TRIANGLES, flags);
    for (const [slot, front, back] of [
        [CI_STENCIL_FUNC, GL.GL_EQUAL, GL.GL_NEVER],
        [CI_STENCIL_FAIL, GL.GL_INVERT, GL.GL_ZERO],
        [CI_STENCIL_ZFAIL, GL.GL_INCR_WRAP, GL.GL_REPLACE],
        [CI_STENCIL_ZPASS, GL.GL_DECR_WRAP, GL.GL_KEEP],
    ] as const) {
        expect(words[slot]! & 0xFFFF).toBe(front);
        expect(words[slot]! >>> 16).toBe(back);
    }
    expect(drawRecordMatches(ctx, words, floats, 0, 0, GL.GL_TRIANGLES, flags)).toBe(true);
    call("glStencilOpSeparateATI", GL.GL_BACK, GL.GL_INCR, GL.GL_REPLACE, GL.GL_KEEP);
    expect(drawRecordMatches(ctx, words, floats, 0, 0, GL.GL_TRIANGLES, flags)).toBe(false);

    call("glStencilOpSeparateATI", GL.GL_FRONT_AND_BACK, GL.GL_KEEP, GL.GL_INVERT, GL.GL_REPLACE);
    expect(ctx.stencilBackFail).toBeNull();
    call("glStencilOpSeparateATI", GL.GL_FRONT, GL.GL_DECR, GL.GL_KEEP, GL.GL_KEEP);
    expect(ctx.stencilBackZFail).toBe(GL.GL_INVERT);
    expect(ctx.stencilBackZPass).toBe(GL.GL_REPLACE);
    call("glStencilOp", GL.GL_KEEP, GL.GL_KEEP, GL.GL_KEEP);
    call("glStencilFunc", GL.GL_ALWAYS, 0, 0xFF);
    expect(drawFlags(ctx) & DF_STENCIL_SEPARATE).toBe(0);
});

test("ATI stencil rejects invalid enums and changes during a primitive", () => {
    const mem = new Uint8Array(4096);
    const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const api = createStateExports(ctx);
    const call = (name: string, ...args: number[]) => api[name]!(null as never, mem, args);
    call("glStencilOpSeparateATI", GL.GL_FRONT, GL.GL_KEEP, GL.GL_KEEP, 0xFFFF);
    expect(ctx.error).toBe(GL.GL_INVALID_ENUM);
    expect(ctx.stencilBackZPass).toBeNull();
    call("glStencilFuncSeparateATI", GL.GL_NEVER, 0, 1, 0);
    expect(ctx.error).toBe(GL.GL_INVALID_ENUM);
    expect(ctx.stencilFunc).toBe(GL.GL_ALWAYS);
    ctx.immediateMode = true;
    call("glStencilOpSeparateATI", GL.GL_FRONT, GL.GL_KEEP, GL.GL_KEEP, GL.GL_INCR);
    expect(ctx.error).toBe(GL.GL_INVALID_OPERATION);
    expect(ctx.stencilZPass).toBe(GL.GL_KEEP);
});
