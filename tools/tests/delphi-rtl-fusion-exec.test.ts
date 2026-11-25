import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUILD = process.env.BS_V86_BUILD ?? fileURLToPath(new URL('../../vendor/v86/build/', import.meta.url));
const LIB = BUILD + 'libv86.mjs';
const WASM = BUILD + 'v86.wasm';
const HAVE_V86 = existsSync(LIB) && existsSync(WASM);

const RTL_BLOCKS: Array<[number, string]> = [
    [0x405934, '8b1085d2741cc700000000008b4af8497c10f0ff4af8750a508d42f8e85fd4ffff58c390535689c389d68b1385d2741ac703000000008b4af8497c0ef0ff4af875088d42f8e836d4ffff83c3044e75da5e5bc3'],
    [0x406418, '31c9538a4a01565789c38d74110a8b7c11068b168b460401d88b12b901000000e80b00000083c6084f7fe75f5e5bc39085c90f848a00000053565789c389d689cf31d28a068a560131c93c0a74223c0b741e3c0c74243c0d74333c0e744d3c0f740e3c11740ab0025f5e5be960caffff890b83c3044f7ff8eb45890b894b04894b08894b0c83c3104f7fefeb325589d58b542e0a89d8035c2e028b4c2e068b12e88bffffff4f7fe85deb145589d589d8035c2e0289f2e845ffffff4f7ff05d5f5e5bc390b901000000e962ffffffc39031c9538a4a01565789c38d74110a8b7c11068b168b460401d88b12b901000000e82700000083c6084f7fe789d85f5e5bc38d4000833d10905800007407ff1510905800c3b010e8b5c9ffffc383f9000f84e00000005053565789c389d689cf31d28a068a56013c0a74253c0b743e3c0c74513c0d745c3c0e74763c0f0f84840000003c110f848b000000e99700000083f90189d87f0ae8b1f3ffffe99100000089cae8c9f3ffffe98500000083f90189d87f07e8c8fbffffeb7789cae8d7fbffffeb6e89d883c310e867ffffff4f7ff3eb5f5589d58b542e0a89d8035c2e028b4c2e068b12e862ffffff4f7fe85deb415589d589d8035c2e0289f2e800ffffff4f7ff05deb2b89d883c304e8181000004f7ff3eb1c89d889f283c304e8230900004f7ff1eb0b5f5e5b58b002e9cfc8ffff5f5e5b58c3'],
    [0x406d8c, 'e89b010000c38bc0558bec83c4e0535657894df88bf28945fc8b5dfc8b1b8b45088b3885ff7f1a85ff7d07b004e82ac1ffff8b45fc8bd6e8c4ffffffe94901000033c08945f085db740b83eb048b038945f083eb040fb6460101c68bc68b50028955e88b500685d274048b32eb0233f68bc7f76de88945e48b45e499f7ff3b45e87407b004e8d2c0ffff8345e40885db7405833b017535895de03b7df07d1d85f674198bc383c0088bd70faf55e803c28b4df02bcf8bd6e83cffffff8d45e08b55e4e879bfffff8b5de0eb5eff0b8b45e4e836bfffff8bd88b45f08945ec3b7dec7d03897dec85f6742a8b55ec0faf55e88bc383c00833c9e8c7ccffff8b45ec508b55fc8b128bc383c0088bcee8d6feffffeb168b4dec0faf4de88bd383c2088b45fc8b00e8f2c1ffffc7030100000083c304893b83c3048bd72b55f00faf55e88b45e80faf45f003c333c9e873ccffff837df8017e2e83450804ff4df84f85ff7c2247c745f4000000008b4508508b45f48d04838b4df88bd6e889feffffff45f44f75e68b45fc89185f5e5b8be55dc20400905483042404e86afeffffc390'],
    [0x406f2c, '8b0885c97433c70000000000f0ff49f875275089c831c98a4a018b54110685d2740e8b48fc85c974078b12e8d8f5ffff83e808e850beffff58c3'],
];
const VA0 = 0x402000;
const BASE = 0x100000, IMG = 0x40000;
const RTL = BASE + 0x10000;
const at = (va: number) => RTL + (va - VA0);
const INIT_RECORD = at(0x406418), INIT_ARRAY = at(0x406448), FIN_RECORD = at(0x4064e8), FIN_ARRAY = at(0x406534);
const FREEMEM = at(0x402db4), ERROR = at(0x402ee8), DYN_SETLEN = at(0x406f20);
const REALLOC = at(0x402dcc), FILLCHAR = at(0x403b50), GETMEM = at(0x402d98), MOVE = at(0x4030a8);
const DATA = BASE + 0x4000, FREES = BASE + 0x3ff0, REP = BASE + 0x3ff4;
const STACK = BASE + 0xf000;
const OUT_LO = DATA, OUT_HI = DATA + 0x2000;

function buildImage(repeat: number): Uint8Array {
    const mem = new Uint8Array(BASE + IMG);
    const dv = new DataView(mem.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, BASE, BASE, BASE + IMG, BASE + IMG, BASE + 0x40]
        .forEach((v, i) => dv.setUint32(BASE + i * 4, v, true));
    for (const [va, hex] of RTL_BLOCKS) mem.set(Uint8Array.from(hex.match(/../g)!.map(h => parseInt(h, 16))), at(va));
    mem.set([0xff, 0x05, ...u32(FREES), 0xc3], FREEMEM);
    mem.set([0xf4], ERROR);
    mem.set([0xc3], REALLOC);
    mem.set([0xc3], FILLCHAR);
    mem.set([0xf4], GETMEM);
    mem.set([0xf4], MOVE);

    let d = DATA + 0x1000;
    const put = (bytes: number[]) => { const a = d; mem.set(bytes, a); d += (bytes.length + 3) & ~3; return a; };
    const pp = (ti: number) => put(u32(ti));
    const tiLStr = put([0x0a, 0]);
    const tiDyn = put([0x11, 0, ...u32(4), ...u32(0)]);
    const tiInner = put([0x0e, 0, ...u32(8), ...u32(1), ...u32(pp(tiLStr)), ...u32(4)]);
    const tiArr = put([0x0d, 0, ...u32(16), ...u32(2), ...u32(pp(tiInner))]);
    const tiOuter = put([0x0e, 0, ...u32(40), ...u32(4), ...u32(pp(tiLStr)), ...u32(0), ...u32(pp(tiDyn)), ...u32(4),
        ...u32(pp(tiArr)), ...u32(8), ...u32(pp(tiLStr)), ...u32(24)]);
    const str = (rc: number) => put([...u32(rc), ...u32(3), 0x61, 0x62, 0x63, 0]) + 8;
    const dynSame = put([...u32(1), ...u32(2), 1, 2, 3, 4, 5, 6, 7, 8]) + 8;
    const dynShared = put([...u32(9), ...u32(1), 9, 9, 9, 9]) + 8;
    const shared = str(6), constant = str(-1), last = str(1), dyn = put([...u32(5), ...u32(2), 0, 0, 0, 0, 0, 0, 0, 0]) + 8;

    const recA = DATA, recB = DATA + 0x40, arr = DATA + 0x80, strs = DATA + 0x100, dvar = DATA + 0x140;
    let p = BASE + 0x40;
    const e = (...b: number[]) => { mem.set(b, p); p += b.length; };
    const u = (v: number) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    const call = (fn: number, eax: number, edx: number, ecx = 0) => {
        e(0xb8); u(eax); e(0xba); u(edx); e(0xb9); u(ecx);
        e(0xe8); u(fn - (p + 4));
    };
    const store = (addr: number, v: number) => { e(0xc7, 0x05); u(addr); u(v); };
    e(0xbc); u(STACK);
    store(REP, repeat);
    const outer = p;
    for (let i = 0; i < 64; i += 4) store(recA + i, 0xdeadbeef);
    call(INIT_RECORD, recA, tiOuter);
    call(INIT_ARRAY, arr, tiInner, 3);
    store(recA, shared); store(recA + 4, dyn); store(recA + 12, constant); store(recA + 20, shared); store(recA + 24, shared);
    e(0xf0, 0xff, 0x05); u(shared - 8);
    e(0xf0, 0xff, 0x05); u(shared - 8);
    e(0xf0, 0xff, 0x05); u(shared - 8);
    e(0xf0, 0xff, 0x05); u(dyn - 8);
    call(FIN_RECORD, recA, tiOuter);
    store(arr + 4, shared); store(arr + 12, constant);
    e(0xf0, 0xff, 0x05); u(shared - 8);
    call(FIN_ARRAY, arr, tiInner, 3);
    store(strs, shared); store(strs + 4, constant); store(strs + 8, 0);
    e(0xf0, 0xff, 0x05); u(shared - 8);
    call(FIN_ARRAY, strs, tiLStr, 3);
    store(recB, last); store(recB + 4, 0); store(recB + 12, 0); store(recB + 20, 0); store(recB + 24, 0);
    e(0xc7, 0x05); u(last - 8); u(1);
    call(FIN_RECORD, recB, tiOuter);
    const setLen = (v: number, len: number) => {
        e(0x6a, len); e(0xb8); u(v); e(0xba); u(tiDyn); e(0xb9); u(1);
        e(0xe8); u(DYN_SETLEN - (p + 4));
        e(0x83, 0xc4, 0x04);
    };
    store(dvar, dynSame); setLen(dvar, 2);
    store(dvar + 4, dynShared); e(0xf0, 0xff, 0x05); u(dynShared - 8); setLen(dvar + 4, 0);
    store(dvar + 8, 0); setLen(dvar + 8, 0);
    e(0xff, 0x0d); u(REP);
    e(0x0f, 0x85); u(outer - (p + 4));
    e(0xf4);
    return mem.slice(BASE);
}

function u32(v: number): number[] { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }

async function withoutWindow<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const saved = g.window;
    if (had) delete g.window;
    try { return await fn(); } finally { if (had) g.window = saved; }
}

interface Arm { jit: boolean; rtl: boolean; siteCache?: boolean }

async function runArm(arm: Arm, bytes: Uint8Array) {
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
    w.set_jit_delphi_rtl_fusion(arm.rtl ? 1 : 0);
    if (arm.siteCache) w.set_jit_delphi_site_cache(1);
    try {
        await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { em.stop(); reject(new Error('guest did not halt')); }, 120000);
            em.bus.register('cpu-event-halt', () => { clearTimeout(t); em.stop(); resolve(); });
            em.run();
        });
        const out: number[] = [];
        for (let a = OUT_LO; a < OUT_HI; a += 4) out.push(c.read32s(a) >>> 0);
        out.push(c.read32s(FREES) >>> 0);
        return { out, hits: w.jit_delphi_rtl_hits() >>> 0, falls: w.jit_delphi_rtl_fallbacks() >>> 0, cached: w.jit_delphi_site_cache_hits() >>> 0 };
    } finally {
        await em.destroy();
        await new Promise(r => setTimeout(r, 0));
    }
}

describe.skipIf(!HAVE_V86)('Delphi RTL managed-type fusion', () => {
    it('initialises and finalises records, arrays, strings and dynamic arrays like the guest RTL', async () => {
        const bytes = buildImage(300);
        await withoutWindow(async () => {
            const reference = await runArm({ jit: false, rtl: false }, bytes);
            const plain = await runArm({ jit: true, rtl: false }, bytes);
            const fused = await runArm({ jit: true, rtl: true }, bytes);
            const cached = await runArm({ jit: true, rtl: true, siteCache: true }, bytes);
            expect(plain.hits).toBe(0);
            expect(fused.hits).toBeGreaterThan(0);
            expect(fused.falls).toBeGreaterThan(0);
            expect(cached.cached).toBeGreaterThan(0);
            expect(reference.out.at(-1)).toBe(300);
            expect(plain.out).toEqual(reference.out);
            expect(fused.out).toEqual(reference.out);
            expect(cached.out).toEqual(reference.out);
        });
    }, 600000);
});
