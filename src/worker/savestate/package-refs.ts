import type { ZipArchive, ZipEntry } from '@bottleship/formats/zip';
import { isChunkHash, sha256Hex, type ChunkStore } from './chunk-store';
import { inLanes, RAM_CHUNK_SIZE, rawChunkFile, readChunk, type RamManifest } from './ram';

export interface StartImagePackage {
    files(): ReadonlyArray<{ name: string; size: number }>;
    read(name: string, offset: number, length: number): Promise<Uint8Array>;
}

export const PACKAGE_REFS_VERSION = 1;

export interface PackageRefs {
    version: number;
    files: Array<[name: string, size: number]>;
    items: Array<[hash: string, file: number, offset: number, bytes: number]>;
}

export interface PackageRefStats { chunks: number; matched: number; bytes: number; indexedFiles: number; indexedBytes: number; ms: number }

const BLOCK = 4096;
const BASE = 0x01000193;
const READ_SLICE = 8 << 20;
const MAX_CANDIDATES = 8;
const MAX_TRIES = 16;
const MIN_BLOB_BYTES = 2 * BLOCK;
export const MAX_REF_BYTES = 256 << 20;
export const RAM_REF_FILE = '\u0000ram';

const ROLL_OUT = (() => {
    let p = 1;
    for (let i = 0; i < BLOCK - 1; i++) p = Math.imul(p, BASE);
    return p;
})();

function blockHash(bytes: Uint8Array, at: number): number {
    let h = 0;
    for (let i = at, end = at + BLOCK; i < end; i++) h = (Math.imul(h, BASE) + bytes[i]!) | 0;
    return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
    return true;
}

interface IndexEntry {
    name: string;
    size: number;
    read(offset: number, length: number): Promise<Uint8Array>;
    ranges?: Array<[start: number, end: number]>;
}

interface PackageIndex {
    files: IndexEntry[];
    blocks: Uint32Array[];
    lookup: Map<number, number[]>;
    indexedBytes: number;
}

const ZERO_BLOCK_HASH = blockHash(new Uint8Array(BLOCK), 0);

async function indexEntries(files: IndexEntry[]): Promise<PackageIndex> {
    const blocks: Uint32Array[] = [];
    const lookup = new Map<number, number[]>();
    let indexedBytes = 0;
    for (const [file, entry] of files.entries()) {
        const count = entry.size >= RAM_CHUNK_SIZE ? Math.floor(entry.size / BLOCK) : 0;
        const hashes = new Uint32Array(count);
        blocks.push(hashes);
        if (entry.ranges) hashes.fill(ZERO_BLOCK_HASH);
        for (const [from, to] of entry.ranges ?? [[0, count * BLOCK]]) {
            const end = Math.min(to, count * BLOCK);
            for (let start = from; start < end; start += READ_SLICE) {
                const length = Math.min(READ_SLICE, end - start);
                const data = await entry.read(start, length);
                if (data.byteLength !== length) throw new Error(`start image: short read of ${entry.name}`);
                for (let at = 0; at < length; at += BLOCK) {
                    const block = (start + at) / BLOCK;
                    const h = blockHash(data, at);
                    hashes[block] = h;
                    const first = data[at]!;
                    let varied = false;
                    for (let i = at + 1, stop = at + BLOCK; i < stop; i++) if (data[i] !== first) { varied = true; break; }
                    if (!varied) continue;
                    const list = lookup.get(h);
                    if (!list) lookup.set(h, [file, block]);
                    else if (list.length < MAX_CANDIDATES * 2) list.push(file, block);
                }
                indexedBytes += length;
            }
        }
    }
    return { files, blocks, lookup, indexedBytes };
}

function blocksAgree(index: PackageIndex, chunk: Uint8Array, file: number, start: number): boolean {
    const size = index.files[file]!.size;
    if (start < 0 || start + chunk.byteLength > size) return false;
    const hashes = index.blocks[file]!;
    let q = (BLOCK - (start % BLOCK)) % BLOCK;
    let seen = 0;
    for (; q + BLOCK <= chunk.byteLength; q += BLOCK) {
        const block = (start + q) / BLOCK;
        if (block >= hashes.length || hashes[block] !== blockHash(chunk, q)) return false;
        seen++;
    }
    return seen > 0;
}

async function locate(index: PackageIndex, chunk: Uint8Array, predicted: [number, number] | null, allow: (file: number) => boolean): Promise<[number, number] | null> {
    const tried = new Set<string>();
    const attempt = async (file: number, start: number): Promise<boolean> => {
        const id = `${file}:${start}`;
        if (!allow(file) || tried.has(id)) return false;
        tried.add(id);
        return blocksAgree(index, chunk, file, start) && sameBytes(await index.files[file]!.read(start, chunk.byteLength), chunk);
    };
    if (predicted && await attempt(predicted[0], predicted[1])) return predicted;
    if (chunk.byteLength < BLOCK) return null;
    let h = blockHash(chunk, 0);
    let tries = 0;
    for (let p = 0; ; p++) {
        const list = index.lookup.get(h >>> 0);
        if (list) {
            for (let i = 0; i < list.length; i += 2) {
                const file = list[i]!;
                if (!allow(file)) continue;
                const start = list[i + 1]! * BLOCK - p;
                if (await attempt(file, start)) return [file, start];
                if (++tries >= MAX_TRIES) return null;
            }
        }
        if (p + BLOCK >= chunk.byteLength) return null;
        h = (Math.imul((h | 0) - Math.imul(chunk[p]!, ROLL_OUT), BASE) + chunk[p + BLOCK]!) | 0;
    }
}

export function ramSource(ram: RamManifest, store: ChunkStore): (offset: number, length: number) => Promise<Uint8Array> {
    const hashes = new Map(ram.chunks);
    return async (offset, length) => {
        const end = Math.min(ram.length, offset + length);
        const out = new Uint8Array(Math.max(0, end - offset));
        for (let index = Math.floor(offset / RAM_CHUNK_SIZE); index * RAM_CHUNK_SIZE < end; index++) {
            const hash = hashes.get(index);
            if (!hash) continue;
            const base = index * RAM_CHUNK_SIZE;
            const bytes = await readChunk(store, hash, Math.min(RAM_CHUNK_SIZE, ram.length - base), 'start image: RAM chunk');
            const from = Math.max(offset, base), to = Math.min(end, base + bytes.byteLength);
            out.set(bytes.subarray(from - base, to - base), from - offset);
        }
        return out;
    };
}

function ramRanges(ram: RamManifest): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const index of ram.chunks.map(([i]) => i).sort((a, b) => a - b)) {
        const start = index * RAM_CHUNK_SIZE, end = Math.min(ram.length, start + RAM_CHUNK_SIZE);
        const last = out[out.length - 1];
        if (last && last[1] === start) last[1] = end;
        else out.push([start, end]);
    }
    return out;
}

export async function findPackageRefs(pkg: StartImagePackage, ram: RamManifest, store: ChunkStore, now: () => number = () => Date.now(),
    blobs: ReadonlyArray<readonly [hash: string, length: number]> = []): Promise<{ refs: PackageRefs; stats: PackageRefStats }> {
    const t0 = now();
    const entries: IndexEntry[] = pkg.files().filter(f => f.name !== RAM_REF_FILE)
        .map(f => ({ name: f.name, size: f.size, read: (offset, length) => pkg.read(f.name, offset, length) }));
    const candidates = blobs.filter(([, length]) => length >= MIN_BLOB_BYTES && length <= MAX_REF_BYTES);
    const ramFile = candidates.length > 0 && ram.chunks.length > 0 ? entries.length : -1;
    if (ramFile >= 0) entries.push({ name: RAM_REF_FILE, size: ram.length, read: ramSource(ram, store), ranges: ramRanges(ram) });
    const index = await indexEntries(entries);
    const items: PackageRefs['items'] = [];
    const used = new Map<number, number>();
    const done = new Set<string>();
    let matched = 0;
    let bytes = 0;
    if (index.lookup.size > 0) {
        let last: { index: number; file: number; start: number } | null = null;
        const ordered: Array<[at: number, hash: string, size: number]> = [...ram.chunks].sort((a, b) => a[0] - b[0])
            .map(([at, hash]) => [at, hash, Math.min(RAM_CHUNK_SIZE, ram.length - at * RAM_CHUNK_SIZE)]);
        const ramHashes = new Set(ordered.map(([, hash]) => hash));
        for (const [hash, length] of candidates) if (!ramHashes.has(hash)) ordered.push([-2, hash, length]);
        for (const [at, hash, size] of ordered) {
            if (done.has(hash)) continue;
            const chunk = await readChunk(store, hash, size, 'start image: chunk');
            const predicted: [number, number] | null = last && last.index === at - 1 ? [last.file, last.start + RAM_CHUNK_SIZE] : null;
            const allow = at >= 0 ? (file: number) => file !== ramFile : () => true;
            const hit = await locate(index, chunk, predicted, allow);
            done.add(hash);
            if (!hit) { last = null; continue; }
            last = at >= 0 ? { index: at, file: hit[0], start: hit[1] } : null;
            if (!used.has(hit[0])) used.set(hit[0], used.size);
            items.push([hash, used.get(hit[0])!, hit[1], size]);
            matched++;
            bytes += size;
        }
    }
    const files: PackageRefs['files'] = [];
    for (const [file, slot] of used) files[slot] = [index.files[file]!.name, index.files[file]!.size];
    items.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return {
        refs: { version: PACKAGE_REFS_VERSION, files, items },
        stats: { chunks: done.size, matched, bytes, indexedFiles: index.blocks.filter(b => b.length > 0).length, indexedBytes: index.indexedBytes, ms: Math.round(now() - t0) },
    };
}

export function validatePackageRefs(refs: unknown): PackageRefs {
    const r = refs as Partial<PackageRefs> | null;
    if (r === null || typeof r !== 'object' || r.version !== PACKAGE_REFS_VERSION) throw new Error('start image package references have an unknown format');
    if (!Array.isArray(r.files) || !r.files.every(f => Array.isArray(f) && typeof f[0] === 'string' && Number.isSafeInteger(f[1]) && f[1] >= 0)) {
        throw new Error('start image package references list malformed files');
    }
    if (!Array.isArray(r.items) || !r.items.every(item => Array.isArray(item) && isChunkHash(item[0]) &&
        Number.isInteger(item[1]) && item[1] >= 0 && item[1] < r.files!.length &&
        Number.isSafeInteger(item[2]) && item[2] >= 0 && Number.isInteger(item[3]) && item[3] > 0 && item[3] <= MAX_REF_BYTES &&
        item[2] + item[3] <= r.files![item[1]]![1])) {
        throw new Error('start image package references are malformed');
    }
    return r as PackageRefs;
}

export function checkPackageFiles(refs: PackageRefs, pkg: StartImagePackage | undefined, ramLength: number): void {
    const named = new Set(refs.items.map(([, file]) => file));
    for (const [file, [name, size]] of refs.files.entries()) {
        if (!named.has(file)) continue;
        if (name === RAM_REF_FILE) {
            if (size !== ramLength) throw new Error('start image refers to RAM of another size');
            continue;
        }
        if (!pkg) throw new Error('start image refers to the game package, but this boot cannot read it');
        const sizes = new Map(pkg.files().map(f => [f.name, f.size]));
        if (sizes.get(name) !== size) throw new Error(`start image refers to ${name}, which the game package does not hold at that size`);
    }
}

const SPAN_BYTES = 8 << 20;
const SPAN_GAP = 256 << 10;

type RefItem = PackageRefs['items'][number];

function refSpans(items: readonly RefItem[]): Array<{ file: number; start: number; end: number; items: RefItem[] }> {
    const sorted = [...items].sort((a, b) => a[1] - b[1] || a[2] - b[2]);
    const spans: Array<{ file: number; start: number; end: number; items: RefItem[] }> = [];
    for (const item of sorted) {
        const [, file, offset, bytes] = item;
        const last = spans[spans.length - 1];
        const end = offset + bytes;
        if (last && last.file === file && offset <= last.end + SPAN_GAP && Math.max(end, last.end) - last.start <= SPAN_BYTES) {
            last.end = Math.max(last.end, end);
            last.items.push(item);
        } else {
            spans.push({ file, start: offset, end, items: [item] });
        }
    }
    return spans;
}

export function isRamRef(refs: PackageRefs, item: RefItem): boolean {
    return refs.files[item[1]]?.[0] === RAM_REF_FILE;
}

export async function stagePackageRefs(refs: PackageRefs, items: readonly RefItem[], pkg: StartImagePackage | undefined, ram: RamManifest,
    store: ChunkStore, lanes: number, advance: (bytes: number) => void): Promise<{ staged: number; reused: number }> {
    let staged = 0, reused = 0;
    const fromRam = ramSource(ram, store);
    await inLanes(refSpans(items), lanes, async (span) => {
        const name = refs.files[span.file]![0];
        const read = name === RAM_REF_FILE ? fromRam : (offset: number, length: number) => pkg!.read(name, offset, length);
        const wanted: RefItem[] = [];
        let size = 0;
        for (const item of span.items) {
            size += item[3];
            if (await store.has(item[0])) reused++;
            else wanted.push(item);
        }
        if (wanted.length > 0) {
            const start = Math.min(...wanted.map(item => item[2]));
            const end = Math.max(...wanted.map(item => item[2] + item[3]));
            const data = await read(start, end - start);
            const files: Array<[string, Uint8Array]> = [];
            for (const [hash, , offset, bytes] of wanted) {
                const chunk = data.subarray(offset - start, offset - start + bytes);
                if (chunk.byteLength !== bytes || await sha256Hex(chunk) !== hash) {
                    throw new Error(`start image chunk ${hash} does not match ${name === RAM_REF_FILE ? 'the RAM' : name} at ${offset}`);
                }
                files.push([hash, rawChunkFile(chunk)]);
            }
            if (store.putMany) await store.putMany(files);
            else for (const [hash, file] of files) await store.put(hash, file);
            staged += files.length;
        }
        advance(size);
    });
    return { staged, reused };
}

export function archivePackage(archive: ZipArchive): StartImagePackage {
    let whole: { entry: ZipEntry; bytes: Promise<Uint8Array> } | null = null;
    const usable = (entry: ZipEntry) => !entry.isDirectory && entry.audio === undefined;
    return {
        files: () => archive.listEntries().filter(usable).map(entry => ({ name: entry.name, size: entry.uncompressedSize })),
        async read(name, offset, length) {
            const entry = archive.getEntry(name);
            if (!entry || !usable(entry)) throw new Error(`start image: ${name} is not in the game package`);
            if (archive.isRangeReadable(entry)) return archive.readEntryRange(entry, offset, length, true);
            if (whole?.entry !== entry) whole = { entry, bytes: archive.readEntry(entry) };
            const bytes = await whole.bytes;
            return bytes.subarray(offset, Math.min(bytes.byteLength, offset + length));
        },
    };
}
