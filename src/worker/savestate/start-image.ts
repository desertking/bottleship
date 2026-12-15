import type { PersistedRegistryState } from '../runtime/filesystem/registry-persistence';
import { Logger, LogCategory } from '../core/logger';
import { sha256Hex, isChunkHash } from './chunk-store';
import { inLanes } from './ram';
import { bindingPolicy, decodeSavestate, type BindingPolicy, type CompatibilityKey } from './container';
import { referencedChunks } from './ram';
import { savedBlobs } from './blobs';
import type { SlotStore, Dir } from './slots';
import { checkPackageFiles, findPackageRefs, isRamRef, stagePackageRefs, validatePackageRefs, type PackageRefs, type PackageRefStats, type StartImagePackage } from './package-refs';

export const START_IMAGE_SLOT = 'startabbild';
const FAILED_MARK = 'startabbild-failed.json';
const MANIFEST_VERSION = 1;
const MAX_MANIFEST_BYTES = 4 << 20;
const MAX_FILE_BYTES = 256 << 20;
const FETCH_LANES = 6;

export interface StartImageManifest {
    version: number;
    key: string;
    gameId: string;
    overlay: string;
    slotHash: string;
    slotBytes: number;
    slotByHash?: true;
    chunks: Array<[hash: string, bytes: number]>;
    createdAt: number;
    files?: StartImageFile[];
    independentSaveDirectories?: string[];
    packs?: StartImagePack[];
    refs?: PackageRefs;
}

export interface StartImagePack { hash: string; bytes: number; items: Array<[hash: string, offset: number, bytes: number]> }

export interface StartImageFile { path: string; kind: 'file' | 'dir'; size: number; hash?: string }

export type StartImageOutcome =
    | { kind: 'off' }
    | { kind: 'resize'; memoryBytes: number }
    | { kind: 'none'; reason: string }
    | { kind: 'failed'; reason: string }
    | { kind: 'skipped'; reason: string }
    | { kind: 'staged'; key: string; downloaded: number; reused: number; bytes: number; ms: number; referenced?: number };

export function startImageRegistryFits(saved: PersistedRegistryState['keys'], own: PersistedRegistryState['keys']): boolean {
    return Object.entries(own).every(([key, values]) => Object.hasOwn(saved, key) &&
        Object.entries(values).every(([name, entry]) => {
            const candidate = saved[key]?.[name];
            return candidate?.type === entry.type && candidate?.data === entry.data;
        }));
}

export interface StartImageIo {
    fetchBytes(file: string, limit: number): Promise<Uint8Array | null>;
    store: SlotStore;
    gameDir: Dir;
    writePending(slot: string): Promise<void>;
    now(): number;
    /** A reason skips an otherwise valid image. Throw for a damaged or incompatible slot. */
    verifySlot?(bytes: Uint8Array): void | string;
    build?: string;
    overlayFits?(files: StartImageFile[], independentSaveDirectories: readonly string[]): Promise<string | null>;
    importFiles?(files: Array<{ path: string; kind: 'file' | 'dir'; bytes?: Uint8Array }>): Promise<void>;
    progress?(done: number, total: number): void;
    package?: StartImagePackage;
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

export async function startImageKey(key: CompatibilityKey, policy: BindingPolicy = bindingPolicy()): Promise<string> {
    if (policy === 'schema') return hashImageKey(['schema-v2', key.contentHash, key.configHash, key.cpuBackend ?? 'v86']);
    const participants = Object.keys(key.participants).sort().map(id => [id, key.participants[id]!.version, key.participants[id]!.schemaHash]);
    return hashImageKey([key.buildSha, key.contentHash, key.configHash, key.bootLayout, participants]);
}

async function hashImageKey(fields: unknown[]): Promise<string> {
    return (await sha256Hex(enc(JSON.stringify(fields)))).slice(0, 16);
}

export async function startImageKeys(key: CompatibilityKey, legacyLayouts: readonly string[], policy: BindingPolicy = bindingPolicy()): Promise<string[]> {
    const primary = await startImageKey(key, policy);
    if (policy === 'build') return [primary];
    const legacy = await Promise.all([key.bootLayout, ...legacyLayouts].map(layout =>
        hashImageKey(['schema', key.contentHash, key.configHash, layout, ...(key.cpuBackend ? [key.cpuBackend] : [])])));
    return [...new Set([primary, ...legacy])];
}

export async function stageStartImageCandidates(io: StartImageIo, keys: readonly string[], overlay: string): Promise<StartImageOutcome> {
    let outcome: StartImageOutcome = { kind: 'none', reason: 'no start image for this boot' };
    for (const key of keys) {
        outcome = await stageStartImage(io, key, overlay);
        if (outcome.kind !== 'none' || outcome.reason !== 'no start image for this boot') break;
    }
    return outcome;
}

export function slotChunks(bytes: Uint8Array): string[] {
    const state = decodeSavestate(bytes);
    const keep = referencedChunks([state.header.ram]);
    for (const [hash] of savedBlobs(state)) keep.add(hash);
    return [...keep].sort();
}

function parseManifest(bytes: Uint8Array, key: string): StartImageManifest {
    const m = JSON.parse(dec(bytes)) as StartImageManifest;
    if (m.version !== MANIFEST_VERSION) throw new Error(`manifest version ${m.version}`);
    if (m.key !== key) throw new Error(`manifest is for ${m.key}, this boot is ${key}`);
    if (!isChunkHash(m.slotHash) || !Array.isArray(m.chunks) || !m.chunks.every(([h, n]) => isChunkHash(h) && Number.isInteger(n) && n > 0)) {
        throw new Error('manifest malformed');
    }
    if (m.independentSaveDirectories !== undefined) {
        const files = new Map((m.files ?? []).map(file => [file.path.toLowerCase(), file.kind]));
        if (!Array.isArray(m.independentSaveDirectories) || !m.independentSaveDirectories.every(path =>
            typeof path === 'string' && files.get(path.toLowerCase()) === 'dir')) {
            throw new Error('invalid independent save directory');
        }
    }
    if (m.refs !== undefined) m.refs = validatePackageRefs(m.refs);
    return m;
}

// Keep speculative data in this boot only. The regular stager still validates the
// manifest, slot, pack hashes and compatibility before it writes any game state.
const PREFETCH_BUDGET = 64 << 20;
type FetchImageFile = StartImageIo['fetchBytes'];

export function prefetchPackedStartImage(key: string, fetchBytes: FetchImageFile) {
    const requests = new Map<string, { limit: number; bytes: Promise<Uint8Array | null> }>();
    let staging = false;
    const start = (file: string, limit: number) => {
        const bytes = fetchBytes(file, limit).catch(() => null);
        requests.set(file, { limit, bytes });
        return bytes;
    };
    void (async () => {
        const raw = await start(`${key}.json`, MAX_MANIFEST_BYTES);
        if (!raw || staging) return;
        const manifest = parseManifest(raw, key);
        const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
        const seen = new Set<string>();
        let remaining = PREFETCH_BUDGET;
        const batch = packs.filter(pack => {
            if (!pack || !isChunkHash(pack.hash) || seen.has(pack.hash) ||
                !Number.isInteger(pack.bytes) || pack.bytes <= 0 || pack.bytes > remaining) return false;
            seen.add(pack.hash);
            remaining -= pack.bytes;
            return true;
        }).sort((a, b) => b.bytes - a.bytes);
        await inLanes(batch, FETCH_LANES, async pack => {
            if (!staging) await start(`packs/${pack.hash}`, pack.bytes);
        });
    })().catch(() => undefined);
    return {
        async take(file: string, limit: number): Promise<Uint8Array | null> {
            staging = true;
            const request = requests.get(file);
            requests.delete(file);
            return request?.limit === limit ? request.bytes : null;
        },
        stop(): void {
            staging = true;
            requests.clear();
        },
    };
}

async function importImageFiles(io: StartImageIo, entries?: StartImageFile[]): Promise<number> {
    if (!entries?.length) return 0;
    if (!io.importFiles) throw new Error('start image carries game files, but this boot cannot write them');
    const files: Array<{ path: string; kind: 'file' | 'dir'; bytes?: Uint8Array }> = [];
    let bytes = 0;
    for (const file of entries) {
        if (file.kind === 'dir') { files.push({ path: file.path, kind: 'dir' }); continue; }
        if (!file.hash || !isChunkHash(file.hash)) throw new Error(`start image file ${file.path} has no content hash`);
        const body = file.size === 0 ? new Uint8Array(0) : await io.fetchBytes(`files/${file.hash}`, Math.min(MAX_FILE_BYTES, file.size));
        if (!body || body.length !== file.size || (await sha256Hex(body)) !== file.hash) {
            throw new Error(`start image file ${file.path} is missing or does not match`);
        }
        files.push({ path: file.path, kind: 'file', bytes: body });
        bytes += body.length;
    }
    await io.importFiles(files);
    return bytes;
}

export async function stageStartImage(io: StartImageIo, key: string, overlay: string): Promise<StartImageOutcome> {
    const t0 = io.now();
    const failed = await io.gameDir.read(FAILED_MARK);
    if (failed) {
        let mark: { key?: string; build?: string } = {};
        try { mark = JSON.parse(dec(failed)) as typeof mark; } catch { mark = {}; }
        if (mark.key === key && (mark.build ?? '') === (io.build ?? '')) return { kind: 'skipped', reason: 'this start image failed to load here before' };
    }
    const raw = await io.fetchBytes(`${key}.json`, MAX_MANIFEST_BYTES);
    if (!raw) return { kind: 'none', reason: 'no start image for this boot' };
    const m = parseManifest(raw, key);
    const carriesFiles = Array.isArray(m.files);
    if (carriesFiles) {
        const misfit = io.overlayFits ? await io.overlayFits(m.files!, m.independentSaveDirectories ?? []) : 'this boot cannot compare its game files';
        if (misfit) return { kind: 'skipped', reason: `own game files: ${misfit}` };
    } else if (m.overlay !== overlay) {
        return { kind: 'skipped', reason: 'the game files differ from the start image (own saves or settings)' };
    }
    const existing = await io.store.read(START_IMAGE_SLOT);
    const local = existing && (await sha256Hex(existing)) === m.slotHash ? existing : null;
    const slotFile = m.slotByHash === true ? `${m.slotHash}.bss` : `${key}.bss`;
    const slot = local ?? await io.fetchBytes(slotFile, Math.min(MAX_FILE_BYTES, m.slotBytes));
    if (!slot || (!local && (await sha256Hex(slot)) !== m.slotHash)) throw new Error('start image state is missing or does not match its manifest');
    const misfit = io.verifySlot?.(slot);
    if (misfit) return { kind: 'skipped', reason: misfit };
    const needed = slotChunks(slot);
    const refs = m.refs?.items ?? [];
    const listed = new Set([...m.chunks.map(([h]) => h), ...refs.map(([h]) => h)]);
    const absent = needed.filter(h => !listed.has(h));
    if (absent.length > 0) throw new Error(`start image manifest omits ${absent.length} chunk(s) the state needs`);
    const slotRam = decodeSavestate(slot).header.ram;
    if (m.refs) checkPackageFiles(m.refs, io.package, slotRam.length);
    if (local) {
        const missing = [];
        for (const hash of listed) if (!(await io.store.chunkStore.has(hash))) missing.push(hash);
        if (missing.length === 0) {
            const bytes = m.overlay === overlay ? 0 : await importImageFiles(io, m.files);
            await io.writePending(START_IMAGE_SLOT);
            return { kind: 'staged', key, downloaded: 0, reused: listed.size, bytes, ms: Math.round(io.now() - t0), ...(refs.length ? { referenced: 0 } : {}) };
        }
    }
    let downloaded = 0, reused = 0, bytes = 0;
    const packed = new Set<string>();
    const inPacks = new Set<string>();
    let total = 0;
    for (const pack of Array.isArray(m.packs) ? m.packs : []) { total += pack.bytes; for (const [h] of pack.items) inPacks.add(h); }
    for (const [h, size] of m.chunks) if (!inPacks.has(h)) total += size;
    for (const [, , , size] of refs) total += size;
    let progressed = 0;
    const advance = (n: number) => { progressed += n; io.progress?.(Math.min(progressed, total), total); };
    io.progress?.(0, total);
    let referenced = 0;
    if (m.refs && refs.length > 0) {
        const staged = await stagePackageRefs(m.refs, refs.filter(item => !isRamRef(m.refs!, item)), io.package, slotRam, io.store.chunkStore, FETCH_LANES, advance);
        referenced = staged.staged;
        reused += staged.reused;
    }
    if (Array.isArray(m.packs)) {
        const sizes = new Map(m.chunks);
        await inLanes(m.packs, FETCH_LANES, async (pack) => {
            const missing = [];
            for (const item of pack.items) if (!(await io.store.chunkStore.has(item[0]))) missing.push(item);
            if (missing.length === 0) { reused += pack.items.length; for (const [h] of pack.items) packed.add(h); advance(pack.bytes); return; }
            const body = await io.fetchBytes(`packs/${pack.hash}`, Math.min(MAX_FILE_BYTES, pack.bytes));
            if (!body || body.length !== pack.bytes || (await sha256Hex(body)) !== pack.hash) throw new Error(`start image pack ${pack.hash} is missing or does not match`);
            bytes += body.length;
            const items: Array<[string, Uint8Array]> = [];
            for (const [hash, offset, size] of pack.items) {
                if (sizes.get(hash) !== size || offset + size > body.length) throw new Error(`start image pack ${pack.hash} lists chunk ${hash} wrongly`);
                packed.add(hash);
                if (await io.store.chunkStore.has(hash)) { reused++; continue; }
                items.push([hash, body.slice(offset, offset + size)]);
            }
            if (io.store.chunkStore.putMany) await io.store.chunkStore.putMany(items);
            else for (const [hash, file] of items) await io.store.chunkStore.put(hash, file);
            downloaded += items.length;
            advance(pack.bytes);
        });
    }
    await inLanes(m.chunks.filter(([hash]) => !packed.has(hash)), FETCH_LANES, async ([hash, size]) => {
        if (await io.store.chunkStore.has(hash)) { reused++; advance(size); return; }
        const file = await io.fetchBytes(`chunks/${hash}`, Math.min(MAX_FILE_BYTES, size));
        if (!file || file.length !== size) throw new Error(`start image chunk ${hash} is missing or has the wrong size`);
        await io.store.chunkStore.put(hash, file);
        downloaded++;
        bytes += file.length;
        advance(size);
    });
    if (m.refs && refs.some(item => isRamRef(m.refs!, item))) {
        const staged = await stagePackageRefs(m.refs, refs.filter(item => isRamRef(m.refs!, item)), io.package, slotRam, io.store.chunkStore, FETCH_LANES, advance);
        referenced += staged.staged;
        reused += staged.reused;
    }
    bytes += await importImageFiles(io, m.files);
    await io.store.save(START_IMAGE_SLOT, slot, m.chunks.reduce((n, [, s]) => n + s, 0));
    if (!local) bytes += slot.length;
    await io.writePending(START_IMAGE_SLOT);
    return { kind: 'staged', key, downloaded, reused, bytes, ms: Math.round(io.now() - t0), ...(refs.length ? { referenced } : {}) };
}

export async function markStartImageFailed(gameDir: Dir, key: string, error: string, build = ''): Promise<void> {
    await gameDir.write(FAILED_MARK, enc(JSON.stringify({ key, build, error: error.slice(0, 400), at: Date.now() })));
    Logger.warn(LogCategory.SYSTEM, `[STARTIMAGE] ${key} failed to load; later boots of this game start normally: ${error}`);
}

export interface StartImageExport {
    manifest: StartImageManifest;
    slot: Uint8Array;
    refStats?: PackageRefStats;
}

export async function exportStartImage(store: SlotStore, slot: string, key: string, gameId: string, overlay: string, now: number,
    pkg?: StartImagePackage): Promise<StartImageExport> {
    const bytes = await store.read(slot);
    if (!bytes) throw new Error(`savestate: slot ${slot} is empty`);
    const state = decodeSavestate(bytes);
    const header = state.header;
    let refs: PackageRefs | undefined;
    let refStats: PackageRefStats | undefined;
    if (pkg) {
        const found = await findPackageRefs(pkg, header.ram, store.chunkStore, undefined, savedBlobs(state));
        refStats = found.stats;
        if (found.refs.items.length > 0) refs = found.refs;
    }
    const referenced = new Set(refs?.items.map(([hash]) => hash) ?? []);
    const chunks: Array<[string, number]> = [];
    for (const hash of slotChunks(bytes)) {
        if (referenced.has(hash)) continue;
        const size = await store.chunkStore.size(hash);
        if (!(size > 0)) throw new Error(`savestate: chunk ${hash} of slot ${slot} is missing`);
        chunks.push([hash, size]);
    }
    return {
        manifest: {
            version: MANIFEST_VERSION, key, gameId, overlay: header.overlay ?? overlay, slotHash: await sha256Hex(bytes),
            slotBytes: bytes.length, chunks, createdAt: now, ...(refs ? { refs } : {}),
        },
        slot: bytes,
        ...(refStats ? { refStats } : {}),
    };
}
