import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);
const RTL = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/delphi-move.json', import.meta.url)), 'utf8')) as Record<string, [string, string]>;

const BASE = 0x100000, END = 0x420000, BUF = 0x300000, STACK = 0x2f0000, REP = 0x2ef000;
const CASES: Array<[number, number, number]> = [];
for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 16, 17, 24, 31, 32, 33, 40, 63, 64, 100, 257, -3]) {
    CASES.push([0x100, 0x900, n], [0x200, 0x205, n], [0x405, 0x400, n], [0x600, 0x600, n]);
}

function buildImage(repeat: number): Uint8Array {
    const mem = new Uint8Array(END);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, END, END, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    for (const [at, hex] of Object.values(RTL)) mem.set(Uint8Array.from(hex.match(/../g)!.map(h => parseInt(h, 16))), parseInt(at, 16));
    for (let i = 0; i < 0x1000; i++) mem[BUF + i] = (i * 37 + (i >> 3) * 11) & 255;
    for (let i = 0; i < 64; i++) mem[BUF + 0x100 + 8 * i + 7] = 0xff;
    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    const u = (v: number) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    e(0xbc); u(STACK);
    e(0xc7, 0x05); u(REP); u(repeat);
    const outer = p;
    for (const [s, d, n] of CASES) {
        e(0xb8); u(BUF + s); e(0xba); u(BUF + d); e(0xb9); u(n);
        e(0xe8); u(0x4030a8 - (p + 4));
    }
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); u(outer - (p + 4));
    e(0xf4);
    return mem.slice(BASE);
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g; const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

async function runArm(arm: { jit: boolean; fusion: boolean; siteCache?: boolean }, bytes: Uint8Array) {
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
    w.set_jit_delphi_move_fusion(arm.fusion ? 1 : 0);
    if (arm.siteCache) w.set_jit_delphi_site_cache(1);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 120000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const out: number[] = [];
        for (let i = 0; i < 0x1000; i += 4) out.push(c.read32s(BUF + i) >>> 0);
        return { out, hits: w.jit_delphi_move_hits() >>> 0 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

describe.skipIf(!HAVE_V86)('Delphi Move fusion', () => {
    it('copies like the FPU-based RTL Move for all sizes and overlaps', async () => {
        const bytes = buildImage(3000);
        await withoutWindow(async () => {
            const reference = await runArm({ jit: false, fusion: false }, bytes);
            const plain = await runArm({ jit: true, fusion: false }, bytes);
            const fused = await runArm({ jit: true, fusion: true }, bytes);
            const cached = await runArm({ jit: true, fusion: true, siteCache: true }, bytes);
            expect(fused.hits).toBeGreaterThan(0);
            expect(plain.out).toEqual(reference.out);
            expect(fused.out).toEqual(reference.out);
            expect(cached.out).toEqual(reference.out);
        });
    }, 600000);
});
