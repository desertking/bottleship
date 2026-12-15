import { expect, test } from 'bun:test';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import type { Process } from '../../src/worker/core/process';
import { Netapi32 } from '../../src/worker/modules/netapi32';
import { Tapi32 } from '../../src/worker/modules/tapi32';
import { restoreObjectGraph } from '../../src/worker/savestate/object-codecs';
import { savestateParticipants } from '../../src/worker/savestate/participant';
import { coverageRefusal, newCaptureRun } from '../../src/worker/savestate/session';
import { decodeValue, encodeValue } from '../../src/worker/savestate/value-codec';
import { scopedGlobals } from './helpers/scoped-globals';
import { preserveMemBinding, preserveSavestateParticipants } from './helpers/scoped-process-state';

preserveMemBinding();
preserveSavestateParticipants();
scopedGlobals({ __savestates: true });

function rig() {
    const ram = new Uint8Array(0x10000);
    Mem.bind(() => ram);
    const freed: number[] = [];
    let ptr = 0x3000;
    const process = { memory: { alloc: () => (ptr += 256), free: (address: number) => freed.push(address) } } as unknown as Process;
    const net = new Netapi32(), tapi = new Tapi32();
    net.initialize(process);
    tapi.initialize(process);
    const exports = { ...net.exports, ...tapi.exports };
    const call = (name: string, ...args: number[]) => exports[name]!({} as never, ram, args);
    return { call, freed, net, tapi, ram };
}

function participant(name: string) {
    const p = savestateParticipants.all().find(it => it.id === name);
    if (!p) throw new Error('Missing participant ' + name);
    return p;
}

test('NetApiBufferFree releases only owned blocks once after restoring to a fresh module', async () => {
    const original = rig();
    expect(coverageRefusal({ touchedModules: () => ['netapi32.dll', 'tapi32.dll'] })).toBeNull();
    expect(original.call('NetWkstaGetInfo', 0, 100, 0x1000)).toBe(0);
    const first = Mem.readUint32(0x1000)!;
    expect(original.call('NetWkstaGetInfo', 0, 101, 0x1004)).toBe(0);
    const second = Mem.readUint32(0x1004)!;
    original.call('NetApiBufferFree', first);
    const saved = encodeValue(participant('netapi32').capture(newCaptureRun()));
    original.net.reset();
    const restored = rig();
    restored.ram.set(original.ram);
    await participant('netapi32').restore(decodeValue(saved), restoreObjectGraph([]));
    for (const p of [first, 0, 42, second, second]) expect(restored.call('NetApiBufferFree', p)).toBe(0);
    expect(restored.freed).toEqual([second]);
    expect(participant('netapi32').capture(newCaptureRun())).toEqual({ allocated: [] });
});

test('the offline line application and call counter continue after a fresh load', async () => {
    const original = rig();
    expect(original.call('lineInitialize', 0x1010, 0, 0, 0, 0x1014)).toBe(0);
    original.call('lineMakeCall', 0, 0x1020);
    const saved = encodeValue(participant('tapi32').capture(newCaptureRun()));
    expect(Mem.readUint32(0x1020)).toBe(0x30000);
    original.tapi.reset();
    const restored = rig();
    await participant('tapi32').restore(decodeValue(saved), restoreObjectGraph([]));
    expect(participant('tapi32').capture(newCaptureRun())).toEqual({ lineApp: 0x10001, nextCall: 0x30001 });
    restored.call('lineMakeCall', 0, 0x1020);
    expect(Mem.readUint32(0x1020)).toBe(0x30001);
    restored.call('lineShutdown');
    expect(participant('tapi32').capture(newCaptureRun())).toEqual({ lineApp: 0, nextCall: 0x30002 });
});

test('invalid API state is rejected before changing the current module', () => {
    const current = rig();
    current.call('NetWkstaGetInfo', 0, 100, 0x1000);
    const address = Mem.readUint32(0x1000)!;
    current.call('lineInitialize', 0x1010, 0, 0, 0, 0x1014);
    const net = participant('netapi32'), tapi = participant('tapi32');
    const ctx = restoreObjectGraph([]);
    for (const invalid of [-1, 0, 0x100000000, 1.5]) {
        expect(() => net.restore({ allocated: [invalid] }, ctx)).toThrow('NetAPI');
    }
    expect(() => tapi.restore({ lineApp: 123, nextCall: 0x30000 }, ctx)).toThrow('TAPI');
    expect(() => tapi.restore({ lineApp: 0, nextCall: -1 }, ctx)).toThrow('TAPI');
    expect(net.capture(newCaptureRun())).toEqual({ allocated: [address] });
    expect(tapi.capture(newCaptureRun())).toEqual({ lineApp: 0x10001, nextCall: 0x30000 });
});
