import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);
const RUNNER = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gm8-name-lookup.json', import.meta.url)), 'utf8')) as Record<string, [string, string]>;

const BASE = 0x100000, END = 0x5a0000;
const COUNT = 0x58d4c8, FLAGS = 0x58d4c0, NAMES = 0x58d4c4;
const STR = 0x300000, TABLE = 0x320000, RESULTS = 0x340000, STACK = 0x2f0000, REP = 0x2ef000;

function buildImage(repeat: number): Uint8Array {
    const mem = new Uint8Array(END);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, END, END, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    for (const [at, hex] of Object.values(RUNNER)) mem.set(Uint8Array.from(hex.match(/../g)!.map(h => parseInt(h, 16))), parseInt(at, 16));
    mem.set([0xff, 0x05, 0xf0, 0xff, 0x2e, 0x00, 0xc3], 0x402db4);
    let s = STR;
    const str = (text: string, rc: number) => {
        dv.setInt32(s, rc, true); dv.setUint32(s + 4, text.length, true);
        for (let i = 0; i < text.length; i++) mem[s + 8 + i] = text.charCodeAt(i);
        const p = s + 8; s += (8 + text.length + 1 + 3) & ~3; return p;
    };
    const words = ['x', 'speed', 'direction', 'image_index', 'hspeed', 'vspeed', 'alarm', 'sprite_index', 'speed', 'abcd', 'abcde', 'abce'];
    const names = words.map((w, i) => str(w, i % 3 === 0 ? -1 : 1 + i));
    const flags = words.map((_, i) => i === 1 ? 0 : 1);
    dv.setUint32(COUNT, names.length, true);
    dv.setUint32(FLAGS, TABLE, true);
    dv.setUint32(NAMES, TABLE + 0x100, true);
    names.forEach((p, i) => { dv.setUint32(TABLE + 4 * i, flags[i], true); dv.setUint32(TABLE + 0x100 + 4 * i, p, true); });
    dv.setUint32(0x58d3dc, names.length - 2, true);
    dv.setUint32(0x58d3d4, TABLE + 0x200, true);
    dv.setUint32(0x58d3d8, TABLE + 0x300, true);
    names.forEach((p, i) => { dv.setUint32(TABLE + 0x200 + 4 * i, i === 4 ? 0 : 1, true); dv.setUint32(TABLE + 0x300 + 4 * i, p, true); });
    const queries = [str('speed', 2), str('abcde', 1), str('nothere', 3), 0, names[3], str('abce', -1), str('abcd', 5), str('x', 1)];

    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    const u = (v: number) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    e(0xbc); u(STACK);
    e(0xc7, 0x05); u(REP); u(repeat);
    const outer = p;
    e(0xbf); u(RESULTS);
    for (const fn of [0x4afd34, 0x4a63dc]) for (const q of queries) {
        e(0xb8); u(q); e(0xb9); u(0x11111111); e(0xba); u(0x22222222);
        e(0xe8); u(fn - (p + 4));
        e(0x89, 0x07, 0x89, 0x4f, 0x04, 0x89, 0x57, 0x08, 0x89, 0x67, 0x0c, 0x9c, 0x8f, 0x47, 0x10, 0x83, 0xc7, 0x14);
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

async function runArm(arm: { jit: boolean; hle: boolean; siteCache?: boolean }, bytes: Uint8Array) {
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
    w.set_jit_gm8_name_lookup(arm.hle ? 1 : 0);
    if (arm.siteCache) w.set_jit_delphi_site_cache(1);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 120000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const out: number[] = [];
        for (let i = 0; i < 16 * 5; i++) out.push(c.read32s(RESULTS + 4 * i) >>> 0);
        for (let i = 0; i < 0x80; i++) out.push(c.read32s(STR + 4 * i) >>> 0);
        out.push(c.read32s(0x2effff0) >>> 0);
        return { out, hits: w.jit_gm8_name_lookup_hits() >>> 0 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

describe.skipIf(!HAVE_V86)('GM8 name lookup HLE', () => {
    it('finds the same index and leaves registers, flags and refcounts like the runner', async () => {
        const bytes = buildImage(3000);
        await withoutWindow(async () => {
            const reference = await runArm({ jit: false, hle: false }, bytes);
            const plain = await runArm({ jit: true, hle: false }, bytes);
            const hle = await runArm({ jit: true, hle: true }, bytes);
            const cached = await runArm({ jit: true, hle: true, siteCache: true }, bytes);
            expect(plain.hits).toBe(0);
            expect(hle.hits).toBeGreaterThan(0);
            expect(plain.out).toEqual(reference.out);
            expect(hle.out).toEqual(reference.out);
            expect(cached.out).toEqual(reference.out);
        });
    }, 600000);
});
