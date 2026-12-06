import { expect, test } from 'bun:test';
import type { D3D9Device } from '../../src/worker/backends/webgpu/d3d9/d3d9-device';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { D3D_OK, D3DERR_INVALIDCALL, surfaceMeta, textureMeta } from '../../src/worker/modules/d3d9/resource-registry';
import { resourceToDevice } from '../../src/worker/modules/d3d9/shared-state';
import { createSurfaceExports } from '../../src/worker/modules/d3dx9/surfaces';

test('loads file bytes into a texture-backed surface and writes seven info fields', async () => {
    const mem = new Uint8Array(0x1000);
    const view = new DataView(mem.buffer);
    const source = 0x100;
    const info = 0x200;
    const rect = 0x300;
    const surface = 0x400;
    const texture = 0x500;
    const pixels = new Uint8Array(12).fill(0x7f);
    const header = [
        0x20534444, 124, 0x100f, 1, 2, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        32, 0x41, 0, 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000, 0x1000, 0, 0, 0, 0,
        0xffff0000, 0xff112233,
    ];
    header.forEach((v, i) => view.setUint32(source + i * 4, v, true));
    [1, 0, 3, 1].forEach((v, i) => view.setInt32(rect + i * 4, v, true));
    view.setUint32(info + 28, 0xdecafbad, true);
    Mem.bind(() => mem, (addr, size) => addr > 0 && addr + size <= mem.length);
    const device = {
        getTextureLevelPixels: () => ({ data: pixels, pitch: 12, width: 3, height: 1 }),
        setTextureLevelPixels: (_texture: number, _level: number, bytes: Uint8Array) => { pixels.set(bytes); return true; },
    } as unknown as D3D9Device;
    textureMeta.set(texture, { width: 3, height: 1, levels: 1, usage: 0, pool: 1, format: 21 });
    surfaceMeta.set(surface, { width: 3, height: 1, format: 21, usage: 0, pool: 1,
        texturePtr: texture, level: 0, multiSampleType: 0, multiSampleQuality: 0 });
    resourceToDevice.set(texture, device);
    resourceToDevice.set(surface, device);
    const load = createSurfaceExports().D3DXLoadSurfaceFromFileInMemory;
    try {
        expect(await load({} as never, mem, [surface, 0, rect, source, header.length * 4, 0,
            0xffffffff, 0xffff0000, info])).toBe(D3D_OK);
        expect([...pixels]).toEqual([0x7f, 0x7f, 0x7f, 0x7f, 0, 0, 0, 0, 0x33, 0x22, 0x11, 0xff]);
        expect(Array.from({ length: 8 }, (_, i) => view.getUint32(info + i * 4, true)))
            .toEqual([2, 1, 1, 1, 21, 3, 4, 0xdecafbad]);
        view.setInt32(rect + 8, 4, true);
        expect(await load({} as never, mem, [surface, 0, rect, source, header.length * 4, 0, 2, 0, 0]))
            .toBe(D3DERR_INVALIDCALL);
    } finally {
        resourceToDevice.delete(surface);
        resourceToDevice.delete(texture);
        surfaceMeta.delete(surface);
        textureMeta.delete(texture);
    }
});
