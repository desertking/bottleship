import { describe, expect, it } from 'bun:test';
import { MemoryChunkStore, sha256Hex } from '../../src/worker/savestate/chunk-store';
import { MemoryDir, SlotStore } from '../../src/worker/savestate/slots';
import { decodeSavestate, encodeSavestate, type CompatibilityKey } from '../../src/worker/savestate/container';
import { checkSavestate, type SavestateTarget } from '../../src/worker/savestate/session';
import { noteBootIdentity } from '../../src/worker/savestate/host';
import { ThunkGenerator } from '../../src/worker/core/thunking/thunk-generator';
import { ThunkDispatcher } from '../../src/worker/core/thunking/thunk-dispatcher';
import {
    START_IMAGE_SLOT, exportStartImage, markStartImageFailed, prefetchPackedStartImage, stageStartImage, stageStartImageCandidates, startImageKey, startImageKeys, startImageRegistryFits, type StartImageIo,
} from '../../src/worker/savestate/start-image';

const KEY: CompatibilityKey = { buildSha: 'b', contentHash: 'c', configHash: 'f', bootLayout: 'l', participants: { cpu: { version: 1, schemaHash: 'x' } } };
const h = (n: number) => n.toString(16).padStart(64, '0');

async function source() {
    const chunks = new MemoryChunkStore();
    const store = new SlotStore(new MemoryDir(), chunks);
    const files = [h(1), h(2), h(3)];
    for (const [i, f] of files.entries()) await chunks.put(f, new Uint8Array(100 + i).fill(i + 1));
    const state = encodeSavestate({
        header: { key: KEY, overlay: 'ov', createdAt: 1, gameId: 'g', ram: { chunkSize: 65536, length: 3 * 65536, chunks: [[0, h(1)], [1, h(2)]] } },
        sections: new Map([['$blobs', [[h(3), 102]]]]),
    });
    await store.save('startabbild', state, 303);
    return { store, chunks, state };
}

async function visitor(served: Map<string, Uint8Array>) {
    const chunks = new MemoryChunkStore();
    const gameDir = new MemoryDir();
    const store = new SlotStore(await gameDir.dir('slots', true) as never, chunks);
    const pending: string[] = [];
    const fetched: string[] = [];
    const io: StartImageIo = {
        fetchBytes: async (file) => { fetched.push(file); return served.get(file)?.slice() ?? null; },
        store, gameDir, writePending: async (slot) => { pending.push(slot); }, now: () => 0,
    };
    return { io, store, chunks, pending, fetched, gameDir };
}

async function serve() {
    const src = await source();
    const key = await startImageKey(KEY);
    const out = await exportStartImage(src.store, 'startabbild', key, 'g', 'ov', 5);
    const served = new Map<string, Uint8Array>([[`${key}.json`, new TextEncoder().encode(JSON.stringify(out.manifest))], [`${key}.bss`, out.slot]]);
    for (const [hash] of out.manifest.chunks) served.set(`chunks/${hash}`, (await src.chunks.get(hash))!);
    return { key, out, served, src };
}

describe('start image', () => {
    it('exports every chunk the state needs and stages them into a fresh store', async () => {
        const { key, out, served, src } = await serve();
        expect(out.manifest.chunks.map(([hash]) => hash)).toEqual([h(1), h(2), h(3)]);
        expect(out.manifest.slotHash).toBe(await sha256Hex(src.state));
        const v = await visitor(served);
        const r = await stageStartImage(v.io, key, 'ov');
        expect(r).toMatchObject({ kind: 'staged', downloaded: 3, reused: 0 });
        expect(v.pending).toEqual([START_IMAGE_SLOT]);
        expect(await v.store.read(START_IMAGE_SLOT)).toEqual(src.state);
        for (const [hash] of out.manifest.chunks) expect(await v.chunks.get(hash)).toEqual(await src.chunks.get(hash));
        const again = await stageStartImage(v.io, key, 'ov');
        expect(again).toMatchObject({ kind: 'staged', downloaded: 0 });
    });

    it('starts packed image downloads before staging and reuses the pending request', async () => {
        const { key, out, served } = await serve();
        const pack = new Uint8Array(303);
        let offset = 0;
        const items: Array<[string, number, number]> = [];
        for (const [hash, bytes] of out.manifest.chunks) {
            pack.set(served.get(`chunks/${hash}`)!, offset);
            items.push([hash, offset, bytes]);
            offset += bytes;
        }
        const hash = await sha256Hex(pack);
        out.manifest.packs = [{ hash, bytes: pack.byteLength, items }];
        served.set(`${key}.json`, new TextEncoder().encode(JSON.stringify(out.manifest)));
        const v = await visitor(served);
        const regularFetch = v.io.fetchBytes;
        let release!: () => void;
        const downloaded = new Promise<void>(resolve => { release = resolve; });
        let requested!: () => void;
        const pending = new Promise<void>(resolve => { requested = resolve; });
        const prefetch = prefetchPackedStartImage(key, async (file, limit) => {
            if (file !== `packs/${hash}`) return regularFetch(file, limit);
            requested();
            await downloaded;
            return pack;
        });
        await pending;
        expect(v.pending).toEqual([]);
        expect(await v.store.read(START_IMAGE_SLOT)).toBeNull();
        v.io.fetchBytes = async (file, limit) => await prefetch.take(file, limit) ?? regularFetch(file, limit);
        const staging = stageStartImage(v.io, key, 'ov');
        release();
        expect(await staging).toMatchObject({ kind: 'staged', downloaded: 3 });
        expect(v.fetched).toEqual([`${key}.json`, `${key}.bss`]);
        prefetch.stop();
    });

    it('keeps the registry with the slot and protects different local registry values', async () => {
        const { key, src, served } = await serve();
        const state = decodeSavestate(src.state);
        const registryKey = 'HKCU\\software\\game';
        const profile = { name: 'Profile', type: 'REG_BINARY', data: '50000000' };
        const volume = { name: 'Volume', type: 'REG_DWORD', data: 42 };
        const registry = { [registryKey]: { profile, volume } };
        state.header.registry = registry;
        await src.store.save(START_IMAGE_SLOT, encodeSavestate(state), 303);
        const image = await exportStartImage(src.store, START_IMAGE_SLOT, key, 'g', 'ov', 5);
        served.set(`${key}.json`, new TextEncoder().encode(JSON.stringify(image.manifest)));
        served.set(`${key}.bss`, image.slot);

        const visitorWithRegistry = await visitor(served);
        visitorWithRegistry.io.verifySlot = bytes => {
            const saved = decodeSavestate(bytes).header.registry!;
            expect(startImageRegistryFits(saved, {})).toBe(true);
            expect(startImageRegistryFits(saved, { [registryKey]: { volume } })).toBe(true);
        };
        expect((await stageStartImage(visitorWithRegistry.io, key, 'ov')).kind).toBe('staged');
        const loaded = await visitorWithRegistry.store.read(START_IMAGE_SLOT);
        expect(decodeSavestate(loaded!).header.registry).toEqual(registry);
        expect(startImageRegistryFits(registry, { [registryKey]: { volume: { ...volume, data: 7 } } })).toBe(false);
        expect(startImageRegistryFits(registry, { [registryKey]: { own: profile } })).toBe(false);
    });

    it('boots normally when there is no image, the visitor has own files, or the image failed before', async () => {
        const { key, served } = await serve();
        expect((await stageStartImage((await visitor(new Map())).io, key, 'ov')).kind).toBe('none');
        const own = await visitor(served);
        expect(await stageStartImage(own.io, key, 'other')).toMatchObject({ kind: 'skipped' });
        expect(own.pending).toEqual([]);
        const failed = await visitor(served);
        await markStartImageFailed(failed.gameDir, key, 'boom');
        expect(await stageStartImage(failed.io, key, 'ov')).toMatchObject({ kind: 'skipped' });
        expect(failed.pending).toEqual([]);
    });

    it('passes declared save directories to the overlay check only when they exist in the image', async () => {
        const { key, out, served } = await serve();
        const dir = 'C:\\Game\\Saves';
        out.manifest.files = [{ path: dir, kind: 'dir', size: 0 }];
        out.manifest.independentSaveDirectories = [dir];
        const publish = () => served.set(`${key}.json`, new TextEncoder().encode(JSON.stringify(out.manifest)));
        publish();
        const v = await visitor(served);
        v.io.overlayFits = async (files, independent) => {
            expect(files).toEqual(out.manifest.files!);
            expect(independent).toEqual([dir]);
            return null;
        };
        v.io.importFiles = async () => {};
        expect(await stageStartImage(v.io, key, 'other')).toMatchObject({ kind: 'staged' });
        out.manifest.independentSaveDirectories = ['C:\\Other'];
        publish();
        await expect(stageStartImage(v.io, key, 'other')).rejects.toThrow('invalid independent save directory');
    });

    it('checks the CPU format before fetching chunks or importing game files', async () => {
        const { key, served } = await serve();
        const v = await visitor(served);
        v.io.verifySlot = () => { throw new Error('incompatible CPU'); };
        await expect(stageStartImage(v.io, key, 'ov')).rejects.toThrow('incompatible CPU');
        expect(v.fetched).toEqual([`${key}.json`, `${key}.bss`]);
        expect(v.pending).toEqual([]);
    });

    it('skips an image with different local settings without importing its files', async () => {
        const { key, served } = await serve();
        const v = await visitor(served);
        v.io.verifySlot = () => 'the game registry differs from the start image (own settings)';
        expect(await stageStartImage(v.io, key, 'ov')).toEqual({
            kind: 'skipped', reason: 'the game registry differs from the start image (own settings)',
        });
        expect(v.fetched).toEqual([`${key}.json`, `${key}.bss`]);
        expect(v.pending).toEqual([]);
    });

    it('refuses a manifest for another key and a chunk of the wrong size', async () => {
        const { key, served } = await serve();
        const other = await visitor(served);
        expect((await stageStartImage(other.io, 'ffffffffffffffff', 'ov')).kind).toBe('none');
        const bad = new Map(served);
        bad.set(`chunks/${h(2)}`, new Uint8Array(3));
        const v = await visitor(bad);
        await expect(stageStartImage(v.io, key, 'ov')).rejects.toThrow('wrong size');
        expect(v.pending).toEqual([]);
        expect(await v.store.read(START_IMAGE_SLOT)).toBeNull();
    });
});

describe('binding policy', () => {
    const now: CompatibilityKey = { ...KEY, buildSha: 'other', participants: { cpu: { version: 1, schemaHash: 'x' }, d3d8: { version: 1, schemaHash: 'y' } } };
    it('build binding refuses another build and a participant the snapshot lacks', async () => {
        const { incompatibilities } = await import('../../src/worker/savestate/container');
        expect(incompatibilities(KEY, now, 'build')).toEqual(['buildSha differs', 'participant d3d8 is missing from the snapshot']);
    });
    it('schema binding ignores the build and new participants, but not a changed schema', async () => {
        const { incompatibilities } = await import('../../src/worker/savestate/container');
        expect(incompatibilities(KEY, now, 'schema')).toEqual([]);
        expect(incompatibilities(KEY, { ...now, participants: { cpu: { version: 2, schemaHash: 'x' } } }, 'schema')).toEqual(['participant cpu is v2, snapshot has v1']);
        expect(incompatibilities(KEY, { ...now, contentHash: 'z' }, 'schema')).toEqual(['contentHash differs']);
    });
    it('the start image key is stable across builds, participant versions and thunk numbering under schema binding', async () => {
        expect(await startImageKey(KEY, 'schema')).toBe(await startImageKey(now, 'schema'));
        expect(await startImageKey(KEY, 'build')).not.toBe(await startImageKey(now, 'build'));
        const wwt: CompatibilityKey = { ...KEY, cpuBackend: 'wwt-i386' };
        expect(await startImageKey(wwt, 'schema')).not.toBe(await startImageKey(KEY, 'schema'));
        expect(await startImageKey(wwt, 'schema')).toBe(await startImageKey({ ...now, cpuBackend: 'wwt-i386', bootLayout: 'other' }, 'schema'));
        expect(await startImageKey(wwt, 'schema')).not.toBe(await startImageKey({ ...wwt, configHash: 'other' }, 'schema'));
    });

    it('recognizes the pre-VBO layout without dropping later imports or unrelated GL calls', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['opengl32'];
        const current = await noteBootIdentity({ ...input, layout: { thunks: [
            [4, 'opengl32:glBindBufferARB'], [5, 'opengl32:glBufferData'],
            [6, 'opengl32:glReadBuffer'], [7, 'opengl32:glBindBufferARB'],
        ], modules } });
        const old = await noteBootIdentity({ ...input, layout: { thunks: [
            [4, 'opengl32:glReadBuffer'], [5, 'opengl32:glBindBufferARB'],
        ], modules } });
        const unrelated = await noteBootIdentity({ ...input, layout: { thunks: [
            [4, 'opengl32:glReadBuffer'],
        ], modules } });
        expect(current.legacyLayouts).toContain(old.bootLayout);
        expect(current.legacyLayouts).not.toContain(unrelated.bootLayout);
    });

    it('preserves the old import-order MPR thunk and removes added CRT and kernel aliases', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['kernel32', 'kernelbase'];
        const original = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:CloseHandle'], [11, 'mpr:WNetGetConnectionA'], [12, 'kernel32:Sleep'],
        ], modules } });
        const current = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'mpr:WNetGetConnectionA'], [11, 'mpr:WNetGetConnectionW'],
            [12, 'kernelbase:ReadDirectoryChangesW'], [13, 'msvcr90:_ltow'],
            [14, 'kernel32:CloseHandle'], [15, 'kernel32:Sleep'],
        ], modules }, legacyMprImports: new Map([[14, ['mpr:WNetGetConnectionA']]]) });
        expect(current.legacyLayouts).toContain(original.bootLayout);
    });

    it('finds the legacy start image with or without the newer CRT exports when GM8 leaves are enabled', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['kernel32', 'msvcrt', 'game.exe'];
        const original = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:CloseHandle'], [11, 'kernel32:Sleep'],
        ], modules } });
        const upstream = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'msvcrt:_ltow'], [11, 'kernel32:CloseHandle'], [12, 'kernel32:Sleep'],
        ], modules } });
        const withGm8 = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'msvcrt:_ltow'], [11, 'kernel32:CloseHandle'],
            [12, 'gm8-collision-hle@game.exe:UnscaledMaskOverlap'],
            [13, 'gm8-name-lookup-hle@game.exe:FindName0'], [14, 'kernel32:Sleep'],
        ], modules } });
        const withGm8Key = { ...KEY, ...withGm8 };
        const keys = await startImageKeys(withGm8Key, withGm8.legacyLayouts);
        for (const previous of [original, upstream]) {
            const [, legacyKey] = await startImageKeys({ ...KEY, ...previous }, []);
            expect(keys).toContain(legacyKey);
            expect(withGm8.legacyLayouts).toContain(previous.bootLayout);
        }
    });

    it('retains the layouts before each round of font and multimedia exports', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['gdi32', 'ole32', 'winmm'];
        const thunks = (names: string[]) => names.map((name, i): [number, string] => [10 + i, name]);
        const original = ['gdi32:GetDeviceCaps', 'gdi32:ExtTextOutA', 'winmm:mmioOpenA', 'winmm:mmioClose'];
        const round3 = ['gdi32:GetBitmapDimensionEx', ...original];
        const round4 = [...round3.slice(0, 3), 'gdi32:GetCharWidthI', 'gdi32:GetCharABCWidthsI',
            'gdi32:GetCharacterPlacementW', round3[3]!, 'winmm:mmioOpenW', round3[4]!];
        const before = await noteBootIdentity({ ...input, layout: { thunks: thunks(original), modules } });
        const recent = await noteBootIdentity({ ...input, layout: { thunks: thunks(round3), modules } });
        const current = await noteBootIdentity({ ...input, layout: { thunks: thunks(round4), modules } });
        expect(current.legacyLayouts).toEqual([recent.bootLayout, before.bootLayout]);
    });

    it('recognizes earlier layouts with both CRT export tables and URLMON imports', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['msvcrt', 'd3dx9', 'gdi32'];
        const layout = (names: string[], registered = modules) => ({
            thunks: names.map((name, i): [number, string] => [10 + i, name]), modules: registered,
        });
        const original = ['msvcr90:_close', 'msvcrt:_close', 'd3dx9:D3DXMatrixIdentity',
            'gdi32:GetDeviceCaps', 'ole32:CoCreateInstance'];
        const before = await noteBootIdentity({ ...input, layout: layout(original) });
        const withMesh = await noteBootIdentity({ ...input, layout: layout([
            ...original.slice(0, 3), 'd3dx9:D3DXQuaternionSlerp', ...original.slice(3),
        ]) });
        const current = await noteBootIdentity({ ...input, layout: layout([
            'msvcr90:_swab', 'msvcr90:wcstok_s', original[0]!, 'msvcrt:_swab', 'msvcrt:wcstok_s', original[1]!,
            original[2]!, 'd3dx9:D3DXQuaternionSlerp', 'gdi32:GetCharWidthI', original[3]!,
            'powrprof:CallNtPowerInformation', 'urlmon:HlinkNavigateString',
            'ole32:CoCreateInstance', 'urlmon:HlinkSimpleNavigateToString',
        ], [...modules, 'powrprof', 'msftedit']) });
        expect(current.legacyLayouts).toContain(before.bootLayout);
        expect(current.legacyLayouts).toContain(withMesh.bootLayout);
    });

    it('finds legacy images after the startup compatibility exports shift thunk IDs', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const layout = (names: string[]) => ({
            thunks: names.map((name, i): [number, string] => [10 + i, name]),
            modules: ['user32', 'oleaut32', 'msvcrt', 'msvcr90'],
        });
        const before = await noteBootIdentity({ ...input, layout: layout([
            'user32:CharUpperW', 'oleaut32:SysAllocString', 'msvcrt:longjmp', 'msvcr90:longjmp',
        ]) });
        const current = await noteBootIdentity({ ...input, layout: layout([
            'user32:CharUpperW', 'user32:CharUpperBuffW', 'user32:CharLowerBuffW',
            'oleaut32:SysAllocString', 'oleaut32:OaBuildVersion', 'msvcrt:_setjmp', 'msvcrt:longjmp',
            'msvcr90:_setjmp', 'msvcr90:longjmp',
        ]) });
        expect(current.legacyLayouts).toContain(before.bootLayout);
    });

    it('finds images from before the D3DX matrix transpose exports shifted thunk IDs', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const layout = (names: string[]) => ({
            thunks: names.map((name, i): [number, string] => [10 + i, name]),
            modules: ['d3dx9', 'gdi32'],
        });
        const before = await noteBootIdentity({ ...input, layout: layout([
            'd3dx9:D3DXMatrixIdentity', 'urlmon:HlinkNavigateString', 'gdi32:GetDeviceCaps',
        ]) });
        const current = await noteBootIdentity({ ...input, layout: layout([
            'd3dx9:D3DXMatrixIdentity', 'd3dx9_33:D3DXMatrixTranspose', 'd3dx9:D3DXMatrixMultiplyTranspose',
            'urlmon:HlinkNavigateString', 'gdi32:GetDeviceCaps',
        ]) });
        const [, previousKey] = await startImageKeys({ ...KEY, ...before }, []);
        const keys = await startImageKeys({ ...KEY, ...current }, current.legacyLayouts);
        expect(current.legacyLayouts).toContain(before.bootLayout);
        expect(keys).toContain(previousKey);
    });

    it('finds images from before the D3DX shader semantics export shifted thunk IDs', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const layout = (names: string[]) => ({
            thunks: names.map((name, i): [number, string] => [10 + i, name]),
            modules: ['d3dx9', 'gdi32', 'user32'],
        });
        const beforeStartup = ['d3dx9:D3DXMatrixIdentity', 'gdi32:GetDeviceCaps'];
        const beforeSemantics = [...beforeStartup, 'user32:CharUpperBuffW'];
        const current = await noteBootIdentity({ ...input, layout: layout([
            beforeStartup[0], 'd3dx9_43:D3DXGetShaderInputSemantics', ...beforeSemantics.slice(1),
        ]) });
        const keys = await startImageKeys({ ...KEY, ...current }, current.legacyLayouts);
        for (const names of [beforeSemantics, beforeStartup]) {
            const previous = await noteBootIdentity({ ...input, layout: layout(names) });
            const [, legacyKey] = await startImageKeys({ ...KEY, ...previous }, []);
            expect(current.legacyLayouts).toContain(previous.bootLayout);
            expect(keys).toContain(legacyKey);
        }
    });

    it('finds images from before the wide and 64-bit CRT directory exports shifted thunk IDs', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['msvcrt', 'msvcr90', 'kernel32', 'netapi32'];
        const layout = (names: string[]) => ({ thunks: names.map((name, i): [number, string] => [10 + i, name]), modules });
        const before = ['msvcrt:_findfirst64i32', 'msvcrt:_findclose', 'msvcrt:pow', 'msvcr90:_findclose', 'kernel32:Sleep',
            'netapi32:NetApiBufferFree', 'netapi32:NetStatisticsGet'];
        const previous = await noteBootIdentity({ ...input, layout: layout(before) });
        const current = await noteBootIdentity({ ...input, layout: layout([
            'msvcrt:_findfirst64i32', 'msvcrt:_findclose', 'msvcrt:_findfirst64', 'msvcrt:_wfindfirst', 'msvcrt:_wrename', 'msvcrt:pow',
            'msvcr90:_findclose', 'msvcr90:_wgetcwd', 'kernel32:Sleep', 'netapi32:NetApiBufferFree', 'netapi32:NetStatisticsGet',
        ]) });
        expect(current.legacyLayouts).toContain(previous.bootLayout);
        for (const legacy of previous.legacyLayouts) expect(current.legacyLayouts).toContain(legacy);
        const [, legacyKey] = await startImageKeys({ ...KEY, ...previous }, []);
        expect(await startImageKeys({ ...KEY, ...current }, current.legacyLayouts)).toContain(legacyKey);
        const unrelated = await noteBootIdentity({ ...input, layout: layout(['msvcrt:_wfindfirst', ...before]) });
        expect(unrelated.legacyLayouts).toContain(previous.bootLayout);
        const kernelWide = await noteBootIdentity({ ...input, layout: layout(['kernel32:_wrename', ...before]) });
        expect(kernelWide.legacyLayouts).not.toContain(previous.bootLayout);
    });

    it('finds unchanged legacy images after the VEH, statistics and wide file-mapping exports shift thunk IDs', async () => {
        const input = { gameId: 'g', manifest: {}, entries: [], config: {} };
        const modules = ['kernel32', 'kernelbase', 'ntdll', 'netapi32', 'gdi32'];
        const original = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:OpenFileMappingA'], [11, 'kernel32:MapViewOfFile'], [12, 'kernelbase:MapViewOfFile'],
            [13, 'netapi32:NetApiBufferFree'], [14, 'gdi32:GetDeviceCaps'],
        ], modules } });
        const withMapping = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:OpenFileMappingA'], [11, 'kernel32:OpenFileMappingW'], [12, 'kernel32:MapViewOfFile'],
            [13, 'kernelbase:OpenFileMappingW'], [14, 'kernelbase:MapViewOfFile'],
            [15, 'netapi32:NetApiBufferFree'], [16, 'gdi32:GetDeviceCaps'],
        ], modules } });
        const withStatistics = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:OpenFileMappingA'], [11, 'kernel32:OpenFileMappingW'], [12, 'kernel32:MapViewOfFile'],
            [13, 'kernelbase:OpenFileMappingW'], [14, 'kernelbase:MapViewOfFile'],
            [15, 'netapi32:NetApiBufferFree'], [16, 'netapi32:NetStatisticsGet'], [17, 'gdi32:GetDeviceCaps'],
        ], modules } });
        const actual = await noteBootIdentity({ ...input, layout: { thunks: [
            [10, 'kernel32:AddVectoredExceptionHandler'], [11, 'kernel32:RemoveVectoredExceptionHandler'],
            [12, 'kernel32:OpenFileMappingA'], [13, 'kernel32:OpenFileMappingW'], [14, 'kernel32:MapViewOfFile'],
            [15, 'kernelbase:OpenFileMappingW'], [16, 'kernelbase:MapViewOfFile'],
            [17, 'ntdll:RtlAddVectoredExceptionHandler'], [18, 'ntdll:RtlRemoveVectoredExceptionHandler'],
            [19, 'netapi32:NetApiBufferFree'], [20, 'netapi32:NetStatisticsGet'], [21, 'gdi32:GetDeviceCaps'],
        ], modules } });
        const oldKey: CompatibilityKey = { ...KEY, ...original, cpuBackend: 'wwt-i386' };
        const current: CompatibilityKey = { ...oldKey, ...actual, buildSha: 'new' };
        const [, oldManifestKey] = await startImageKeys(oldKey, []);
        const [, mappingManifestKey] = await startImageKeys({ ...oldKey, ...withMapping }, []);
        const [, statisticsManifestKey] = await startImageKeys({ ...oldKey, ...withStatistics }, []);
        if (!oldManifestKey || !mappingManifestKey) throw new Error('legacy manifest key missing');
        expect(withMapping.legacyLayouts).toEqual([original.bootLayout]);
        expect(actual.legacyLayouts).toEqual([withStatistics.bootLayout, withMapping.bootLayout, original.bootLayout]);
        const [canonical, currentManifestKey, statisticsFallback, mappingFallback, fallback] = await startImageKeys(current, actual.legacyLayouts);
        expect(statisticsFallback).toBe(statisticsManifestKey);
        expect(mappingFallback).toBe(mappingManifestKey);
        expect(fallback).toBe(oldManifestKey);
        const src = await source();
        await src.store.save(START_IMAGE_SLOT, encodeSavestate({
            header: { key: oldKey, gameId: 'g', overlay: 'ov', createdAt: 1, ram: { chunkSize: 65536, length: 65536, chunks: [] } },
            sections: new Map(),
        }), 0);
        const out = await exportStartImage(src.store, START_IMAGE_SLOT, oldManifestKey, 'g', 'ov', 2);
        const v = await visitor(new Map([
            [`${oldManifestKey}.json`, new TextEncoder().encode(JSON.stringify(out.manifest))], [`${oldManifestKey}.bss`, out.slot],
        ]));
        const target: SavestateTarget = {
            compatibilityKey: () => current, acceptsBootLayout: layout => actual.legacyLayouts.includes(layout),
            guestMemory: () => new Uint8Array(65536), gameId: () => 'g', overlayState: () => 'ov', touchedModules: () => [],
        };
        v.io.verifySlot = bytes => { expect(checkSavestate(target, bytes).reasons).toEqual([]); };
        const keys = await startImageKeys(current, actual.legacyLayouts);
        expect(await stageStartImageCandidates(v.io, keys, 'ov')).toMatchObject({ kind: 'staged', key: oldManifestKey });
        expect(v.fetched).toEqual([`${canonical}.json`, `${currentManifestKey}.json`, `${statisticsManifestKey}.json`, `${mappingManifestKey}.json`, `${oldManifestKey}.json`, `${oldManifestKey}.bss`]);
        expect(v.pending).toEqual([START_IMAGE_SLOT]);
        expect(checkSavestate({ ...target, acceptsBootLayout: () => false }, out.slot).reasons).toEqual(['bootLayout differs']);
        const incompatible = { ...current, participants: { cpu: { version: 1, schemaHash: 'other' } } };
        expect(checkSavestate({ ...target, compatibilityKey: () => incompatible }, out.slot).reasons)
            .toEqual(['participant cpu has a different schema']);
    });

    it('binds restored thunk IDs to their named handlers after an export shifts them', () => {
        const a = { name: 'OpenFileMappingA', argCount: 3 };
        const w = { name: 'OpenFileMappingW', argCount: 3 };
        const map = { name: 'MapViewOfFile', argCount: 5 };
        const old = new ThunkGenerator();
        old.generateStubDll('kernel32', [a, map]);
        const current = new ThunkGenerator();
        current.generateStubDll('kernel32', [a, w, map]);
        const dispatcher = new ThunkDispatcher({ add_listener() {} }, current);
        dispatcher.register('kernel32', w.name, () => 123);
        dispatcher.register('kernel32', map.name, () => 456);
        dispatcher.restoreThunkLayout(old.captureState());
        dispatcher.applyPendingRegistrations();
        expect(dispatcher.getBindingCensus().bindings).toEqual([
            { dll: 'kernel32', stub: a.name, bound: null },
            { dll: 'kernel32', stub: map.name, bound: 'kernel32:MapViewOfFile' },
        ]);
    });
});

describe('start image game files', () => {
    it('writes the files the game had before the save into an empty overlay, and skips a visitor with own files', async () => {
        const { key, out, served } = await serve();
        const body = new TextEncoder().encode('temp sound');
        const hash = await sha256Hex(body);
        const manifest = { ...out.manifest, files: [{ path: 'C:\\TEMP\\gm', kind: 'dir' as const, size: 0 }, { path: 'C:\\TEMP\\gm\\snd.wav', kind: 'file' as const, size: body.length, hash }] };
        const s = new Map(served);
        s.set(`${key}.json`, new TextEncoder().encode(JSON.stringify(manifest)));
        s.set(`files/${hash}`, body);
        const written: unknown[] = [];
        const v = await visitor(s);
        v.io.overlayFits = async () => null;
        v.io.importFiles = async (files) => { written.push(...files.map(f => [f.path, f.kind, f.bytes ? new TextDecoder().decode(f.bytes) : null])); };
        expect((await stageStartImage(v.io, key, 'anything')).kind).toBe('staged');
        expect(written).toEqual([['C:\\TEMP\\gm', 'dir', null], ['C:\\TEMP\\gm\\snd.wav', 'file', 'temp sound']]);
        const firstImport = [...written];
        written.length = 0;
        expect(await stageStartImage(v.io, key, 'a fresh overlay')).toMatchObject({ kind: 'staged', downloaded: 0, reused: 3 });
        expect(written).toEqual(firstImport);
        const own = await visitor(s);
        own.io.overlayFits = async () => 'C:\\save.dat is not in the start image';
        own.io.importFiles = async () => { throw new Error('must not write'); };
        expect((await stageStartImage(own.io, key, 'ov')).kind).toBe('skipped');
        const bad = new Map(s);
        bad.set(`files/${hash}`, new TextEncoder().encode('temp sounX'));
        const b = await visitor(bad);
        b.io.overlayFits = async () => null;
        b.io.importFiles = async () => undefined;
        await expect(stageStartImage(b.io, key, 'ov')).rejects.toThrow('does not match');
        expect(b.pending).toEqual([]);
    });
});

describe('start image packs', () => {
    it('fetches chunks from a few packs instead of one request per chunk', async () => {
        const { key, out, served, src } = await serve();
        const bodies = await Promise.all(out.manifest.chunks.map(async ([hash]) => (await src.chunks.get(hash))!));
        const pack = new Uint8Array(bodies.reduce((n, b) => n + b.length, 0));
        const items: Array<[string, number, number]> = [];
        let o = 0;
        out.manifest.chunks.forEach(([hash], i) => { pack.set(bodies[i]!, o); items.push([hash, o, bodies[i]!.length]); o += bodies[i]!.length; });
        const packHash = await sha256Hex(pack);
        const s = new Map([...served].filter(([k]) => !k.startsWith('chunks/')));
        s.set(`${key}.json`, new TextEncoder().encode(JSON.stringify({ ...out.manifest, packs: [{ hash: packHash, bytes: pack.length, items }] })));
        s.set(`packs/${packHash}`, pack);
        const v = await visitor(s);
        expect(await stageStartImage(v.io, key, 'ov')).toMatchObject({ kind: 'staged', downloaded: 3 });
        expect(v.fetched.filter(f => f.startsWith('chunks/'))).toEqual([]);
        for (const [hash] of out.manifest.chunks) expect(await v.chunks.get(hash)).toEqual(await src.chunks.get(hash));
        const bad = new Map(s);
        bad.set(`packs/${packHash}`, pack.map((b, i) => (i === 0 ? b ^ 1 : b)));
        await expect(stageStartImage((await visitor(bad)).io, key, 'ov')).rejects.toThrow('does not match');
    });
});

it('retains the boot layout before adding d3dxof', async () => {
    const input={gameId:'g',manifest:{},entries:[],config:{}};
    const old=await noteBootIdentity({...input,layout:{thunks:[[10,'kernel32:CloseHandle'],[11,'kernel32:Sleep']],modules:['kernel32']}});
    const current=await noteBootIdentity({...input,layout:{thunks:[[10,'d3dxof:DirectXFileCreate'],[11,'kernel32:CloseHandle'],[12,'kernel32:Sleep']],modules:['d3dxof','kernel32']}});
    expect(current.legacyLayouts).toContain(old.bootLayout);
});
