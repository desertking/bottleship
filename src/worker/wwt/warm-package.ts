import type { SyncAccessHandleLike } from "@bottleship/formats/zip";
import { sha256Hex } from "../savestate/chunk-store";
import { sha256HexSync } from "../savestate/sha256";
import { PE_PROFILE_MAX_ENTRIES } from "./pe-profile";
import type { PeAotCacheEntry } from "./pe-aot-cache";

const HASH = /^[a-f0-9]{64}$/;
const MAX_PACKAGE = 2 * 1024 * 1024 * 1024;
const MAX_MODULE = 128 * 1024 * 1024;
const MAX_PE_MODULE = 384 * 1024 * 1024;
const MAX_HEADER = 256 * 1024;
const MAX_MANIFEST = 4 * 1024 * 1024;
const MAX_RECORDS = 262144;
const RECORDING_BUFFER_BYTES = 1024 * 1024;
const DEMAND_READ_SLICE_MS = 4;
const DEMAND_VERIFY_JOBS = 4;
const DEMAND_VERIFY_BYTES = 8 * 1024 * 1024;
const DEMAND_LOOKAHEAD = 128;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const EMPTY_KNOWN_HASH = sha256HexSync(new Uint8Array());

type DemandInput = {
    address: number;
    length: number;
    flags: number;
    opt: number;
};

type DemandRecord = DemandInput & {
    kind: "demand";
    code: string;
    knownHash: string;
    compilerMs: number;
    sha256?: string;
};

type PeRecord = { kind: "pe"; key: string; seeds: number[] };
type RecordHeader = (DemandRecord | PeRecord) & { process?: string };

export type WarmRecordSink = (compiler: string, key: string, header: RecordHeader, wasm: Uint8Array<ArrayBuffer>) => void;

export interface WarmRecordForward {
    sink: WarmRecordSink;
    process: string;
}

function isForward(value: unknown): value is WarmRecordForward {
    return typeof value === "object" && value !== null &&
        typeof (value as WarmRecordForward).sink === "function" && typeof (value as WarmRecordForward).process === "string";
}

function demandEntry(address: number, code: Uint8Array, known: number[], flags: number, opt: number,
    compilerMs: number): [string, DemandRecord] {
    const record: DemandRecord = { kind: "demand", address, length: code.length, knownHash: knownHash(known), flags, opt,
        code: sha256HexSync(code), compilerMs };
    return [`${address}/${demandContext(record, record.knownHash)}/${record.code}`, record];
}

function peEntry(key: string, seeds: number[]): [string, PeRecord] {
    return [`${key}/${seeds.join(",")}`, { kind: "pe", key, seeds }];
}

export class WwtWarmForwarder {
    private readonly seen = new Set<string>();
    private closed = false;

    constructor(private readonly target: WarmRecordForward, private readonly compilerHash: string) {}

    private send(key: string, header: RecordHeader, wasm: Uint8Array<ArrayBuffer>): void {
        if (this.closed || this.seen.has(key) || this.seen.size >= MAX_RECORDS || wasm.length > MAX_MODULE) return;
        this.seen.add(key);
        try { this.target.sink(this.compilerHash, key, { ...header, process: this.target.process }, wasm.slice()); }
        catch { this.closed = true; }
    }

    demand(address: number, code: Uint8Array, known: number[], flags: number, opt: number,
        compilerMs: number, wasm: Uint8Array<ArrayBuffer>): void {
        if (this.closed) return;
        this.send(...demandEntry(address, code, known, flags, opt, compilerMs), wasm);
    }

    pe(key: string, seeds: number[], wasm: Uint8Array<ArrayBuffer>): void {
        this.send(...peEntry(key, seeds), wasm);
    }

    close(): number {
        this.closed = true;
        return 0;
    }
}

type WarmFile = { sha256: string; size: number; gzipSize?: number };

interface WarmManifest {
    version: 1;
    compiler: string;
    pe: Record<string, WarmFile & { seeds: number[] }>;
    demand?: WarmFile;
    profile?: Record<string, number[]>;
}

function uint32(n: unknown): n is number {
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
}

function seeds(value: unknown): value is number[] {
    return Array.isArray(value) && value.length <= PE_PROFILE_MAX_ENTRIES && value.every(uint32);
}

function hash(s: unknown): s is string {
    return typeof s === "string" && HASH.test(s);
}

function fileDescriptor(value: WarmFile, max: number): boolean {
    return !!value && hash(value.sha256) && uint32(value.size) && value.size > 0 && value.size <= max
        && (value.gzipSize === undefined || (uint32(value.gzipSize) && value.gzipSize > 0 && value.gzipSize <= max));
}

function validateManifest(value: WarmManifest, compilerHash: string): boolean {
    if (value?.version !== 1 || value.compiler !== compilerHash || !value.pe || typeof value.pe !== "object"
        || (value.demand !== undefined && !fileDescriptor(value.demand, MAX_PACKAGE))) return false;
    let bytes = value.demand?.size ?? 0;
    for (const [key, entry] of Object.entries(value.pe)) {
        if (!hash(key) || !fileDescriptor(entry, MAX_PE_MODULE) || !seeds(entry.seeds)) return false;
        bytes += entry.size;
    }
    if (bytes > MAX_PACKAGE) return false;
    return value.profile === undefined || (!!value.profile && typeof value.profile === "object"
        && Object.entries(value.profile).every(([key, rvas]) => hash(key) && seeds(rvas)));
}

class PackageReader {
    private chunk = new Uint8Array(0);
    private at = 0;
    constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>) {}

    exact(length: number): Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>> {
        const end = this.at + length;
        if (end > this.chunk.length) return this.readAcrossChunks(length);
        const bytes = this.chunk.subarray(this.at, end);
        this.at = end;
        return bytes;
    }

    skip(length: number): void | Promise<void> {
        const end = this.at + length;
        if (end > this.chunk.length) return this.consumeAcrossChunks(length);
        this.at = end;
    }

    private async readAcrossChunks(length: number): Promise<Uint8Array<ArrayBuffer>> {
        const bytes = new Uint8Array(length);
        await this.consumeAcrossChunks(length, bytes);
        return bytes;
    }

    private async consumeAcrossChunks(length: number, bytes?: Uint8Array): Promise<void> {
        let offset = 0;
        while (offset < length) {
            if (this.at === this.chunk.length) {
                const part = await this.reader.read();
                if (part.done) throw new Error("Truncated WWT package");
                this.chunk = part.value;
                this.at = 0;
            }
            const count = Math.min(this.chunk.length - this.at, length - offset);
            if (bytes) bytes.set(this.chunk.subarray(this.at, this.at + count), offset);
            offset += count;
            this.at += count;
        }
    }

    async end(): Promise<boolean> {
        if (this.at !== this.chunk.length) return false;
        return (await this.reader.read()).done === true;
    }

    async close(): Promise<void> {
        await this.reader.cancel().catch(() => {});
    }
}

async function openFile(url: URL, signal: AbortSignal, spec: WarmFile,
    measure: (response: Response, start: number) => ReadableStream<Uint8Array<ArrayBuffer>>): Promise<PackageReader> {
    const start = performance.now();
    const response = await fetch(url, { signal, redirect: "error", mode: "same-origin" });
    if (!response.ok || !response.body) throw new Error(`WWT package HTTP ${response.status}`);
    const length = response.headers.get("content-length");
    const size = spec.gzipSize ?? spec.size;
    if (length !== null && !response.headers.has("content-encoding") && +length !== size) {
        await response.body.cancel();
        throw new Error("Unexpected WWT package size");
    }
    const stream = measure(response, start);
    const body = spec.gzipSize ? stream.pipeThrough(new DecompressionStream("gzip")) : stream;
    return new PackageReader(body.getReader());
}

type DemandEntry = {
    index: number;
    wasm?: Uint8Array<ArrayBuffer>;
    module?: WebAssembly.Module;
};

type DemandEntries = Map<string, Map<string, DemandEntry>>;

function knownHash(known: readonly number[]): string {
    return known.length ? sha256HexSync(encoder.encode(known.join(","))) : EMPTY_KNOWN_HASH;
}

const SYNC_DEMAND_BYTES = 1 << 20;

function looseDemandContext(input: { length: number; flags: number; opt: number }): string {
    return `${input.length}/${input.flags}/${input.opt}`;
}

function demandContext(input: DemandInput, known: string): string {
    return `${looseDemandContext(input)}/${known}`;
}

export interface WarmPackageStats {
    peHits: number;
    demandHits: number;
    demandPrepared: number;
    demandCompiled: number;
    demandNotReady: number;
    demandLooseHits: number;
    demandSyncCompiled: number;
    demandBytes: number;
    downloadBytes: number;
    downloadMs: number;
    errors: number;
    manifestLoaded: boolean;
    demandPending: boolean;
}

export class WwtWarmPackage {
    private readonly controller = new AbortController();
    private readonly demand = new Map<number, DemandEntries>();
    private readonly demandLoose = new Map<number, DemandEntries>();
    private readonly demandOrder: DemandEntry[] = [];
    private readonly boundedDemand = (globalThis as { __wwtBoundedWarmDemand?: boolean }).__wwtBoundedWarmDemand === true;
    private compileAt = 0;
    private compileEnd = this.boundedDemand ? DEMAND_LOOKAHEAD : Infinity;
    private compileWrapped = false;
    private compiling = false;
    private manifest?: WarmManifest;
    private root?: URL;
    readonly stats: WarmPackageStats = {
        peHits: 0, demandHits: 0, demandPrepared: 0, demandCompiled: 0, demandNotReady: 0, demandLooseHits: 0, demandSyncCompiled: 0, demandBytes: 0, downloadBytes: 0, downloadMs: 0, errors: 0,
        manifestLoaded: false, demandPending: false,
    };
    readonly ready: Promise<void> = Promise.resolve();
    private demandAllowed: boolean;
    private demandStarted = false;

    constructor(root: string | undefined, compilerHash: string, private readonly measureDownloads = false, deferDemand = false,
        private readonly compileDemand: (bytes: Uint8Array<ArrayBuffer>) => Promise<WebAssembly.Module> = bytes => WebAssembly.compile(bytes),
        private readonly demandRamFlags?: number) {
        this.demandAllowed = !deferDemand;
        if (!root) return;
        let base: URL;
        try { base = new URL(root, globalThis.location.href); } catch { return; }
        if (base.origin !== globalThis.location.origin || base.username || base.password || !HASH.test(compilerHash)) return;
        base.pathname = base.pathname.replace(/\/?$/, "/");
        this.root = new URL(compilerHash + "/", base);
        this.ready = this.loadManifest(this.root, compilerHash);
    }

    private readonly measure = (response: Response, start: number): ReadableStream<Uint8Array<ArrayBuffer>> => {
        if (!this.measureDownloads) return response.body!;
        // Encoded package assets (.bin) already contain their own gzip payload.
        // Count body bytes before that decompression, including partial downloads.
        let elapsed = 0;
        return response.body!.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
            transform: (chunk, controller) => {
                const duration = performance.now() - start;
                this.stats.downloadBytes += chunk.byteLength;
                this.stats.downloadMs += duration - elapsed;
                elapsed = duration;
                controller.enqueue(chunk);
            },
        }));
    };

    private async loadManifest(root: URL, compilerHash: string): Promise<void> {
        try {
            const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(2000)]);
            const start = performance.now();
            const response = await fetch(new URL("index.json", root), { signal, redirect: "error", mode: "same-origin", cache: "no-cache" });
            if (!response.ok || !response.body) return;
            const reader = this.measure(response, start).getReader();
            try {
                let json = "", length = 0;
                const utf8 = new TextDecoder("utf-8", { fatal: true });
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    length += value.length;
                    if (length > MAX_MANIFEST) throw new Error("WWT warm manifest too large");
                    json += utf8.decode(value, { stream: true });
                }
                const manifest = JSON.parse(json + utf8.decode()) as WarmManifest;
                if (!validateManifest(manifest, compilerHash)) throw new Error("Invalid WWT warm manifest");
                if (this.controller.signal.aborted) return;
                this.manifest = manifest;
                this.stats.manifestLoaded = true;
                if (this.demandAllowed) this.startDemand();
            } finally {
                await reader.cancel().catch(() => {});
            }
        } catch {
            if (!this.controller.signal.aborted) this.stats.errors++;
        }
    }

    startDemand(): void {
        this.demandAllowed = true;
        const spec = this.manifest?.demand;
        if (!this.root || !spec || this.demandStarted || this.controller.signal.aborted) return;
        this.demandStarted = true;
        this.stats.demandPending = true;
        void this.loadDemand(this.root, spec).finally(() => {
            this.stats.demandPending = false;
            this.pumpCompile();
        });
    }

    get hasPeArtifacts(): boolean {
        return this.manifest !== undefined && Object.keys(this.manifest.pe).length > 0;
    }

    profile(digest: string): readonly number[] {
        return this.manifest?.profile?.[digest] ?? [];
    }

    async pe(key: string, timeoutMs?: number): Promise<PeAotCacheEntry | null> {
        const spec = this.manifest?.pe[key];
        if (!spec || !this.root) return null;
        try {
            const timeout = timeoutMs ?? (spec.size > MAX_MODULE ? 90_000 : 15_000);
            const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(timeout)]);
            const extension = spec.gzipSize ? "-gzip.bin" : ".wasm";
            const reader = await openFile(new URL(key + "-" + spec.sha256 + extension, this.root), signal, spec, this.measure);
            try {
                const bytes = await reader.exact(spec.size);
                if (!(await reader.end()) || await sha256Hex(bytes) !== spec.sha256) {
                    throw new Error("Invalid WWT PE artifact");
                }
                return { bytes, seeds: spec.seeds };
            } finally {
                await reader.close();
            }
        } catch {
            if (!this.controller.signal.aborted) this.stats.errors++;
            return null;
        }
    }

    private async loadDemand(root: URL, spec: NonNullable<WarmManifest["demand"]>): Promise<void> {
        let reader: PackageReader | undefined;
        const pending: { ready: Promise<void>; bytes: number }[] = [];
        let pendingBytes = 0;
        try {
            const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(180000)]);
            const extension = spec.gzipSize ? "-gzip.bin" : ".bin";
            reader = await openFile(new URL("demand-" + spec.sha256 + extension, root), signal, spec, this.measure);
            let remaining = spec.size;
            let records = 0;
            let sliceEnd = performance.now() + DEMAND_READ_SLICE_MS;
            while (remaining) {
                if (performance.now() >= sliceEnd) {
                    // A chain of immediately resolved stream reads can starve
                    // the emulator's timer and message tasks on this worker.
                    await new Promise<void>(resolve => setTimeout(resolve, 0));
                    if (signal.aborted) return;
                    sliceEnd = performance.now() + DEMAND_READ_SLICE_MS;
                }
                if (++records > MAX_RECORDS || remaining < 8) throw new Error("Invalid WWT demand pack");
                const rawSizes = reader.exact(8);
                const sizeBytes = rawSizes instanceof Uint8Array ? rawSizes : await rawSizes;
                const sizes = new DataView(sizeBytes.buffer, sizeBytes.byteOffset, sizeBytes.byteLength);
                const headerSize = sizes.getUint32(0, true);
                const wasmSize = sizes.getUint32(4, true);
                remaining -= 8 + headerSize + wasmSize;
                if (!headerSize || headerSize > MAX_HEADER || !wasmSize || wasmSize > MAX_MODULE || remaining < 0) {
                    throw new Error("Invalid WWT demand record size");
                }
                const rawHeader = reader.exact(headerSize);
                const header = rawHeader instanceof Uint8Array ? rawHeader : await rawHeader;
                const record = JSON.parse(decoder.decode(header)) as DemandRecord & {
                    known?: unknown;
                    knownAliases?: unknown;
                };
                if (record?.kind !== "demand" || !uint32(record.address) || !uint32(record.length)
                    || record.length === 0 || record.length > 0x40000 || !uint32(record.flags)
                    || (record.opt !== 0 && record.opt !== 1)
                    || !hash(record.code) || !hash(record.sha256)) throw new Error("Invalid WWT demand record");
                const known = hash(record.knownHash) ? record.knownHash : seeds(record.known) ? knownHash(record.known) : undefined;
                if (known === undefined) throw new Error("Invalid WWT demand entries");
                const aliases = record.knownAliases ?? [];
                if (!Array.isArray(aliases) || !aliases.every(hash)) throw new Error("Invalid WWT demand aliases");
                // The upper bits encode the fixed guest address-space limit. Other bits,
                // including MMIO mode, can change independently and remain in the cache key.
                if (this.demandRamFlags !== undefined && (record.flags >>> 16) !== this.demandRamFlags) {
                    const skipped = reader.skip(wasmSize);
                    if (skipped) await skipped;
                    continue;
                }
                while (pending.length && (pending.length >= DEMAND_VERIFY_JOBS
                    || pendingBytes + wasmSize > DEMAND_VERIFY_BYTES)) {
                    const next = pending.shift()!;
                    await next.ready;
                    pendingBytes -= next.bytes;
                }
                if (signal.aborted) return;
                const wasm = await reader.exact(wasmSize);
                const previous = pending.at(-1)?.ready;
                const ready = this.prepareDemandRecord(record, known, aliases, wasm, previous);
                pending.push({ ready, bytes: wasmSize });
                pendingBytes += wasmSize;
            }
            if (!(await reader.end())) throw new Error("Unexpected WWT demand pack trailer");
        } catch {
            if (!this.controller.signal.aborted) this.stats.errors++;
        } finally {
            await reader?.close();
            await Promise.all(pending.map(job => job.ready));
        }
    }

    private async prepareDemandRecord(record: DemandRecord, known: string, aliases: string[],
        wasm: Uint8Array<ArrayBuffer>, previous: Promise<void> | undefined): Promise<void> {
        let valid = false;
        try {
            valid = await sha256Hex(wasm) === record.sha256;
            if (!valid) throw new Error("Invalid WWT demand artifact");
        } catch {
            if (!this.controller.signal.aborted) this.stats.errors++;
        }
        await previous;
        if (!valid || this.controller.signal.aborted) return;
        const entry: DemandEntry = { index: this.demandOrder.length, wasm };
        this.demandOrder.push(entry);
        let contexts = this.demand.get(record.address);
        if (!contexts) this.demand.set(record.address, contexts = new Map());
        for (const entries of [known, ...aliases]) {
            const context = demandContext(record, entries);
            let codes = contexts.get(context);
            if (!codes) contexts.set(context, codes = new Map());
            codes.set(record.code, entry);
        }
        let loose = this.demandLoose.get(record.address);
        if (!loose) this.demandLoose.set(record.address, loose = new Map());
        const looseContext = looseDemandContext(record);
        let looseCodes = loose.get(looseContext);
        if (!looseCodes) loose.set(looseContext, looseCodes = new Map());
        if (!looseCodes.has(record.code)) looseCodes.set(record.code, entry);
        this.stats.demandPrepared++;
        this.stats.demandBytes += wasm.length;
        this.pumpCompile();
    }

    lookupDemand(address: number, code: Uint8Array, known: number[], flags: number, opt: number,
        portableFlags = flags, allowLoose = false): WebAssembly.Module | undefined {
        const contexts = this.demand.get(address);
        if (!contexts) return undefined;
        const context = looseDemandContext({ length: code.length, flags, opt });
        const portableContext = portableFlags === flags ? undefined
            : looseDemandContext({ length: code.length, flags: portableFlags, opt });
        const loose = this.demandLoose.get(address);
        const looseCandidates = loose?.get(context);
        const loosePortable = portableContext === undefined ? undefined : loose?.get(portableContext);
        if (!looseCandidates && !loosePortable) return undefined;
        const knownKey = knownHash(known);
        const candidates = looseCandidates && contexts.get(`${context}/${knownKey}`);
        const portable = loosePortable && contexts.get(`${portableContext}/${knownKey}`);
        let codeKey: string | undefined;
        let entry: DemandEntry | undefined;
        if (candidates || portable) {
            codeKey = sha256HexSync(code);
            entry = candidates?.get(codeKey) ?? portable?.get(codeKey);
        }
        if (!entry && allowLoose) {
            if (looseCandidates || loosePortable) {
                codeKey ??= sha256HexSync(code);
                entry = looseCandidates?.get(codeKey) ?? loosePortable?.get(codeKey);
                if (entry) this.stats.demandLooseHits++;
            }
        }
        if (!entry) return undefined;
        if (!entry.module && entry.wasm && entry.wasm.length <= SYNC_DEMAND_BYTES &&
            (globalThis as { __wwtSyncWarmDemand?: boolean }).__wwtSyncWarmDemand !== false) {
            try {
                entry.module = new WebAssembly.Module(entry.wasm);
                entry.wasm = undefined;
                this.stats.demandSyncCompiled++;
            } catch {
                this.stats.errors++;
            }
        }
        if (!entry.module) {
            this.stats.demandNotReady++;
            this.followDemand(entry.index);
            this.pumpCompile();
        } else if (entry.index >= this.compileAt) {
            this.followDemand(entry.index);
            if (this.boundedDemand) this.pumpCompile();
        } else if (this.boundedDemand && entry.index + 1 + DEMAND_LOOKAHEAD > this.compileEnd) {
            this.compileEnd = entry.index + 1 + DEMAND_LOOKAHEAD;
            this.pumpCompile();
        }
        return entry.module;
    }

    private followDemand(index: number): void {
        this.compileAt = index + 1;
        this.compileWrapped = false;
        if (this.boundedDemand) this.compileEnd = this.compileAt + DEMAND_LOOKAHEAD;
    }

    private nextToCompile(): DemandEntry | undefined {
        for (;;) {
            const end = Math.min(this.compileEnd, this.demandOrder.length);
            while (this.compileAt < end) {
                const entry = this.demandOrder[this.compileAt++];
                if (entry.wasm && !entry.module) return entry;
            }
            // A verified cache match advances the window. Leave the unrelated
            // tail dormant until the guest actually reaches that part of the pack.
            if (this.boundedDemand || this.compileWrapped || this.stats.demandPending) return undefined;
            this.compileWrapped = true;
            this.compileAt = 0;
        }
    }

    private pumpCompile(): void {
        if (this.compiling || this.controller.signal.aborted) return;
        const entry = this.nextToCompile();
        if (!entry) return;
        this.compiling = true;
        const wasm = entry.wasm!;
        void this.compileDemand(wasm).then(module => {
            entry.module = module;
            this.stats.demandCompiled++;
        }, () => {
            if (!this.controller.signal.aborted) this.stats.errors++;
        }).finally(() => {
            entry.wasm = undefined;
            this.compiling = false;
            this.pumpCompile();
        });
    }

    close(): void {
        this.controller.abort();
        this.demand.clear();
        this.demandLoose.clear();
        this.demandOrder.length = 0;
    }
}

export class WwtWarmRecorder {
    private at: number;
    private committedAt: number;
    private readonly buffer = new Uint8Array(RECORDING_BUFFER_BYTES);
    private readonly sizes = new Uint8Array(8);
    private readonly lengths = new DataView(this.sizes.buffer);
    private readonly seen = new Set<string>();
    private closed = false;
    // The capture uploader reads records while the recorder is still open.
    private readonly file = {
        read: (bytes: Uint8Array, options?: { at?: number }) => {
            if ((options?.at ?? 0) + bytes.length > this.committedAt) {
                try {
                    this.flushPending();
                } catch (error) {
                    this.close();
                    throw error;
                }
            }
            return this.handle.read(bytes, options);
        },
    };

    private constructor(private readonly handle: SyncAccessHandleLike, private readonly compilerHash: string) {
        const header = encoder.encode(`WWTWARM1 ${compilerHash}\n`);
        this.write(header, 0);
        this.at = this.committedAt = header.length;
    }

    static async open(id: unknown, compilerHash: string): Promise<WwtWarmRecorder | WwtWarmForwarder | undefined> {
        if (isForward(id)) return new WwtWarmForwarder(id, compilerHash);
        if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return;
        try {
            const root = await navigator.storage.getDirectory();
            const file = await root.getFileHandle(`wwt-warm-${id}.bin`, { create: true });
            const access = file as unknown as { createSyncAccessHandle(): Promise<SyncAccessHandleLike> };
            const handle = await access.createSyncAccessHandle();
            try {
                handle.truncate(0);
                return new WwtWarmRecorder(handle, compilerHash);
            } catch {
                handle.close();
                return;
            }
        } catch {
            return;
        }
    }

    private write(bytes: Uint8Array, at: number): void {
        if (this.handle.write(bytes, { at }) !== bytes.length) throw new Error("Short WWT recording write");
    }

    private flushPending(): void {
        if (this.at === this.committedAt) return;
        try {
            this.write(this.buffer.subarray(0, this.at - this.committedAt), this.committedAt);
            this.committedAt = this.at;
        } catch (error) {
            this.discardUncommitted();
            throw error;
        }
    }

    private discardUncommitted(): void {
        this.at = this.committedAt;
        try { this.handle.truncate(this.at); } catch {}
    }

    private append(key: string, header: RecordHeader, wasm: Uint8Array<ArrayBuffer>): void {
        if (this.closed || this.seen.has(key) || this.seen.size >= MAX_RECORDS || wasm.length > MAX_MODULE) return;
        const json = encoder.encode(JSON.stringify(header));
        const bytes = this.sizes.length + json.length + wasm.length;
        if (json.length > MAX_HEADER || this.at + bytes > MAX_PACKAGE) return;
        this.lengths.setUint32(0, json.length, true);
        this.lengths.setUint32(4, wasm.length, true);
        try {
            if (this.at - this.committedAt + bytes > this.buffer.length) this.flushPending();
            if (bytes <= this.buffer.length) {
                const offset = this.at - this.committedAt;
                this.buffer.set(this.sizes, offset);
                this.buffer.set(json, offset + this.sizes.length);
                this.buffer.set(wasm, offset + this.sizes.length + json.length);
                this.at += bytes;
            } else {
                // Large records already live in a single Wasm buffer. Avoid copying it.
                this.write(this.sizes, this.at);
                this.write(json, this.at + this.sizes.length);
                this.write(wasm, this.at + this.sizes.length + json.length);
                this.at += bytes;
                this.committedAt = this.at;
            }
            this.seen.add(key);
        } catch {
            this.discardUncommitted();
            this.close();
        }
    }

    demand(address: number, code: Uint8Array, known: number[], flags: number, opt: number,
        compilerMs: number, wasm: Uint8Array<ArrayBuffer>): void {
        if (this.closed) return;
        this.append(...demandEntry(address, code, known, flags, opt, compilerMs), wasm);
    }

    pe(key: string, seeds: number[], wasm: Uint8Array<ArrayBuffer>): void {
        this.append(...peEntry(key, seeds), wasm);
    }

    foreign(compiler: string, key: string, header: RecordHeader, wasm: Uint8Array<ArrayBuffer>): void {
        if (compiler !== this.compilerHash || typeof header?.process !== "string") return;
        this.append(key, header, wasm);
    }

    close(): number {
        if (!this.closed) {
            this.closed = true;
            try { this.flushPending(); } catch {}
            try { this.handle.flush(); } catch {}
            try { this.handle.close(); } catch {}
        }
        return this.at;
    }
}
