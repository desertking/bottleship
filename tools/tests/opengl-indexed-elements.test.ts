import { afterEach, expect, test } from 'bun:test';
import {
    createOpenGLContext, GLCommandStream, VERT_FLOATS, CMD_I32, CI_FLAGS,
    CI_VERT_COUNT, CI_VERT_OFFSET, DF_ELEMENTS_INDEXED,
} from '../../src/worker/modules/opengl32/context';
import { createArrayExports } from '../../src/worker/modules/opengl32/arrays';
import { createStateExports } from '../../src/worker/modules/opengl32/state';
import { createMultitextureExports } from '../../src/worker/modules/opengl32/multitexture';
import { captureOpenGL, restoreOpenGL, createRestoreDebt } from '../../src/worker/modules/opengl32/savestate';
import { createWglState } from '../../src/worker/modules/opengl32/wgl';
const flags = globalThis as {
    __noGlIndexedElements?: boolean;
};
afterEach(() => { delete flags.__noGlIndexedElements; });
function fixture(type = 0x1403) {
    const mem = new Uint8Array(0x10000), ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
    const api = { ...createArrayExports(ctx), ...createStateExports(ctx), ...createMultitextureExports(ctx) };
    const call = (name: string, ...args: number[]) => api[name](null as never, mem, args);
    const f = new Float32Array(mem.buffer), idx = [7, 5, 6, 6, 5, 8, 7, 6, 8, 5, 7, 8];
    for (let i = 0; i < 12; i++) {
        f[0x1000 / 4 + i * 3] = (i - 6) / 8;
        f[0x1000 / 4 + i * 3 + 1] = (i % 3 - 1) / 2;
        f[0x1000 / 4 + i * 3 + 2] = .25;
        for (let j = 0; j < 4; j++)
            f[0x2000 / 4 + i * 4 + j] = (i + j) / 16;
    }
    const view = new DataView(mem.buffer);
    for (let i = 0; i < idx.length; i++) {
        if (type === 0x1401)
            view.setUint8(0x3000 + i, idx[i]);
        else if (type === 0x1403)
            view.setUint16(0x3000 + i * 2, idx[i], true);
        else
            view.setUint32(0x3000 + i * 4, idx[i], true);
    }
    call('glVertexPointer', 3, 0x1406, 0, 0x1000);
    call('glEnableClientState', 0x8074);
    const draw = () => call('glDrawElements', 4, idx.length, type, 0x3000);
    return { mem, ctx, call, draw, idx };
}
function expanded(ctx: ReturnType<typeof fixture>['ctx']) {
    const rows: number[][] = [], bits = new Uint32Array(ctx.vertArena.data.buffer);
    let command = 0;
    for (let c = 0; c < ctx.commands.count; c++) {
        const at = c * CMD_I32;
        const base = ctx.commands.i32[at + CI_VERT_OFFSET] / VERT_FLOATS;
        const count = ctx.commands.i32[at + CI_VERT_COUNT];
        const indexed = !!(ctx.commands.i32[at + CI_FLAGS] & DF_ELEMENTS_INDEXED);
        const offset = ctx.commands.indexRanges[c * 2] ?? 0, n = indexed ? ctx.commands.indexRanges[c * 2 + 1] : count;
        for (let i = 0; i < n; i++) {
            const v = base + (indexed ? ctx.commands.indices[offset + i] : i), row = [command, ...bits.slice(v * VERT_FLOATS, (v + 1) * VERT_FLOATS)];
            if (ctx.vertArena.cubeDirections) {
                const s = new Uint32Array(ctx.vertArena.cubeDirections.buffer);
                row.push(s[v * 2], s[v * 2 + 1]);
            }
            rows.push(row);
        }
        command++;
    }
    return rows;
}
test('all three element types retain normalized topology and process only dense vertices', () => {
    for (const type of [0x1401, 0x1403, 0x1405]) {
        const { ctx, draw, idx } = fixture(type);
        draw();
        expect(ctx.vertArena.used).toBe(4 * VERT_FLOATS);
        expect(ctx.commands.indexUsed).toBe(12);
        expect([...ctx.commands.indices.slice(0, 12)]).toEqual(idx.map(i => i - 5));
        expect(ctx.commands.i32[CI_FLAGS] & DF_ELEMENTS_INDEXED).toBeTruthy();
    }
});
test('dense vertices reconstruct bit-identical vertex/Q/cube streams with simultaneous units and TexGen', () => {
    for (const qgen of [false, true]) {
        const run = (disabled: boolean) => {
            flags.__noGlIndexedElements = disabled;
            const x = fixture();
            x.call('glEnable', 0xde1);
            x.call('glTexCoordPointer', 4, 0x1406, 0, 0x2000);
            x.call('glEnableClientState', 0x8078);
            if (qgen) {
                new Float32Array(x.mem.buffer, 0x4000, 4).set([.9, 0, 0, 1]);
                x.call('glTexGeni', 0x2003, 0x2500, 0x2401);
                x.call('glTexGenfv', 0x2003, 0x2501, 0x4000);
                x.call('glEnable', 0xc63);
            }
            x.call('glActiveTexture', 0x84c1);
            x.call('glEnable', 0x8513);
            x.ctx.currentTexCoord[1].set([1, 0, -1, 1]);
            x.draw();
            return x.ctx;
        };
        const old = run(true), neo = run(false);
        expect(expanded(neo)).toEqual(expanded(old));
        expect(neo.vertArena.used).toBe(4 * VERT_FLOATS);
    }
});
test('consecutive indexed draws cannot merge and their offsets survive intervening ordinary draws', () => {
    const { ctx, call, draw } = fixture();
    draw();
    draw();
    call('glDrawArrays', 4, 5, 3);
    draw();
    expect(ctx.commands.count).toBe(4);
    expect(ctx.commands.indexUsed).toBe(36);
    expect([...ctx.commands.indexRanges.slice(0, 8)]).toEqual([0, 12, 12, 12, 0, 0, 24, 12]);
    expect(ctx.vertArena.used).toBe(15 * VERT_FLOATS);
});
test('flat shading, lighting, non-fill and sparse indices keep the old expanded path', () => {
    for (const state of ['flat', 'lighting', 'line', 'sparse']) {
        const { ctx, call, draw, mem } = fixture();
        if (state === 'flat')
            ctx.shadeModel = 0x1d00;
        if (state === 'lighting')
            ctx.enableFlags.add(0xb50);
        if (state === 'line')
            ctx.polygonModeFront = 0x1b01;
        if (state === 'sparse')
            new DataView(mem.buffer).setUint16(0x3000, 20, true);
        draw();
        expect(ctx.commands.indexUsed).toBe(0);
        expect(ctx.vertArena.used).toBe(12 * VERT_FLOATS);
    }
});
test('queued optional indices survive savestate restore; legacy stream resets stale index use', () => {
    const { ctx, draw } = fixture();
    draw();
    const before = expanded(ctx), blobs = new Map<string, Uint8Array>();
    let next = 0;
    const state = captureOpenGL(ctx, createWglState(), {
        blob: (data: Uint8Array) => {
            const key = String(next++);
            blobs.set(key, data.slice());
            return key;
        },
    } as never);
    ctx.commands.reset();
    ctx.vertArena.reset();
    restoreOpenGL(ctx, createWglState(), state, k => blobs.get(k)!, createRestoreDebt());
    expect(expanded(ctx)).toEqual(before);
    expect(ctx.commands.indexUsed).toBe(12);
    ctx.commands.restore(0, new Int32Array(), new Float32Array());
    expect(ctx.commands.indexUsed).toBe(0);
});
test('index order is canonical work, with logical counts and optional capture metadata', async () => {
    const { GLWorkWindow } = await import('../../src/worker/modules/opengl32/work-digest');
    const { armGLFrameCapture, captureGLFrameIfArmed, takeGLFrameCapture } = await import('../../src/worker/modules/opengl32/frame-capture');
    const run = (disabled: boolean) => {
        flags.__noGlIndexedElements = disabled;
        const x = fixture();
        x.draw();
        x.ctx.frameId = 1;
        return x.ctx;
    };
    const old = run(true), neo = run(false), a = new GLWorkWindow(0).begin(old, 0)!, b = new GLWorkWindow(0).begin(neo, 0)!;
    expect(b.vertices).toBe(12);
    expect(b.digest).toBe(a.digest);
    [neo.commands.indices[0], neo.commands.indices[1]] = [neo.commands.indices[1], neo.commands.indices[0]];
    expect(new GLWorkWindow(0).begin(neo, 0)!.digest).not.toBe(a.digest);
    armGLFrameCapture({}, neo);
    captureGLFrameIfArmed(neo, 640, 480);
    const cap = takeGLFrameCapture()!;
    expect([...cap.indices!]).toEqual([...neo.commands.indices.slice(0, 12)]);
    expect([...cap.indexRanges!]).toEqual([0, 12]);
    neo.commands.indices[0] = 999;
    expect(cap.indices![0]).not.toBe(999);
});

test('range sideband grows when later nonindexed commands exceed its initial capacity', () => {
    const stream = new GLCommandStream(1);
    stream.alloc(1);
    const indices = new Uint32Array([0, 1, 2]);
    stream.setIndexRange(0, stream.appendIndices(indices, 3, 0), 3);
    for (let i = 0; i < 10; i++) stream.alloc(2);
    expect(stream.indexRanges.length).toBeGreaterThanOrEqual(stream.count * 2);
    const restored = new GLCommandStream();
    restored.restore(stream.count, stream.i32, stream.f32);
    restored.restoreIndices(stream.indices.slice(0, 3), stream.indexRanges.slice(0, stream.count * 2));
    expect([...restored.indexRanges.slice(0, 2)]).toEqual([0, 3]);
    stream.reset();
    expect(stream.indexUsed).toBe(0);
});
