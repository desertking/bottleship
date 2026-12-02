import { describe, expect, it } from 'bun:test';
import { FetchStalled, FileTooLarge, fetchStartImageBytes } from '../../src/worker/savestate/stall-fetch';
import { startImageFirst } from '../../src/deployment-config';

const URL_ = 'https://example.test/startabbild/g/packs/abc';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function slowBody(parts: Uint8Array[], gapMs: number, stallAfter = Infinity): ReadableStream<Uint8Array> {
    let i = 0;
    return new ReadableStream({
        async pull(controller) {
            if (i >= stallAfter) { await new Promise(() => undefined); return; }
            await sleep(gapMs);
            if (i >= parts.length) { controller.close(); return; }
            controller.enqueue(parts[i++]!);
        },
    });
}

function fakeFetch(make: (attempt: number, signal: AbortSignal) => Response | Promise<Response>) {
    let calls = 0;
    const impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        const signal = init!.signal!;
        return await new Promise<Response>((resolve, reject) => {
            if (signal.aborted) { reject(new DOMException('aborted', 'AbortError')); return; }
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            Promise.resolve(make(calls, signal)).then(resolve, reject);
        });
    }) as unknown as typeof fetch;
    return { impl, calls: () => calls };
}

describe('start image fetch follows progress, not wall time', () => {
    it('keeps a slow but steady download that takes far longer than the stall limit', async () => {
        const parts = Array.from({ length: 12 }, (_, i) => new Uint8Array(4).fill(i));
        const f = fakeFetch(() => new Response(slowBody(parts, 15)));
        const t0 = performance.now();
        const bytes = await fetchStartImageBytes(URL_, 'packs/abc', 1024, { stallMs: 60, fetchImpl: f.impl });
        expect(performance.now() - t0).toBeGreaterThan(150);
        expect(bytes!.length).toBe(48);
        expect(bytes![47]).toBe(11);
        expect(f.calls()).toBe(1);
    });

    it('gives up a request that stops delivering, retries once and succeeds', async () => {
        const parts = [new Uint8Array(8).fill(7), new Uint8Array(8).fill(8)];
        const retries: number[] = [];
        const f = fakeFetch(attempt => new Response(attempt === 1 ? slowBody(parts, 5, 1) : slowBody(parts, 5)));
        const bytes = await fetchStartImageBytes(URL_, 'packs/abc', 1024, { stallMs: 50, fetchImpl: f.impl, onRetry: a => retries.push(a) });
        expect(bytes!.length).toBe(16);
        expect(retries).toEqual([1]);
        expect(f.calls()).toBe(2);
    });

    it('reports a stall when no headers arrive and every attempt hangs', async () => {
        const f = fakeFetch(() => new Promise<Response>(() => undefined));
        await expect(fetchStartImageBytes(URL_, 'x.bss', 1024, { stallMs: 30, fetchImpl: f.impl })).rejects.toBeInstanceOf(FetchStalled);
        expect(f.calls()).toBe(2);
    });

    it('cancels a speculative request without retrying when the boot no longer needs it', async () => {
        const abort = new AbortController();
        const f = fakeFetch(() => new Response(slowBody([new Uint8Array(8)], 1, 1)));
        const bytes = fetchStartImageBytes(URL_, 'packs/abc', 100, {
            signal: abort.signal, fetchImpl: f.impl, onBytes: () => abort.abort(),
        });
        await expect(bytes).rejects.toMatchObject({ name: 'AbortError' });
        expect(f.calls()).toBe(1);
    });

    it('does not retry a file that is larger than announced or an HTTP error', async () => {
        const big = fakeFetch(() => new Response(slowBody([new Uint8Array(600), new Uint8Array(600)], 1)));
        await expect(fetchStartImageBytes(URL_, 'packs/abc', 1000, { stallMs: 50, fetchImpl: big.impl })).rejects.toBeInstanceOf(FileTooLarge);
        expect(big.calls()).toBe(1);
        const err = fakeFetch(() => new Response('x', { status: 500 }));
        await expect(fetchStartImageBytes(URL_, 'packs/abc', 1000, { stallMs: 50, fetchImpl: err.impl })).rejects.toThrow('HTTP 500');
        expect(err.calls()).toBe(1);
    });

    it('reports every received body chunk so a watchdog can follow the download', async () => {
        const seen: number[] = [];
        const parts = [new Uint8Array(3), new Uint8Array(5), new Uint8Array(7)];
        const f = fakeFetch(() => new Response(slowBody(parts, 2)));
        await fetchStartImageBytes(URL_, 'packs/abc', 100, { fetchImpl: f.impl, onBytes: n => seen.push(n) });
        expect(seen).toEqual([3, 5, 7]);
    });

    it('treats 404, redirects and HTML answers as no image', async () => {
        expect(await fetchStartImageBytes(URL_, 'k.json', 10, { fetchImpl: fakeFetch(() => new Response('', { status: 404 })).impl })).toBeNull();
        expect(await fetchStartImageBytes(URL_, 'k.json', 10, { fetchImpl: fakeFetch(() => new Response('<p>', { headers: { 'content-type': 'text/html' } })).impl })).toBeNull();
    });

    it('asks for a fresh manifest but leaves content-addressed files cacheable', async () => {
        const seen: string[] = [];
        const impl = (async (input: RequestInfo | URL) => { seen.push(String(input)); return new Response(new Uint8Array(2)); }) as unknown as typeof fetch;
        await fetchStartImageBytes(URL_ + '.json', 'abc.json', 10, { fetchImpl: impl });
        await fetchStartImageBytes(URL_, 'packs/abc', 10, { fetchImpl: impl });
        expect(seen[0]).toContain('fresh=');
        expect(seen[1]).toBe(URL_);
    });
});

describe('optional WWT downloads wait for the start image', () => {
    const deployment = { workerFlags: ['__savestates', '__startImage'] };
    it('defers only the first boot of a deployment that ships a start image', () => {
        expect(startImageFirst(deployment, false, 1)).toBe(true);
        expect(startImageFirst(deployment, true, 1)).toBe(false);
        expect(startImageFirst(deployment, false, 2)).toBe(false);
        expect(startImageFirst({ workerFlags: ['__savestates'] }, false, 1)).toBe(false);
        expect(startImageFirst({}, false, 1)).toBe(false);
    });
    it('follows a worker flag that was already set, for example a staged restart or a test switch', () => {
        const g = globalThis as Record<string, unknown>;
        g.__startImage = false;
        try { expect(startImageFirst(deployment, false, 1)).toBe(false); } finally { delete g.__startImage; }
    });
});
