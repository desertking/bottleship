import { expect, mock, spyOn, test } from "bun:test";
import { framePacer } from "../../src/worker/core/frame-pacer";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { DirectDrawSurfaceObject, type RenderSurface } from "../../src/worker/modules/ddraw/com-objects";
import type { DDrawContext } from "../../src/worker/modules/ddraw/context";
import {
    DDBLT_WAIT, DDSCAPS_PRIMARYSURFACE, DDSCL_EXCLUSIVE, DDSCL_FULLSCREEN, DDSCL_NORMAL,
} from "../../src/worker/modules/ddraw/constants";
import { createSurfaceBltFlipExports } from "../../src/worker/modules/ddraw/surface-blt-flip";
import { awaitInflightPrefetch, pumpReadbackPrefetch } from "../../src/worker/modules/ddraw/surface-readback-prefetch";
import { markCpuSyncedFromGpu, setAuthorityGpu } from "../../src/worker/modules/ddraw/surface-sync";
import { runSurfaceTeardownHooks } from "../../src/worker/modules/ddraw/surface-teardown";

function surface(surfacePtr: number, caps: number): RenderSurface {
    return {
        surfaceType: "render_surface",
        mode: "CPU",
        everLocked: true,
        width: 4,
        height: 4,
        pitch: 16,
        format: { flags: 0x40, bpp: 32, rMask: 0xff0000, gMask: 0xff00, bMask: 0xff, aMask: 0 },
        surfacePtr,
        surfacePtrAllocated: true,
        caps,
        gpuTexture: {} as GPUTexture,
        version: 0,
        gpuDirty: false,
        lastUploadVersion: -1,
        writeGeneration: 0,
    } as unknown as RenderSurface;
}

test("full CPU Blts to primary use the source prefetched after the last GPU write", async () => {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const source = surface(0x3000, 0);
    const primary = surface(0x4000, DDSCAPS_PRIMARYSURFACE);
    const srcCom = 0x5000;
    const dstCom = 0x6000;
    const objects = new Map([ [srcCom, source], [dstCom, primary] ].map(([address, state]) => {
        const object = Object.create(DirectDrawSurfaceObject.prototype);
        object.getState = () => state;
        return [address, object] as const;
    }));
    let requested = 0;
    const context = {
        resourceProvider: { getComObjectByAddress: (address: number) => objects.get(address) },
        surfaces: { primary: dstCom },
        suppressPresent: true,
        gdiSurfaceVisible: false,
        executor: {
            syncSurfaceToMemoryFromScratch: () => false,
            async syncSurfaceToMemory(state: RenderSurface) {
                expect(state).toBe(source);
                if (await awaitInflightPrefetch(state)) return;
                requested++;
                mem.fill(0x28, state.surfacePtr, state.surfacePtr + 64);
                markCpuSyncedFromGpu(state);
            },
        },
    } as unknown as DDrawContext;
    const blt = createSurfaceBltFlipExports(context).IDirectDrawSurface7_Blt!;
    const present = spyOn(framePacer, "waitForFrameSlot").mockResolvedValue(undefined);
    const copy = () => blt({ esp: 0 } as never, mem, [dstCom, 0, srcCom, 0, DDBLT_WAIT, 0]);
    const dst = () => mem.slice(primary.surfacePtr, primary.surfacePtr + 64);
    try {
        setAuthorityGpu(source);
        expect(await copy()).toBe(0);
        expect(requested).toBe(1);
        expect(dst()).toEqual(new Uint8Array(64).fill(0x28));

        setAuthorityGpu(source);
        const done = Promise.withResolvers<void>();
        let prefetched = 0;
        pumpReadbackPrefetch(async state => {
            expect(state).toBe(source);
            prefetched++;
            await done.promise;
            mem.fill(0x49, state.surfacePtr, state.surfacePtr + 64);
            return markCpuSyncedFromGpu(state);
        });
        expect(prefetched).toBe(1);
        const copied = copy();
        done.resolve();
        expect(await copied).toBe(0);
        expect(requested).toBe(1);
        expect(dst()).toEqual(new Uint8Array(64).fill(0x49));
    } finally {
        runSurfaceTeardownHooks(source);
        runSurfaceTeardownHooks(primary);
        present.mockRestore();
    }
});

test("a full exclusive primary Blt with WAIT commits before parking for a fresh refresh", async () => {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const source = surface(0x3000, 0);
    source.gpuTexture = undefined;
    const primary = surface(0x4000, DDSCAPS_PRIMARYSURFACE);
    primary.gpuTexture = undefined;
    const srcCom = 0x5000;
    const dstCom = 0x6000;
    const objects = new Map([[srcCom, source], [dstCom, primary]].map(([address, state]) => {
        const object = Object.create(DirectDrawSurfaceObject.prototype);
        object.getState = () => state;
        return [address, object] as const;
    }));
    const present = mock(async () => {});
    const context = {
        resourceProvider: { getComObjectByAddress: (address: number) => objects.get(address) },
        surfaces: { primary: dstCom },
        presenter: { present },
        cooperative: { flags: DDSCL_EXCLUSIVE | DDSCL_FULLSCREEN },
        gdiSurfaceVisible: false,
    } as unknown as DDrawContext;
    const blt = createSurfaceBltFlipExports(context).IDirectDrawSurface7_Blt!;
    const copy = (rect: number, flags: number) =>
        blt({ esp: 0 } as never, mem, [dstCom, rect, srcCom, 0, flags, 0]);
    const edge = Promise.withResolvers<void>();
    const fresh = spyOn(framePacer, "waitForNextRefresh").mockReturnValue(edge.promise);
    const batched = spyOn(framePacer, "waitForFrameSlot").mockResolvedValue(undefined);
    const partial = 0x7000;
    new Int32Array(mem.buffer, partial, 4).set([0, 0, 2, 2]);
    try {
        const pending = Promise.resolve(copy(0, DDBLT_WAIT));
        expect(present).toHaveBeenCalledTimes(1);
        expect(fresh).toHaveBeenCalledTimes(1);
        expect(batched).not.toHaveBeenCalled();
        const returned = await Promise.race([pending, Promise.resolve("parked")]);
        expect(returned).toBe("parked");
        edge.resolve();
        expect(await pending).toBe(0);

        expect(await copy(partial, DDBLT_WAIT)).toBe(0);
        expect(await copy(0, 0)).toBe(0);
        context.cooperative.flags = DDSCL_NORMAL;
        expect(await copy(0, DDBLT_WAIT)).toBe(0);
        expect(fresh).toHaveBeenCalledTimes(1);
        expect(batched).toHaveBeenCalledTimes(3);
    } finally {
        edge.resolve();
        fresh.mockRestore();
        batched.mockRestore();
        runSurfaceTeardownHooks(source);
        runSurfaceTeardownHooks(primary);
    }
});
