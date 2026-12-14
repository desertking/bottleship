import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import {
    CI_FLAGS, CI_TEX_ID0, CI_TYPE, CI_VERT_COUNT, CI_VERT_OFFSET, CMD_I32, DF_GPU_LIGHTING, DF_LIST_MESH,
    GLDrawCommandType, VERT_FLOATS,
} from "../../src/worker/modules/opengl32/context";
import { listLightingColorOffset } from "../../src/worker/modules/opengl32/lighting";
import * as GL from "../../src/worker/modules/opengl32/constants";

const f32 = Math.fround;
const sum = (a: number, b: number) => f32(a + b);
const product = (a: number, b: number) => f32(a * b);
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => sum(s, product(v, b[i])), 0);
const length = (v: number[]) => f32(Math.sqrt(dot(v, v)));
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const power = (base: number, exponent: number) => exponent === 0 ? 1 : f32(base ** exponent);
const unit = (v: number[]) => {
    const magnitude = length(v);
    return v.map(x => magnitude === 0 ? 0 : f32(x / magnitude));
};
const bits = (value: number) => new Int32Array(new Float32Array([value]).buffer)[0];

function shade(data: Float32Array, state: number, pos: number[], normal: number[], vertexColor?: number[], materialIndex = 0) {
    const read = (i: number) => Array.from(data.subarray(i * 4, i * 4 + 4));
    const multiply = (offset: number, input: number[], rows: number) => {
        const columns = input.map((_, i) => read(offset + i));
        return Array.from({ length: rows }, (_, row) => dot(columns.map(col => col[row]), input));
    };
    const clip = multiply(state, pos, 4);
    if (!vertexColor && read(state + 13)[2] < 0) return { clip, color: read(state + 11).map(clamp) };
    const color = vertexColor ?? Array.from(data.subarray(listLightingColorOffset(data, state), listLightingColorOffset(data, state) + 4));
    const [normalize, localViewer, separate, lightCount] = read(state + 12);
    const [frontTrack, , snapshotCount] = read(state + 13);
    const lights = state + 14;
    const mat = lights + lightCount * 6 + 2 * Math.min(materialIndex, Math.max(0, snapshotCount)) * 5;
    const ambient = frontTrack & 1 ? color : read(mat);
    const diffuse = frontTrack & 2 ? color : read(mat + 1);
    const specular = frontTrack & 4 ? color : read(mat + 2);
    const emission = frontTrack & 8 ? color : read(mat + 3);
    const [shininess] = read(mat + 4);
    const n0 = multiply(state + 8, normal, 3);
    const n = normalize ? unit(n0) : n0;
    const eye = multiply(state + 4, pos, 4);
    const eyePosition = eye.slice(0, 3).map(v => eye[3] === 0 ? v : f32(v / eye[3]));
    const viewer = localViewer ? unit(eyePosition.map(v => -v)) : [0, 0, 1];
    const globalAmbient = read(state + 11);
    const primary = emission.slice(0, 3).map((v, c) => sum(v, product(ambient[c], globalAmbient[c])));
    const secondary = [0, 0, 0];
    for (let k = 0; k < lightCount; k++) {
        const i = lights + k * 6;
        const position = read(i);
        const [constant, linear, quadratic] = read(i + 5);
        let light = position.slice(0, 3);
        let weight = 1;
        if (position[3] !== 0) {
            const delta = light.map((v, c) => f32(v - eyePosition[c]));
            const distance = length(delta);
            const denominator = sum(sum(constant, product(linear, distance)), product(product(quadratic, distance), distance));
            if (denominator > 0) weight = f32(1 / denominator);
            light = unit(delta);
        }
        const facing = dot(n, light);
        const lAmbient = read(i + 1), lDiffuse = read(i + 2), lSpecular = read(i + 3);
        for (let c = 0; c < 3; c++) {
            const diffuseTerm = product(product(diffuse[c], lDiffuse[c]), Math.max(0, facing));
            primary[c] = sum(primary[c], product(weight, sum(product(ambient[c], lAmbient[c]), diffuseTerm)));
        }
        if (facing > 0 && specular.slice(0, 3).some(v => v !== 0)) {
            const half = unit(light.map((v, c) => sum(v, viewer[c])));
            const spec = product(weight, power(Math.max(0, dot(n, half)), shininess));
            for (let c = 0; c < 3; c++) secondary[c] = sum(secondary[c], product(product(specular[c], lSpecular[c]), spec));
        }
    }
    return { clip, color: [...primary.map((v, c) => clamp(separate ? v : sum(v, secondary[c]))), clamp(diffuse[3])] };
}

type Vertex = { clip: number[]; color: number[]; tex: number };
let meshDraws = 0;

function rig(meshes: boolean) {
    const gl = new OpenGL32();
    const mem = new Uint8Array(16384);
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    if (meshes) ctx.executor = { supportsGpuLighting: () => true } as never;
    const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    const geometry = (at: number, shift: number) => {
        new Float32Array(mem.buffer, at, 24).set([
            -0.5 + shift, -0.5, 0.1, 0, 0, 0.2, 0.3, 0.9,
             0.5 + shift, -0.4, 0.2, 1, 0, -0.1, 0.4, 0.8,
            -0.4 + shift,  0.5, -0.3, 0, 1, 0.1, -0.2, 0.95,
        ]);
    };
    geometry(4096, 0);
    geometry(8192, 0.25);
    const define = (id: number, at = 4096, mode = GL.GL_COMPILE) => {
        call("glNewList", id, mode);
        call("glEnableClientState", GL.GL_VERTEX_ARRAY);
        call("glEnableClientState", GL.GL_NORMAL_ARRAY);
        call("glEnableClientState", GL.GL_TEXTURE_COORD_ARRAY);
        call("glVertexPointer", 3, GL.GL_FLOAT, 32, at);
        call("glNormalPointer", GL.GL_FLOAT, 32, at + 20);
        call("glTexCoordPointer", 2, GL.GL_FLOAT, 32, at + 12);
        call("glDrawArrays", GL.GL_TRIANGLES, 0, 3);
        call("glDisableClientState", GL.GL_VERTEX_ARRAY);
        call("glDisableClientState", GL.GL_NORMAL_ARRAY);
        call("glDisableClientState", GL.GL_TEXTURE_COORD_ARRAY);
        call("glEndList");
    };
    const lit = () => {
        ctx.enableFlags.add(GL.GL_LIGHTING).add(GL.GL_LIGHT0);
        ctx.lights[0].position.set([0.3, 0.4, 2, 0]);
        ctx.lights[0].diffuse.set([0.8, 0.7, 0.6, 1]);
        ctx.lights[0].ambient.set([0.1, 0.1, 0.15, 1]);
        ctx.materialFrontDiffuse.set([0.5, 0.6, 0.7, 1]);
    };
    const frame = (): Vertex[] => {
        const out: Vertex[] = [];
        const { i32, count, lightingData, listMeshes, listInstances } = ctx.commands;
        for (let index = 0; index < count; index++) {
            const o = index * CMD_I32;
            if (i32[o + CI_TYPE] !== GLDrawCommandType.DRAW) continue;
            const flags = i32[o + CI_FLAGS];
            const tex = i32[o + CI_TEX_ID0];
            if (flags & DF_LIST_MESH) {
                const draw = listMeshes.get(index)!;
                meshDraws++;
                for (let k = 0; k < draw.instances; k++) {
                    const state = listInstances[draw.firstInstance + k];
                    for (let v = 0; v < draw.mesh.count; v++) {
                        const b = v * VERT_FLOATS;
                        const p = Array.from(draw.mesh.vertices.subarray(b, b + 4));
                        const n = Array.from(draw.mesh.vertices.subarray(b + 8, b + 11));
                        out.push({ ...shade(lightingData, state, p, n), tex });
                    }
                }
                continue;
            }
            const first = i32[o + CI_VERT_OFFSET];
            for (let v = 0; v < i32[o + CI_VERT_COUNT]; v++) {
                const b = first + v * VERT_FLOATS;
                const a = ctx.vertArena.data;
                if (flags & DF_GPU_LIGHTING) {
                    out.push({ ...shade(lightingData, a[b + 17], Array.from(a.subarray(b, b + 4)),
                        Array.from(a.subarray(b + 8, b + 11)), Array.from(a.subarray(b + 4, b + 8)), a[b + 15]), tex });
                } else {
                    out.push({ clip: Array.from(a.subarray(b, b + 4)), color: Array.from(a.subarray(b + 4, b + 8)), tex });
                }
            }
        }
        ctx.commands.reset();
        ctx.vertArena.reset();
        return out;
    };
    return { ctx, mem, call, define, lit, frame, geometry };
}

function same(a: Vertex[], b: Vertex[]) {
    expect(b.length).toBe(a.length);
    for (let i = 0; i < a.length; i++) {
        expect(b[i].tex).toBe(a[i].tex);
        for (let c = 0; c < 4; c++) {
            expect(b[i].clip[c]).toBeCloseTo(a[i].clip[c], 4);
            expect(Math.abs(b[i].color[c] - a[i].color[c])).toBeLessThanOrEqual(1 / 255);
        }
    }
}

function both(script: (r: ReturnType<typeof rig>) => Vertex[][]) {
    meshDraws = 0;
    const cpu = script(rig(false));
    expect(meshDraws).toBe(0);
    const mesh = script(rig(true));
    expect(meshDraws).toBeGreaterThan(0);
    expect(mesh.length).toBe(cpu.length);
    for (let i = 0; i < cpu.length; i++) same(cpu[i], mesh[i]);
    return { cpu, mesh };
}

describe("display-list meshes match the replayed lists", () => {
    const host = globalThis as Record<string, unknown>;
    const flags = ["__glListMeshes", "__savestates", "__noOpenGLGpuLighting"];
    let saved: Record<string, unknown> = {};
    beforeEach(() => {
        saved = Object.fromEntries(flags.map(flag => [flag, host[flag]]));
        for (const flag of flags) delete host[flag];
    });
    afterEach(() => {
        for (const flag of flags) {
            if (saved[flag] === undefined) delete host[flag];
            else host[flag] = saved[flag];
        }
    });

    test("lists are meshed by default", () => {
        const r = rig(true);
        r.define(1);
        r.call("glCallList", 1);
        expect([...r.ctx.commands.listMeshes.values()].length).toBe(1);
    });

    test("material and light changes between calls", () => {
        both(r => {
            r.lit();
            r.define(1);
            r.call("glCallList", 1);
            r.ctx.materialFrontDiffuse.set([0.9, 0.2, 0.1, 1]);
            r.ctx.lights[0].diffuse.set([0.3, 0.9, 0.5, 1]);
            r.call("glCallList", 1);
            r.ctx.enableFlags.add(GL.GL_COLOR_MATERIAL);
            r.ctx.colorMaterialParam = GL.GL_AMBIENT_AND_DIFFUSE;
            r.ctx.colorMaterialFace = GL.GL_FRONT_AND_BACK;
            r.call("glColor4f", bits(0.2), bits(0.4), bits(0.8), bits(1));
            r.call("glCallList", 1);
            return [r.frame()];
        });
    });

    test("current color and matrices between calls, lighting off", () => {
        both(r => {
            r.define(1);
            r.call("glColor4f", bits(0.25), bits(0.5), bits(0.75), bits(1));
            r.call("glCallList", 1);
            const mv = r.ctx.modelviewStack.stack[r.ctx.modelviewStack.top];
            mv[12] = 0.3; mv[13] = -0.2; mv[0] = 0.8;
            r.call("glColor4f", bits(1), bits(0), bits(0.5), bits(1));
            r.call("glCallList", 1);
            return [r.frame()];
        });
    });

    test("texture binding between calls", () => {
        both(r => {
            r.define(1);
            r.ctx.enableFlags.add(GL.GL_TEXTURE_2D);
            r.call("glEnable", GL.GL_TEXTURE_2D);
            r.call("glBindTexture", GL.GL_TEXTURE_2D, 5);
            r.call("glCallList", 1);
            r.call("glBindTexture", GL.GL_TEXTURE_2D, 6);
            r.call("glCallList", 1);
            return [r.frame()];
        });
    });

    test("redefinition, deletion and compile-and-execute", () => {
        both(r => {
            r.lit();
            r.define(1, 4096, GL.GL_COMPILE_AND_EXECUTE);
            const executed = r.frame();
            r.call("glCallList", 1);
            const first = r.frame();
            r.define(1, 8192);
            r.call("glCallList", 1);
            const redefined = r.frame();
            r.call("glDeleteLists", 1, 1);
            r.call("glCallList", 1);
            const deleted = r.frame();
            expect(deleted.length).toBe(0);
            return [executed, first, redefined, deleted];
        });
    });

    test("nested lists with state inside the outer list", () => {
        both(r => {
            r.lit();
            r.define(1);
            r.call("glNewList", 2, GL.GL_COMPILE);
            r.call("glColor4f", bits(0.6), bits(0.3), bits(0.1), bits(1));
            r.call("glCallList", 1);
            r.call("glCallList", 1);
            r.call("glEndList");
            r.call("glCallList", 2);
            r.call("glCallList", 1);
            return [r.frame()];
        });
    });

    test("a compiled mesh keeps the arrays as they were at glEndList", () => {
        const r = rig(true);
        r.define(1);
        r.call("glCallList", 1);
        const before = r.frame();
        r.geometry(4096, 0.5);
        r.call("glCallList", 1);
        same(before, r.frame());
    });

    test("an explicit opt-out replays the commands", () => {
        host.__glListMeshes = false;
        const r = rig(true);
        r.define(1);
        r.call("glCallList", 1);
        expect(r.ctx.commands.listMeshes.size).toBe(0);
    });
});
