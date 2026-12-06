export const START_IMAGE_STALL_MS = 30_000;
export const START_IMAGE_ATTEMPTS = 2;

export class FetchStalled extends Error {
    constructor(readonly file: string, readonly stallMs: number) {
        super(`start image file ${file}: no data for ${Math.round(stallMs / 1000)} s`);
        this.name = 'FetchStalled';
    }
}

export class FileTooLarge extends Error {
    constructor(readonly file: string) {
        super(`start image file ${file} is larger than announced`);
        this.name = 'FileTooLarge';
    }
}

export interface StallFetchOptions {
    stallMs?: number;
    attempts?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    onRetry?: (attempt: number, error: unknown) => void;
    onBytes?: (bytes: number) => void;
}

export async function fetchStartImageBytes(url: string, file: string, limit: number, options: StallFetchOptions = {}): Promise<Uint8Array | null> {
    const attempts = Math.max(1, options.attempts ?? START_IMAGE_ATTEMPTS);
    for (let attempt = 1; ; attempt++) {
        try {
            return await fetchOnce(url, file, limit, options);
        } catch (e) {
            if (options.signal?.aborted || attempt >= attempts || !retryable(e)) throw e;
            options.onRetry?.(attempt, e);
        }
    }
}

function retryable(e: unknown): boolean {
    return e instanceof FetchStalled || e instanceof TypeError;
}

async function fetchOnce(url: string, file: string, limit: number, options: StallFetchOptions): Promise<Uint8Array | null> {
    const stallMs = options.stallMs ?? START_IMAGE_STALL_MS;
    const doFetch = options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const signal = options.signal;
    signal?.throwIfAborted();
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelBody: (() => void) | undefined;
    const arm = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => { stalled = true; controller.abort(); cancelBody?.(); }, stallMs);
    };
    const requestUrl = new URL(url);
    if (file.endsWith('.json')) requestUrl.searchParams.set('fresh', String(Date.now()));
    const abort = () => { controller.abort(signal?.reason); cancelBody?.(); };
    signal?.addEventListener('abort', abort, { once: true });
    arm();
    try {
        const r = await doFetch(requestUrl.href, { cache: 'no-cache', redirect: 'manual', signal: controller.signal });
        if (r.status === 404) {
            await r.body?.cancel().catch(() => undefined);
            return null;
        }
        if (!r.ok || r.redirected || /text\/html/i.test(r.headers.get('content-type') ?? '')) {
            await r.body?.cancel().catch(() => undefined);
            if (r.status >= 400) throw new Error(`start image file ${file}: HTTP ${r.status}`);
            return null;
        }
        if (!r.body) {
            const bytes = new Uint8Array(await r.arrayBuffer());
            if (bytes.length > limit) throw new FileTooLarge(file);
            options.onBytes?.(bytes.length);
            return bytes;
        }
        const declared = Number(r.headers.get('content-length'));
        const encoded = r.headers.has('content-encoding');
        if (!encoded && Number.isFinite(declared) && declared > limit) {
            await r.body.cancel().catch(() => undefined);
            throw new FileTooLarge(file);
        }
        const reader = r.body.getReader();
        cancelBody = () => { void reader.cancel().catch(() => undefined); };
        const parts: Uint8Array[] = [];
        let length = 0;
        try {
            for (;;) {
                arm();
                const { done, value } = await reader.read();
                if (stalled) throw new FetchStalled(file, stallMs);
                signal?.throwIfAborted();
                if (done) break;
                length += value.length;
                if (length > limit) throw new FileTooLarge(file);
                options.onBytes?.(value.length);
                parts.push(value);
            }
        } catch (e) {
            await reader.cancel().catch(() => undefined);
            throw e;
        }
        if (parts.length === 1) return parts[0]!;
        const bytes = new Uint8Array(length);
        let at = 0;
        for (const part of parts) { bytes.set(part, at); at += part.length; }
        return bytes;
    } catch (e) {
        if (stalled) throw new FetchStalled(file, stallMs);
        throw e;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}
