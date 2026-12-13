import { expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import * as GL from "../../src/worker/modules/opengl32/constants";

function rig() {
    const gl = new OpenGL32();
    const mem = new Uint8Array(8192);
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    ctx.executor = { supportsGpuLighting: () => true } as never;
    const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    const verts = new Float32Array(mem.buffer, 4096, 24);
    verts.set([
        -0.5, -0.5, 0, 0, 0, 0, 0, 1,
         0.5, -0.5, 0, 1, 0, 0, 0, 1,
        -0.5,  0.5, 0, 0, 1, 0, 0, 1,
    ]);
    function compile() {
        call("glNewList", 1, GL.GL_COMPILE);
        call("glEnableClientState", GL.GL_VERTEX_ARRAY);
        call("glEnableClientState", GL.GL_NORMAL_ARRAY);
        call("glEnableClientState", GL.GL_TEXTURE_COORD_ARRAY);
        call("glVertexPointer", 3, GL.GL_FLOAT, 32, 4096);
        call("glNormalPointer", GL.GL_FLOAT, 32, 4116);
        call("glTexCoordPointer", 2, GL.GL_FLOAT, 32, 4108);
        call("glDrawArrays", GL.GL_TRIANGLES, 0, 3);
        call("glDisableClientState", GL.GL_VERTEX_ARRAY);
        call("glDisableClientState", GL.GL_NORMAL_ARRAY);
        call("glDisableClientState", GL.GL_TEXTURE_COORD_ARRAY);
        call("glEndList");
    }
    function select() {
        call("glSelectBuffer", 4, 256);
        call("glRenderMode", GL.GL_SELECT);
        call("glInitNames");
        call("glPushName", 7);
        call("glCallList", 1);
        const hits = call("glRenderMode", GL.GL_RENDER);
        const words = Array.from(new Uint32Array(mem.buffer, 256, 4));
        return { hits, words };
    }
    return { call, ctx, verts, compile, select };
}

test("render meshes own vertices and selection still reads the live arrays", () => {
    const host = globalThis as { __glListMeshes?: boolean; __openglVboEnabled?: boolean };
    const saved = host.__glListMeshes;
    const savedVbo = host.__openglVboEnabled;
    try {
        host.__openglVboEnabled = false;
        host.__glListMeshes = false;
        const control = rig();
        control.compile();
        const test = rig();
        // The measurement wrapper can set the flag after module initialization.
        host.__glListMeshes = true;
        test.compile();
        expect(test.select()).toEqual(control.select());
        expect(test.select().hits).toBe(1);
        test.verts[0] = test.verts[8] = test.verts[16] = 2;
        control.verts[0] = control.verts[8] = control.verts[16] = 2;
        expect(test.select()).toEqual(control.select());
        expect(test.select().hits).toBe(0);

        test.call("glCallList", 1);
        test.call("glCallList", 1);
        const draw = test.ctx.commands.listMeshes.get(0)!;
        expect(draw.instances).toBe(2);
        expect(draw.mesh.vertices[0]).toBe(-0.5);
        expect(test.ctx.vertArena.used).toBe(0);
        expect(test.ctx.vertexArray.enabled).toBe(false);
        expect(test.ctx.vertexArray.pointer).toBe(4096);
        test.compile();
        test.call("glCallList", 1);
        expect(test.ctx.commands.listMeshes.get(1)!.mesh.vertices[0]).toBe(2);
        test.call("glDeleteLists", 1, 1);
        test.call("glCallList", 1);
        expect(test.ctx.commands.count).toBe(2);
    } finally {
        host.__glListMeshes = saved;
        host.__openglVboEnabled = savedVbo;
    }
});
