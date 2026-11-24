import { describe, it, expect } from 'bun:test';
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

function rng(seed: number) {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

interface Scenario { cases: number; bytes: Uint8Array; heapStart: number; heap: Uint8Array }

function buildScenario(seed: number, n: number, rotated: boolean): Scenario {
    const mem = new Uint8Array(BASE + IMG);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, BASE + IMG, BASE + IMG, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    const rand = rng(seed);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    let heap = HEAP;
    const alloc = (size: number) => { const a = heap; heap += (size + 15) & ~15; return a; };
    const mask = () => {
        const w = int(1, 24), h = int(1, 24), density = rand();
        const m = alloc(16), cols = alloc(w * 4);
        dv.setUint32(m + 4, w, true); dv.setUint32(m + 8, h, true); dv.setUint32(m + 12, cols, true);
        for (let x = 0; x < w; x++) {
            const col = alloc(h);
            dv.setUint32(cols + x * 4, col, true);
            for (let y = 0; y < h; y++) mem[col + y] = rand() < density ? 1 : 0;
        }
        return m;
    };
    const rect = (l: number, t: number, w: number, h: number) => {
        const r = alloc(16);
        [l + int(-3, 2), t + int(-3, 2), l + w + int(-3, 3), t + h + int(-3, 3)].forEach((v, i) => dv.setInt32(r + i * 4, v, true));
        return r;
    };
    const dims = (m: number) => [dv.getInt32(m + 4, true), dv.getInt32(m + 8, true)];
    const pool = Array.from({ length: 24 }, () => mask());
    const scales = [1, 1, 1, 0.5, 2, 1.7, -1, 3.25, 0.3];
    const angles = rotated ? [0, 0, 90, 45, 180, 12.5] : [0];
    const pick = <T>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
    for (let c = 0; c < n; c++) {
        const p = CASES + c * CASE_SIZE;
        const unscaled = rand() < 0.4;
        const sc = () => (unscaled ? 1 : pick(scales));
        const m1 = pool[int(0, pool.length - 1)], m2 = pool[int(0, pool.length - 1)];
        const [w1, h1] = dims(m1), [w2, h2] = dims(m2);
        const x1 = int(0, 30), y1 = int(0, 30), ox1 = int(-2, 6), oy1 = int(-2, 6);
        const x2 = x1 + int(-12, 12), y2 = y1 + int(-12, 12), ox2 = int(-2, 6), oy2 = int(-2, 6);
        const a = p + 12 - 8;
        dv.setUint32(p, m1, true);
        dv.setUint32(p + 4, rect(x1 - ox1, y1 - oy1, w1, h1), true);
        dv.setInt32(p + 8, x1, true);
        dv.setFloat64(a + 0x08, pick(angles), true);
        dv.setFloat64(a + 0x10, sc(), true);
        dv.setFloat64(a + 0x18, sc(), true);
        dv.setInt32(a + 0x20, oy2, true);
        dv.setInt32(a + 0x24, ox2, true);
        dv.setInt32(a + 0x28, y2, true);
        dv.setInt32(a + 0x2c, x2, true);
        dv.setUint32(a + 0x30, rect(x2 - ox2, y2 - oy2, w2, h2), true);
        dv.setUint32(a + 0x34, rand() < 0.05 ? 0 : m2, true);
        dv.setFloat64(a + 0x38, pick(angles), true);
        dv.setFloat64(a + 0x40, sc(), true);
        dv.setFloat64(a + 0x48, sc(), true);
        dv.setInt32(a + 0x50, oy1, true);
        dv.setInt32(a + 0x54, ox1, true);
        dv.setInt32(a + 0x58, y1, true);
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
    e(0x89, 0x04, 0x8d); u(RESULTS);
    e(0x89, 0x1c, 0x8d); u(RESULTS + 0x1000);
    e(0x89, 0x34, 0x8d); u(RESULTS + 0x2000);
    e(0x89, 0x24, 0x8d); u(RESULTS + 0x3000);
    e(0xff, 0x05); u(COUNT);
    e(0x81, 0x3d); u(COUNT); u(n);
    e(0x0f, 0x82); rel(loop);
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); rel(outer);
    e(0xf4);
    return { cases: n, bytes: mem.slice(BASE), heapStart: HEAP, heap: mem.slice(HEAP, heap) };
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

interface Arm { jit: boolean; relaxed: boolean; hle: boolean; fusion: boolean }

async function runArm(arm: Arm, sc: Scenario, repeat: number) {
    const { V86 } = await import(LIB);
    const { SHIPPING_JIT, applyCodegenSwitches } = await import('../jit-config/shipping.mjs');
    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: WASM, log_level: 0, ...(arm.jit ? {} : { disable_jit: 1 }) });
    await new Promise<void>(r => em.add_listener('emulator-loaded', r));
    const c = em.v86.cpu, w = c.wm.exports;
    c.reboot_internal(); c.reset_memory(); c.load_multiboot(sc.bytes.buffer);
    for (const [addr, hex] of Object.entries(RUNNER)) {
        const bytes = Buffer.from(hex, 'hex');
        for (let i = 0; i < bytes.length; i++) c.write8(Number(addr) + i, bytes[i]);
    }
    for (let i = 0; i < 4; i++) c.write8(REP + i, (repeat >>> (8 * i)) & 0xff);
    if (arm.jit) {
        for (const [i, v] of SHIPPING_JIT as Array<[number, number]>) w.set_jit_config(i, v);
        applyCodegenSwitches(w);
    }
    w.set_jit_delphi_call_fusion?.(arm.fusion ? 1 : 0);
    w.set_jit_gm8_collision_hle?.(arm.hle ? 1 : 0);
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
            rows.push([RESULTS, RESULTS + 0x1000, RESULTS + 0x2000, RESULTS + 0x3000].map(b => c.read32s(b + i * 4) >>> 0));
        }
        const heapNow = new Uint8Array(sc.heap.length);
        for (let i = 0; i < heapNow.length; i++) heapNow[i] = c.read8(sc.heapStart + i);
        const hits = typeof w.jit_gm8_collision_hits === 'function' ? w.jit_gm8_collision_hits() >>> 0 : 0;
        const reasons = [0, 1, 2, 3, 4, 5, 6, 7].map(i => typeof w.jit_gm8_collision_fallback_reason === 'function' ? w.jit_gm8_collision_fallback_reason(i) >>> 0 : 0);
        return { rows, heapNow, hits, reasons, cpuMs: (d.user + d.system) / 1000 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

function diff(a: number[][], b: number[][]): string[] {
    const names = ['eax', 'ebx', 'esi', 'esp'];
    const out: string[] = [];
    for (let i = 0; i < a.length && out.length < 20; i++) {
        for (let k = 0; k < 4; k++) if (a[i][k] !== b[i][k]) out.push(`case ${i} ${names[k]}: 0x${a[i][k].toString(16)} vs 0x${b[i][k].toString(16)}`);
    }
    return out;
}

describe.skipIf(!HAVE_V86)('GM8 precise collision HLE', () => {
    for (const [name, seed, rotated] of [['axis-aligned', 7, false], ['with rotations (fall back)', 11, true]] as const) {
        it(`returns the guest's answer for every case (${name})`, async () => {
            const sc = buildScenario(seed, 400, rotated);
            await withoutWindow(async () => {
                const reference = await runArm({ jit: false, relaxed: true, hle: false, fusion: false }, sc, 40);
                const plain = await runArm({ jit: true, relaxed: true, hle: false, fusion: false }, sc, 40);
                const hle = await runArm({ jit: true, relaxed: true, hle: true, fusion: true }, sc, 40);
                expect(reference.rows.filter(r => r[0] === 1).length).toBeGreaterThan(20);
                expect(reference.rows.filter(r => r[0] === 0).length).toBeGreaterThan(20);
                expect(diff(reference.rows, plain.rows)).toEqual([]);
                expect(diff(reference.rows, hle.rows)).toEqual([]);
                expect(Buffer.compare(Buffer.from(reference.heapNow), Buffer.from(hle.heapNow))).toBe(0);
                expect(plain.hits).toBe(0);
                expect(hle.hits).toBeGreaterThan(0);
                if (rotated) expect(hle.reasons[6]).toBeGreaterThan(0);
            });
        }, 600000);
    }
});
