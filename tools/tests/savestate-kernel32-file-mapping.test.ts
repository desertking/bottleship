import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { AddressSpace } from '../../src/worker/core/memory/address-space';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { MemoryManager, type Process } from '../../src/worker/core/process';
import { SystemResourceProvider } from '../../src/worker/core/resources/system-resource-provider';
import { System } from '../../src/worker/core/system';
import { Advapi32 } from '../../src/worker/modules/advapi32';
import { adoptInheritedSection, describeInheritableSection, exports as fileIo, resetFileIoState } from '../../src/worker/modules/kernel32/file-io';
import type { VfsFileHandle } from '../../src/worker/runtime/filesystem/vfs';
import { registerCoreParticipants } from '../../src/worker/savestate/core-participants';
import { newObjectGraph, restoreObjectGraph } from '../../src/worker/savestate/object-codecs';
import { savestateParticipants, type CaptureContext } from '../../src/worker/savestate/participant';
import { decodeValue, encodeValue, type SaveValue } from '../../src/worker/savestate/value-codec';
import { preserveMemBinding, preserveSavestateParticipants } from './helpers/scoped-process-state';

preserveMemBinding();
preserveSavestateParticipants();

const system = System.getInstance();
const originalProcess = system.process;
const originalProvider = system.resourceProvider;
const name = 0x100000;
let ram: Uint8Array;
let addressSpace: AddressSpace;
let memory: MemoryManager;

function freshProcess(bytes = new Uint8Array(4 << 20)): void {
    ram = bytes;
    addressSpace = new AddressSpace(() => ram);
    memory = new MemoryManager(addressSpace);
    system.resourceProvider = new SystemResourceProvider();
    system.process = { addressSpace, memory, resourceProvider: system.resourceProvider } as Process;
    Mem.bind(() => ram, (base, size, perms) => addressSpace.validateRange(base, size, perms));
    resetFileIoState();
}

function call(method: string, ...args: number[]) {
    return fileIo[method]!({} as never, ram, args);
}

function roundTrip(migrateFromV1 = false): void {
    const participant = savestateParticipants.all().find(p => p.id === 'resources')!;
    const graph = newObjectGraph();
    let state = participant.capture(graph as CaptureContext);
    if (migrateFromV1) {
        const { fileMappings, ...previous } = state as Record<string, SaveValue>;
        expect(fileMappings).toEqual({ names: [], views: [] });
        expect(savestateParticipants.canMigrate('resources', 1, participant.version, 'de537d8b445269ef')).toBe(true);
        state = savestateParticipants.migrate('resources', 1, previous);
    }
    const snapshot = encodeValue([state, graph.objects] as SaveValue);
    const savedAddressSpace = addressSpace.captureState();
    const savedMemory = memory.captureState();
    freshProcess(ram.slice());
    addressSpace.restoreState(savedAddressSpace);
    memory.restoreState(savedMemory);
    const [saved, objects] = decodeValue(snapshot) as [SaveValue, Array<[string, SaveValue]>];
    participant.restore(saved, restoreObjectGraph(objects, graph.blobs));
}

beforeEach(() => {
    freshProcess();
    addressSpace.registerRegion({ base: name, size: 2 << 20, kind: 'HEAP', perms: 'rw', owner: 'Layout' });
    memory.refreshLayoutBuckets();
    expect(memory.alloc(128)).toBe(name);
    ram.set(new TextEncoder().encode('section\0'), name);
    const wide = new Uint16Array(ram.buffer, name + 64, 8);
    wide.set([...('section\0')].map(c => c.charCodeAt(0)));
    registerCoreParticipants();
});

afterEach(() => {
    resetFileIoState();
    system.process = originalProcess;
    system.resourceProvider = originalProvider;
});

test('a copied launcher section survives save before first map and after unmap', async () => {
    const handle = 0x30018;
    const attributes = { grantedAccess: 6, flags: 1 };
    const bytes = new Uint8Array(0x20000);
    bytes.set([42, 43, 44], 0x10000);
    expect(adoptInheritedSection(handle, bytes.length, 4, bytes, attributes)).toBe(true);
    roundTrip();
    expect(system.resourceProvider.getHandleAttributes(handle)).toEqual(attributes);
    const view = await call('MapViewOfFile', handle, 2, 0, 0x10000, 64) as number;
    expect(view).toBeGreaterThan(0);
    expect([...ram.slice(view, view + 3)]).toEqual([42, 43, 44]);
    ram[view + 1] = 77;
    expect(await call('UnmapViewOfFile', view)).toMatchObject({ value: 1 });
    roundTrip();
    expect([...describeInheritableSection(handle)!.bytes.slice(0x10000, 0x10003)]).toEqual([42, 77, 44]);
});

test('the previous resources schema still accepts mappings without a store', () => {
    expect(savestateParticipants.canMigrate('resources', 2, 4, '1796a780e89b3c64')).toBe(true);
    expect(savestateParticipants.canMigrate('resources', 2, 4, 'unknown')).toBe(false);
    expect(savestateParticipants.canMigrate('resources', 3, 4, 'a97ef7f372a71837')).toBe(true);
    const graph = restoreObjectGraph([['kernel32-file-mapping', { size: 64, file: null, name: '', protect: 4 }]]);
    expect(graph.object(0)).toEqual({ kind: 'file_mapping', size: 64, file: null, name: '', protect: 4 });
});

test('the restored section owns its bytes and rejects truncated backing storage', () => {
    const bytes = Uint8Array.of(4, 5, 6);
    const graph = newObjectGraph();
    const ref = graph.ref({ kind: 'file_mapping', size: 3, file: null, name: '', protect: 4, store: bytes }, 'section');
    bytes[0] = 10;
    const restored = restoreObjectGraph(graph.objects, graph.blobs).object(ref) as { store: Uint8Array };
    expect([...restored.store]).toEqual([4, 5, 6]);
    restored.store[0] = 12;
    expect(restoreObjectGraph(graph.objects, graph.blobs).object(ref)).toMatchObject({ store: Uint8Array.of(4, 5, 6) });
    const bad = new Map([...graph.blobs.keys()].map(hash => [hash, new Uint8Array(1)]));
    expect(() => restoreObjectGraph(graph.objects, bad).object(ref)).toThrow('section');
});

test('restores a named pagefile section and both views after the last handle closes', async () => {
    const section = call('CreateFileMappingA', 0xffffffff, 0, 4, 0, 0x20000, name) as number;
    const a = await call('MapViewOfFile', section, 2, 0, 0, 64) as number;
    const b = await call('MapViewOfFile', section, 4, 0, 0x10000, 64) as number;
    const alias = call('OpenFileMappingW', 4, 0, name + 64) as number;
    expect(alias).not.toBe(section);
    expect(system.resourceProvider.getKernelObject(alias)).toBe(system.resourceProvider.getKernelObject(section));
    expect(call('CloseHandle', section)).toBe(1);
    expect(call('CloseHandle', alias)).toBe(1);
    Mem.writeUint32(a + 16, 0xabcd1234);
    Mem.writeUint32(b + 16, 0x98765432);

    roundTrip();

    expect(system.resourceProvider.getKernelObject(section)).toBeNull();
    expect(Mem.readUint32(a + 16)).toBe(0xabcd1234);
    expect(Mem.readUint32(b + 16)).toBe(0x98765432);
    expect(allocations()).toContain(a);
    expect(allocations()).toContain(b);
    const reopened = call('OpenFileMappingA', 4, 0, name) as number;
    expect(reopened).toBeGreaterThan(0);
    expect(system.resourceProvider.getKernelObject(reopened)).toMatchObject({ kind: 'file_mapping', file: null, size: 0x20000, protect: 4, name: 'section' });
    expect(await call('UnmapViewOfFile', a)).toMatchObject({ value: 1 });
    expect(await call('UnmapViewOfFile', b)).toMatchObject({ value: 1 });
    expect(allocations()).not.toContain(a);
    expect(allocations()).not.toContain(b);
    expect(call('CloseHandle', reopened)).toBe(1);
    expect(call('OpenFileMappingA', 4, 0, name)).toBe(0);
});

test('restores independently closable handles from repeated CreateFileMapping calls', async () => {
    const first = call('CreateFileMappingA', 0xffffffff, 0, 4, 0, 0x20000, name) as number;
    const second = call('CreateFileMappingW', 0xffffffff, 0, 4, 0, 0x10000, name + 64) as number;
    expect(system.scheduler.getLastError()).toBe(183);
    expect(second).not.toBe(first);
    expect(system.resourceProvider.getKernelObject(second)).toBe(system.resourceProvider.getKernelObject(first));

    roundTrip();

    expect(system.resourceProvider.getKernelObject(second)).toBe(system.resourceProvider.getKernelObject(first));
    expect(call('CloseHandle', first)).toBe(1);
    expect(system.resourceProvider.getKernelObject(first)).toBeNull();
    expect(system.resourceProvider.getKernelObject(second)).toMatchObject({ name: 'section', size: 0x20000 });
    const view = await call('MapViewOfFile', second, 4, 0, 0, 64) as number;
    expect(view).toBeGreaterThan(0);
    expect(call('CloseHandle', second)).toBe(1);
    const reopened = call('OpenFileMappingA', 4, 0, name) as number;
    expect(reopened).toBeGreaterThan(0);
    expect(system.resourceProvider.getKernelObject(reopened)).toMatchObject({ name: 'section', size: 0x20000 });
    expect(call('CloseHandle', reopened)).toBe(1);
    expect(await call('UnmapViewOfFile', view)).toMatchObject({ value: 1 });
    expect(call('OpenFileMappingA', 4, 0, name)).toBe(0);
});

function allocations(): number[] {
    return memory.captureState().allocs.map(([base]) => base);
}

test('restores a file-backed mapping with independent write and copy views', async () => {
    const path = 'C:\\test.dat';
    const backing: VfsFileHandle = { kind: 'file', path, source: 'overlay', access: 0xc0000000, position: 91 };
    const reads = spyOn(system.fileSystem, 'read').mockImplementation(async (_, size) => new Uint8Array(size).fill(3));
    const writes = spyOn(system.fileSystem, 'write').mockImplementation(async (_, bytes) => bytes.length);
    const flush = spyOn(system.fileSystem, 'flushFile').mockResolvedValue(undefined);
    try {
        const source = system.resourceProvider.registerFileHandle({ vfsHandle: backing, close() {} });
        const section = call('CreateFileMappingW', source, 0, 4, 0, 0x40000, name + 64) as number;
        const writeView = await call('MapViewOfFile', section, 2, 0, 0x10000, 64) as number;
        const copyView = await call('MapViewOfFile', section, 1, 0, 0x20000, 64) as number;
        expect(call('CloseHandle', source)).toBe(1);
        Mem.writeUint32(writeView, 0xa1b2c3d4);
        Mem.writeUint32(copyView, 0x11223344);
        expect(backing.position).toBe(91);
        const alias = call('OpenFileMappingA', 4, 0, name) as number;
        roundTrip();

        expect(system.resourceProvider.getKernelObject(alias)).toBe(system.resourceProvider.getKernelObject(section));
        expect(Mem.readUint32(writeView)).toBe(0xa1b2c3d4);
        expect(Mem.readUint32(copyView)).toBe(0x11223344);
        expect(reads).toHaveBeenCalledTimes(2);
        expect(writes).not.toHaveBeenCalled();
        expect(await call('FlushViewOfFile', copyView, 4)).toMatchObject({ value: 1 });
        expect(await call('UnmapViewOfFile', copyView)).toMatchObject({ value: 1 });
        expect(writes).not.toHaveBeenCalled();
        expect(await call('FlushViewOfFile', writeView, 4)).toMatchObject({ value: 1 });
        expect(writes).toHaveBeenCalledTimes(1);
        expect(writes.mock.calls[0]).toEqual([
            { ...backing, position: 0x10000 },
            new Uint8Array([0xd4, 0xc3, 0xb2, 0xa1]),
        ]);
    } finally {
        reads.mockRestore();
        writes.mockRestore();
        flush.mockRestore();
    }
});

test('restores existing resource slots from schema v1 without mappings', () => {
    const event = { kind: 'event', manualReset: true, signaled: false };
    const handle = system.resourceProvider.registerKernelObject(event);
    roundTrip(true);
    expect(system.resourceProvider.getKernelObject(handle)).toEqual(event);
    expect(call('OpenFileMappingA', 4, 0, name)).toBe(0);
});

test('restores an open registry key with its handle and key path', () => {
    const open = (parent: number, output: number): number => {
        const advapi = new Advapi32();
        advapi.initialize(system.process!);
        expect(advapi.exports.RegOpenKeyExA!({} as never, ram, [parent, 0, 0, 0, output])).toMatchObject({ value: 0 });
        return Mem.readUint32(output)!;
    };
    const handle = open(0x80000001, name + 96);

    roundTrip();

    const child = open(handle, name + 100);
    expect(system.resourceProvider.getKernelObject(handle)).toEqual({ kind: 'reg', key: 'HKCU' });
    expect(system.resourceProvider.getKernelObject(child)).toEqual({ kind: 'reg', key: 'HKCU' });
});

test('recreate an open empty temporary file when the launcher removed it between boots', () => {
    const path = 'C:\\Temp\\session-1\\empty.tmp';
    const file = { kind: 'file', path, position: 0, access: 0xc0000000, source: 'overlay' } as VfsFileHandle;
    const original = system.fileSystem;
    let exists = true;
    const created: string[] = [];
    const ensure: string[] = [];
    system.fileSystem = {
        statEntry: () => exists ? { kind: 'file', path, size: 0, source: 'overlay' } : null,
        getFileSize: () => 0,
        fileExists: () => exists,
        openSync: (p: string, access: number, disposition: number) => {
            if (disposition === 1) {
                if (exists || p !== path || access !== file.access) return null;
                created.push(p);
                exists = true;
            }
            return exists ? file : null;
        },
        ensureParentDirsSync: (p: string) => ensure.push(p),
        rehydrateSavestateHandle: (h: VfsFileHandle) => {
            if (!exists) throw new Error('missing temporary file');
            return h;
        },
    } as unknown as typeof original;
    try {
        ram.set(new TextEncoder().encode(path + '\0'), name);
        const id = call('CreateFileA', name, file.access, 3, 0, 3, 0, 0) as number;
        expect(id).not.toBe(0xffffffff);
        const graph = newObjectGraph();
        const saved = graph.ref(system.resourceProvider.getFileHandle(id), 'file');
        exists = false;
        const restored = restoreObjectGraph(graph.objects, graph.blobs).object(saved);
        expect(restored).toMatchObject({ vfsHandle: file });
        expect(created).toEqual([path]);
        expect(ensure).toEqual([path]);
        restoreObjectGraph(graph.objects, graph.blobs).object(saved);
        expect(created).toHaveLength(1);
    } finally {
        system.fileSystem = original;
    }
});

test('never create a missing non-temporary, nonempty or ROM file from a file handle', () => {
    const original = system.fileSystem;
    const creates: string[] = [];
    system.fileSystem = {
        fileExists: () => false,
        ensureParentDirsSync: (p: string) => creates.push(p),
        rehydrateSavestateHandle: () => { throw new Error('ordinary missing file'); },
    } as unknown as typeof original;
    try {
        for (const [path, source, emptyTemporary] of [
            ['C:\\Data\\missing.tmp', 'overlay', true], ['C:\\Temp\\..\\Data\\missing.tmp', 'overlay', true],
            ['C:\\Temp\\game.sav', 'overlay', true], ['C:\\Temp\\data.tmp', 'overlay', false],
            ['C:\\Temp\\app.tmp', 'rom', true],
        ] as const) {
            const graph = restoreObjectGraph([['kernel32-file', { path, source, access: 0, position: 0, sequential: false, emptyTemporary }]]);
            expect(() => graph.object(0)).toThrow('ordinary missing file');
        }
        expect(creates).toEqual([]);
    } finally {
        system.fileSystem = original;
    }
});
