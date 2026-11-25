import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);
const RUNNER = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gm8-vertex-runner.json', import.meta.url)), 'utf8')) as Record<string, [string, string]>;

const BASE = 0x100000, END = 0x5c0000;
const COUNT = 0x58d36c, COLOUR = 0x58d344, ARRAY = 0x5ade18;
const RESULTS = 0x200000, ARGS = 0x210000, STACK = 0x1f0000, REP = 0x1ef000;
const VARIANTS: Array<{ at: number; doubles: number; alpha: boolean }> = [
    { at: 0x49f52c, doubles: 3, alpha: false },
    { at: 0x49f5c4, doubles: 4, alpha: true },
    { at: 0x49f66c, doubles: 5, alpha: false },
    { at: 0x49f70c, doubles: 6, alpha: true },
    { at: 0x49f7b8, doubles: 6, alpha: false },
    { at: 0x49f86c, doubles: 7, alpha: true },
    { at: 0x49f92c, doubles: 8, alpha: false },
    { at: 0x49f9e4, doubles: 9, alpha: true },
];
const VALUES = [0, 1.5, -2.25, 0.1, 1e-3, 123456.789, -0.0, 3.4e38, 0.5, 1, 255.4, -7, 1 / 3, 2.000000001];
const ALPHAS = [0, 0.5, 1, 0.2, -0.3, 1.7, 0.501960784313725, 0.998, 0.25];

function buildImage(repeat: number, startCount: number): Uint8Array {
    const mem = new Uint8Array(END);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, END, END, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    for (const [at, hex] of Object.values(RUNNER)) mem.set(Uint8Array.from(hex.match(/../g)!.map(h => parseInt(h, 16))), parseInt(at, 16));
    dv.setUint32(0x49c83c, 0x437f0000, true);
    dv.setUint32(0x49c840, 0, true);
    dv.setUint32(COLOUR, 0x80c0ffee, true);
    let a = ARGS;
    const calls: Array<{ v: number; args: number; col: number }> = [];
    let k = 0;
    for (let r = 0; r < 6; r++) for (let v = 0; v < VARIANTS.length; v++) {
        const variant = VARIANTS[v];
        const base = a;
        for (let d = 0; d < variant.doubles; d++) {
            const isAlpha = variant.alpha && d === variant.doubles - 1;
            dv.setFloat64(a, isAlpha ? ALPHAS[k % ALPHAS.length] : VALUES[(k * 3 + d) % VALUES.length] * (d + 1), true);
            a += 8;
        }
        calls.push({ v, args: base, col: (0x123456 + k * 0x10203) & 0xffffff });
        k++;
    }

    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    const u = (v: number) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    e(0xbc); u(STACK);
    e(0xc7, 0x05); u(REP); u(repeat);
    e(0xbf); u(RESULTS);
    const outer = p;
    e(0xc7, 0x05); u(COUNT); u(startCount);
    for (const c of calls) {
        const variant = VARIANTS[c.v];
        for (let d = 0; d < variant.doubles; d++) {
            e(0xff, 0x35); u(c.args + d * 8 + 4);
            e(0xff, 0x35); u(c.args + d * 8);
        }
        e(0xb8); u(c.col);
        e(0xb9); u(0x0c0ffee0);
        e(0xba); u(0x5a5a5a5a);
        e(0xe8); u(variant.at - (p + 4));
        e(0x89, 0x07, 0x89, 0x4f, 0x04, 0x89, 0x57, 0x08, 0x89, 0x67, 0x0c);
        e(0x9c, 0x8f, 0x47, 0x10);
        e(0xdf, 0xe0, 0x66, 0x89, 0x47, 0x14);
        e(0x83, 0xc7, 0x18);
    }
    const MODEL = 0x220000, ENTRIES = 0x221000, MODEL_N = 40;
    dv.setUint32(MODEL + 4, MODEL_N, true);
    dv.setUint32(MODEL + 8, ENTRIES, true);
    for (let i = 0; i < MODEL_N; i++) {
        const e0 = ENTRIES + i * 88;
        dv.setUint32(e0, 2 + (i * 5) % 8, true);
        for (let f = 1; f < 11; f++) dv.setFloat64(e0 + f * 8, VALUES[(i + f) % VALUES.length] * f * 0.5, true);
        const ty = 2 + (i * 5) % 8;
        const colourAt = ty === 3 ? 0x20 : ty === 5 ? 0x30 : ty === 7 ? 0x38 : ty === 9 ? 0x48 : 0;
        if (colourAt) {
            dv.setFloat64(e0 + colourAt, (0x10203 * (i + 1)) & 0xffffff, true);
            dv.setFloat64(e0 + colourAt + 8, ALPHAS[i % ALPHAS.length], true);
        }
    }
    for (let i = 0; i < 3; i++) dv.setFloat64(0x222f00 + i * 8, [3.25, -1.5, 10][i], true);
    for (let i = 2; i >= 0; i--) { e(0xff, 0x35); u(0x222f00 + i * 8 + 4); e(0xff, 0x35); u(0x222f00 + i * 8); }
    e(0xb8); u(MODEL);
    e(0xba); u(0);
    e(0xe8); u(0x580148 - (p + 4));
    e(0xbf); u(RESULTS);
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); u(outer - (p + 4));
    e(0xf4);
    return mem.slice(BASE);
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

async function runArm(arm: { jit: boolean; hle: boolean; siteCache?: boolean; run?: boolean }, bytes: Uint8Array) {
    const { V86 } = await import(LIB);
    const { SHIPPING_JIT, applyCodegenSwitches } = await import('../jit-config/shipping.mjs');
    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: WASM, log_level: 0, ...(arm.jit ? {} : { disable_jit: 1 }) });
    await new Promise<void>(r => em.add_listener('emulator-loaded', r));
    const c = em.v86.cpu, w = c.wm.exports;
    c.reboot_internal(); c.reset_memory(); c.load_multiboot(bytes.buffer);
    if (arm.jit) {
        for (const [i, v] of SHIPPING_JIT as Array<[number, number]>) w.set_jit_config(i, v);
        applyCodegenSwitches(w);
    }
    w.set_relaxed_fpu(1);
    w.set_jit_gm8_vertex_hle(arm.hle ? 1 : 0);
    if (arm.siteCache) w.set_jit_delphi_site_cache(1);
    if (arm.run) w.set_jit_gm8_model_run(1);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 120000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const out: number[] = [c.read32s(COUNT) >>> 0];
        for (const first of [0, 0x7cf0]) for (let i = 0; i < 88 * 9; i++) out.push(c.read32s(ARRAY + first * 36 + 4 * i) >>> 0);
        for (let i = 0; i < 48 * 6; i++) out.push(c.read32s(RESULTS + 4 * i) >>> 0);
        return { out, hits: w.jit_gm8_vertex_hits() >>> 0, falls: w.jit_gm8_vertex_fallbacks() >>> 0, run: w.jit_gm8_model_run_vertices() >>> 0 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

describe.skipIf(!HAVE_V86)('GM8 model vertex HLE', () => {
    for (const [name, start] of [['empty array', 0], ['near the 0x7d00 limit', 0x7cf0]] as const) {
        it(`writes the same vertices, counter, registers, flags and FPU status as the runner (${name})`, async () => {
            const bytes = buildImage(2000, start);
            await withoutWindow(async () => {
                const plain = await runArm({ jit: true, hle: false }, bytes);
                const hle = await runArm({ jit: true, hle: true }, bytes);
                const cached = await runArm({ jit: true, hle: true, siteCache: true }, bytes);
                expect(plain.hits).toBe(0);
                expect(hle.hits).toBeGreaterThan(0);
                expect(hle.out).toEqual(plain.out);
                expect(cached.out).toEqual(plain.out);
                const run = await runArm({ jit: true, hle: true, siteCache: true, run: true }, bytes);
                expect(run.run).toBeGreaterThan(0);
                expect(run.out).toEqual(plain.out);
            });
        }, 600000);
    }
});
