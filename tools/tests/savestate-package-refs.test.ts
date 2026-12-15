import { afterEach, describe, expect, it } from 'bun:test';
import { BufferSource, ZipArchive } from '@bottleship/formats/zip';
import { buildZip } from '@bottleship/formats/wgb/zip-build';
import { MemoryChunkStore, sha256Hex } from '../../src/worker/savestate/chunk-store';
import { MemoryDir, SlotStore } from '../../src/worker/savestate/slots';
import { encodeSavestate, type CompatibilityKey } from '../../src/worker/savestate/container';
import { captureRam, rawChunkFile, readChunk, restoreRam, RAM_CHUNK_SIZE } from '../../src/worker/savestate/ram';
import { forgetGuestMemory } from '../../src/worker/core/memory/guest-page-dirty';
import { archivePackage, findPackageRefs, RAM_REF_FILE, type StartImagePackage } from '../../src/worker/savestate/package-refs';
import { START_IMAGE_SLOT, exportStartImage, stageStartImage, startImageKey, type StartImageIo } from '../../src/worker/savestate/start-image';

afterEach(() => forgetGuestMemory());

const KEY: CompatibilityKey = { buildSha: 'b', contentHash: 'c', configHash: 'f', bootLayout: 'l', participants: { cpu: { version: 1, schemaHash: 'x' } } };

function noise(length: number, seed: number): Uint8Array {
    const out = new Uint8Array(length);
    let x = seed >>> 0 || 1;
    for (let i = 0; i < length; i++) {
        x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
        out[i] = x & 0xff;
    }
    return out;
}

function memoryPackage(files: Map<string, Uint8Array>): StartImagePackage & { reads: number } {
    const pkg = {
        reads: 0,
        files: () => [...files].map(([name, bytes]) => ({ name, size: bytes.byteLength })),
        read: async (name: string, offset: number, length: number) => {
            pkg.reads++;
            const bytes = files.get(name);
            if (!bytes) throw new Error(`no ${name}`);
            return bytes.slice(offset, offset + length);
        },
    };
    return pkg;
}

const DATA_OFFSET = 4321;

async function scene() {
    const data = noise(12 * RAM_CHUNK_SIZE + 999, 7);
    const files = new Map([['rom/data.win', data], ['rom/small.txt', noise(5000, 3)]]);
    const mem = new Uint8Array(16 * RAM_CHUNK_SIZE);
    const heap = 2 * RAM_CHUNK_SIZE + 100;
    mem.set(data.subarray(DATA_OFFSET, DATA_OFFSET + 6 * RAM_CHUNK_SIZE), heap);
    mem.set(noise(RAM_CHUNK_SIZE, 99), 10 * RAM_CHUNK_SIZE);
    mem.fill(0x41, 12 * RAM_CHUNK_SIZE, 13 * RAM_CHUNK_SIZE);
    mem.set(data.subarray(0, RAM_CHUNK_SIZE), 14 * RAM_CHUNK_SIZE);
    const chunks = new MemoryChunkStore();
    const { manifest } = await captureRam(mem, chunks);
    const blob = data.slice(777, 777 + 3 * RAM_CHUNK_SIZE + 500);
    const blobHash = await sha256Hex(blob);
    await chunks.put(blobHash, rawChunkFile(blob));
    const tiny = data.slice(9000, 9100);
    const tinyHash = await sha256Hex(tiny);
    await chunks.put(tinyHash, rawChunkFile(tiny));
    const store = new SlotStore(new MemoryDir(), chunks);
    const blobs = [[blobHash, blob.byteLength], [tinyHash, tiny.byteLength]];
    const state = encodeSavestate({ header: { key: KEY, overlay: 'ov', createdAt: 1, gameId: 'g', ram: manifest }, sections: new Map([['$blobs', blobs]]) });
    await store.save(START_IMAGE_SLOT, state, 1);
    return { data, files, mem, heap, chunks, store, manifest, state, blob, blobHash, tinyHash, chunkCount: manifest.chunks.length + 2 };
}

async function published(pkg?: StartImagePackage) {
    const s = await scene();
    const key = await startImageKey(KEY);
    const out = await exportStartImage(s.store, START_IMAGE_SLOT, key, 'g', 'ov', 5, pkg ?? memoryPackage(s.files));
    const served = new Map<string, Uint8Array>([[`${key}.json`, new TextEncoder().encode(JSON.stringify(out.manifest))], [`${key}.bss`, out.slot]]);
    for (const [hash] of out.manifest.chunks) served.set(`chunks/${hash}`, (await s.chunks.get(hash))!);
    return { ...s, key, out, served };
}

async function visitor(served: Map<string, Uint8Array>, pkg?: StartImagePackage) {
    const chunks = new MemoryChunkStore();
    const gameDir = new MemoryDir();
    const store = new SlotStore(await gameDir.dir('slots', true) as never, chunks);
    const fetched: string[] = [];
    const io: StartImageIo = {
        fetchBytes: async (file) => { fetched.push(file); return served.get(file)?.slice() ?? null; },
        store, gameDir, writePending: async () => {}, now: () => 0, package: pkg,
    };
    return { io, store, chunks, fetched };
}

describe('start image package references', () => {
    it('finds RAM chunks that are unaligned copies of a package file and nothing else', async () => {
        const s = await scene();
        const { refs, stats } = await findPackageRefs(memoryPackage(s.files), s.manifest, s.chunks);
        expect(refs.files).toEqual([['rom/data.win', s.data.byteLength]]);
        const byIndex = new Map(s.manifest.chunks.map(([index, hash]) => [hash, index]));
        const found = refs.items.map(([hash, file, offset, bytes]) => [byIndex.get(hash), file, offset, bytes]).sort((a, b) => a[0]! - b[0]!);
        const expected = [];
        for (let index = 3; index <= 7; index++) expected.push([index, 0, DATA_OFFSET + index * RAM_CHUNK_SIZE - s.heap, RAM_CHUNK_SIZE]);
        expected.push([14, 0, 0, RAM_CHUNK_SIZE]);
        expect(found).toEqual(expected);
        expect(stats).toMatchObject({ matched: 6, bytes: 6 * RAM_CHUNK_SIZE });
    });

    it('exports referenced chunks without their bytes and restores the same RAM from the package', async () => {
        const p = await published();
        const refHashes = new Set(p.out.manifest.refs!.items.map(([hash]) => hash));
        expect(refHashes.size).toBe(7);
        expect(refHashes.has(p.blobHash)).toBe(true);
        expect(refHashes.has(p.tinyHash)).toBe(false);
        expect(p.out.manifest.refs!.items.find(([hash]) => hash === p.blobHash)).toEqual([p.blobHash, 0, 777, p.blob.byteLength]);
        expect(p.out.manifest.chunks.some(([hash]) => refHashes.has(hash))).toBe(false);
        expect(p.out.manifest.chunks.length + refHashes.size).toBe(p.chunkCount);
        expect(p.out.refStats).toMatchObject({ matched: 7 });

        const pkg = memoryPackage(p.files);
        const v = await visitor(p.served, pkg);
        const outcome = await stageStartImage(v.io, p.key, 'ov');
        expect(outcome).toMatchObject({ kind: 'staged', referenced: 7, downloaded: p.out.manifest.chunks.length });
        expect(pkg.reads).toBe(1);
        expect(await readChunk(v.chunks, p.blobHash, p.blob.byteLength)).toEqual(p.blob);
        expect(v.fetched.filter(f => f.startsWith('chunks/'))).toHaveLength(p.out.manifest.chunks.length);
        const target = new Uint8Array(p.mem.byteLength).fill(0xcc);
        await restoreRam(target, p.manifest, v.chunks);
        expect(target).toEqual(p.mem);
        const again = await stageStartImage(v.io, p.key, 'ov');
        expect(again).toMatchObject({ kind: 'staged', downloaded: 0 });
    });

    it('reads references through a real game package archive', async () => {
        const s = await scene();
        const archive = new ZipArchive(new BufferSource(buildZip(s.files)));
        await archive.init();
        const pkg = archivePackage(archive);
        const { refs } = await findPackageRefs(pkg, s.manifest, s.chunks);
        expect(refs.items).toHaveLength(6);
        const p = await published(pkg);
        const v = await visitor(p.served, pkg);
        expect(await stageStartImage(v.io, p.key, 'ov')).toMatchObject({ kind: 'staged', referenced: 7 });
        const target = new Uint8Array(p.mem.byteLength);
        await restoreRam(target, p.manifest, v.chunks);
        expect(target).toEqual(p.mem);
    });

    it('fails instead of restoring wrong bytes when the package differs from the image', async () => {
        const p = await published();
        const altered = new Map(p.files);
        const data = altered.get('rom/data.win')!.slice();
        data[DATA_OFFSET + 3 * RAM_CHUNK_SIZE - p.heap + 17] ^= 0xff;
        altered.set('rom/data.win', data);
        const v = await visitor(p.served, memoryPackage(altered));
        await expect(stageStartImage(v.io, p.key, 'ov')).rejects.toThrow('does not match rom/data.win');
        expect(await v.store.read(START_IMAGE_SLOT)).toBeNull();
    });

    it('refuses an image with references when the package is absent or holds another file size', async () => {
        const p = await published();
        const none = await visitor(p.served);
        await expect(stageStartImage(none.io, p.key, 'ov')).rejects.toThrow('cannot read it');
        expect(none.fetched).toEqual([`${p.key}.json`, `${p.key}.bss`]);
        const shorter = new Map(p.files);
        shorter.set('rom/data.win', p.files.get('rom/data.win')!.subarray(0, 12 * RAM_CHUNK_SIZE));
        const other = await visitor(p.served, memoryPackage(shorter));
        await expect(stageStartImage(other.io, p.key, 'ov')).rejects.toThrow('does not hold at that size');
    });

    it('refuses malformed references and keeps images without references loading as before', async () => {
        const p = await published();
        const manifest = JSON.parse(new TextDecoder().decode(p.served.get(`${p.key}.json`)!));
        const bad = new Map(p.served);
        bad.set(`${p.key}.json`, new TextEncoder().encode(JSON.stringify({ ...manifest, refs: { ...manifest.refs, version: 2 } })));
        await expect(stageStartImage((await visitor(bad, memoryPackage(p.files))).io, p.key, 'ov')).rejects.toThrow('unknown format');
        const beyond = new Map(p.served);
        const items = manifest.refs.items.map((item: [string, number, number, number]) => [item[0], item[1], p.data.byteLength, item[3]]);
        beyond.set(`${p.key}.json`, new TextEncoder().encode(JSON.stringify({ ...manifest, refs: { ...manifest.refs, items } })));
        await expect(stageStartImage((await visitor(beyond, memoryPackage(p.files))).io, p.key, 'ov')).rejects.toThrow('malformed');

        const s = await scene();
        const plain = await exportStartImage(s.store, START_IMAGE_SLOT, p.key, 'g', 'ov', 5);
        expect(plain.manifest.refs).toBeUndefined();
        expect(plain.manifest.chunks).toHaveLength(s.chunkCount);
        const served = new Map<string, Uint8Array>([[`${p.key}.json`, new TextEncoder().encode(JSON.stringify(plain.manifest))], [`${p.key}.bss`, plain.slot]]);
        for (const [hash] of plain.manifest.chunks) served.set(`chunks/${hash}`, (await s.chunks.get(hash))!);
        const v = await visitor(served);
        const outcome = await stageStartImage(v.io, p.key, 'ov');
        expect(outcome).toMatchObject({ kind: 'staged', downloaded: s.chunkCount });
        expect('referenced' in outcome).toBe(false);
        const target = new Uint8Array(s.mem.byteLength);
        await restoreRam(target, s.manifest, v.chunks);
        expect(target).toEqual(s.mem);
    });

    it('exports no references when the package holds none of the RAM', async () => {
        const s = await scene();
        const out = await exportStartImage(s.store, START_IMAGE_SLOT, 'k', 'g', 'ov', 5, memoryPackage(new Map([['rom/other.bin', noise(3 * RAM_CHUNK_SIZE, 11)]])));
        expect(out.manifest.refs).toBeUndefined();
        expect(out.manifest.chunks).toHaveLength(s.chunkCount);
        expect(out.refStats).toMatchObject({ matched: 0 });
    });

    it('references a blob that repeats a RAM range and rebuilds it from the restored RAM', async () => {
        const s = await scene();
        const echo = s.mem.slice(10 * RAM_CHUNK_SIZE + 300, 10 * RAM_CHUNK_SIZE + 300 + 40000);
        const echoHash = await sha256Hex(echo);
        await s.chunks.put(echoHash, rawChunkFile(echo));
        const blobs = [[s.blobHash, s.blob.byteLength], [echoHash, echo.byteLength]];
        const state = encodeSavestate({ header: { key: KEY, overlay: 'ov', createdAt: 1, gameId: 'g', ram: s.manifest }, sections: new Map([['$blobs', blobs]]) });
        await s.store.save(START_IMAGE_SLOT, state, 1);
        const key = await startImageKey(KEY);
        const out = await exportStartImage(s.store, START_IMAGE_SLOT, key, 'g', 'ov', 5, memoryPackage(s.files));
        const refs = out.manifest.refs!;
        const ramFile = refs.files.findIndex(([name]) => name === RAM_REF_FILE);
        expect(refs.files[ramFile]).toEqual([RAM_REF_FILE, s.mem.byteLength]);
        expect(refs.items.find(([hash]) => hash === echoHash)).toEqual([echoHash, ramFile, 10 * RAM_CHUNK_SIZE + 300, 40000]);
        expect(refs.items.filter(([, file]) => file === ramFile)).toHaveLength(1);
        const served = new Map<string, Uint8Array>([[`${key}.json`, new TextEncoder().encode(JSON.stringify(out.manifest))], [`${key}.bss`, out.slot]]);
        for (const [hash] of out.manifest.chunks) served.set(`chunks/${hash}`, (await s.chunks.get(hash))!);
        const v = await visitor(served, memoryPackage(s.files));
        expect(await stageStartImage(v.io, key, 'ov')).toMatchObject({ kind: 'staged', referenced: 8 });
        expect(await readChunk(v.chunks, echoHash, echo.byteLength)).toEqual(echo);

        const wrong = JSON.parse(JSON.stringify(out.manifest));
        wrong.refs.files[ramFile][1] = s.mem.byteLength * 2;
        served.set(`${key}.json`, new TextEncoder().encode(JSON.stringify(wrong)));
        await expect(stageStartImage((await visitor(served, memoryPackage(s.files))).io, key, 'ov')).rejects.toThrow('RAM of another size');
    });
});
