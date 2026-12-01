import { describe, expect, it, spyOn } from 'bun:test';
import { D3D8DeviceAdapter } from '../../src/worker/backends/webgpu/d3d8/d3d8-device-adapter';
import { D3D8_DEVICE_FIELDS, captureD3D8State, restoreD3D8State } from '../../src/worker/modules/d3d8/savestate';
import {
    d3d8ComRefCounts, devices, resetD3D8SharedState, resourceToDevice, surfaceInfo, textureLevelSurfaces, textureMeta,
} from '../../src/worker/modules/d3d8/shared-state';
import { d3d8SceneState } from '../../src/worker/modules/d3d8/device-lifecycle';
import { d3d8OpenBitmapLocks } from '../../src/worker/modules/d3d8/resources';
import type { BitmapTextureSurface, DirectDrawSurfaceState } from '../../src/worker/modules/ddraw/com-objects';
import { guestMemoryBytes } from '../../src/worker/core/memory/guest-bytes';

const renderer = () => ({ setFfpFilterVocabulary() {}, setGuestRequestedMsaa() {} }) as never;

function texture(w: number, h: number, seed: number): DirectDrawSurfaceState {
    const rgba = new Uint8Array(w * h * 4).map((_, i) => (i * seed) & 255);
    return {
        surfaceType: 'bitmap_texture', width: w, height: h, pitch: w * 4, caps: 0x1000, format: { bpp: 32 }, surfacePtr: 0x500000 + seed * 0x1000,
        rgbaScratch: rgba, contentVersion: seed, d3dFormat: 21, mipMapCount: 1,
    } as unknown as DirectDrawSurfaceState;
}

function scene(): void {
    resetD3D8SharedState();
    const dev = new D3D8DeviceAdapter(renderer(), 640, 480);
    const tex = texture(8, 8, 3);
    const mip = texture(4, 4, 5);
    (tex as { mipSublevels?: DirectDrawSurfaceState[] }).mipSublevels = [mip];
    dev.texSurfaces.set(0x7000, tex);
    dev.textures[0] = tex;
    dev.renderStates[7] = 1;
    dev.textureStates[1] = 4;
    dev.setTransform?.(256, new Float32Array(16).fill(2));
    dev.vbData.set(0x7100, { guestPtr: 0x600000, size: 4096, fvf: 0x144, usage: 8, pool: 0 });
    dev.streamSources[0] = { vb: 0x7100, stride: 28 };
    devices.set(0x8000, dev);
    resourceToDevice.set(0x7000, dev);
    surfaceInfo.set(0x7200, { texturePtr: 0x7000, level: 1, surface: mip, d3dFormat: 21 });
    textureLevelSurfaces.set(0x7000, new Map([[1, 0x7200]]));
    textureMeta.set(0x7000, { width: 8, height: 8, levels: 2, usage: 0, pool: 1, format: 21 });
    d3d8ComRefCounts().set(0x8000, 1).set(0x7000, 2).set(0x7200, 1);
    d3d8SceneState().set(0x8000, false);
}

describe('d3d8 savestate participant', () => {
    it('gives every device field a policy', () => {
        const keys = Object.keys(new D3D8DeviceAdapter(renderer(), 64, 64)).sort();
        expect(keys).toEqual(Object.keys(D3D8_DEVICE_FIELDS).sort());
    });

    it('restores devices, textures, mip links and tables so that a second capture is identical', async () => {
        scene();
        const first = captureD3D8State();
        resetD3D8SharedState();
        await restoreD3D8State(structuredClone(first), async () => ({ renderer: renderer(), backend: undefined as never }));
        const dev = devices.get(0x8000)!;
        expect(dev.textures[0]).toBe(dev.texSurfaces.get(0x7000)!);
        expect(dev.textures[0]!.mipSublevels![0]).toBe(surfaceInfo.get(0x7200)!.surface);
        expect(resourceToDevice.get(0x7000)).toBe(dev);
        const second = captureD3D8State();
        for (const st of first.surfaces) if (st.mode === 'GPU_ONLY') st.mode = 'CPU';
        expect(second).toEqual(first);
    });

    it('decodes split texture pixels from the restored guest storage', async () => {
        resetD3D8SharedState();
        const memory = new Uint8Array(0x4000);
        const guestBytes = spyOn(guestMemoryBytes, 'view').mockReturnValue(memory);
        try {
            const front = new D3D8DeviceAdapter(renderer(), 4, 4, undefined, 'front');
            const desc = { width: 4, height: 4, format: 21, renderTarget: false };
            const texture = front.registerTexture(0x600, desc, 0x200) as BitmapTextureSurface;
            memory.set([61, 43, 29, 255], 0x200);
            front.noteTextureCpuWrite(0x600);
            expect([...texture.rgbaScratch.slice(0, 4)]).not.toEqual([29, 43, 61, 255]);
            devices.set(0x800, front);
            const snapshot = captureD3D8State();

            resetD3D8SharedState();
            await restoreD3D8State(snapshot, async () => ({ renderer: renderer(), backend: undefined as never }));
            const restored = devices.get(0x800)!.texSurfaces.get(0x600)! as BitmapTextureSurface;
            expect([...restored.rgbaScratch.slice(0, 4)]).toEqual([29, 43, 61, 255]);
            expect(restored.contentVersion).toBe(texture.contentVersion);
        } finally {
            guestBytes.mockRestore();
            resetD3D8SharedState();
        }
    });

    it('resolves saved render-target aliases, the back buffer and mip levels by COM pointer', async () => {
        scene();
        const original = devices.get(0x8000)!;
        const target = original.registerTexture(0x7300, { width: 512, height: 256, format: 21, renderTarget: true }, 0);
        original.registerSurfaceAlias(0x7400, 0x7300);
        surfaceInfo.set(0x7400, { texturePtr: 0x7300, level: 0, surface: target, d3dFormat: 21 });
        original.registerSurfaceAlias(0x7500, D3D8DeviceAdapter.BACK_BUFFER_ID);
        surfaceInfo.set(0x7500, { texturePtr: 0, level: 0, surface: original.renderTarget, d3dFormat: 22, role: 'backbuffer' });
        for (const ptr of [0x7300, 0x7400, 0x7500]) resourceToDevice.set(ptr, original);

        const snapshot = captureD3D8State();
        resetD3D8SharedState();
        await restoreD3D8State(snapshot, async () => ({ renderer: renderer(), backend: undefined as never }));
        const dev = devices.get(0x8000)!;
        expect(dev.surfaceById(0x7200)).toBe(surfaceInfo.get(0x7200)!.surface);
        dev.setRenderTargetOverride(0x7400);
        expect(dev.activeRenderTarget).toBe(dev.texSurfaces.get(0x7300)!);
        dev.setRenderTargetOverride(0x7500);
        expect(dev.activeRenderTarget).toBe(dev.renderTarget);
    });

    it('round-trips shaders, their active handles and the next guest handle', async () => {
        scene();
        const dev = devices.get(0x8000)!;
        const decl = new Uint32Array([0x20000000, 0x40020000, 0xffffffff]);
        const vsTokens = new Uint32Array([0xfffe0101, 1, 0xc00f0000, 0x90e40000, 0x0000ffff]);
        const psTokens = new Uint32Array([0xffff0101, 1, 0x800f0000, 0x90e40000, 0x0000ffff]);
        const deleted = dev.createVertexShader(decl, null);
        const vs = dev.createVertexShader(decl, vsTokens);
        const ps = dev.createPixelShader(psTokens);
        const declOnly = dev.createVertexShader(decl, null);
        expect([deleted.hr, vs.hr, ps.hr, declOnly.hr]).toEqual([0, 0, 0, 0]);
        expect(dev.deleteVertexShader(deleted.handle)).toBe(0);
        expect(dev.setVertexShaderHandle(vs.handle)).toBe(0);
        expect(dev.setPixelShader(ps.handle)).toBe(0);
        const saved = structuredClone(captureD3D8State());
        resetD3D8SharedState();
        await restoreD3D8State(saved, async () => ({ renderer: renderer(), backend: undefined as never }));
        const restored = devices.get(0x8000)!;
        expect(restored.shaders.getActiveVs()?.guestHandle).toBe(vs.handle);
        expect(restored.shaders.getActiveVs()?.bytecode).toEqual(vsTokens);
        expect(restored.shaders.getActiveVs()?.compiled).not.toBeNull();
        expect(restored.shaders.getActivePs()?.guestHandle).toBe(ps.handle);
        expect(restored.shaders.getActivePs()?.bytecode).toEqual(psTokens);
        expect(restored.shaders.getVsObject(declOnly.handle)?.bytecode).toBeNull();
        expect(restored.shaders.getVsObject(deleted.handle)).toBeUndefined();
        expect(restored.createVertexShader(decl, null).handle).toBe(declOnly.handle + 2);
    });

    it('refuses inside BeginScene', () => {
        scene();
        d3d8SceneState().set(0x8000, true);
        expect(() => captureD3D8State()).toThrow('inside BeginScene');
    });

    it('refuses while a texture or surface is locked', () => {
        scene();
        d3d8OpenBitmapLocks().set(0x7200, false);
        try {
            expect(() => captureD3D8State()).toThrow('locked');
        } finally {
            d3d8OpenBitmapLocks().clear();
        }
    });

    it('names a GPU-only back buffer whose contents are not kept instead of refusing', () => {
        scene();
        const rt = devices.get(0x8000)!.renderTarget as unknown as Record<string, unknown>;
        Object.assign(rt, { gpuTexture: {}, gpuWrittenVersion: 3, version: 3, cpuSyncedVersion: 1 });
        const s = captureD3D8State();
        expect(s.droppedGpuContents.length).toBe(1);
        expect(s.surfaces[s.droppedGpuContents[0]!]!.surfacePtr).toBe(0);
    });
});
