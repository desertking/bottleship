import { afterEach, expect, test } from "bun:test";
import { OpenGLBackendExecutor } from "../../src/worker/backends/webgpu/opengl/opengl-backend-executor";
import { OpenGL32 } from "../../src/worker/modules/opengl32/index";
import { arenaReserve, emitArenaDraw, emitDrawCommandFlat } from "../../src/worker/modules/opengl32/immediate";
import { DF_ELEMENTS_INDEXED, GLDrawCommandType, VERT_FLOATS } from "../../src/worker/modules/opengl32/context";
import { GL_LIGHT0, GL_LIGHTING, GL_QUADS, GL_TRIANGLES } from "../../src/worker/modules/opengl32/constants";

const G = globalThis as Record<string, unknown>;
G.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
G.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
G.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
G.GPUColorWrite ??= { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 };
afterEach(() => {
    delete G.__glTrimPassState;
    delete G.__noGlDirectVertexUpload;
});

let ids = 0;
function fakeObj(kind: string, extra: Record<string, unknown> = {}): any {
    const id = `${kind}#${++ids}`;
    return new Proxy({ __id: id, ...extra }, {
        get(t: any, p) {
            if (p in t) return t[p];
            if (p === "then" || typeof p === "symbol") return undefined;
            return (...a: unknown[]) => fakeObj(`${kind}.${String(p)}`, a[0] && typeof a[0] === "object" ? { ...(a[0] as object) } : {});
        },
    });
}

function frame(trim: boolean, direct = true, mixedLighting = false, indexBindings?: string[]): string[] {
    G.__glTrimPassState = trim;
    G.__noGlDirectVertexUpload = !direct;
    ids = 0;
    const draws: string[] = [];
    const state: Record<string, string> = {};
    let vertexStride: number;
    let vertexEntry: string;
    let lightingBound = false;
    const recordDraw = (indexed: boolean, firstVertex: number, count: number) => {
        const byteOffset = Number(state.vbOff) + firstVertex * vertexStride;
        draws.push(JSON.stringify([
            state.pipe, state.vp, state.bg, state.sc, indexed ? state.ib : null,
            vertexEntry, vertexStride, byteOffset, count, lightingBound,
        ]));
        lightingBound = false;
    };
    const pass = () => new Proxy({}, { get: (_t, p) => (...a: any[]) => {
        const name = String(p);
        const idOf = (x: any) => (x && x.__id) || JSON.stringify(x);
        if (name === "setPipeline") {
            state.pipe = idOf(a[0]);
            vertexStride = a[0].vertex.buffers[0].arrayStride;
            vertexEntry = a[0].vertex.entryPoint;
        }
        else if (name === "setViewport") state.vp = JSON.stringify(a);
        else if (name === "setBindGroup") {
            if (a[0] === 0) state.bg = idOf(a[1]) + "@" + JSON.stringify(a[2]);
            else if (a[0] === 1) lightingBound = !!a[1];
        }
        else if (name === "setVertexBuffer") state.vbOff = String(a[2] ?? 0);
        else if (name === "setIndexBuffer") {
            state.ib = idOf(a[0]);
            indexBindings?.push(state.ib);
        }
        else if (name === "setScissorRect") state.sc = JSON.stringify(a);
        else if (name === "draw") recordDraw(false, a[2] ?? 0, a[0]);
        else if (name === "drawIndexed") recordDraw(true, a[3] ?? 0, a[0]);
        return undefined;
    } });
    const encoder = new Proxy({}, { get: (_t, p) => (...a: any[]) => String(p) === "beginRenderPass" ? pass() : fakeObj("enc." + String(p)) });
    const device = fakeObj("device", {
        createCommandEncoder: () => encoder,
        limits: {
            minUniformBufferOffsetAlignment: 256,
            maxTextureDimension2D: 8192,
            maxStorageBuffersPerShaderStage: 1,
            maxStorageBufferBindingSize: 4 * 1024 * 1024,
            maxBufferSize: 256 * 1024 * 1024,
        },
    });
    const queue = fakeObj("queue", { writeBuffer: () => undefined, writeTexture: () => undefined, submit: () => undefined });
    const context = fakeObj("ctx", { canvas: { width: 640, height: 480 }, getCurrentTexture: () => fakeObj("tex") });
    const backend = fakeObj("backend", { getDevice: () => device, getQueue: () => queue, getContext: () => context, getFormat: () => "bgra8unorm", drawTexture: () => undefined });
    const e = new OpenGLBackendExecutor(backend as any) as any;
    delete G.__glTrimPassState;
    e.getDrawableSize = () => [640, 480];
    const mem = new Uint8Array(1 << 16);
    const disp = { registerWriteBufferFunction: () => true, registerZeroArgWriteBufferFunction: () => true, registerPtrDerefWriteBufferFunction: () => true };
    const gl = new OpenGL32();
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: disp } as any);
    const ctx = gl.getContext() as any;
    ctx.renderMode = 0x1C00;
    ctx.polygonModeFront = 0x1B02;
    if (indexBindings) {
        const emitElements = () => {
            const base = arenaReserve(ctx, 3);
            ctx.vertArena.data.fill(.25, base, base + 3 * VERT_FLOATS);
            const offset = ctx.commands.appendIndices(Uint32Array.of(0, 1, 2), 3, 0);
            emitArenaDraw(ctx, GL_TRIANGLES, base, 3, false, DF_ELEMENTS_INDEXED);
            ctx.commands.setIndexRange(ctx.commands.count - 1, offset, 3);
        };
        emitElements();
        emitElements();
        emitDrawCommandFlat(ctx, GL_TRIANGLES, new Float32Array(3 * VERT_FLOATS), 3);
        emitElements();
        emitDrawCommandFlat(ctx, GL_QUADS, new Float32Array(4 * VERT_FLOATS), 4);
        emitElements();
        ctx.commands.alloc(GLDrawCommandType.CLEAR);
        emitElements();
    } else if (mixedLighting) {
        ctx.executor = e;
        ctx.enableFlags.add(GL_LIGHT0);
        for (const [mode, count, lit] of [
            [GL_TRIANGLES, 3, false], [GL_QUADS, 4, true], [GL_TRIANGLES, 3, true], [GL_TRIANGLES, 3, false],
        ] as const) {
            if (lit) ctx.enableFlags.add(GL_LIGHTING); else ctx.enableFlags.delete(GL_LIGHTING);
            const data = new Float32Array(count * VERT_FLOATS).fill(0.25);
            emitDrawCommandFlat(ctx, mode, data, count);
        }
    } else for (let k = 0; k < 60; k++) {
        if (k % 7 === 0) ctx.enableFlags.add(0x0BE2); else ctx.enableFlags.delete(0x0BE2);
        if (k % 11 === 5) { ctx.viewportX = 10; ctx.viewportW = 320; } else { ctx.viewportX = 0; ctx.viewportW = 640; }
        const mode = k % 3 === 0 ? 0x0004 : 0x0007;
        const count = mode === 0x0004 ? 6 : 8;
        const data = new Float32Array(count * VERT_FLOATS).fill(0.25);
        for (let v = 0; v < count; v++) data[v * VERT_FLOATS + 3] = 1;
        emitDrawCommandFlat(ctx, mode, data, count, false, true);
    }
    e.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data, textures: new Map() });
    return draws;
}

test("trimmed pass state issues the same draws with the same bound state", () => {
    const on = frame(true);
    const off = frame(false);
    expect(off.length).toBeGreaterThan(10);
    expect(on).toEqual(off);
});

test("trimmed draws preserve CPU and GPU lighting pipelines, buffer offsets, and indexed quads", () => {
    const arenaStride = VERT_FLOATS * 4;
    for (const direct of [true, false]) {
        const trimmed = frame(true, direct, true);
        expect(trimmed).toEqual(frame(false, direct, true));
        const draws = trimmed.map(draw => JSON.parse(draw));
        const cpuStride = direct ? arenaStride : 64;
        expect(draws.map(draw => draw.slice(5))).toEqual([
            ["vs_main", cpuStride, 0, 3, false],
            ["vs_lit", arenaStride, 3 * cpuStride, 6, true],
            ["vs_lit", arenaStride, 3 * cpuStride + 4 * arenaStride, 3, true],
            ["vs_main", cpuStride, 3 * cpuStride + 7 * arenaStride, 3, false],
        ]);
        expect(draws.map(draw => draw[4] !== null)).toEqual([false, true, false, false]);
        expect(draws[0][0]).toBe(draws[3][0]);
        expect(draws[1][0]).toBe(draws[2][0]);
        expect(draws[0][0]).not.toBe(draws[1][0]);
    }
});

test("consecutive elements reuse the binding and rebind after indexed quads or a clear", () => {
    const trimmed: string[] = [], untrimmed: string[] = [];
    expect(frame(true, true, false, trimmed)).toEqual(frame(false, true, false, untrimmed));
    expect(untrimmed).toHaveLength(6);
    expect(trimmed).toHaveLength(4);
    expect(trimmed[0]).toBe(trimmed[2]);
    expect(trimmed[0]).toBe(trimmed[3]);
    expect(trimmed[0]).not.toBe(trimmed[1]);
});
