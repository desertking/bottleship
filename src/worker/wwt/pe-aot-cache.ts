import { sha256Hex } from "../savestate/chunk-store";

const HEADER_BYTES = 32;
const DISK_BUDGET = 1024 * 1024 * 1024;
const stats = { hits: 0, misses: 0, writes: 0, writeErrors: 0, bytesRead: 0, bytesWritten: 0 };
type Directory = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };

export function peAotCacheStats() { return { ...stats }; }

async function cacheDirectory(): Promise<Directory | null> {
    if (!globalThis.navigator?.storage?.getDirectory) return null;
    try {
        const root = await navigator.storage.getDirectory();
        const app = await root.getDirectoryHandle("bottleship", { create: true });
        return await app.getDirectoryHandle("wwt-pe-aot-v1", { create: true }) as Directory;
    } catch {
        return null;
    }
}

export async function getPeAotFile(key: string, dir?: Directory): Promise<File | undefined> {
    if (!/^[0-9a-f]{64}\.wasm$/.test(key)) return;
    try {
        const cache = dir ?? await cacheDirectory();
        const file = await (await cache?.getFileHandle(key))?.getFile();
        if (file && file.size > HEADER_BYTES && file.size <= DISK_BUDGET) return file;
    } catch { /* Missing or unreadable cache entries are rebuilt from the PE. */ }
}

export async function decodePeAotFile(raw: Uint8Array<ArrayBuffer>): Promise<PeAotCacheEntry | undefined> {
    if (raw.length <= HEADER_BYTES + 4 || raw.length > DISK_BUDGET) return;
    const payload = raw.subarray(HEADER_BYTES);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", payload));
    if (!raw.subarray(0, HEADER_BYTES).every((b, i) => b === hash[i])) return;
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const count = view.getUint32(0, true);
    const wasmStart = 4 + count * 4;
    if (count > 65_536 || wasmStart >= payload.length) return;
    const seeds = Array.from({ length: count }, (_, i) => view.getUint32(4 + i * 4, true));
    return { bytes: payload.subarray(wasmStart), seeds };
}

async function readEntry(dir: Directory, key: string): Promise<PeAotCacheEntry | undefined> {
    try {
        const file = await (await dir.getFileHandle(key)).getFile();
        if (file.size <= HEADER_BYTES || file.size > DISK_BUDGET) return;
        const header = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer());
        const payload = new Uint8Array(await file.slice(HEADER_BYTES).arrayBuffer());
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", payload));
        if (!header.every((b, i) => b === hash[i]) || payload.length <= 4) return;
        const view = new DataView(payload.buffer);
        const count = view.getUint32(0, true);
        if (count === 0x6d736100) return { bytes: payload, seeds: await readSeeds(dir, key) };
        const wasmStart = 4 + count * 4;
        if (wasmStart >= payload.length) return;
        const seeds = Array.from({ length: count }, (_, i) => view.getUint32(4 + i * 4, true));
        return { bytes: payload.subarray(wasmStart), seeds };
    } catch { /* Missing or unreadable cache entries are rebuilt from the PE. */ }
}

async function makeRoom(dir: Directory, except: string, required: number): Promise<void> {
    const files = [];
    let total = required;
    for await (const [, handle] of dir.entries()) {
        if (handle.kind !== "file" || !/^[0-9a-f]{64}\.wasm$/.test(handle.name) || handle.name === except) continue;
        const file = await (handle as FileSystemFileHandle).getFile();
        total += file.size;
        files.push({name: file.name, size: file.size, date: file.lastModified});
    }
    if (total <= DISK_BUDGET) return;
    files.sort((a,b) => a.date - b.date);
    for (const file of files) {
        if (total <= DISK_BUDGET) break;
        await dir.removeEntry(file.name);
        await dir.removeEntry(file.name + ".seeds").catch(() => {});
        total -= file.size;
    }
}

export interface PeAotCacheEntry {
    bytes: Uint8Array<ArrayBuffer>;
    seeds: number[];
}

export async function peAotKey(image: Uint8Array<ArrayBuffer>, modeKey: string): Promise<string> {
    const digest = await sha256Hex(image);
    return await sha256Hex(new TextEncoder().encode(modeKey + "/" + digest));
}

export async function peAotCacheKey(image: Uint8Array<ArrayBuffer>, modeKey: string): Promise<string> {
    return await peAotKey(image, modeKey) + ".wasm";
}

async function readSeeds(dir: Directory, key: string): Promise<number[]> {
    try {
        const file = await (await dir.getFileHandle(key + ".seeds")).getFile();
        if (file.size % 4) return [];
        return Array.from(new Uint32Array(await file.slice(0, file.size).arrayBuffer()));
    } catch {
        return [];
    }
}

async function writeFile(dir: Directory, name: string, parts: BufferSource[]): Promise<void> {
    const handle = await dir.getFileHandle(name, {create: true});
    const writer = await handle.createWritable();
    try {
        for (const part of parts) await writer.write(part);
        await writer.close();
    } catch (error) {
        await writer.abort().catch(() => {});
        throw error;
    }
}

export async function readPeAot(cacheFile: string): Promise<PeAotCacheEntry | null>;
export async function readPeAot(image: Uint8Array<ArrayBuffer>, modeKey: string, key?: string): Promise<PeAotCacheEntry | null>;
export async function readPeAot(first: string | Uint8Array<ArrayBuffer>, modeKey?: string, key?: string): Promise<PeAotCacheEntry | null> {
    const dir = await cacheDirectory();
    if (!dir) return null;
    const name = typeof first === "string" ? first : (key ?? await peAotKey(first, modeKey!)) + ".wasm";
    return (await readEntry(dir, name)) ?? null;
}

export function notePeAotLookup(hit: Uint8Array<ArrayBuffer> | null): void {
    if (!hit) { stats.misses++; return; }
    stats.hits++;
    stats.bytesRead += hit.byteLength;
}

export type PeAotPlan = "use" | "use-and-refresh" | "rebuild";

export function planPeAot(cachedSeeds: readonly number[] | null, profile: readonly number[], refreshInBackground: boolean): PeAotPlan {
    if (!cachedSeeds) return "rebuild";
    const known = new Set(cachedSeeds);
    if (profile.every(address => known.has(address))) return "use";
    return refreshInBackground ? "use-and-refresh" : "rebuild";
}

export async function writePeAot(cacheFile: string, bytes: Uint8Array<ArrayBuffer>, seeds?: readonly number[]): Promise<void>;
export async function writePeAot(image: Uint8Array<ArrayBuffer>, modeKey: string,
    bytes: Uint8Array<ArrayBuffer>, seeds?: readonly number[]): Promise<void>;
export async function writePeAot(first: string | Uint8Array<ArrayBuffer>, second: string | Uint8Array<ArrayBuffer>,
    third?: Uint8Array<ArrayBuffer> | readonly number[], fourth?: readonly number[]): Promise<void> {
    const named = typeof first === "string";
    const bytes = (named ? second : third) as Uint8Array<ArrayBuffer>;
    const seeds = ((named ? third : fourth) ?? []) as readonly number[];
    const dir = await cacheDirectory();
    const metadataBytes = 4 + seeds.length * 4;
    const size = HEADER_BYTES + metadataBytes + bytes.length;
    if (!dir || !bytes.length || size > DISK_BUDGET) return;
    try {
        const key = named ? first : (await peAotKey(first, second as string)) + ".wasm";
        await makeRoom(dir, key, size);
        const payload = new Uint8Array(metadataBytes + bytes.length);
        const view = new DataView(payload.buffer);
        view.setUint32(0, seeds.length, true);
        for (let i = 0; i < seeds.length; i++) view.setUint32(4 + i * 4, seeds[i]!, true);
        payload.set(bytes, metadataBytes);
        const hash = await crypto.subtle.digest("SHA-256", payload);
        await writeFile(dir, key, [hash, payload]);
        await dir.removeEntry(key + ".seeds").catch(() => {});
        stats.writes++;
        stats.bytesWritten += bytes.byteLength;
    } catch { stats.writeErrors++; }
}

export async function getOrBuild(
    image: Uint8Array<ArrayBuffer>, modeKey: string,
    build: () => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>,
): Promise<Uint8Array<ArrayBuffer>> {
    const cached = await readPeAot(image, modeKey);
    notePeAotLookup(cached?.bytes ?? null);
    if (cached) return cached.bytes;
    const bytes = await build();
    await writePeAot(image, modeKey, bytes);
    return bytes;
}
