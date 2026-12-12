import { expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { DF_THIRD_TEXTURE, CMD_I32, CI_FLAGS, CI_VERT_COUNT } from "../../src/worker/modules/opengl32/context";
import { GL_FLOAT, GL_OBJECT_LINEAR, GL_OBJECT_PLANE, GL_Q, GL_S, GL_T,
    GL_TEXTURE0, GL_TEXTURE_2D, GL_TEXTURE_GEN_MODE, GL_TEXTURE_GEN_S, GL_TRIANGLES, GL_UNSIGNED_SHORT,
} from "../../src/worker/modules/opengl32/constants";

test("third generated unit records compact coordinates per indexed draw and clears them at reset", () => {
    const flags = globalThis as { __openglThirdTextureUnit?: boolean };
    const previous = flags.__openglThirdTextureUnit;
    const memory = new Uint8Array(16 * 1024);
    const floats = new Float32Array(memory.buffer);
    const gl = new OpenGL32();
    try {
        flags.__openglThirdTextureUnit = true;
        gl.initialize({ getCurrentMemory: () => memory, dispatcher: {}, getModule: () => gl } as never);
        const ctx = gl.getContext()!;
        const call = (name: string, ...args: number[]) => gl.exports[name]!(null as never, memory, args);
        call("glActiveTexture", GL_TEXTURE0 + 2);
        call("glEnable", GL_TEXTURE_2D);
        call("glBindTexture", GL_TEXTURE_2D, 38);
        const plane = (coord: number, x: number, w: number) => {
            call("glTexGeni", coord, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR);
            floats.set([x, 0, 0, w], 8192 / 4);
            call("glTexGenfv", coord, GL_OBJECT_PLANE, 8192);
            call("glEnable", GL_TEXTURE_GEN_S + coord - GL_S);
        };
        plane(GL_S, 0.5, 0.5);
        plane(GL_T, 0, 0.5);
        plane(GL_Q, 0, 2);
        floats.set([-1,-1,0, 1,-1,0, -1,1,0, 1,1,0], 1024 / 4);
        new Uint16Array(memory.buffer, 512, 6).set([0,1,2, 1,3,2]);
        call("glVertexPointer", 3, GL_FLOAT, 0, 1024);
        call("glEnableClientState", 0x8074);
        call("glDrawElements", GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 512);
        plane(GL_Q, 0, 1);
        call("glDrawElements", GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 512);
        expect(ctx.commands.thirdTextures?.get(0)).toMatchObject({ texture: 38, coordOffset: 0 });
        const count = ctx.commands.i32[CI_VERT_COUNT]!;
        expect(ctx.commands.thirdTextures?.get(1)).toMatchObject({ texture: 38, coordOffset: 3 * count });
        expect(ctx.commands.i32[CI_FLAGS]! & DF_THIRD_TEXTURE).toBe(DF_THIRD_TEXTURE);
        expect(ctx.commands.i32[CMD_I32 + CI_FLAGS]! & DF_THIRD_TEXTURE).toBe(DF_THIRD_TEXTURE);
        expect(Array.from(ctx.vertArena.thirdTexCoords!.subarray(0, 6))).toEqual([0, .5, 2, 1, .5, 2]);
        expect(Array.from(ctx.vertArena.thirdTexCoords!.subarray(3 * count, 3 * count + 6))).toEqual([0, .5, 1, 1, .5, 1]);
        expect(gl.getThirdTextureStats()).toMatchObject({ draws: 2, vertices: 2 * count, frames: 1 });
        ctx.commands.reset();
        ctx.vertArena.reset();
        expect(ctx.commands.thirdTextures?.size).toBe(0);
        expect(ctx.vertArena.thirdTexCoordUsed).toBe(0);
    } finally {
        flags.__openglThirdTextureUnit = previous;
    }
});
