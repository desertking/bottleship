import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);
const RUNNER = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gm8-lookup-loops.json', import.meta.url)), 'utf8')) as Record<string, [string, string]>;

const BASE = 0x100000, END = 0x700000;
const STR = 0x300000, RESULTS = 0x340000, RESPTR = 0x33fff0, BUMP = 0x33ffe0, HEAP = 0x400000;
const STACK = 0x2f0000, REP = 0x2ef000, OUTSLOT = 0x33ffd0, CELL = 0x33ffc0, ARR_C = 0x350000, ARR_D = 0x351000, SHORT_A = 0x360000;
const RECORDER = 0x200000, SETUPS = 0x210000;

function buildImage(repeat: number): { image: Uint8Array; calls: number } {
    const mem = new Uint8Array(END);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, END, END, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map(x => parseInt(x, 16)));
    for (const [at, h] of Object.values(RUNNER)) mem.set(hex(h), parseInt(at, 16));
    const put = (at: number, ...b: number[]) => mem.set(b, at);
    const le = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    put(0x405a24, 0x85, 0xc9, 0x75, 0x07, 0xc7, 0x00, 0, 0, 0, 0, 0xc3, 0x56, 0x57, 0x8b, 0x3d, ...le(BUMP),
        0xc7, 0x07, 1, 0, 0, 0, 0x89, 0x4f, 0x04, 0x83, 0xc7, 0x08, 0x89, 0x38, 0x89, 0xd6, 0xf3, 0xa4, 0xc6, 0x07, 0x00,
        0x83, 0xc7, 0x04, 0x83, 0xe7, 0xfc, 0x89, 0x3d, ...le(BUMP), 0x5f, 0x5e, 0xc3);
    put(0x40674c, 0xc3);
    put(RECORDER, 0x9c, 0x50, 0xa1, ...le(RESPTR), 0x8f, 0x00, 0x89, 0x48, 0x04, 0x89, 0x50, 0x08, 0x89, 0x58, 0x0c,
        0x89, 0x70, 0x10, 0x89, 0x78, 0x14, 0x8f, 0x40, 0x18, 0x8b, 0x4d, 0xf8, 0x89, 0x48, 0x1c, 0x8b, 0x4d, 0xf4,
        0x85, 0xc9, 0x74, 0x03, 0x8b, 0x49, 0xfc, 0x89, 0x48, 0x20, 0x8b, 0x0d, ...le(OUTSLOT), 0x89, 0x48, 0x24,
        0x83, 0xc0, 0x28, 0xa3, ...le(RESPTR), 0x8b, 0xe5, 0x5d, 0xc3);
    for (const exit of [0x52956c, 0x525d58, 0x51cca5, 0x52630a, 0x52635e]) {
        put(exit, 0xe9, ...le(RECORDER - (exit + 5)));
    }
    put(0x529568, 0xeb, 0x02);
    put(0x51cca3, 0xeb, 0x00);
    let s = STR;
    const ansi = (text: string) => {
        dv.setInt32(s, 1, true); dv.setUint32(s + 4, text.length, true);
        for (let i = 0; i < text.length; i++) mem[s + 8 + i] = text.charCodeAt(i);
        const p = s + 8; s += (8 + text.length + 1 + 3) & ~3; return p;
    };
    const short = (at: number, text: string) => { mem[at] = text.length; for (let i = 0; i < text.length; i++) mem[at + 1 + i] = text.charCodeAt(i); };
    const words = ['x', 'speed', 'direction', '', 'image_index', 'hspeed', 'vspeed', 'alarm', 'speed', 'abcd', 'abcde', 'abce', 'c_white', 'room'];
    dv.setUint32(0x58f148, SHORT_A, true); dv.setUint32(0x58f14c, words.length, true);
    words.forEach((w, i) => short(SHORT_A + 80 * i, w));
    dv.setUint32(0x58f128, words.length - 1, true);
    words.forEach((w, i) => short(0x6c8dd8 + 0x50 * i, w));
    dv.setUint32(0x6c8dac, ARR_C, true); dv.setUint32(0x58f108, words.length, true); dv.setUint32(0x6c8db0, 0x352000, true); dv.setUint32(0x5436f0, 0x1234, true);
    words.forEach((w, i) => dv.setUint32(ARR_C + 4 * i, w ? ansi(w) : 0, true));
    dv.setUint32(CELL, ARR_D, true); dv.setUint32(0x58f138, words.length - 2, true);
    words.forEach((w, i) => dv.setUint32(ARR_D + 4 * i, w ? ansi(w) : 0, true));
    const queries = [ansi('speed'), ansi('abcde'), ansi('nothere'), 0, ansi('x'), ansi('room'), ansi('c_white'), ansi('abc'), ansi('abce')];

    let q = SETUPS;
    const setups: number[] = [];
    for (const loop of ['A', 'B', 'C', 'D']) for (const query of queries) {
        setups.push(q);
        const e = (...b: number[]) => { mem.set(b, q); q += b.length; };
        e(0x55, 0x8b, 0xec, 0x83, 0xec, 0x10, 0xc7, 0x45, 0xfc, ...le(query), 0xc7, 0x45, 0xf8, 0xff, 0xff, 0xff, 0xff,
            0xc7, 0x45, 0xf4, 0, 0, 0, 0, 0xc7, 0x05, ...le(OUTSLOT), 0xff, 0xff, 0xff, 0xff);
        e(0xb8, ...le(0x11111111), 0xb9, ...le(0x22222222), 0xba, ...le(0x33333333));
        if (loop === 'A') e(0x8b, 0x35, ...le(0x58f14c), 0x33, 0xdb, 0xbf, ...le(OUTSLOT));
        if (loop === 'B') e(0x8b, 0x35, ...le(0x58f128), 0x33, 0xff, 0xbb, ...le(0x6c8dd8));
        if (loop === 'C') e(0x8b, 0x35, ...le(0x58f108), 0x4e, 0xbf, ...le(0x44444444));
        if (loop === 'D') e(0x8b, 0x35, ...le(0x58f138), 0x33, 0xdb, 0xbf, ...le(CELL));
        const head = { A: 0x52953b, B: 0x525d35, C: 0x51cc70, D: 0x5262ef }[loop];
        e(0xe9, ...le(head - (q + 5)));
    }

    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    e(0xbc, ...le(STACK));
    e(0xc7, 0x05, ...le(REP), ...le(repeat));
    const outer = p;
    e(0xc7, 0x05, ...le(RESPTR), ...le(RESULTS));
    e(0xc7, 0x05, ...le(BUMP), ...le(HEAP));
    for (const at of setups) e(0xe8, ...le(at - (p + 5)));
    e(0xff, 0x0d, ...le(REP));
    e(0x0f, 0x85, ...le(outer - (p + 6)));
    e(0xf4);
    return { image: mem.slice(BASE), calls: setups.length };
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g; const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

async function runArm(arm: { jit: boolean; hle: boolean }, bytes: Uint8Array, calls: number) {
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
    w.set_jit_gm8_lookup_loops(arm.hle ? 1 : 0);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 300000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const out: number[] = [];
        for (let i = 0; i < calls * 10; i++) out.push(c.read32s(RESULTS + 4 * i) >>> 0);
        out.push(c.read32s(RESPTR) >>> 0);
        return { out, skipped: w.jit_gm8_lookup_loop_skipped() >>> 0 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

describe.skipIf(!HAVE_V86)('GM8 lookup loops', () => {
    it('skips non-matching entries natively and leaves the same registers, flags and results as the runner', async () => {
        const { image, calls } = buildImage(1500);
        await withoutWindow(async () => {
            const reference = await runArm({ jit: false, hle: false }, image, calls);
            const plain = await runArm({ jit: true, hle: false }, image, calls);
            const hle = await runArm({ jit: true, hle: true }, image, calls);
            expect(reference.out.at(-1)).toBe(RESULTS + calls * 40);
            expect(plain.skipped).toBe(0);
            expect(hle.skipped).toBeGreaterThan(0);
            expect(plain.out).toEqual(reference.out);
            expect(hle.out).toEqual(reference.out);
        });
    }, 900000);
});
