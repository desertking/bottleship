import { describe, it, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);
const RUNNER = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gm8-collision-runner.json', import.meta.url)), 'utf8')) as Record<string, string>;

const BASE = 0x100000, IMG = 0x40000;
const COLLIDE = 0x48a4f0;
const CASES = BASE + 0x8000, CASE_SIZE = 0x60, RESULTS = BASE + 0x2c000, HEAP = BASE + 0x30000;
const STACK = BASE + 0x3f000, COUNT = BASE + 0x7ff0, REP = BASE + 0x7ff4;
const RESULTS_REGS = [
    ['eax', 0, 0x0000], ['ebx', 3, 0x1000], ['esi', 6, 0x2000],
    ['esp', 4, 0x3000], ['edi', 7, 0x0800], ['ebp', 5, 0x1800],
] as const;

function rng(seed: number) {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

interface Scenario {
    cases: number;
    bytes: Uint8Array;
    heapStart: number;
    heap: Uint8Array;
    edgeResults: number[];
}

interface Instance {
    mask: number; rect: number;
    x: number; y: number; ox: number; oy: number;
    angle: number; xs: number; ys: number;
}

function buildScenario(seed: number, n: number, rotated: boolean, edges = false): Scenario {
    const mem = new Uint8Array(BASE + IMG);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, BASE + IMG, BASE + IMG, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    const rand = rng(seed);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    let heap = HEAP;
    const alloc = (size: number) => { const a = heap; heap += (size + 15) & ~15; return a; };
    const mask = (w: number, h: number, solid: (x: number, y: number) => boolean) => {
        const m = alloc(16), cols = alloc(w * 4);
        dv.setUint32(m + 4, w, true); dv.setUint32(m + 8, h, true); dv.setUint32(m + 12, cols, true);
        for (let x = 0; x < w; x++) {
            const col = alloc(h);
            dv.setUint32(cols + x * 4, col, true);
            for (let y = 0; y < h; y++) mem[col + y] = solid(x, y) ? 1 : 0;
        }
        return m;
    };
    const bounds = (l: number, t: number, r: number, b: number) => {
        const addr = alloc(16);
        [l, t, r, b].forEach((v, i) => dv.setInt32(addr + i * 4, v, true));
        return addr;
    };
    const rect = (l: number, t: number, w: number, h: number) =>
        bounds(l + int(-3, 2), t + int(-3, 2), l + w + int(-3, 3), t + h + int(-3, 3));
    const writeCase = (c: number, first: Instance, second: Instance) => {
        const p = CASES + c * CASE_SIZE;
        const a = p + 12 - 8;
        dv.setUint32(p, first.mask, true);
        dv.setUint32(p + 4, first.rect, true);
        dv.setInt32(p + 8, first.x, true);
        dv.setFloat64(a + 0x08, second.angle, true);
        dv.setFloat64(a + 0x10, second.ys, true);
        dv.setFloat64(a + 0x18, second.xs, true);
        dv.setInt32(a + 0x20, second.oy, true);
        dv.setInt32(a + 0x24, second.ox, true);
        dv.setInt32(a + 0x28, second.y, true);
        dv.setInt32(a + 0x2c, second.x, true);
        dv.setUint32(a + 0x30, second.rect, true);
        dv.setUint32(a + 0x34, second.mask, true);
        dv.setFloat64(a + 0x38, first.angle, true);
        dv.setFloat64(a + 0x40, first.ys, true);
        dv.setFloat64(a + 0x48, first.xs, true);
        dv.setInt32(a + 0x50, first.oy, true);
        dv.setInt32(a + 0x54, first.ox, true);
        dv.setInt32(a + 0x58, first.y, true);
    };
    const dims = (m: number) => [dv.getInt32(m + 4, true), dv.getInt32(m + 8, true)];
    const pool = Array.from({ length: 24 }, () => {
        const w = int(1, 24), h = int(1, 24), density = rand();
        return mask(w, h, () => rand() < density);
    });
    const scales = [1, 1, 1, 0.5, 2, 1.7, -1, 3.25, 0.3];
    const angles = rotated ? [0, -0, 90, 45, 180, 12.5, -71.375, 360, 1e12] : [0];
    const pick = <T>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
    for (let c = 0; c < n; c++) {
        const unscaled = rand() < 0.4;
        const sc = () => (unscaled ? 1 : pick(scales));
        const m1 = pool[int(0, pool.length - 1)], m2 = pool[int(0, pool.length - 1)];
        const [w1, h1] = dims(m1), [w2, h2] = dims(m2);
        const x1 = int(0, 30), y1 = int(0, 30), ox1 = int(-2, 6), oy1 = int(-2, 6);
        const x2 = x1 + int(-12, 12), y2 = y1 + int(-12, 12), ox2 = int(-2, 6), oy2 = int(-2, 6);
        const angle1 = pick(angles);
        const angle2 = pick(rotated && angle1 === 0 ? angles.slice(2) : angles);
        writeCase(c,
            { mask: m1, rect: rect(x1 - ox1, y1 - oy1, w1, h1), x: x1, y: y1, ox: ox1, oy: oy1, angle: angle1, xs: sc(), ys: sc() },
            { mask: !rotated && rand() < 0.05 ? 0 : m2, rect: rect(x2 - ox2, y2 - oy2, w2, h2),
                x: x2, y: y2, ox: ox2, oy: oy2, angle: angle2, xs: sc(), ys: sc() });
    }
    const edgeResults: number[] = [];
    if (edges) {
        const point = bounds(0, 0, 0, 0);
        const atOrigin: Instance = { mask: mask(1, 1, () => true), rect: point, x: 0, y: 0, ox: 0, oy: 0, angle: 0, xs: 1, ys: 1 };
        // Single world pixel against a single opaque mask pixel. Try each side
        // so a first-mask miss cannot hide a second-mask coordinate error.
        for (const [angle, dx, dy, ox, oy, xs, ys, w, h, px, py, expected] of [
            // cos(-π/2) is positive. dx=-1 projects just below x=1.
            [90, -1, 0, 1, 1, 1, 1, 2, 1, 0, 0, 1],
            [90, -1, 0, 1, 1, 1, 1, 2, 1, 1, 0, 0],
            // sin(-π) is negative. The top edge is in and the left edge is out.
            [180, 0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 0],
            [180, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1],
            [45, -1, -1, 0, 2, 1, 1, 1, 1, 0, 0, 0],
            [45, 1, 1, 0, -1, 2, 0.5, 1, 2, 0, 1, 1],
            [12.5, 2, 0, 2, 1, -1, 0.5, 2, 2, 0, 1, 1],
            [12.5, 2, 0, 2, 1, -1, 0.5, 2, 1, 0, 0, 0],
            // Right edge equals the mask width and is excluded.
            [90, 0, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0],
        ]) {
            const instance = { ...atOrigin, mask: mask(w, h, (x, y) => x === px && y === py),
                x: -dx, y: -dy, ox, oy, angle, xs, ys };
            writeCase(n++, instance, atOrigin);
            writeCase(n++, atOrigin, instance);
            edgeResults.push(expected, expected);
        }
    }
    if (heap > STACK - 0x1000) throw new Error('heap overflow');
    let q = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, q); q += b.length; };
    const u = (v: number) => { dv.setUint32(q, v >>> 0, true); q += 4; };
    const rel = (target: number) => { u(target - (q + 4)); };
    e(0xbc); u(STACK);
    e(0xdb, 0xe3);
    e(0x68); u(0x1332); e(0xd9, 0x2c, 0x24, 0x58);
    const outer = q;
    e(0xc7, 0x05); u(COUNT); u(0);
    const loop = q;
    e(0xa1); u(COUNT);
    e(0x6b, 0xc0, CASE_SIZE);
    e(0x05); u(CASES);
    e(0x8d, 0x70, 0x0c);
    e(0x83, 0xec, 0x54);
    e(0x89, 0xe7);
    e(0xb9); u(0x15);
    e(0xf3, 0xa5);
    e(0x8b, 0x50, 0x04);
    e(0x8b, 0x48, 0x08);
    e(0x8b, 0x00);
    e(0xbb); u(0x5a5a0001); e(0xbe); u(0x5a5a0002); e(0xbf); u(0x5a5a0003); e(0xbd); u(0x5a5a0004);
    e(0xe8); rel(COLLIDE);
    e(0x8b, 0x0d); u(COUNT);
    for (const [, reg, offset] of RESULTS_REGS) {
        e(0x89, 0x04 | (reg << 3), 0x8d); u(RESULTS + offset);
    }
    e(0xff, 0x05); u(COUNT);
    e(0x81, 0x3d); u(COUNT); u(n);
    e(0x0f, 0x82); rel(loop);
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); rel(outer);
    e(0xf4);
    return { cases: n, bytes: mem.slice(BASE), heapStart: HEAP, heap: mem.slice(HEAP, heap), edgeResults };
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

interface Arm { jit: boolean; relaxed: boolean; hle: boolean; fusion: boolean }

async function runArm(arm: Arm, sc: Scenario, repeat: number, patch?: [number, number], wasm = WASM) {
    const { V86 } = await import(LIB);
    const { SHIPPING_JIT, applyCodegenSwitches } = await import('../jit-config/shipping.mjs');
    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: wasm, log_level: 0, ...(arm.jit ? {} : { disable_jit: 1 }) });
    await new Promise<void>(r => em.add_listener('emulator-loaded', r));
    const c = em.v86.cpu, w = c.wm.exports;
    c.reboot_internal(); c.reset_memory(); c.load_multiboot(sc.bytes.buffer);
    for (const [addr, hex] of Object.entries(RUNNER)) {
        const bytes = Buffer.from(hex, 'hex');
        for (let i = 0; i < bytes.length; i++) c.write8(Number(addr) + i, bytes[i]);
    }
    if (patch) c.write8(...patch);
    for (let i = 0; i < 4; i++) c.write8(REP + i, (repeat >>> (8 * i)) & 0xff);
    if (arm.jit) {
        for (const [i, v] of SHIPPING_JIT as Array<[number, number]>) w.set_jit_config(i, v);
        applyCodegenSwitches(w);
    }
    w.set_jit_delphi_call_fusion?.(arm.fusion ? 1 : 0);
    w.set_jit_gm8_collision_hle(arm.hle ? 1 : 0);
    w.set_relaxed_fpu(arm.relaxed ? 1 : 0);
    try {
        const t1 = process.cpuUsage();
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 300000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const d = process.cpuUsage(t1);
        const rows: number[][] = [];
        for (let i = 0; i < sc.cases; i++) {
            rows.push(RESULTS_REGS.map(([, , offset]) => c.read32s(RESULTS + offset + i * 4) >>> 0));
        }
        const heapNow = new Uint8Array(sc.heap.length);
        for (let i = 0; i < heapNow.length; i++) heapNow[i] = c.read8(sc.heapStart + i);
        const hits = w.jit_gm8_collision_hits() >>> 0;
        const reasons = Array.from({ length: 8 }, (_, i) => w.jit_gm8_collision_fallback_reason(i) >>> 0);
        const fingerprint = [w.jit_codegen_fingerprint_lo() >>> 0, w.jit_codegen_fingerprint_hi() >>> 0];
        return { rows, heapNow, hits, reasons, fingerprint, cpuMs: (d.user + d.system) / 1000 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

function diff(a: number[][], b: number[][]): string[] {
    const out: string[] = [];
    for (let i = 0; i < a.length && out.length < 20; i++) {
        for (const [k, [reg]] of RESULTS_REGS.entries()) {
            if (a[i][k] !== b[i][k]) out.push(`case ${i} ${reg}: 0x${a[i][k].toString(16)} vs 0x${b[i][k].toString(16)}`);
        }
    }
    return out;
}

describe.skipIf(!HAVE_V86)('GM8 precise collision HLE', () => {
    const guest = { jit: true, relaxed: true, hle: false, fusion: false };
    const native = { ...guest, hle: true };
    for (const [name, seed, rotated] of [['axis-aligned', 7, false], ['rotated', 11, true]] as const) {
        it(`returns the guest's answer for every case (${name})`, async () => {
            const sc = buildScenario(seed, 400, rotated, rotated);
            await withoutWindow(async () => {
                const reference = await runArm({ jit: false, relaxed: true, hle: false, fusion: false }, sc, 40);
                const plain = await runArm(guest, sc, 40);
                const hle = await runArm(native, sc, 40);
                expect(reference.rows.filter(r => r[0] === 1).length).toBeGreaterThan(20);
                expect(reference.rows.filter(r => r[0] === 0).length).toBeGreaterThan(20);
                if (rotated) expect(plain.rows.slice(-sc.edgeResults.length).map(r => r[0])).toEqual(sc.edgeResults);
                expect(diff(reference.rows, plain.rows)).toEqual([]);
                expect(diff(plain.rows, hle.rows)).toEqual([]);
                expect(Buffer.compare(sc.heap, reference.heapNow)).toBe(0);
                expect(Buffer.compare(sc.heap, hle.heapNow)).toBe(0);
                expect(plain.hits).toBe(0);
                // The harness enters the interpreter before the caller becomes hot.
                expect(hle.hits).toBeGreaterThanOrEqual(sc.cases * 15);
                expect(hle.reasons).toEqual(Array(8).fill(0));
            });
        }, 600000);
    }

    it('falls back when the runner changes the sine leaf or the radians divisor', async () => {
        const sc = buildScenario(11, 0, true, true);
        await withoutWindow(async () => {
            for (const patch of [[0x40345b, 0xff], [0x48a9f2, 0xb5]] as [number, number][]) {
                const plain = await runArm(guest, sc, 800, patch);
                const hle = await runArm(native, sc, 800, patch);
                expect(diff(plain.rows, hle.rows)).toEqual([]);
                expect(hle.hits).toBe(0);
                expect(hle.reasons[6]).toBeGreaterThan(0);
            }
        });
    }, 600000);

    it.skipIf(process.env.BS_GM8_BENCH !== '1')('benchmarks fixed work offline', async () => {
        const samples = 5;
        const repeat = 240;
        const baseline = process.env.BS_GM8_BENCH_BASELINE;
        const kernels = baseline ? [baseline, WASM] : [WASM];
        await withoutWindow(async () => {
            for (const rotated of [false, true]) {
                const sc = buildScenario(rotated ? 11 : 7, 400, rotated, rotated);
                const arms = [];
                for (const wasm of kernels) {
                    const wasmSha = createHash('sha256').update(readFileSync(wasm)).digest('hex');
                    const plain = await runArm({ ...guest, fusion: true }, sc, repeat, undefined, wasm);
                    const runs: Pick<typeof plain, 'cpuMs' | 'hits' | 'reasons' | 'fingerprint'>[] = [];
                    arms.push({ wasm, wasmSha, plain, runs });
                }
                for (let i = 0; i < samples; i++) {
                    for (const { wasm, plain, runs } of i % 2 === 0 ? arms : [...arms].reverse()) {
                        const hle = await runArm({ ...native, fusion: true }, sc, repeat, undefined, wasm);
                        expect(diff(plain.rows, hle.rows)).toEqual([]);
                        runs.push({ cpuMs: hle.cpuMs, hits: hle.hits, reasons: hle.reasons, fingerprint: hle.fingerprint });
                    }
                }
                if (arms.length === 2) {
                    const [before, after] = arms;
                    expect(diff(before.plain.rows, after.plain.rows)).toEqual([]);
                    expect(before.plain.fingerprint).toEqual(after.plain.fingerprint);
                    expect(before.runs[0].fingerprint).toEqual(after.runs[0].fingerprint);
                }
                for (const { wasmSha, plain, runs } of arms) {
                    console.log(JSON.stringify({ wasmSha, rotated, calls: sc.cases * repeat,
                        guest: { cpuMs: plain.cpuMs, fingerprint: plain.fingerprint }, runs }));
                }
            }
        });
    }, 600000);
});
