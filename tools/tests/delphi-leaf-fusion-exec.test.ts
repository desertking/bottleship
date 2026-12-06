import { describe, it, expect } from 'bun:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);

const TRUNC = [
    0x83, 0xec, 0x0c, 0xd9, 0x3c, 0x24, 0xd9, 0x7c, 0x24, 0x02, 0x9b, 0x66, 0x81, 0x4c, 0x24, 0x02, 0x00,
    0x0f, 0xd9, 0x6c, 0x24, 0x02, 0xdf, 0x7c, 0x24, 0x04, 0x9b, 0xd9, 0x2c, 0x24, 0x59, 0x58, 0x5a, 0xc3,
];
const FRAC = [
    0x55, 0x8b, 0xec, 0xdb, 0x6d, 0x08, 0xd9, 0xc0, 0x83, 0xec, 0x04, 0xd9, 0x3c, 0x24, 0xd9, 0x7c, 0x24,
    0x02, 0x9b, 0x66, 0x81, 0x4c, 0x24, 0x02, 0x00, 0x0f, 0xd9, 0x6c, 0x24, 0x02, 0xd9, 0xfc, 0x9b, 0xd9,
    0x2c, 0x24, 0x83, 0xc4, 0x04, 0xde, 0xe9, 0x5d, 0xc2, 0x0c, 0x00,
];

const BASE = 0x100000, IMG = 0x40000;
const TRUNC_AT = BASE + 0x1000, FRAC_AT = BASE + 0x1100, FLOOR_AT = BASE + 0x1200, ZERO = BASE + 0x1300;
const INPUTS = BASE + 0x3000, CWTAB = BASE + 0x3800, CWI = BASE + 0x3860, PTR = BASE + 0x3864, REP = BASE + 0x3868;
const RES = BASE + 0x8000, REC = 160;
const STACK = BASE + 0x3f000;

const ALL_INPUTS = [
    0, -0, 0.25, 0.5, 0.75, 1, 1.5, 2.5, -0.25, -0.5, -0.75, -1, -1.5, -2.5, 3.999999999999999,
    -3.0000000000000004, 1234.75, -77.25, 2147483647.5, 2147483648.5, -2147483648.5, -2147483649.5,
    4294967296.25, 2 ** 52 - 0.5, -(2 ** 52) + 0.5, 2 ** 62 + 2 ** 40, -(2 ** 63), 2 ** 63, 9.3e18,
    -9.3e18, 1e300, -1e300, Infinity, -Infinity, NaN, 5e-324, -5e-324,
];
const ALL_MASKED = [0, 1, 2, 3].flatMap(rc => [3, 2, 0].map(pc => 0x7f | (pc << 8) | (rc << 10)));
const DELPHI_DEFAULT = [0x1332, 0x1372, 0x1732, 0x1f32, 0x1232];
const SAFE_INPUTS = [0, -0, 0.25, -0.25, 1.5, -1.5, 2.5, -2.5, 1234.75, -77.25, 2147483648.5, -2147483649.5, 2 ** 52 - 0.5, -(2 ** 52) + 0.5, 9.3e18, -9.3e18, 1e-300];
let CONTROL_WORDS = ALL_MASKED;
let INPUT_VALUES = ALL_INPUTS;
const CALLS = 3;

let EXT80 = false;
const INPUTS80 = BASE + 0x6000;
function buildImage(repeat: number): Uint8Array {
    const mem = new Uint8Array(BASE + IMG);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, BASE + IMG, BASE + IMG, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    mem.set(TRUNC, TRUNC_AT);
    mem.set(FRAC, FRAC_AT);
    let q = FLOOR_AT;
    const f = (...b: number[]) => { mem.set(b, q); q += b.length; };
    const fu = (v: number) => { dv.setUint32(q, v >>> 0, true); q += 4; };
    f(0x55, 0x8b, 0xec, 0x53, 0xdb, 0x6d, 0x08, 0xe8); fu(TRUNC_AT - (q + 4));
    f(0x8b, 0xd8, 0x0f, 0xb7, 0x45, 0x10, 0x50, 0xff, 0x75, 0x0c, 0xff, 0x75, 0x08, 0xe8); fu(FRAC_AT - (q + 4));
    f(0xd8, 0x1d); fu(ZERO);
    f(0x9b, 0xdf, 0xe0, 0x9e, 0x73, 0x01, 0x4b, 0x8b, 0xc3, 0x5b, 0x5d, 0xc2, 0x0c, 0x00);
    dv.setFloat32(ZERO, 0, true);
    INPUT_VALUES.forEach((v, i) => dv.setFloat64(INPUTS + i * 8, v, true));
    INPUT_VALUES.forEach((v, i) => {
        const bits = new DataView(new ArrayBuffer(8)); bits.setFloat64(0, v, true);
        const raw = bits.getBigUint64(0, true);
        const sign = Number(raw >> 63n), exp = Number((raw >> 52n) & 0x7ffn), frac = raw & 0xfffffffffffffn;
        let se = 0, mant = 0n;
        if (exp === 0 && frac === 0n) { se = sign << 15; mant = 0n; }
        else if (exp === 0x7ff) { se = (sign << 15) | 0x7fff; mant = (1n << 63n) | (frac << 11n); }
        else if (exp === 0) { se = sign << 15; mant = frac << 11n; }
        else { se = (sign << 15) | (exp - 1023 + 16383); mant = (1n << 63n) | (frac << 11n) | 0x5a5n; }
        dv.setBigUint64(INPUTS80 + i * 16, mant, true);
        dv.setUint16(INPUTS80 + i * 16 + 8, se, true);
    });
    CONTROL_WORDS.forEach((v, i) => dv.setUint16(CWTAB + i * 2, v, true));

    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    const u = (v: number) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    const rel = (target: number) => { u(target - (p + 4)); };
    const record = (frac: boolean) => {
        e(0x8b, 0x35); u(PTR);
        e(0x89, 0x06);
        e(0x89, 0x4e, 0x04);
        e(0x89, 0x56, 0x08);
        e(0x89, 0x66, 0x0c);
        e(0x9c, 0x8f, 0x46, 0x10);
        e(0x89, 0x5e, 0x18);
        if (frac) e(0xdd, 0x5e, 0x1c);
        e(0xdf, 0xe0);
        e(0x89, 0x46, 0x14);
        e(0xdd, 0x76, 0x30);
        e(0xdd, 0x66, 0x30);
        e(0x81, 0x05); u(PTR); u(REC);
    };
    const loadInput = () => {
        if (EXT80) { e(0x89, 0xf8, 0xc1, 0xe0, 0x04, 0xdb, 0xa8); u(INPUTS80); }
        else { e(0xdd, 0x04, 0xfd); u(INPUTS); }
    };
    const extendedArg = () => { e(0x83, 0xec, 0x0c, 0xdb, 0x3c, 0x24); };
    e(0xbc); u(STACK);
    e(0xdb, 0xe3);
    e(0xc7, 0x05); u(REP); u(repeat);
    const outer = p;
    e(0xc7, 0x05); u(PTR); u(RES);
    e(0xc7, 0x05); u(CWI); u(0);
    const cwLoop = p;
    e(0xa1); u(CWI);
    e(0xd9, 0x2c, 0x45); u(CWTAB);
    e(0x31, 0xff);
    const inLoop = p;
    e(0xbb); u(0x5a5a1234);
    e(0xbd); u(0x00c0ffee);
    e(0xdb, 0xe2); loadInput(); e(0xe8); rel(TRUNC_AT); record(false);
    e(0xdb, 0xe2); loadInput(); extendedArg(); e(0xe8); rel(FRAC_AT); record(true);
    e(0xdb, 0xe2); loadInput(); extendedArg(); e(0xe8); rel(FLOOR_AT); record(false);
    e(0x47);
    e(0x83, 0xff, INPUT_VALUES.length);
    e(0x0f, 0x82); rel(inLoop);
    e(0xff, 0x05); u(CWI);
    e(0x83, 0x3d); u(CWI); e(CONTROL_WORDS.length);
    e(0x0f, 0x82); rel(cwLoop);
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); rel(outer);
    e(0xf4);
    return mem.slice(BASE);
}

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const saved = g.window;
    if (had) delete g.window;
    try {
        return await fn();
    } finally {
        if (had) g.window = saved;
    }
}

interface Arm { jit: boolean; relaxed: boolean; fusion: boolean; m80?: boolean; siteCache?: boolean }

async function runArm(arm: Arm, bytes: Uint8Array): Promise<{ rec: Uint32Array; hits: number; lean: number; cached: number }> {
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
    if (typeof w.set_jit_delphi_call_fusion === 'function') w.set_jit_delphi_call_fusion(arm.fusion ? 1 : 0);
    if (arm.m80) w.set_jit_x87_m80_inline(1);
    if (arm.siteCache) w.set_jit_delphi_site_cache(1);
    w.set_relaxed_fpu(arm.relaxed ? 1 : 0);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 120000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const n = CONTROL_WORDS.length * INPUT_VALUES.length * CALLS * REC / 4;
        const rec = new Uint32Array(n);
        for (let i = 0; i < n; i++) rec[i] = c.read32s(RES + i * 4) >>> 0;
        const hits = typeof w.jit_delphi_call_sites_get_hits === 'function' ? w.jit_delphi_call_sites_get_hits() >>> 0 : 0;
        const lean = typeof w.jit_delphi_call_lean_hits === 'function' ? w.jit_delphi_call_lean_hits() >>> 0 : 0;
        const cached = typeof w.jit_delphi_site_cache_hits === 'function' ? w.jit_delphi_site_cache_hits() >>> 0 : 0;
        for (let i = 0; i < rec.length; i += REC / 4) for (const k of [3, 4, 5, 6]) rec[i + 12 + k] = 0;
        return { rec, hits, lean, cached };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

function diff(a: Uint32Array, b: Uint32Array): string[] {
    const names = ['eax', 'ecx', 'edx', 'esp', 'eflags', 'sw', 'ebx', 'frac-lo', 'frac-hi', 'pad', 'pad', 'pad', 'fsave-cw', 'fsave-sw', 'fsave-tag'];
    const bad: string[] = [];
    for (let i = 0; i < a.length && bad.length < 20; i++) {
        if (a[i] === b[i]) continue;
        const rec = Math.floor(i / (REC / 4)), field = i % (REC / 4);
        const call = rec % CALLS, input = Math.floor(rec / CALLS) % INPUT_VALUES.length;
        const cw = CONTROL_WORDS[Math.floor(rec / CALLS / INPUT_VALUES.length)];
        bad.push(`cw=0x${cw.toString(16)} ${['trunc', 'frac', 'floor'][call]} x=${INPUT_VALUES[input]} ${names[field] ?? field}: 0x${a[i].toString(16)} vs 0x${b[i].toString(16)}`);
    }
    return bad;
}

describe.skipIf(!HAVE_V86)('Delphi Trunc/Frac/Floor call fusion', () => {
    for (const [name, cws, inputs, ext] of [
        ['all exceptions masked', ALL_MASKED, ALL_INPUTS, false],
        ['Delphi default control words, exception-free inputs', DELPHI_DEFAULT, SAFE_INPUTS, false],
        ['80-bit inputs that are not f64-exact', ALL_MASKED, ALL_INPUTS, true],
        ['80-bit inputs under Delphi control words', DELPHI_DEFAULT, SAFE_INPUTS, true],
    ] as const) it(`leaves registers, flags, FPU state and results identical to the guest code (${name})`, async () => {
        CONTROL_WORDS = [...cws];
        INPUT_VALUES = [...inputs];
        EXT80 = ext;
        const bytes = buildImage(40);
        await withoutWindow(async () => {
            const reference = await runArm({ jit: false, relaxed: false, fusion: false }, bytes);
            for (const relaxed of [false, true]) {
                const plain = await runArm({ jit: true, relaxed, fusion: false }, bytes);
                for (const m80 of [false, true]) {
                    const plainM80 = m80 ? await runArm({ jit: true, relaxed, fusion: false, m80 }, bytes) : plain;
                    const fused = await runArm({ jit: true, relaxed, fusion: true, m80 }, bytes);
                    expect(plainM80.hits).toBe(0);
                    expect(fused.hits).toBeGreaterThan(0);
                    if (relaxed && !EXT80) expect(fused.lean).toBeGreaterThan(0);
                    expect(diff(plain.rec, plainM80.rec)).toEqual([]);
                    expect(diff(plain.rec, fused.rec)).toEqual([]);
                    if (!relaxed) expect(diff(reference.rec, fused.rec)).toEqual([]);
                }
                const cached = await runArm({ jit: true, relaxed, fusion: true, siteCache: true }, bytes);
                expect(cached.cached).toBeGreaterThan(0);
                expect(diff(plain.rec, cached.rec)).toEqual([]);
            }
        });
    }, 600000);
});
