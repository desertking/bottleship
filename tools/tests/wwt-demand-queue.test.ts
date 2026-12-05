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
    worker.onmessage!({ data: {} });
    expect(done).toEqual([0]);
    expect(posted).toEqual([0, 69]);
    for (let i = 0; i < 64; i++) worker.onmessage!({ data: {} });
    expect(posted.at(-1)).toBe(6);
    expect(posted).not.toContain(5);
    expect(pool.queued).toBe(0);
    pool.dispose();
});
