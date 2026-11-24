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
