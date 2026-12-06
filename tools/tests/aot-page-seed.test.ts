import { expect, test } from "bun:test";
import { aotHintFromRecordedPage, readAotPageHints } from "../../src/worker/core/cpu/aot-hint-format";
import { aotPageSeed } from "../../src/worker/core/cpu/aot-page-seed";
import { sha256HexSync } from "../../src/worker/savestate/sha256";

test("legacy rows retain guest offsets and discard WASM dispatch states", () => {
    const sha = "a".repeat(64);
    const page = { physPage: 12, stateFlags: 11, entries: [[32, 9], [32, 11], [1, 4]], sha };
    const hint = aotHintFromRecordedPage(page);
    expect(hint).toEqual({ kind: "phys", physPage: 12, sha, entries: [32, 1], decode: "flat32-supervisor" });
    expect(aotHintFromRecordedPage({ ...page, stateFlags: 3 })).toBeNull();
    expect(readAotPageHints({ version: 2, pages: [hint] })).toBeNull();
    expect(readAotPageHints({ version: 1, pages: [hint, { ...hint, entries: [4096] }, null] })?.pages).toEqual([hint]);
});

test("seeding waits for guest start, then submits only mapped pages with matching bytes", async () => {
    const g = globalThis as any;
    const old = { fetch: globalThis.fetch, system: g.System, preemption: g.preemption };
    const memory = new WebAssembly.Memory({ initial: 1 });
    const mem8 = new Uint8Array(memory.buffer);
    const sha = sha256HexSync(mem8.subarray(4096, 8192));
    const submitted: Array<[number, number[]]> = [];
    const engine = {
        memory,
        jit_seed_context: () => 1,
        codegen_is_compiling: () => 0,
        jit_seed_resolve: (addr: number) => addr === 12288 ? 0xffffffff : addr,
        jit_seed_entries_ptr: () => 0,
        jit_seed_page: (addr: number, _: number, __: number, count: number) => {
            submitted.push([addr, Array.from(new Uint16Array(memory.buffer, 0, count))]);
            return 2;
        },
    };
    const system = { process: { v86: { cpu: { mem8 } } } };
    g.System = { getInstance: () => system };
    g.preemption = { getWasmExports: () => engine };
    const hint = { kind: "phys", decode: "flat32-supervisor", entries: [16, 32], sha };
    globalThis.fetch = (async () => Response.json({ version: 1, pages: [
        { ...hint, physPage: 1 },
        { ...hint, physPage: 2, sha: "b".repeat(64) },
        { ...hint, physPage: 3 },
    ] })) as typeof fetch;
    try {
        let release!: (value: boolean) => void;
        aotPageSeed.start("https://example.test/pages.v1.json", new Promise(resolve => { release = resolve; }));
        await Bun.sleep(30);
        expect(submitted).toEqual([]);
        release(true);
        for (let tries = 0; tries < 100 && !submitted.length; tries++) await Bun.sleep(10);
        expect(submitted).toEqual([[4096, [16, 32]]]);
        expect(aotPageSeed.status().pending).toBe(2);
    } finally {
        aotPageSeed.reset();
        globalThis.fetch = old.fetch;
        g.System = old.system;
        g.preemption = old.preemption;
    }
});

test("while frames run, seeding waits for frame slack, skips pages the guest never ran and trims entries", async () => {
    const { aotSeedNotePresent } = await import("../../src/worker/core/cpu/aot-page-seed");
    const g = globalThis as any;
    const old = { fetch: globalThis.fetch, system: g.System, preemption: g.preemption };
    const memory = new WebAssembly.Memory({ initial: 1 });
    const mem8 = new Uint8Array(memory.buffer);
    mem8[8192] = 7;
    const shaA = sha256HexSync(mem8.subarray(4096, 8192));
    const shaB = sha256HexSync(mem8.subarray(8192, 12288));
    const submitted: Array<[number, number]> = [];
    const seen = new Set([4096]);
    const engine = {
        memory,
        jit_seed_context: () => 1,
        codegen_is_compiling: () => 0,
        jit_seed_resolve: (addr: number) => addr,
        jit_seed_entries_ptr: () => 0,
        jit_seed_page_seen: (physical: number) => seen.has(physical) ? 1 : 0,
        jit_seed_page: (addr: number, _: number, __: number, count: number) => {
            submitted.push([addr, count]);
            return 2;
        },
    };
    const system = { process: { v86: { cpu: { mem8 } } } };
    g.System = { getInstance: () => system };
    g.preemption = { getWasmExports: () => engine };
    const entries = Array.from({ length: 10 }, (_, i) => 16 * (i + 1));
    globalThis.fetch = (async () => Response.json({ version: 1, pages: [
        { kind: "phys", decode: "flat32-supervisor", physPage: 1, entries, sha: shaA },
        { kind: "phys", decode: "flat32-supervisor", physPage: 2, entries, sha: shaB },
    ] })) as typeof fetch;
    const frames = setInterval(aotSeedNotePresent, 16);
    try {
        for (let i = 0; i < 10; i++) { aotSeedNotePresent(); await Bun.sleep(16); }
        aotPageSeed.start("https://example.test/pages.v1.json", Promise.resolve(true));
        for (let tries = 0; tries < 200 && !submitted.length; tries++) await Bun.sleep(5);
        expect(submitted.length).toBe(1);
        expect(submitted[0][0]).toBe(4096);
        expect(submitted[0][1]).toBeLessThanOrEqual(3);
        expect(aotPageSeed.status().playSubmitted).toBe(1);
        expect(aotPageSeed.status().playTrimmed).toBe(1);
        await Bun.sleep(100);
        expect(submitted.length).toBe(1);
        expect(aotPageSeed.status().playUnseen).toBeGreaterThan(0);
        clearInterval(frames);
        await Bun.sleep(4600);
        expect(submitted.map(s => s[0])).toEqual([4096, 8192]);
        expect(submitted[1][1]).toBe(10);
    } finally {
        clearInterval(frames);
        aotPageSeed.reset();
        globalThis.fetch = old.fetch;
        g.System = old.system;
        g.preemption = old.preemption;
    }
}, 10_000);
