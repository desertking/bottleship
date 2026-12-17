import { afterEach, expect, test } from 'bun:test';
import {
    createOpenGLContext, GLVertexArena, CMD_F32, CMD_I32, CI_TYPE, CI_FLAGS, CI_VERT_OFFSET, CI_VERT_COUNT,
    DF_VERTEX_REUSED, DF_PROJECTIVE0, VERT_FLOATS,
} from '../../src/worker/modules/opengl32/context';
import { createArrayExports } from '../../src/worker/modules/opengl32/arrays';
import { createStateExports } from '../../src/worker/modules/opengl32/state';
import { createMultitextureExports } from '../../src/worker/modules/opengl32/multitexture';
import { GLVertexDedup, vertexDedupReport } from '../../src/worker/modules/opengl32/vertex-dedup';
import { OpenGLBackendExecutor } from '../../src/worker/backends/webgpu/opengl/opengl-backend-executor';
import { OpenGLRemoteExecutor } from '../../src/worker/modules/opengl32/remote-executor';
import { armGLFrameCapture, captureGLFrameIfArmed, takeGLFrameCapture } from '../../src/worker/modules/opengl32/frame-capture';
import { captureOpenGL, restoreOpenGL, createRestoreDebt } from '../../src/worker/modules/opengl32/savestate';
import { createWglState } from '../../src/worker/modules/opengl32/wgl';

const switches = globalThis as { __noGlVertexDedup?: boolean };
afterEach(() => { delete switches.__noGlVertexDedup; });
const N = 128;
function fixture(disabled = false) {
    switches.__noGlVertexDedup = disabled;
    const mem = new Uint8Array(0x20000);
    const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const api = { ...createArrayExports(ctx), ...createStateExports(ctx), ...createMultitextureExports(ctx) };
    const call = (name: string, ...args: number[]) => api[name](null as never, mem, args);
    const pos = new Float32Array(mem.buffer, 0x1000, N * 3);
    const tex = new Float32Array(mem.buffer, 0x3000, N * 4);
    const idx = new Uint32Array(mem.buffer, 0x5000, N * 3);
    for (let i = 0; i < N; i++) {
        pos.set([(i % 8) / 8, (i >> 3) / 16, -.25], i * 3);
        tex.set([i / N, .5, (i % 3) - 1, 1 + i / N], i * 4);
    }
    for (let i = 0; i < idx.length; i++) idx[i] = i % N;
    call('glVertexPointer', 3, 0x1406, 0, 0x1000);
    call('glEnableClientState', 0x8074);
    const draw = () => call('glDrawElements', 4, idx.length, 0x1405, 0x5000);
    return { ctx, mem, pos, tex, idx, call, draw };
}
function draws(ctx: ReturnType<typeof fixture>['ctx']) {
    const out: unknown[] = [];
    const words = new Uint32Array(ctx.vertArena.data.buffer);
    const rb = ctx.vertArena.cubeDirections && new Uint32Array(ctx.vertArena.cubeDirections.buffer);
    for (let c = 0; c < ctx.commands.count; c++) {
        const at = c * CMD_I32;
        if (ctx.commands.i32[at + CI_TYPE] !== 1) continue;
        const off = ctx.commands.i32[at + CI_VERT_OFFSET];
        const count = ctx.commands.i32[at + CI_VERT_COUNT];
        const state = [...ctx.commands.i32.slice(at, at + CMD_I32)];
        state[CI_FLAGS] &= ~DF_VERTEX_REUSED;
        state[CI_VERT_OFFSET] = 0;
        const rows: number[][] = [];
        for (let i = 0; i < ctx.commands.indexRanges[c * 2 + 1]; i++) {
            const v = ctx.commands.indices[ctx.commands.indexRanges[c * 2] + i];
            const base = off + v * VERT_FLOATS;
            const row = [...words.slice(base, base + VERT_FLOATS)];
            if (state[CI_FLAGS] & ((3 << 15) | (3 << 17))) row.push(rb![base / VERT_FLOATS * 2], rb![base / VERT_FLOATS * 2 + 1]);
            rows.push(row);
        }
        const commandWords = new Uint32Array(ctx.commands.f32.buffer);
        out.push({ state, floats: [...commandWords.slice(c * CMD_F32, (c + 1) * CMD_F32)], vertices: count, rows });
    }
    return out;
}
test('processed reuse preserves index order, state and draw order while shortening the frame prefix', () => {
    const run = (disabled: boolean) => {
        const x = fixture(disabled);
        x.draw();
        x.call('glDepthMask', 0);
        x.call('glStencilOp', 0x1e00, 0x1e02, 0x1e03);
        x.idx.reverse();
        x.draw();
        return x.ctx;
    };
    const old = run(true), neo = run(false);
    expect(draws(neo)).toEqual(draws(old));
    expect(neo.vertArena.used).toBe(N * VERT_FLOATS);
    expect(old.vertArena.used).toBe(2 * N * VERT_FLOATS);
    expect(vertexDedupReport(neo)?.savedVertexBytes).toBe(N * 72);
    expect(neo.commands.indexUsed).toBe(old.commands.indexUsed);
});
test('guest writes and vertex-relevant state are processed fresh, never inferred from pointers', () => {
    const x = fixture();
    x.draw();
    x.pos[20] += 1;
    x.draw();
    x.ctx.currentColor[0] = .25;
    x.draw();
    expect(x.ctx.vertArena.used).toBe(3 * N * VERT_FLOATS);
    expect(vertexDedupReport(x.ctx)?.hits).toBe(0);
});
test('two-unit Q/Cube data and discarded-tail defaults remain correct for a later nonprojective draw', () => {
    const run = (disabled: boolean) => {
        const x = fixture(disabled);
        x.call('glEnable', 0xde1);
        x.call('glTexCoordPointer', 4, 0x1406, 0, 0x3000);
        x.call('glEnableClientState', 0x8078);
        x.call('glActiveTexture', 0x84c1);
        x.call('glEnable', 0x8513);
        x.ctx.currentTexCoord[1].set([1, 0, -1, 1]);
        x.draw(); x.draw();
        if (!disabled) {
            expect([...x.ctx.vertArena.cubeQ!.slice(N * 2, N * 4)]).toEqual(new Array(N * 2).fill(1));
            expect([...x.ctx.vertArena.cubeDirections!.slice(N * 2, N * 4)]).toEqual(new Array(N * 2).fill(0));
        }
        x.call('glDisable', 0x8513);
        x.call('glActiveTexture', 0x84c0);
        x.call('glDisableClientState', 0x8078);
        x.draw();
        const at = (x.ctx.commands.count - 1) * CMD_I32;
        expect(x.ctx.commands.i32[at + CI_FLAGS] & DF_PROJECTIVE0).toBe(0);
        return x.ctx;
    };
    expect(draws(run(false))).toEqual(draws(run(true)));
});
test('reset and restore invalidate every transient range index', () => {
    const x = fixture();
    x.draw(); x.draw();
    x.ctx.commands.reset(); x.ctx.vertArena.reset();
    x.draw();
    expect(x.ctx.commands.i32[CI_FLAGS] & DF_VERTEX_REUSED).toBe(0);
    x.ctx.commands.reset(); x.ctx.vertArena.restore(new Float32Array());
    x.draw();
    expect(x.ctx.commands.i32[CI_FLAGS] & DF_VERTEX_REUSED).toBe(0);
});
test('capture offsets and ordinary savestate retain both aliased draws', () => {
    const x = fixture();
    armGLFrameCapture({ drawState: true }, x.ctx);
    x.draw(); x.draw();
    captureGLFrameIfArmed(x.ctx, 640, 480);
    const cap = takeGLFrameCapture()!;
    expect(cap.drawEmissions.map(e => e.vertexOffset)).toEqual([0, 0]);
    const expected = draws(x.ctx), blobs = new Map<string, Uint8Array>();
    const saved = captureOpenGL(x.ctx, createWglState(), { blob(data: Uint8Array) {
        const key = String(blobs.size); blobs.set(key, data.slice()); return key;
    } } as never);
    restoreOpenGL(x.ctx, createWglState(), saved, key => blobs.get(key)!, createRestoreDebt());
    expect(draws(x.ctx)).toEqual(expected);
});
function upload(ctx: ReturnType<typeof fixture>['ctx'], executor?: OpenGLBackendExecutor) {
    const e = (executor ?? new OpenGLBackendExecutor({} as never)) as any;
    e.vertexUploadCursor = 0;
    e.vertexBuffer = {}; e.vertexBufferSize = 1 << 20; e.frameArena = ctx.vertArena.data;
    e.countDrawCommands(ctx.commands);
    let bytes = 0;
    const queue = { writeBuffer(_b: unknown, _dst: number, _src: ArrayBuffer, _at: number, n: number) { bytes += n; } };
    const offsets: number[] = [];
    for (let c = 0; c < ctx.commands.count; c++) {
        const at = c * CMD_I32;
        if (ctx.commands.i32[at + CI_TYPE] !== 1) continue;
        const p = e.prepareDrawData(ctx.vertArena.data, ctx.commands.i32[at + CI_VERT_OFFSET], ctx.commands.i32[at + CI_VERT_COUNT], 4, 0x1b02);
        offsets.push(e.uploadVertices(queue, p.data, p.first, p.byteLength));
    }
    e.flushVertexUploads(queue);
    return { bytes, offsets, saved: e.vertexReusedBytes };
}
test('actual upload calls and the actual remote frame packet each lose the duplicated payload', async () => {
    const old = fixture(true); old.draw(); old.draw();
    const neo = fixture(false); neo.draw(); neo.draw();
    expect(upload(old.ctx).bytes).toBe(2 * N * 72);
    const gpu = upload(neo.ctx);
    expect(gpu.bytes).toBe(N * 72);
    expect(gpu.saved).toBe(N * 72);
    expect(gpu.offsets).toEqual([0, 0]);
    const packetBytes = async (ctx: typeof neo.ctx) => {
        const e = new OpenGLRemoteExecutor({ getCanvasSize: () => ({ width: 640, height: 480 }) } as never, Promise.resolve(null), () => true) as any;
        let bytes = 0;
        e.enqueue = async (packet: any) => { bytes = packet.vertices.byteLength; return { submitted: true, bitmap: null, space: {} }; };
        await e.executeFrame({ commands: ctx.commands, vertArena: ctx.vertArena.data, usedVertices: ctx.vertArena.used, textures: ctx.textures });
        return bytes;
    };
    expect(await packetBytes(old.ctx)).toBe(2 * N * 72);
    expect(await packetBytes(neo.ctx)).toBe(N * 72);
});
test('comparison and metadata limits remain bounded under repeated and changing output', () => {
    const x = fixture();
    const d = new GLVertexDedup();
    switches.__noGlVertexDedup = true;
    for (let n = 0; n < 800; n++) {
        x.ctx.currentColor[0] = n / 1024;
        x.draw();
        d.process(x.ctx, x.ctx.commands.count - 1);
    }
    expect(d.report().entries).toBeLessThanOrEqual(512);
    expect(d.report().comparedWords).toBeLessThanOrEqual(2_000_000);
});

test('arena and both sideband growth retain prior immutable ranges and rebuild only their views', () => {
    const x = fixture();
    x.ctx.vertArena = new GLVertexArena(8);
    x.call('glEnable', 0xde1);
    x.call('glTexCoordPointer', 4, 0x1406, 0, 0x3000);
    x.call('glEnableClientState', 0x8078);
    x.draw();
    const original = x.ctx.vertArena.data.buffer;
    const expected = draws(x.ctx)[0];
    x.draw();
    expect(x.ctx.vertArena.data.buffer).not.toBe(original);
    expect(draws(x.ctx)).toEqual([expected, expected]);
    expect(x.ctx.vertArena.used).toBe(N * VERT_FLOATS);
});
test('a later submission uploads its ranges again even when its source offsets match', () => {
    const x = fixture(); x.draw(); x.draw();
    const executor = new OpenGLBackendExecutor({} as never);
    const first = upload(x.ctx, executor), second = upload(x.ctx, executor);
    expect(first).toEqual(second);
    expect(second.bytes).toBe(N * 72);
});
test('signed zero, NaN payloads and an interior mismatch are compared as bits', () => {
    const x = fixture(true), d = new GLVertexDedup();
    x.draw();
    let words = new Uint32Array(x.ctx.vertArena.data.buffer);
    words[0] = 0x80000000;
    words[9] = 0x7fc01234;
    d.process(x.ctx, 0);
    x.draw();
    words = new Uint32Array(x.ctx.vertArena.data.buffer);
    const second = N * VERT_FLOATS;
    words[second] = 0x80000000;
    words[second + 9] = 0x7fc01234;
    words[second + 20 * VERT_FLOATS + 10] = 0x7fc05678;
    d.process(x.ctx, 1);
    expect(d.report().hits).toBe(0);
    x.draw();
    words = new Uint32Array(x.ctx.vertArena.data.buffer);
    const third = 2 * N * VERT_FLOATS;
    words[third] = 0x80000000;
    words[third + 9] = 0x7fc01234;
    d.process(x.ctx, 2);
    expect(d.report().hits).toBe(1);
    expect(x.ctx.commands.i32[2 * CMD_I32 + CI_VERT_OFFSET]).toBe(0);
});

test('canonical logical work digest is unchanged by physical range sharing', async () => {
    const { GLWorkWindow } = await import('../../src/worker/modules/opengl32/work-digest');
    const old = fixture(true); old.draw(); old.draw(); old.ctx.frameId = 1;
    const neo = fixture(false); neo.draw(); neo.draw(); neo.ctx.frameId = 1;
    const a = new GLWorkWindow(0).begin(old.ctx, 0)!;
    const b = new GLWorkWindow(0).begin(neo.ctx, 0)!;
    expect(b.digest).toBe(a.digest);
    expect(b.vertices).toBe(a.vertices);
    expect(b.draws).toBe(a.draws);
});

test('the exact-comparison budget stops reuse while later draws still retain their data', () => {
    const x = fixture(true), d = new GLVertexDedup();
    for (let n = 0; n < 1000; n++) {
        x.draw();
        d.process(x.ctx, x.ctx.commands.count - 1);
    }
    expect(d.report().comparedWords).toBeLessThanOrEqual(2_000_000);
    expect(d.report().hits).toBeGreaterThan(800);
    expect(d.report().hits).toBeLessThan(999);
    expect(x.ctx.commands.count).toBe(1000);
    expect(x.ctx.vertArena.used).toBeGreaterThan(N * VERT_FLOATS);
});
test('real packet sideband prefixes preserve both units after physical range sharing', async () => {
    const run = async (disabled: boolean) => {
        const x = fixture(disabled);
        x.call('glEnable', 0xde1);
        x.call('glTexCoordPointer', 4, 0x1406, 0, 0x3000);
        x.call('glEnableClientState', 0x8078);
        x.call('glActiveTexture', 0x84c1); x.call('glEnable', 0x8513);
        x.ctx.currentTexCoord[1].set([1, 0, -1, 1]);
        x.draw(); x.draw();
        const e = new OpenGLRemoteExecutor({ getCanvasSize: () => ({ width: 640, height: 480 }) } as never, Promise.resolve(null), () => true) as any;
        let packet: any;
        e.enqueue = async (p: any) => { packet = p; return { submitted: true, bitmap: null, space: {} }; };
        await e.executeFrame({ commands: x.ctx.commands, vertArena: x.ctx.vertArena.data,
            cubeDirections: x.ctx.vertArena.cubeDirections, usedVertices: x.ctx.vertArena.used, textures: x.ctx.textures });
        const points: number[][] = [];
        for (let c = 0; c < packet.count; c++) {
            if (packet.i32[c * CMD_I32 + CI_TYPE] !== 1) continue;
            const base = packet.i32[c * CMD_I32 + CI_VERT_OFFSET] / VERT_FLOATS * 2;
            points.push([...packet.cubeDirections.slice(base, base + N * 2)]);
        }
        return { points, bytes: packet.cubeDirections.byteLength };
    };
    const old = await run(true), neo = await run(false);
    expect(neo.points).toEqual(old.points);
    expect(old.bytes).toBe(2 * N * 8);
    expect(neo.bytes).toBe(N * 8);
});
