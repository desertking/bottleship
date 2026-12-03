import { expect, test } from 'bun:test';
import type { Process } from '../../src/worker/core/process';
import { D3dx9 } from '../../src/worker/modules/d3dx9';
import { GdiPlus } from '../../src/worker/modules/gdiplus';
import { CaptureRefusal, newObjectGraph } from '../../src/worker/savestate/object-codecs';
import { savestateParticipants } from '../../src/worker/savestate/participant';

test('D3DX allows a save after utility calls and refuses unsaved object state', () => {
    const flags = globalThis as { __savestates?: boolean };
    const previous = flags.__savestates;
    const module = new D3dx9();
    const ctx = { eax: 0, ecx: 0, edx: 0, ebx: 0, esp: 0, ebp: 0, esi: 0, edi: 0, eip: 0, eflags: 0 };
    const memory = new Uint8Array(16);
    flags.__savestates = true;
    module.initialize({} as Process);
    const participant = savestateParticipants.all().find(p => p.id === 'd3dx9')!;
    const unregister = module.registerSavestate();
    try {
        const empty = {
            vtable: null, strings: [], effects: [],
            buffers: { vtable: null, entries: [] },
            compiler: { binding: { d3dCompile: 0, missing: false }, profiles: [] },
            constantTables: { vtable: null, entries: [] },
        };
        expect(module.exports.D3DXCheckVersion(ctx, memory, [])).toBe(1);
        expect(participant.capture(newObjectGraph())).toEqual(empty);
        expect(module.exports.D3DXCreateBuffer(ctx, memory, [16, 0])).toBe(0x80004003);
        expect(participant.capture(newObjectGraph())).toEqual(empty);
        expect(module.exports.D3DXCreateEffectPool(ctx, memory, [0])).toBe(0x8876086c);
        expect(() => participant.capture(newObjectGraph())).toThrow(CaptureRefusal);
        module.reset();
        expect(participant.capture(newObjectGraph())).toEqual(empty);
    } finally {
        unregister();
        flags.__savestates = previous;
    }
});

test('GDI+ restores its handle counter when no handles are live', async () => {
    const module = new GdiPlus();
    const unregister = module.registerSavestate();
    const participant = savestateParticipants.all().find(p => p.id === 'gdiplus')!;
    try {
        expect(participant.capture(newObjectGraph())).toBe(0x70000);
        await participant.restore(0x70005, {} as never);
        expect(participant.capture(newObjectGraph())).toBe(0x70005);
        module.reset();
        expect(participant.capture(newObjectGraph())).toBe(0x70000);
    } finally {
        unregister();
    }
});
