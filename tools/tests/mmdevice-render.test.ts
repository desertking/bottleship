import { expect, test } from 'bun:test';
import { MMDevice, CLSID_MMDEVICE_ENUMERATOR } from '../../src/worker/modules/ole32-mmdevice';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { ThunkGenerator } from '../../src/worker/core/thunking/thunk-generator';
import type { Process } from '../../src/worker/core/process';
import type { X86Context, ThunkImplementation } from '../../src/worker/core/thunking/thunk-dispatcher';
import { System } from '../../src/worker/core/system';
import { TimerWheel } from '../../src/worker/core/scheduler/timer-wheel';
import { writeGuidToMem } from '../../src/worker/core/com/typelib/typelib-types';
import { getCtrl, setCtrl, CTRL_PLAY_CURSOR, CTRL_BLOCK_BYTES, CTRL_STATE, STATE_PLAYING } from '../../src/audio/audio-ring-buffer';
import { preserveComVtableOwners, preserveMemBinding } from './helpers/scoped-process-state';

preserveMemBinding();
preserveComVtableOwners();

test('the default endpoint activates an x86 shared render stream and restores its queued PCM', () => {
    const memory = new Uint8Array(0x400000);
    const context = {} as X86Context;
    const handlers = new Map<string, ThunkImplementation>();
    const messages: { type: string; payload: { sab: SharedArrayBuffer } }[] = [];
    const signals: number[] = [];
    const wheel = new TimerWheel();
    const system = System.getInstance();
    const originalScheduler = system.scheduler;
    const originalSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
    const generator = new ThunkGenerator();
    generator.setBaseAddress(0x1000);
    let next = 0x200000;
    const alloc = (size: number) => {
        const ptr = next;
        next += (size + 7) & ~7;
        return ptr;
    };
    const process = {
        memory: { alloc, allocAt: () => undefined, allocSystemBlock: alloc, freeSystemBlock: () => undefined, free: () => undefined },
        dispatcher: {
            registerModule: (_: string, entries: Record<string, ThunkImplementation>) => {
                for (const [name, fn] of Object.entries(entries)) handlers.set(name, fn);
            },
            applyPendingRegistrations: () => undefined,
        },
        thunkGenerator: generator,
        getCurrentMemory: () => memory,
    } as unknown as Process;
    const call = (name: string, ...args: number[]) => handlers.get('MMDevice_' + name)!(context, memory, args);
    Mem.bind(() => memory, (addr, size) => addr > 0 && addr + size <= memory.length);
    Object.defineProperty(globalThis, 'self', {
        configurable: true, value: { postMessage: (message: typeof messages[number]) => messages.push(message) },
    });
    system.scheduler = { timerWheel: wheel, setEvent: (handle: number) => signals.push(handle) } as never;

    try {
        const out = 0x180000;
        const iid = out + 16;
        const device = new MMDevice(process, alloc);
        expect(device.create(CLSID_MMDEVICE_ENUMERATOR, 'a95664d2-9614-4f35-a746-de8db63617e6', out)).toBe(0);
        const enumerator = Mem.readUint32(out)!;
        expect(call('enumerator_EnumAudioEndpoints', enumerator, 0, 1, out)).toBe(0);
        const collection = Mem.readUint32(out)!;
        expect(call('collection_GetCount', collection, out)).toBe(0);
        expect(Mem.readUint32(out)).toBe(1);
        expect(call('collection_Item', collection, 0, out)).toBe(0);
        const endpoint = Mem.readUint32(out)!;
        writeGuidToMem(memory, iid, '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2');
        expect(call('endpoint_Activate', endpoint, iid, 1, 0, out)).toBe(0);
        const client = Mem.readUint32(out)!;
        expect(call('client_GetMixFormat', client, out)).toBe(0);
        const format = Mem.readUint32(out)!;
        expect(Mem.readUint32(format + 4)).toBe(48000);
        const init = generator.getAllStubs().find(stub => stub.functionName.toLowerCase() === 'mmdevice_client_initialize');
        expect(init?.stackCleanupBytes).toBe(36);
        expect(call('client_Initialize', client, 0, 0x40000, 200000, 0, 0, 0, format, 0)).toBe(0);

        writeGuidToMem(memory, iid, 'f294acfc-3146-4483-a7bf-addca7c260e2');
        expect(call('client_GetService', client, iid, out)).toBe(0);
        const render = Mem.readUint32(out)!;
        writeGuidToMem(memory, iid, 'f4b1a599-7266-4319-a8ca-e70acb11e8cd');
        expect(call('client_GetService', client, iid, out)).toBe(0);
        const session = Mem.readUint32(out)!;
        const sessionEvents = out + 48;
        expect(call('session_RegisterAudioSessionNotification', session, sessionEvents)).toBe(0);
        expect(call('render_GetBuffer', render, 600, out)).toBe(0);
        const staging = Mem.readUint32(out)!;
        new DataView(memory.buffer).setFloat32(staging, 0.25, true);
        expect(call('render_GetBuffer', render, 1, out)).toBe(0x88890007);
        expect(call('render_ReleaseBuffer', render, 600, 0)).toBe(0);
        expect(call('client_GetCurrentPadding', client, out)).toBe(0);
        expect(Mem.readUint32(out)).toBe(600);
        expect(call('client_Start', client)).toBe(0x88890014);
        expect(call('client_SetEventHandle', client, 0x1234)).toBe(0);
        expect(call('client_Start', client)).toBe(0);
        expect(signals).toEqual([]);

        const sab = messages.find(message => message.type === 'audio_register')!.payload.sab;
        expect(getCtrl(sab, CTRL_STATE)).toBe(STATE_PLAYING);
        expect(new DataView(sab).getFloat32(CTRL_BLOCK_BYTES, true)).toBe(0.25);
        setCtrl(sab, CTRL_PLAY_CURSOR, 480 * 8);
        wheel.poll(10000000);
        expect(signals).toEqual([0x1234]);
        expect(call('client_GetCurrentPadding', client, out)).toBe(0);
        expect(Mem.readUint32(out)).toBe(120);

        expect(call('session_UnregisterAudioSessionNotification', session, sessionEvents)).toBe(0);
        expect(call('session_Release', session)).toBe(0);
        const saved = device.capture()!;
        const timerState = wheel.captureState();
        device.reset();
        wheel.restoreState(timerState);
        const restored = new MMDevice(process, alloc);
        restored.restore(saved);
        expect(restored.capture()).toEqual(saved);
        expect(call('client_Release', client)).toBe(1);
        expect(call('render_Release', render)).toBe(0);
        expect(messages.at(-1)?.type).toBe('audio_unregister');
        expect(wheel.captureState().entries).toHaveLength(0);
    } finally {
        system.scheduler = originalScheduler;
        Reflect.deleteProperty(globalThis, 'self');
        if (originalSelf) Object.defineProperty(globalThis, 'self', originalSelf);
    }
});
