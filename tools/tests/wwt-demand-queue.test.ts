import { expect, test } from "bun:test";
import { WwtDemandCompiler, type DemandCompileJob } from "../../src/worker/wwt/demand-compiler";
import type { WwtCompiler } from "../../src/worker/wwt/translator";

test("a busy demand pool queues the newest jobs and drops the oldest beyond its bound", () => {
    const posted: number[] = [];
    let worker!: { onmessage?: (event: { data: unknown }) => void; postMessage(job: unknown): void; terminate(): void };
    const pool = new WwtDemandCompiler({ module: {}, relaxedX87: true, compactX87Compare: false } as unknown as WwtCompiler, () => {
        worker = { postMessage: job => { if ((job as DemandCompileJob).address !== undefined) posted.push((job as DemandCompileJob).address); }, terminate() {} };
        return worker as unknown as Worker;
    }, 1);
    const done: number[] = [];
    const job = (address: number): DemandCompileJob => ({ address, code: new Uint8Array(1), known: [], guestLimit: 1 << 20, opt: 1 });
    for (let address = 0; address < 70; address++) pool.submit(job(address), () => done.push(address));
    expect(posted).toEqual([0]);
    expect(pool.queued).toBe(64);
    expect(done).toEqual([1, 2, 3, 4, 5]);
    worker.onmessage!({ data: {} });
    expect(done).toEqual([1, 2, 3, 4, 5, 0]);
    expect(posted).toEqual([0, 69]);
    for (let i = 0; i < 64; i++) worker.onmessage!({ data: {} });
    expect(posted.at(-1)).toBe(6);
    expect(posted).not.toContain(5);
    expect(pool.queued).toBe(0);
    pool.dispose();
});

test("the pool compiles prebuilt package modules and reports failures", async () => {
    let worker!: { onmessage?: (event: { data: unknown }) => void; postMessage(job: unknown): void; terminate(): void };
    const sent: unknown[] = [];
    const pool = new WwtDemandCompiler({ module: {}, relaxedX87: true, compactX87Compare: false } as unknown as WwtCompiler, () => {
        worker = { postMessage: job => sent.push(job), terminate() {} };
        return worker as unknown as Worker;
    }, 1);
    const module = new WebAssembly.Module(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0));
    const bytes = Uint8Array.of(1, 2, 3);
    const ok = pool.compileModule(bytes);
    expect((sent.at(-1) as { wasm?: Uint8Array }).wasm).toBe(bytes);
    worker.onmessage!({ data: { module, translateMs: 0, compileMs: 0 } });
    expect(await ok).toBe(module);
    const failed = pool.compileModule(bytes);
    worker.onmessage!({ data: {} });
    await expect(failed).rejects.toThrow();
    pool.dispose();
});

test("package modules wait ahead of demand jobs and are never dropped", () => {
    const posted: string[] = [];
    let worker!: { onmessage?: (event: { data: unknown }) => void; postMessage(job: unknown): void; terminate(): void };
    const pool = new WwtDemandCompiler({ module: {}, relaxedX87: true, compactX87Compare: false } as unknown as WwtCompiler, () => {
        worker = { postMessage: job => { const j = job as DemandCompileJob; if (j.address !== undefined) posted.push(j.wasm ? "paket" : String(j.address)); }, terminate() {} };
        return worker as unknown as Worker;
    }, 1);
    const job = (address: number): DemandCompileJob => ({ address, code: new Uint8Array(1), known: [], guestLimit: 1 << 20, opt: 1 });
    pool.submit(job(0), () => {});
    void pool.compileModule(Uint8Array.of(1)).catch(() => {});
    for (let address = 1; address < 100; address++) pool.submit(job(address), () => {});
    worker.onmessage!({ data: {} });
    expect(posted).toEqual(["0", "paket"]);
    pool.dispose();
});
