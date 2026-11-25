import { OpenGL32 } from "../../src/worker/modules/opengl32";
import * as GL from "../../src/worker/modules/opengl32/constants";

const host = globalThis as { __glListMeshes?: boolean; __glSelectLists?: boolean };
const mem = new Uint8Array(1 << 20);
const count = Number(process.env.GL_BENCH_VERTS ?? 750);
const triangles = new Float32Array(mem.buffer, 4096, count * 8);
for (let v = 0; v < count; v++) {
    triangles.set([-0.25 + (v % 3 === 1 ? 0.5 : 0), -0.25 + (v % 3 === 2 ? 0.5 : 0),
        0.25 + Math.floor(v / 3) / count, v % 2, v % 3, 0, 0, 1], v * 8);
}
new Float32Array(mem.buffer, 256, 8).set([0.6, 0.3, 0.4, 1, 0.4, 0.3, 0.6, 1]);

function rig(enabled: boolean) {
    host.__glListMeshes = enabled;
    const gl = new OpenGL32();
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    ctx.executor = { supportsGpuLighting: () => true } as never;
    const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    call("glEnable", GL.GL_LIGHTING);
    call("glEnable", GL.GL_LIGHT0);
    call("glNewList", 1, GL.GL_COMPILE);
    call("glEnableClientState", GL.GL_VERTEX_ARRAY);
    call("glEnableClientState", GL.GL_NORMAL_ARRAY);
    call("glEnableClientState", GL.GL_TEXTURE_COORD_ARRAY);
    call("glVertexPointer", 3, GL.GL_FLOAT, 32, 4096);
    call("glTexCoordPointer", 2, GL.GL_FLOAT, 32, 4096 + 12);
    call("glNormalPointer", GL.GL_FLOAT, 32, 4096 + 20);
    call("glDrawArrays", GL.GL_TRIANGLES, 0, count);
    call("glDisableClientState", GL.GL_VERTEX_ARRAY);
    call("glDisableClientState", GL.GL_NORMAL_ARRAY);
    call("glDisableClientState", GL.GL_TEXTURE_COORD_ARRAY);
    call("glEndList");
    const list = gl.exports.glCallList.bind(null, null as never, mem, [1]);
    const material = gl.exports.glMaterialfv.bind(null, null as never, mem);
    const materialA = [GL.GL_FRONT_AND_BACK, GL.GL_DIFFUSE, 256];
    const materialB = [GL.GL_FRONT_AND_BACK, GL.GL_DIFFUSE, 272];
    call("glSelectBuffer", 4096, 1 << 19);
    function select(pickX: number, pickY: number, scale: number) {
        const projection = ctx.projectionStack.stack[0];
        projection[0] = projection[5] = scale;
        projection[12] = pickX;
        projection[13] = pickY;
        call("glRenderMode", GL.GL_SELECT);
        call("glInitNames");
        for (let i = 0; i < 48; i++) {
            ctx.modelviewStack.stack[0][12] = (i & 7) * 0.0625;
            call("glPushName", i + 1);
            list();
            call("glPopName");
        }
        return call("glRenderMode", GL.GL_RENDER);
    }
    return {
        render() {
            for (let i = 0; i < 48; i++) {
                ctx.modelviewStack.stack[0][12] = (i & 7) * 0.0625;
                list();
            }
            const draws = ctx.commands.count;
            ctx.commands.reset();
            ctx.vertArena.reset();
            return draws;
        },
        select: () => select(0, 0, 1),
        selectStill: () => select(-7.8, 1, 32),
        selectMoving: (frame: number) => {
            const step = frame % 193;
            return select((step - 96) * 0.1875, (step % 13 - 6) * 0.35, 32);
        },
        repeated() { for (let i = 0; i < 512; i++) material(materialA); return ctx.materialFrontDiffuse[0]; },
        alternating() {
            for (let i = 0; i < 512; i++) material(i & 1 ? materialA : materialB);
            return ctx.materialFrontDiffuse[0];
        },
    };
}

const before = rig(false);
const after = rig(true);
const frames = Number(process.env.GL_BENCH_FRAMES ?? 100);
const rounds = 7;
for (const name of ["render", "select", "selectStill", "selectMoving", "repeated", "alternating"] as const) {
    if (process.env.GL_BENCH_MODE && !process.env.GL_BENCH_MODE.split(",").includes(name)) continue;
    const measure = (r: ReturnType<typeof rig>) => {
        host.__glListMeshes = host.__glSelectLists = r === after;
        const t = performance.now();
        let result = 0;
        for (let i = 0; i < frames; i++) result = Number(r[name](i));
        return { ns: (performance.now() - t) * 1e6 / (frames * (name === "render" || name.startsWith("select") ? 48 : 512)), result };
    };
    for (let i = 0; i < 3; i++) { measure(before); measure(after); }
    const a = [], b = [];
    for (let i = 0; i < rounds; i++) {
        if (i & 1) { b.push(measure(after)); a.push(measure(before)); }
        else { a.push(measure(before)); b.push(measure(after)); }
    }
    const median = (v: typeof a) => v.sort((l, r) => l.ns - r.ns)[rounds >> 1];
    console.log(JSON.stringify({ verts: count, mode: name, off: median(a), on: median(b) }));
}
