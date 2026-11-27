import {expect, test} from 'bun:test';
import '../../src/worker/modules/user32/index';
import {System} from '../../src/worker/core/system';
import type {Process} from '../../src/worker/core/process';
import type {X86Context} from '../../src/worker/core/thunking/thunk-dispatcher';
import {createMessageExports} from '../../src/worker/modules/user32/message';
import {purgeControlState, windows, type WindowInfo} from '../../src/worker/modules/user32/shared-state';

test('CB_SHOWDROPDOWN sent to a subclassed combo invokes its guest procedure', () => {
    const hwnd = 0x17420;
    const wndProc = 0x450000;
    const msg = 0x014f;
    const mem = new Uint8Array(1024);
    const sent: number[][] = [];
    const system = System.getInstance();
    const process = system.process;
    windows.set(hwnd, {
        handle: hwnd, wndProc, visible: true, style: 0x50000003, title: '',
        x: 0, y: 0, width: 100, height: 22, children: [],
        isSystemControl: true, systemControlClass: 'ComboBox', wndProcSubclassed: true,
    } as WindowInfo);
    system.process = {dispatcher: {callbackManager: {
        getStubPoolRange: () => ({base: 0x700000, end: 0x710000}),
        saveSuspendedThunkContext: () => 1,
        invokeCallback: (address: number, args: number[]) => {
            sent.push([address, ...args]);
            return {callbackId: 2};
        },
    }}} as unknown as Process;
    new DataView(mem.buffer).setUint32(32, 0x400000, true);
    try {
        const send = createMessageExports().SendMessageA!;
        const result = send({esp: 32} as X86Context, mem, [hwnd, msg, 0, 0]);
        expect(result).toMatchObject({suspendedForCallback: true, callbackId: 2, stackCleanup: 16});
        expect(sent).toEqual([[wndProc, hwnd, msg, 0, 0]]);
    } finally {
        windows.delete(hwnd);
        purgeControlState(hwnd);
        system.process = process;
    }
});
