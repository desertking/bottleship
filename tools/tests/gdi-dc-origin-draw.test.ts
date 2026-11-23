import { expect, test } from 'bun:test';
import { System } from '../../src/worker/core/system';
import { applyDcOriginToExports, dcDeviceShift, registerPaintingDcStateExports } from '../../src/worker/modules/gdi32/painting-dc-state';
import type { ThunkImplementation } from '../../src/worker/core/thunking/thunk-dispatcher';

test('VCL MoveWindowOrg shifts graphic-control drawing and clip rects into the control', () => {
    const exports: Record<string, ThunkImplementation> = {};
    registerPaintingDcStateExports(exports);
    const hdc = 0x7f01;
    const calls: unknown[] = [];
    const fake = { save: () => calls.push('save'), translate: (x: number, y: number) => calls.push(['t', x, y]), restore: () => calls.push('restore') };
    const gdi = System.getInstance().gdiContext as unknown as { contexts: Map<number, unknown> };
    gdi.contexts.set(hdc, fake);
    exports['Draw'] = (() => { calls.push('draw'); return 1; }) as ThunkImplementation;
    exports['Clip'] = ((_c: unknown, _m: unknown, a: number[]) => { calls.push(['clip', ...a.slice(1, 5)]); return 1; }) as unknown as ThunkImplementation;
    applyDcOriginToExports(exports, ['Draw'], ['Clip']);
    const mem = new Uint8Array(64);
    exports['SetWindowOrgEx']!({} as never, mem, [hdc, -30, -40, 0] as never);
    expect(dcDeviceShift(hdc)).toEqual({ dx: 30, dy: 40 });
    exports['Draw']!({} as never, mem, [hdc] as never);
    exports['Clip']!({} as never, mem, [hdc, 0, 0, 10, 5] as never);
    expect(calls).toEqual(['save', ['t', 30, 40], 'draw', 'restore', ['clip', 30, 40, 40, 45]]);
    exports['SetWindowOrgEx']!({} as never, mem, [hdc, 0, 0, 0] as never);
    expect(dcDeviceShift(hdc)).toBeNull();
    gdi.contexts.delete(hdc);
});

test('SaveDC/RestoreDC carry the window origin with the other DC attributes', () => {
    const exports: Record<string, ThunkImplementation> = {};
    registerPaintingDcStateExports(exports);
    let level = 0;
    exports['SaveDC'] = (() => ++level) as ThunkImplementation;
    exports['RestoreDC'] = (() => { level--; return 1; }) as ThunkImplementation;
    applyDcOriginToExports(exports, []);
    const hdc = 0x7f02;
    const mem = new Uint8Array(64);
    exports['SaveDC']!({} as never, mem, [hdc] as never);
    exports['SetWindowOrgEx']!({} as never, mem, [hdc, -12, -7, 0] as never);
    expect(dcDeviceShift(hdc)).toEqual({ dx: 12, dy: 7 });
    exports['RestoreDC']!({} as never, mem, [hdc, -1] as never);
    expect(dcDeviceShift(hdc)).toBeNull();
});
