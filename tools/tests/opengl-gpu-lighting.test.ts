import { expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { OpenGLBackendExecutor } from "../../src/worker/backends/webgpu/opengl/opengl-backend-executor";
import { CI_FLAGS, CI_VERT_COUNT, CMD_I32, createOpenGLContext, DF_GPU_LIGHTING, VERT_FLOATS } from "../../src/worker/modules/opengl32/context";
import { emitDrawCommandFlat } from "../../src/worker/modules/opengl32/immediate";
import {
    GL_AMBIENT, GL_AMBIENT_AND_DIFFUSE, GL_BACK, GL_COLOR_MATERIAL, GL_DIFFUSE, GL_EMISSION,
    GL_FOG, GL_FRONT, GL_FRONT_AND_BACK, GL_LIGHT0, GL_LIGHTING, GL_LIGHT_MODEL_COLOR_CONTROL,
    GL_LIGHT_MODEL_LOCAL_VIEWER, GL_LIGHT_MODEL_TWO_SIDE, GL_LINES, GL_NORMALIZE, GL_RESCALE_NORMAL,
    GL_SEPARATE_SPECULAR_COLOR, GL_SPECULAR, GL_TRIANGLES, GL_LINE, GL_FILL,
} from "../../src/worker/modules/opengl32/constants";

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

function shaderVertex(data: Float32Array, vertex: Float32Array, fog: boolean) {
    const state = vertex[17];
    const read = (i: number) => Array.from(data.subarray(i * 4, i * 4 + 4));
    const multiply = (offset: number, input: number[], rows: number) => {
        const columns = input.map((_, i) => read(offset + i));
        return Array.from({ length: rows }, (_, row) => dot(columns.map(col => col[row]), input));
    };
    const [normalize, localViewer, separate, lightCount] = read(state + 12);
    const [frontTrack, backTrack, snapshotCount, needsEye] = read(state + 13);
    const back = vertex[16];
    const track = back ? backTrack : frontTrack;
    const lights = state + 14;
    const mat = lights + lightCount * 6 + (2 * Math.min(vertex[15], snapshotCount) + back) * 5;
    const color = Array.from(vertex.subarray(4, 8));
    const ambient = track & 1 ? color : read(mat);
    const diffuse = track & 2 ? color : read(mat + 1);
    const specular = track & 4 ? color : read(mat + 2);
    const emission = track & 8 ? color : read(mat + 3);
    const [shininess] = read(mat + 4);
    const normal = multiply(state + 8, Array.from(vertex.subarray(8, 11)), 3).map(v => back ? -v : v);
    const n = normalize ? unit(normal) : normal;
    const object = Array.from(vertex.subarray(0, 4));
    const eye = needsEye || fog ? multiply(state + 4, object, 4) : [0, 0, 0, 0];
    const eyePosition = eye.slice(0, 3).map(v => eye[3] === 0 ? v : f32(v / eye[3]));
    const viewer = localViewer ? unit(eyePosition.map(v => -v)) : [0, 0, 1];
    const globalAmbient = read(state + 11);
    const primary = emission.slice(0, 3).map((v, c) => sum(v, product(ambient[c], globalAmbient[c])));
    const secondary = [0, 0, 0];
    for (let k = 0; k < lightCount; k++) {
        const i = lights + k * 6;
        const position = read(i);
        const spot = read(i + 4);
        const [constant, linear, quadratic, exponent] = read(i + 5);
        let light = position.slice(0, 3);
        let weight = 1;
        if (position[3] !== 0) {
            const delta = light.map((v, c) => f32(v - eyePosition[c]));
            const distance = length(delta);
            const denominator = sum(sum(constant, product(linear, distance)), product(product(quadratic, distance), distance));
            if (denominator > 0) weight = f32(1 / denominator);
            light = unit(delta);
        }
        if (spot[3] >= -1) {
            const cosine = -dot(light, spot.slice(0, 3));
            if (cosine < spot[3]) continue;
            weight = product(weight, power(Math.max(0, cosine), exponent));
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
    return {
        color: [...primary.map((v, c) => clamp(separate ? v : sum(v, secondary[c]))), clamp(diffuse[3])],
        secondary: secondary.map(v => separate ? clamp(v) : 0),
        clip: multiply(state, object, 4),
        fog: Math.abs(eye[2]),
    };
}

const capable = { supportsGpuLighting: () => true } as OpenGLBackendExecutor;
type Context = ReturnType<typeof createOpenGLContext>;
const fixture = () => {
    const ctx = createOpenGLContext({} as never);
    ctx.enableFlags.add(GL_LIGHTING).add(GL_LIGHT0);
    ctx.lightModelAmbient.set([.15, .25, .3, 1]);
    ctx.materialFrontAmbient.set([.11, .22, .31, 1]);
    ctx.materialFrontDiffuse.set([.3, .4, .5, .67]);
    ctx.materialFrontSpecular.set([.23, .21, .19, 1]);
    ctx.materialFrontEmission.set([-.02, .05, .03, 1]);
    ctx.materialFrontShininess = 4;
    ctx.materialBackAmbient.set([.15, .31, .2, 1]);
    ctx.materialBackDiffuse.set([.1, .25, .3, .43]);
    ctx.materialBackSpecular.set([.17, .18, .14, 1]);
    ctx.materialBackEmission.set([.06, .01, .04, 1]);
    ctx.materialBackShininess = 6;
    const light = ctx.lights[0];
    light.ambient.set([.15, .05, .12, 1]);
    light.diffuse.set([.6, .9, .7, 1]);
    light.specular.set([.31, .56, .44, 1]);
    const vertices = new Float32Array(3 * VERT_FLOATS);
    vertices.set([.1, -.2, -.1, 1, .3, .1, -.2, .6, .3, .4, .62], 0);
    vertices.set([.8, -.3, -.4, 1, .7, .4, .5, 1.2, .1, .2, .9], VERT_FLOATS);
    vertices.set([.5, .7, -.2, 1.3, -.4, 1.4, .8, -.1, .14, .2, .6], 2 * VERT_FLOATS);
    return { ctx, vertices };
};

function compare(ctx: Context, gpu: Float32Array, cpu: Float32Array, first: number, count: number) {
    const fog = ctx.enableFlags.has(GL_FOG);
    for (let index = 0; index < count; index++) {
        const b = first + index * VERT_FLOATS;
        const out = shaderVertex(ctx.commands.lightingData, gpu.subarray(b, b + VERT_FLOATS), fog);
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(out.color[c] - cpu[b + 4 + c])).toBeLessThanOrEqual(1 / 255);
            expect(out.clip[c]).toBeCloseTo(cpu[b + c], 5);
        }
        for (let c = 0; c < 3; c++) {
            expect(Math.abs(out.secondary[c] - cpu[b + 15 + c])).toBeLessThanOrEqual(1 / 255);
        }
        if (fog) expect(out.fog).toBeCloseTo(cpu[b + 8], 5);
    }
}

const point = (ctx: Context) => {
    const light = ctx.lights[0];
    light.position.set([.2, .1, 2, 2]);
    light.constantAttenuation = .7;
    light.linearAttenuation = .2;
    light.quadraticAttenuation = .15;
    return light;
};
const spot = (ctx: Context) => {
    const light = point(ctx);
    light.spotDirection.set([0, .1, -2]);
    light.spotCutoff = 37;
    light.spotExponent = 4;
};
const twoSide = (ctx: Context, vertices: Float32Array) => {
    ctx.hints.set(GL_LIGHT_MODEL_TWO_SIDE, 1);
    ctx.modelviewStack.stack[0][0] = -1;
    for (let b = 10; b < vertices.length; b += VERT_FLOATS) vertices[b] *= -1;
};
const tracked = (parameter: number, face = GL_FRONT_AND_BACK) => (ctx: Context) => {
    ctx.enableFlags.add(GL_COLOR_MATERIAL);
    ctx.colorMaterialParam = parameter;
    ctx.colorMaterialFace = face;
};

const cases: [string, (ctx: Context, vertices: Float32Array) => unknown, number?][] = [
    ["ambient and emission without enabled lights", ctx => ctx.enableFlags.delete(GL_LIGHT0)],
    ["directional light and unnormalized normals", ctx => ctx.lights[0].position.set([.1, .2, 3, 0])],
    ["eight mixed lights", ctx => {
        for (let i = 0; i < 8; i++) {
            ctx.enableFlags.add(GL_LIGHT0 + i);
            ctx.lights[i].position.set([i / 20, i / -20, 2, i % 2]);
            ctx.lights[i].diffuse.set([.1, .08, .07, 1]);
        }
    }],
    ["point attenuation with local viewer and separate specular", ctx => {
        point(ctx);
        ctx.hints.set(GL_LIGHT_MODEL_LOCAL_VIEWER, 1);
        ctx.hints.set(GL_LIGHT_MODEL_COLOR_CONTROL, GL_SEPARATE_SPECULAR_COLOR);
        ctx.enableFlags.add(GL_FOG);
        const mv = ctx.modelviewStack.stack[0];
        mv[2] = -.2;
        mv[11] = .1;
        mv[14] = -.3;
    }],
    ["positional spotlight inside and outside the cone", spot],
    ["directional spotlight without distance attenuation", ctx => {
        spot(ctx);
        ctx.lights[0].position[3] = 0;
    }],
    ["normalize and nonuniform inverse transpose", ctx => {
        ctx.enableFlags.add(GL_NORMALIZE);
        ctx.modelviewStack.stack[0][0] = 2;
        ctx.modelviewStack.stack[0][5] = .5;
    }],
    ["rescale and a singular normal matrix", ctx => {
        ctx.enableFlags.add(GL_RESCALE_NORMAL);
        ctx.modelviewStack.stack[0][0] = 0;
    }],
    ["two-sided back material and reversed normal", twoSide],
    ["two-sided lighting leaves lines front-lit", twoSide, GL_LINES],
    ["two-sided front material and winding override", (ctx, v) => {
        twoSide(ctx, v);
        ctx.frontFace = 0x0900;
    }],
    ["color material ambient", tracked(GL_AMBIENT, GL_FRONT)],
    ["color material diffuse and clamped vertex alpha", tracked(GL_DIFFUSE)],
    ["color material specular", tracked(GL_SPECULAR)],
    ["color material emission", tracked(GL_EMISSION)],
    ["color material ambient and diffuse on back faces", (ctx, v) => {
        twoSide(ctx, v);
        tracked(GL_AMBIENT_AND_DIFFUSE, GL_BACK)(ctx);
    }],
    ["zero half vector and zero shininess", (ctx, v) => {
        ctx.lights[0].position.set([0, 0, -1, 0]);
        ctx.materialFrontShininess = 0;
        for (let b = 10; b < v.length; b += VERT_FLOATS) v[b] = -1;
    }],
    ["coincident point light and zero attenuation denominator", (ctx, v) => {
        const l = point(ctx);
        l.position.set(v.subarray(0, 4));
        l.constantAttenuation = l.linearAttenuation = l.quadraticAttenuation = 0;
    }],
];

for (const [name, configure, mode = GL_TRIANGLES] of cases) {
    test(`GPU lighting matches CPU colors for ${name}`, () => {
        const { ctx, vertices } = fixture();
        configure(ctx, vertices);
        emitDrawCommandFlat(ctx, mode, vertices, 3);
        const cpu = ctx.vertArena.data.slice(0, ctx.vertArena.used);
        ctx.vertArena.reset();
        ctx.commands.reset();
        ctx.executor = capable;
        emitDrawCommandFlat(ctx, mode, vertices, 3);
        expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
        compare(ctx, ctx.vertArena.data, cpu, 0, 3);
    });
}

test("prebaked lists retain per-vertex materials and normals across merged draws with different light state", () => {
    const mem = new Uint8Array(512);
    const gl = new OpenGL32();
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    const run = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    const bitsBuffer = new DataView(new ArrayBuffer(4));
    const bits = (value: number) => {
        bitsBuffer.setFloat32(0, value, true);
        return bitsBuffer.getUint32(0, true);
    };
    const material = new Float32Array(mem.buffer, 256, 4);
    run("glNewList", 1, 0x1300);
    run("glBegin", GL_TRIANGLES);
    for (let i = 0; i < 3; i++) {
        material.set([.1 * i, .1, .2, .6]);
        run("glMaterialfv", GL_FRONT, GL_DIFFUSE, 256);
        run("glNormal3f", 0, bits(.2 * i), bits(1 - .2 * i));
        run("glVertex3f", bits(Number(i === 1)), bits(Number(i === 2)), bits(-.4));
    }
    run("glEnd");
    run("glEndList");
    ctx.enableFlags.add(GL_LIGHTING).add(GL_LIGHT0).add(GL_FOG);
    const replay = () => {
        ctx.modelviewStack.stack[0][14] = 0;
        for (let i = 1; i <= 3; i++) {
            ctx.lights[0].diffuse.set([.1 * i, .2 * i, .3 * i, 1]);
            run("glTranslatef", 0, 0, bits(-.1));
            run("glCallList", 1);
        }
    };
    replay();
    const cpu = ctx.vertArena.data.slice(0, ctx.vertArena.used);
    const vertex = gl.exports.glVertex3f;
    let dispatched = 0;
    gl.exports.glVertex3f = (...args) => {
        dispatched++;
        return vertex(...args);
    };
    ctx.vertArena.reset();
    ctx.commands.reset();
    ctx.executor = capable;
    replay();

    expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
    expect(ctx.commands.count).toBe(1);
    expect(ctx.commands.i32[CI_VERT_COUNT]).toBe(9);
    expect(dispatched).toBe(0);
    const arena = ctx.vertArena.data;
    expect([arena[15], arena[VERT_FLOATS + 15], arena[2 * VERT_FLOATS + 15]]).toEqual([1, 2, 3]);
    expect(new Set([arena[17], arena[3 * VERT_FLOATS + 17], arena[6 * VERT_FLOATS + 17]]).size).toBe(3);
    compare(ctx, arena, cpu, 0, 9);
});

test("disabled GPU lighting can share a frame with GPU-lit draws without merging the two layouts", () => {
    const { ctx, vertices } = fixture();
    const host = globalThis as { __noOpenGLGpuLighting?: boolean };
    const previous = host.__noOpenGLGpuLighting;
    try {
        ctx.executor = capable;
        host.__noOpenGLGpuLighting = true;
        emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
        host.__noOpenGLGpuLighting = false;
        emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
        expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(0);
        expect(ctx.commands.count).toBe(2);
        expect(ctx.commands.i32[CMD_I32 + CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
    } finally {
        host.__noOpenGLGpuLighting = previous;
    }
});

test("executor uploads GPU-lit attributes in arena order through wireframe expansion", () => {
    const { ctx, vertices } = fixture();
    ctx.executor = capable;
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
    const executor = Object.assign(Object.create(OpenGLBackendExecutor.prototype), { expandScratch: new Float32Array(0) });
    const data: Float32Array = executor.prepareDrawData(ctx.vertArena.data, 0, 3, GL_TRIANGLES, GL_FILL, true).data;
    expect(data.buffer).toBe(ctx.vertArena.data.buffer);
    const wire = executor.prepareDrawData(ctx.vertArena.data, 0, 3, GL_TRIANGLES, GL_LINE, true);
    expect(wire.byteLength).toBe(6 * VERT_FLOATS * 4);
    expect(wire.topology).toBe("line-list");
    for (const [edge, v] of [0, 1, 1, 2, 2, 0].entries()) {
        expect(wire.data.subarray(edge * VERT_FLOATS, (edge + 1) * VERT_FLOATS))
            .toEqual(data.subarray(v * VERT_FLOATS, (v + 1) * VERT_FLOATS));
    }
});

test("a positional spotlight at the precision-sensitive cutoff uses the CPU path", () => {
    const { ctx, vertices } = fixture();
    const light = ctx.lights[0];
    light.position.set([1, 0, 1, 1]);
    light.spotDirection.set([0, 0, -1]);
    light.spotCutoff = 45;
    vertices.set([0, 0, 0, 1], 0);
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    const cpu = ctx.vertArena.data.slice(0, ctx.vertArena.used);
    ctx.vertArena.reset();
    ctx.commands.reset();
    ctx.executor = capable;
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(0);
    expect(ctx.vertArena.data.slice(0, ctx.vertArena.used)).toEqual(cpu);

    light.spotCutoff = 46;
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    expect(ctx.commands.i32[CMD_I32 + CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
});

test("unrepresentable lighting state falls back without publishing a partial packet", () => {
    const { ctx, vertices } = fixture();
    ctx.executor = capable;
    ctx.enableFlags.add(GL_NORMALIZE);
    ctx.modelviewStack.stack[0][0] = 1e-40;
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(0);
    ctx.modelviewStack.stack[0][0] = 1;
    emitDrawCommandFlat(ctx, GL_TRIANGLES, vertices, 3);
    expect(ctx.commands.i32[CMD_I32 + CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
    expect(ctx.vertArena.data[3 * VERT_FLOATS + 17]).toBe(0);
});
