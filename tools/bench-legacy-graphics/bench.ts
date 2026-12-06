import { D3D8DeviceAdapter } from "../../src/worker/backends/webgpu/d3d8/d3d8-device-adapter";
import { DDrawWebGPUExecutor } from "../../src/worker/backends/webgpu/ddraw/ddraw-backend-executor";
import { WebGPUBackend } from "../../src/worker/backends/webgpu/webgpu-backend";
import { Logger } from "../../src/worker/core/logger";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import { createRenderTarget } from "../../src/worker/backends/webgpu/shared/surface-factory";
import { createDeviceExports } from "../../src/worker/modules/d3d8/device";
import { devices } from "../../src/worker/modules/d3d8/shared-state";
import { DirectDrawSurfaceObject, type RenderSurface } from "../../src/worker/modules/ddraw/com-objects";
import { DDBLT_KEYSRC, DDSCAPS_PRIMARYSURFACE } from "../../src/worker/modules/ddraw/constants";
import { DDrawPresenter } from "../../src/worker/modules/ddraw/presenter";
import { createSurfaceExports } from "../../src/worker/modules/ddraw/surface";
import { setAuthorityCpu } from "../../src/worker/modules/ddraw/surface-sync";

const mem = new Uint8Array(4 * 1024 * 1024);
const words = new DataView(mem.buffer);
const DEVICE = 0x1000, SRC = 0x2000, DST = 0x3000;
const SRC_BITS = 0x8000, DST_BITS = 0x180000;
const SRC_RECT = 0x4000, DST_RECT = 0x4020, VERTICES = 0x5000;
const W = 320, H = 240;
const thunkContext = { esp: 0 } as never;
const results: Record<string, { us: number[]; hash: string }> = {};
const check = (hr: unknown) => { if (hr !== 0) throw new Error(`unexpected HRESULT ${hr}`); };

function rect(address: number, edges: number[]) {
    edges.forEach((edge, index) => words.setInt32(address + index * 4, edge, true));
}

async function hash(bytes: Uint8Array) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function measure(name: string, count: number, run: () => Promise<number>, pixels: () => Promise<Uint8Array>) {
    await run();
    const us: number[] = [];
    for (let i = 0; i < 7; i++) us.push(await run() * 1000 / count);
    results[name] = { us, hash: await hash(await pixels()) };
}

async function bltCases() {
    for (const [name, bpp, pad, key, srcRect, dstRect] of [
        ["Blt RGB565 640x480", 16, 0, false, null, null],
        ["Blt XRGB8888 640x480", 32, 0, false, null, null],
        ["Blt RGB565 padded/clipped", 16, 32, false, [10, 20, 610, 440], [-12, 90, 588, 510]],
        ["Blt RGB565 keyed/clipped sprite", 16, 32, true, [20, 20, 84, 84], [-5, 10, 59, 74]],
        ["Blt XRGB8888 keyed", 32, 0, true, null, null],
        ["Blt RGB565 stretched", 16, 0, false, [0, 0, 320, 240], null],
        ["Blt RGB565 keyed/clipped to primary", 16, 32, true, [20, 20, 84, 84], [-5, 10, 59, 74]],
    ] as const) {
        const bytes = bpp / 8;
        const width = 640, height = 480, pitch = width * bytes + pad;
        const format = bpp === 16 ? { bpp, rMask: 0xf800, gMask: 0x7e0, bMask: 0x1f, aMask: 0 }
            : { bpp, rMask: 0xff0000, gMask: 0xff00, bMask: 0xff, aMask: 0 };
        const primary = name.endsWith("primary");
        const make = (surfacePtr: number, caps = 0x40) => {
            const state = { surfaceType: "render_surface", mode: "CPU", width, height, pitch, caps,
                surfacePtr, format, version: 0, lastUploadVersion: 0, srcColorKey: { low: 0, high: 0 } };
            return Object.assign(Object.create(DirectDrawSurfaceObject.prototype), { getState: () => state });
        };
        const src = make(SRC_BITS), dst = make(DST_BITS, primary ? DDSCAPS_PRIMARYSURFACE : undefined);
        const presenter = new DDrawPresenter({ getCurrentMemory: () => mem } as never);
        let refresh: (() => void) | undefined;
        let committed: Uint8Array | undefined;
        presenter.presentClock = {
            now: () => 0,
            onRefresh: callback => { refresh = callback; return () => { refresh = undefined; }; },
            setTimer: () => () => {},
        };
        // Use the actual commit latch. Capture its bytes instead of measuring a refresh
        // or starting the XRGB/RGB565 scanout conversion in the middle of the batch.
        Object.assign(presenter, { drawFrame: async (_surface: unknown, _options: unknown, bytes: Uint8Array) => {
            committed = bytes.slice(0, pitch * height);
        } });
        const dd = createSurfaceExports({
            surfaces: primary ? { primary: DST } : {},
            presenter,
            resourceProvider: { getComObjectByAddress: (p: number) => p === SRC ? src : p === DST ? dst : null },
        } as never);
        const blt = dd.IDirectDrawSurface_Blt;
        for (let i = 0; i < pitch * height; i++) {
            mem[SRC_BITS + i] = key && (Math.floor(i / (bytes * 7)) % 4 === 0) ? 0 : (i * 37 + (i >>> 7)) & 255;
        }
        const pixels = mem.subarray(DST_BITS, DST_BITS + pitch * height);
        pixels.fill(0x55);
        if (srcRect) rect(SRC_RECT, [...srcRect]);
        if (dstRect) rect(DST_RECT, [...dstRect]);
        const args = [DST, dstRect ? DST_RECT : 0, SRC, srcRect ? SRC_RECT : 0, key ? DDBLT_KEYSRC : 0, 0];
        const count = name.includes("sprite") ? 4096 : 200;
        await measure(name, count, async () => {
            const start = performance.now();
            if (primary) {
                for (let i = 0; i < count; i++) check(await blt(thunkContext, mem, args));
            } else {
                for (let i = 0; i < count; i++) check(blt(thunkContext, mem, args));
            }
            const elapsed = performance.now() - start;
            refresh?.();
            return elapsed;
        }, async () => {
            if (!primary) return pixels;
            if (!committed || committed.some((byte, i) => byte !== pixels[i])) throw new Error("primary commit differs from Blt output");
            return committed;
        });
    }
}

async function readPixels(device: GPUDevice, texture: GPUTexture): Promise<Uint8Array> {
    const pitch = Math.ceil(W * 4 / 256) * 256;
    const buffer = device.createBuffer({ size: pitch * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: pitch }, [W, H]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const pixels = new Uint8Array(W * H * 4);
    const mapped = new Uint8Array(buffer.getMappedRange());
    for (let y = 0; y < H; y++) pixels.set(mapped.subarray(y * pitch, y * pitch + W * 4), y * W * 4);
    buffer.unmap();
    buffer.destroy();
    if (new Set(new Uint32Array(pixels.buffer)).size < 2) throw new Error("frame contains only one color");
    return pixels;
}

async function d3dCases() {
    const backend = new WebGPUBackend();
    let adapter: D3D8DeviceAdapter;
    System.getInstance = () => ({
        process: { getCurrentMemory: () => mem, getModule: () => undefined },
        services: { render: { getBackend: () => backend, getActive: () => adapter, notifyPresent: () => {} } },
        gdiContext: { getOverlayCanvas: () => null },
        videoRouting: { resolvePlanePlan: () => ({ onScreen: false }) },
    } as unknown as System);
    await backend.initialize(new OffscreenCanvas(W, H));
    const device = backend.getDevice()!;
    const errors: string[] = [];
    device.addEventListener("uncapturederror", event => errors.push((event as GPUUncapturedErrorEvent).error.message));
    // Keep the swap image available for inspection after each timed batch.
    const output = device.createTexture({ size: [W, H], format: backend.getFormat()!,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    backend.getContext = () => ({ getCurrentTexture: () => output } as GPUCanvasContext);
    const renderer = new DDrawWebGPUExecutor(backend);
    adapter = new D3D8DeviceAdapter(renderer, W, H, backend);
    Object.assign(adapter, { presentInterval: 0, presentCount: 20 });
    devices.set(DEVICE, adapter);
    const api = createDeviceExports();
    const present = (args: number[]) => api.IDirect3DDevice8_Present(thunkContext, mem, args);
    const draw = api.IDirect3DDevice8_DrawPrimitiveUP;
    const full = [DEVICE, 0, 0, 0, 0];
    const pixels = () => readPixels(device, output);
    const rt: RenderSurface = adapter.renderTarget;
    adapter.setFVF(0x44); // XYZRHW | DIFFUSE
    adapter.renderStates[22] = 1; // CULL_NONE
    adapter.renderStates[137] = 0; // LIGHTING
    const drawsPerFrame = 64, frames = 10;
    const quads = (programmable: boolean) => Array.from({ length: drawsPerFrame }, (_, i) => {
        const x = 5 + (i % 8) * 35, y = 5 + (i >>> 3) * 24;
        const color = (0xff0650ae + i * 0x030107) >>> 0;
        const stride = programmable ? 16 : 20;
        const data = new Uint8Array(4 * stride);
        const view = new DataView(data.buffer);
        [[x, y], [x + 31, y], [x, y + 21], [x + 31, y + 21]].forEach(([vx, vy], j) => {
            const p = j * stride;
            view.setFloat32(p, programmable ? vx * 2 / W - 1 : vx, true);
            view.setFloat32(p + 4, programmable ? 1 - vy * 2 / H : vy, true);
            view.setFloat32(p + 8, 0.5, true);
            if (!programmable) view.setFloat32(p + 12, 1, true);
            view.setUint32(p + stride - 4, color, true);
        });
        return data;
    });
    const measureDraw = async (label: string, programmable: boolean, type: number) => {
        const data = quads(programmable);
        if (type === 6) for (const quad of data) {
            const stride = quad.length / 4;
            const third = quad.slice(2 * stride, 3 * stride);
            quad.copyWithin(2 * stride, 3 * stride);
            quad.set(third, 3 * stride);
        }
        const args = [DEVICE, type, 2, VERTICES, data[0].length / 4];
        await measure(label, drawsPerFrame * frames, async () => {
            let elapsed = 0;
            for (let frame = 0; frame < frames; frame++) {
                adapter.clear(1, 0xff112233, 1, 0);
                const start = performance.now();
                for (const quad of data) {
                    mem.set(quad, VERTICES);
                    check(draw(thunkContext, mem, args));
                }
                elapsed += performance.now() - start;
                check(await present(full));
                await device.queue.onSubmittedWorkDone();
            }
            return elapsed;
        }, pixels);
    };
    await measureDraw("DrawPrimitiveUP FFP strip", false, 5);
    {
        const n = 96, stride = 16;
        adapter.setFVF(0x42);
        for (const s of [2, 3, 256]) adapter.setTransform(s, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
        const strips = Array.from({ length: 16 }, (_, k) => {
            const data = new Uint8Array(n * stride);
            const view = new DataView(data.buffer);
            for (let j = 0; j < n; j++) {
                const x = -0.95 + (j >> 1) * (1.9 / (n / 2)), y = 0.9 - k * 0.11 - (j & 1) * 0.08;
                view.setFloat32(j * stride, x, true);
                view.setFloat32(j * stride + 4, y, true);
                view.setFloat32(j * stride + 8, 0.5, true);
                view.setUint32(j * stride + 12, (0xff204080 + k * 0x0a0b0c) >>> 0, true);
            }
            return data;
        });
        await measure("DrawPrimitiveUP FFP 96-vertex strip", strips.length * frames, async () => {
            let elapsed = 0;
            for (let frame = 0; frame < frames; frame++) {
                adapter.clear(1, 0xff112233, 1, 0);
                const start = performance.now();
                for (const strip of strips) {
                    mem.set(strip, VERTICES);
                    check(draw(thunkContext, mem, [DEVICE, 5, n - 2, VERTICES, stride]));
                }
                elapsed += performance.now() - start;
                check(await present(full));
                await device.queue.onSubmittedWorkDone();
            }
            return elapsed;
        }, pixels);
        adapter.setFVF(0x44);
    }

    const shaderWords = new Uint32Array(mem.buffer);
    shaderWords.set([0x20000000, 0x40020000, 0x40040005, 0xffffffff], 0x6000 / 4);
    // vs_1_1: mov oPos, v0; mov oD0, v5.
    shaderWords.set([0xfffe0101, 1, 0x400f0000, 0x10e40000, 1, 0x500f0000, 0x10e40005, 0xffff], 0x6100 / 4);
    const vs = adapter.shaders.createVertexShader(0x6000, 0x6100, mem);
    check(vs.hr);
    check(adapter.setVertexShaderHandle(vs.handle));
    // The baseline UP entry checks FVF even with a compiled VS active. Seed the
    // fallback field to exercise the existing programmable path in both builds.
    adapter.fvf = 0x42;
    await measureDraw("DrawPrimitiveUP programmable strip", true, 5);
    await measureDraw("DrawPrimitiveUP programmable fan", true, 6);
    adapter.setFVF(0x44);

    rect(SRC_RECT, [9, 12, 300, 220]);
    rect(DST_RECT, [-8, 14, 280, 225]);
    await measure("Present GPU pending draw + moving clip", frames, async () => {
        let elapsed = 0;
        const args = [DEVICE, SRC_RECT, DST_RECT, 0, 0];
        const data = quads(false);
        for (let frame = 0; frame < frames; frame++) {
            const x = frame % 2 ? -8 : 12;
            rect(DST_RECT, [x, 14, x + 288, 225]);
            adapter.clear(1, 0xff112233, 1, 0);
            for (const quad of data) {
                mem.set(quad, VERTICES);
                check(draw(thunkContext, mem, [DEVICE, 5, 2, VERTICES, 20]));
            }
            const start = performance.now();
            check(await present(args));
            elapsed += performance.now() - start;
            await device.queue.onSubmittedWorkDone();
        }
        return elapsed;
    }, pixels);
    const count = 24;
    for (const [name, args] of [
        ["Present GPU full", full],
        ["Present GPU clipped/stretch", [DEVICE, SRC_RECT, DST_RECT, 0, 0]],
    ] as const) {
        await measure(name, count, async () => {
            let elapsed = 0;
            for (let i = 0; i < count; i++) {
                const start = performance.now();
                check(await present(args));
                elapsed += performance.now() - start;
                await device.queue.onSubmittedWorkDone();
            }
            return elapsed;
        }, pixels);
    }

    const gpuSrc = createRenderTarget(W, H);
    const gpuDst = createRenderTarget(W, H);
    // GPU-only surfaces still have a reserved guest address in DirectDraw.
    gpuSrc.surfacePtr = SRC_BITS;
    gpuDst.surfacePtr = DST_BITS;
    renderer.clear(gpuSrc, 1, 0xff7744bb, 1, 0);
    renderer.clear(gpuDst, 1, 0xff334422, 1, 0);
    const gpuObjects = [gpuSrc, gpuDst].map(state =>
        Object.assign(Object.create(DirectDrawSurfaceObject.prototype), { getState: () => state }));
    const gpuBlt = createSurfaceExports({
        backend, executor: renderer, surfaces: {},
        resourceProvider: { getComObjectByAddress: (addr: number) => addr === SRC ? gpuObjects[0] : gpuObjects[1] },
    } as never).IDirectDrawSurface_Blt;
    rect(SRC_RECT, [0, 0, 32, 32]);
    rect(DST_RECT, [20, 20, 52, 52]);
    const copies = 128;
    await measure("Blt GPU XRGB8888 subrect", copies, async () => {
        // Leave a destination clear pending so the first copy must follow it.
        renderer.clear(gpuDst, 1, 0xff334422, 1, 0);
        const start = performance.now();
        for (let i = 0; i < copies; i++) {
            check(gpuBlt(thunkContext, mem, [DST, DST_RECT, SRC, SRC_RECT, 0, 0]));
        }
        renderer.flush(); // Charge the submit at the batch boundary to Blt.
        const elapsed = performance.now() - start;
        await device.queue.onSubmittedWorkDone();
        return elapsed;
    }, () => readPixels(device, gpuDst.gpuTexture!));

    // CPU-written backbuffer with different data in two halves, uploaded every frame.
    rt.surfacePtr = SRC_BITS;
    for (let i = 0; i < W * H; i++) words.setUint32(SRC_BITS + i * 4, i < W * H / 2 ? 0xff349823 : 0xffcd248b, true);
    await measure("Present CPU XRGB8888", count, async () => {
        let elapsed = 0;
        for (let i = 0; i < count; i++) {
            setAuthorityCpu(rt);
            const start = performance.now();
            check(await present(full));
            elapsed += performance.now() - start;
            await device.queue.onSubmittedWorkDone();
        }
        return elapsed;
    }, pixels);
    if (errors.length) throw new Error(errors.join("\n"));
}

Logger.setGlobalEnabled(false);
if (location.search.includes("cpuup")) (globalThis as { __d3dUpCpuConvert?: boolean }).__d3dUpCpuConvert = true;
Mem.bind(() => mem);
try {
    await bltCases();
    await d3dCases();
    await fetch("/result", { method: "POST", body: JSON.stringify(results) });
} catch (error) {
    await fetch("/result", { method: "POST", body: JSON.stringify({ error: String(error), stack: (error as Error).stack }) });
}
