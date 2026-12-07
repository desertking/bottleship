import { expect, mock, spyOn, test } from "bun:test";
import { framePacer } from "../../src/worker/core/frame-pacer";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { DirectDrawSurfaceObject, gpuHoldsLatest, type RenderSurface } from "../../src/worker/modules/ddraw/com-objects";
import type { DDrawContext } from "../../src/worker/modules/ddraw/context";
import {
    DDBLT_COLORFILL, DDBLT_KEYSRC, DDBLTFX_OFFSETS, DDSCAPS_3DDEVICE, DDSCAPS_BACKBUFFER, DDSCAPS_PRIMARYSURFACE, DDSCL_NORMAL,
} from "../../src/worker/modules/ddraw/constants";
import { createSurfaceBltFlipExports } from "../../src/worker/modules/ddraw/surface-blt-flip";
import { setAuthorityCpu, setAuthorityGpu } from "../../src/worker/modules/ddraw/surface-sync";
import { runSurfaceTeardownHooks } from "../../src/worker/modules/ddraw/surface-teardown";

function surface(surfacePtr: number, caps: number): RenderSurface {
    return {
        surfaceType: "render_surface",
        mode: "CPU",
        everLocked: true,
        width: 8,
        height: 8,
        pitch: 32,
        format: { flags: 0x40, bpp: 32, rMask: 0xff0000, gMask: 0xff00, bMask: 0xff, aMask: 0 },
        surfacePtr,
        surfacePtrAllocated: true,
        caps,
        gpuTexture: { format: "bgra8unorm" } as GPUTexture,
        version: 0,
        gpuDirty: false,
        lastUploadVersion: -1,
        writeGeneration: 0,
    } as unknown as RenderSurface;
}

function setup() {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const back = surface(0x4000, DDSCAPS_BACKBUFFER | DDSCAPS_3DDEVICE);
    const image = surface(0x3000, 0);
    image.srcColorKey = { low: 0, high: 0 };
    const objects = new Map([[0x6000, back], [0x5000, image]].map(([address, state]) => {
        const object = Object.create(DirectDrawSurfaceObject.prototype);
        object.getState = () => state;
        return [address, object] as const;
    }));
    const executor = {
        clear: mock(() => {}),
        blitWithColorKey: mock(() => {}),
        blitWithShaderCopy: mock(() => {}),
        syncSurfaceToMemory: mock(async () => {}),
        syncSurfaceToMemoryFromScratch: () => false,
        syncSurfaceFromMemory: mock(() => {}),
    };
    const context = {
        backend: { getDevice: () => ({}), getQueue: () => ({}) },
        resourceProvider: { getComObjectByAddress: (address: number) => objects.get(address) },
        process: { getCurrentMemory: () => mem },
        surfaces: { primary: 0 },
        suppressPresent: true,
        cooperative: { flags: DDSCL_NORMAL },
        gdiSurfaceVisible: false,
        executor,
        deferredUploadManager: { uploadImmediate: mock(async () => {}) },
    } as unknown as DDrawContext;
    const blt = createSurfaceBltFlipExports(context).IDirectDrawSurface7_Blt!;
    return { mem, back, image, executor, blt };
}

test("fills and keyed blits onto a D3D-drawn back buffer stay on the GPU", async () => {
    const { mem, back, image, executor, blt } = setup();
    try {
        setAuthorityGpu(back);
        const rect = 0x7000, fx = 0x7100;
        new Int32Array(mem.buffer, rect, 4).set([1, 1, 3, 2]);
        new DataView(mem.buffer).setUint32(fx + DDBLTFX_OFFSETS.fillColor, 0x00ff00, true);
        expect(await blt({ esp: 0 } as never, mem, [0x6000, rect, 0, 0, DDBLT_COLORFILL, fx])).toBe(0);
        expect(executor.clear).toHaveBeenCalledTimes(1);
        expect(executor.syncSurfaceToMemory).not.toHaveBeenCalled();
        expect(gpuHoldsLatest(back)).toBe(true);

        setAuthorityGpu(image);
        expect(await blt({ esp: 0 } as never, mem, [0x6000, rect, 0x5000, 0, DDBLT_KEYSRC, 0])).toBe(0);
        expect(executor.blitWithColorKey).toHaveBeenCalledTimes(1);
        expect(executor.syncSurfaceToMemory).not.toHaveBeenCalled();
        expect(gpuHoldsLatest(back)).toBe(true);
    } finally {
        runSurfaceTeardownHooks(back);
        runSurfaceTeardownHooks(image);
    }
});

test("a back buffer whose CPU copy is current keeps the CPU fill", async () => {
    const { mem, back, executor, blt } = setup();
    try {
        setAuthorityCpu(back);
        const rect = 0x7000, fx = 0x7100;
        new Int32Array(mem.buffer, rect, 4).set([0, 0, 2, 2]);
        new DataView(mem.buffer).setUint32(fx + DDBLTFX_OFFSETS.fillColor, 0x12345678, true);
        expect(await blt({ esp: 0 } as never, mem, [0x6000, rect, 0, 0, DDBLT_COLORFILL, fx])).toBe(0);
        expect(executor.clear).not.toHaveBeenCalled();
        expect(mem[back.surfacePtr]).toBe(0x78);
    } finally {
        runSurfaceTeardownHooks(back);
    }
});

test("the switch sends GPU-drawn back buffers back to the readback path", async () => {
    const { mem, back, executor, blt } = setup();
    const flags = globalThis as { __ddrawGpuAuthoredBltOff?: boolean };
    flags.__ddrawGpuAuthoredBltOff = true;
    try {
        setAuthorityGpu(back);
        const rect = 0x7000, fx = 0x7100;
        new Int32Array(mem.buffer, rect, 4).set([0, 0, 2, 2]);
        new DataView(mem.buffer).setUint32(fx + DDBLTFX_OFFSETS.fillColor, 0x1, true);
        await blt({ esp: 0 } as never, mem, [0x6000, rect, 0, 0, DDBLT_COLORFILL, fx]);
        expect(executor.clear).not.toHaveBeenCalled();
        expect(executor.syncSurfaceToMemory).toHaveBeenCalledTimes(1);
    } finally {
        delete flags.__ddrawGpuAuthoredBltOff;
        runSurfaceTeardownHooks(back);
    }
});

test("a windowed present copies the back buffer into the primary's client rectangle on the GPU", async () => {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const back = surface(0x4000, DDSCAPS_BACKBUFFER | DDSCAPS_3DDEVICE);
    const primary = surface(0x8000, DDSCAPS_PRIMARYSURFACE);
    primary.width = 16;
    primary.height = 16;
    primary.pitch = 64;
    primary.spriteBatchEligible = true;
    back.gpuTexture = { format: "bgra8unorm" } as GPUTexture;
    primary.gpuTexture = { format: "bgra8unorm" } as GPUTexture;
    const objects = new Map([[0x6000, back], [0x9000, primary]].map(([address, state]) => {
        const object = Object.create(DirectDrawSurfaceObject.prototype);
        object.getState = () => state;
        return [address, object] as const;
    }));
    const executor = {
        copySurfaceBlt: mock(() => {}),
        blitWithShaderCopy: mock(() => {}),
        syncSurfaceToMemory: mock(async () => {}),
        syncSurfaceToMemoryFromScratch: () => false,
        syncSurfaceFromMemory: mock(() => {}),
    };
    const present = mock(async () => {});
    const context = {
        backend: { getDevice: () => ({}), getQueue: () => ({}) },
        resourceProvider: { getComObjectByAddress: (address: number) => objects.get(address) },
        process: { getCurrentMemory: () => mem },
        surfaces: { primary: 0x9000 },
        presenter: { present },
        cooperative: { flags: DDSCL_NORMAL },
        gdiSurfaceVisible: false,
        executor,
    } as unknown as DDrawContext;
    const blt = createSurfaceBltFlipExports(context).IDirectDrawSurface7_Blt!;
    const frame = spyOn(framePacer, "waitForFrameSlot").mockResolvedValue(undefined);
    try {
        setAuthorityGpu(primary);
        setAuthorityGpu(back);
        const rect = 0x7000;
        new Int32Array(mem.buffer, rect, 4).set([2, 3, 10, 11]);
        expect(await blt({ esp: 0 } as never, mem, [0x9000, rect, 0x6000, 0, 0, 0])).toBe(0);
        expect(executor.copySurfaceBlt).toHaveBeenCalledTimes(1);
        expect(executor.syncSurfaceToMemory).not.toHaveBeenCalled();
        expect(gpuHoldsLatest(back)).toBe(true);
        expect(gpuHoldsLatest(primary)).toBe(true);
        expect(present).toHaveBeenCalledTimes(1);
    } finally {
        frame.mockRestore();
        runSurfaceTeardownHooks(back);
        runSurfaceTeardownHooks(primary);
    }
});
