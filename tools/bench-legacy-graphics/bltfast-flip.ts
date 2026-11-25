import { DDrawWebGPUExecutor } from "../../src/worker/backends/webgpu/ddraw/ddraw-backend-executor";
import { WebGPUBackend } from "../../src/worker/backends/webgpu/webgpu-backend";
import { framePacer } from "../../src/worker/core/frame-pacer";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import { DirectDrawSurfaceObject, type RenderSurface } from "../../src/worker/modules/ddraw/com-objects";
import { DDBLTFAST_SRCCOLORKEY, DDSCAPS_BACKBUFFER, DDSCAPS_FLIP, DDSCAPS_PRIMARYSURFACE } from "../../src/worker/modules/ddraw/constants";
import type { DDrawContext } from "../../src/worker/modules/ddraw/context";
import { DeferredUploadManager } from "../../src/worker/modules/ddraw/deferred-upload-manager";
import { DDrawPresenter } from "../../src/worker/modules/ddraw/presenter";
import { createSurfaceExports } from "../../src/worker/modules/ddraw/surface";
import { setAuthorityCpu, setAuthorityGpu } from "../../src/worker/modules/ddraw/surface-sync";

const WIDTH = 800, HEIGHT = 600;
const DRAW_COUNT = 192, FRAME_COUNT = 12;
const FRONT = 0x1000, BACK = 0x1100, ATLAS = 0x1200, ATLAS2 = 0x1300, RECT = 0x2000;
const mem = new Uint8Array(7 * 1024 * 1024);
const words = new DataView(mem.buffer);
const RGB565 = { flags: 0x40, bpp: 16, rMask: 0xf800, gMask: 0x7e0, bMask: 0x1f, aMask: 0 };
const XRGB = { flags: 0x40, bpp: 32, rMask: 0xff0000, gMask: 0xff00, bMask: 0xff, aMask: 0 };
const RGB888 = { ...XRGB, bpp: 24 };
const backend = new WebGPUBackend();
let context: DDrawContext;
let active: unknown;
let presents = 0;
const processMemory = { getCurrentMemory: () => mem, getModule: (name: string) => name === "ddraw" ? { context } : undefined };
System.getInstance = () => ({
    process: processMemory, get ddrawContext() { return context; },
    gdiContext: { getOverlayCanvas: () => null, getHDCBySurface: () => undefined },
    services: { render: { getBackend: () => backend, getActive: () => active, setActive: (value: unknown) => { active = value; },
        notifyPresent: () => { presents++; } } },
    videoRouting: { resolvePlanePlan: () => ({ onScreen: false }) },
} as unknown as System);
framePacer.waitForPresentInterval = async () => {};
Mem.bind(() => mem);
await backend.initialize(new OffscreenCanvas(WIDTH, HEIGHT));
const device = backend.getDevice()!;
const queue = device.queue;
const errors: string[] = [];
device.addEventListener("uncapturederror", event => errors.push((event as GPUUncapturedErrorEvent).error.message));
const output = device.createTexture({ size: [WIDTH, HEIGHT], format: backend.getFormat()!,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
backend.getContext = () => ({ getCurrentTexture: () => output }) as GPUCanvasContext;

let submits = 0, uploads = 0, uniformWrites = 0;
const realSubmit = queue.submit.bind(queue);
const realWriteTexture = queue.writeTexture.bind(queue);
const realWriteBuffer = queue.writeBuffer.bind(queue);
queue.submit = (...args) => { submits++; realSubmit(...args); };
queue.writeTexture = (...args) => { uploads++; realWriteTexture(...args); };
queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>) => { uniformWrites++; realWriteBuffer(...args); };

async function pixels(): Promise<Uint8Array<ArrayBuffer>> {
    const pitch = Math.ceil(WIDTH * 4 / 256) * 256;
    const buffer = device.createBuffer({ size: pitch * HEIGHT, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: output }, { buffer, bytesPerRow: pitch }, [WIDTH, HEIGHT]);
    queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const bytes = new Uint8Array(WIDTH * HEIGHT * 4);
    for (let y = 0; y < HEIGHT; y++) bytes.set(mapped.subarray(y * pitch, y * pitch + WIDTH * 4), y * WIDTH * 4);
    buffer.unmap();
    buffer.destroy();
    return bytes;
}

const results: Record<string, unknown> = {};
async function run(name: string, format: typeof RGB565, hud: boolean, sprites: boolean) {
    const renderer = new DDrawWebGPUExecutor(backend);
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
    const make = (ptr: number, caps: number, attachedSurfaceAddr: number, width: number, height: number, withTexture: boolean): RenderSurface => {
        const gpuTexture = withTexture ? device.createTexture({ size: [width, height], format: backend.getFormat()!, usage }) : undefined;
        return { surfaceType: "render_surface", mode: hud && withTexture ? "GPU_ONLY" : "CPU",
            width, height, pitch: width * format.bpp / 8 + (caps === 0 && format.bpp === 24 ? 5 : 0), caps, format, surfacePtr: ptr, surfacePtrAllocated: true,
            spriteBatchEligible: true, implicitChainMember: caps === (DDSCAPS_BACKBUFFER | DDSCAPS_FLIP),
            attachedSurfaceAddr, version: 0, lastUploadVersion: -1, everLocked: false, gpuDirty: true,
            writeGeneration: 0, gpuTexture, gpuTextureView: gpuTexture?.createView(), gpuTextureFormat: gpuTexture?.format };
    };
    const front = make(0x10000, DDSCAPS_PRIMARYSURFACE | DDSCAPS_FLIP, BACK, WIDTH, HEIGHT, true);
    const back = make(0x210000, DDSCAPS_BACKBUFFER | DDSCAPS_FLIP, FRONT, WIDTH, HEIGHT, true);
    if (format.bpp === 24 && !sprites) front.srcColorKey = { low: 0, high: 0 };
    const atlas = make(0x410000, 0, 0, 128, 128, false);
    const atlas2 = make(0x510000, 0, 0, 137, 129, false);
    for (const [index, source] of [atlas, atlas2].entries()) {
        const key = format.bpp === 16 ? 0xf81f : 0xff00ff;
        source.srcColorKey = { low: key, high: key };
        for (let y = 0; y < source.height; y++) {
            for (let x = 0; x < source.width; x++) {
                const color = (x + y * 3) % 7 < 3 ? key :
                    format.bpp === 16 ? ((x * 13 + y * 27) & 0xffde) : (x * 0x10301 + y * 17 + index * 0x3311);
                const ptr = source.surfacePtr + y * source.pitch + x * format.bpp / 8;
                if (format.bpp === 16) words.setUint16(ptr, color, true);
                else if (format.bpp === 32) words.setUint32(ptr, 0xff000000 | color, true);
                else {
                    mem[ptr] = color;
                    mem[ptr + 1] = color >>> 8;
                    mem[ptr + 2] = color >>> 16;
                }
            }
        }
        setAuthorityCpu(source);
    }
    const presenter = new DDrawPresenter(processMemory as never);
    const objects = new Map([
        [FRONT, front], [BACK, back], [ATLAS, atlas], [ATLAS2, atlas2],
    ].map(([address, surface], index) => [address, Object.create(DirectDrawSurfaceObject.prototype, {
        getState: { value: () => surface }, handle: { value: index + 1 },
    })]));
    context = {
        surfaces: { primary: FRONT, backBuffer: BACK }, backend, executor: renderer, presenter,
        deferredUploadManager: new DeferredUploadManager(),
        resourceProvider: { getComObjectByAddress: (address: number) => objects.get(address),
            unregisterSurfacePtr: () => {}, registerSurfacePtr: () => {} },
    } as unknown as DDrawContext;
    const exports = createSurfaceExports(context);
    const thunk = { esp: 0 } as never;
    const bltFast = exports.IDirectDrawSurface_BltFast;
    const flip = exports.IDirectDrawSurface_Flip;
    const flipArgs = [FRONT, 0, 0], spriteArgs = [BACK, 0, 0, ATLAS, RECT, DDBLTFAST_SRCCOLORKEY];
    const spriteUs: number[] = [], flipUs: number[] = [], frameUs: number[] = [];
    const executorStats = (renderer as unknown as { renderStats: { blits: number; blitPasses: number } }).renderStats;
    let drawSubmits = 0, drawUploads = 0, bufferWrites = 0, blitPasses = 0;
    for (let trial = -1; trial < 7; trial++) {
        let drawMs = 0, flipMs = 0;
        const before = { submits, uploads, uniformWrites, presents, blitPasses: executorStats.blitPasses };
        for (let frame = 0; frame < FRAME_COUNT; frame++) {
            if (hud) {
                const encoder = device.createCommandEncoder();
                encoder.beginRenderPass({ colorAttachments: [{ view: back.gpuTextureView!,
                    clearValue: [0.2, 0.4, 0.6, 1], loadOp: "clear", storeOp: "store" }] }).end();
                realSubmit([encoder.finish()]);
                setAuthorityGpu(back);
            } else {
                mem.fill(frame % 2 ? 0xb4 : 0x21, back.surfacePtr, back.surfacePtr + back.height * back.pitch);
                if (front.srcColorKey) {
                    mem.fill(0, back.surfacePtr + 3 * back.pitch, back.surfacePtr + 9 * back.pitch);
                    for (let x = 0; x < WIDTH; x++) mem[back.surfacePtr + 4 * back.pitch + x * 3 + 2] = 0xb4;
                }
                setAuthorityCpu(back);
            }

            const started = performance.now();
            if (sprites) {
                for (let i = 0; i < DRAW_COUNT; i++) {
                    const sx = i * 11 % 101, sy = i * 7 % 101;
                    words.setInt32(RECT, sx, true); words.setInt32(RECT + 4, sy, true);
                    words.setInt32(RECT + 8, sx + 23, true); words.setInt32(RECT + 12, sy + 17, true);
                    spriteArgs[3] = format.bpp === 24 && i % 2 !== 0 ? ATLAS2 : ATLAS;
                    spriteArgs[1] = !hud && i % 31 === 0 ? WIDTH - 13 : i * 13 % 397 + frame;
                    spriteArgs[2] = !hud && i % 29 === 0 ? HEIGHT - 10 : i * 19 % 321;
                    const hr = bltFast(thunk, mem, spriteArgs);
                    if (hr !== 0 && await hr !== 0) throw new Error(`BltFast failed: ${hr}`);
                }
            }
            const flipStart = performance.now();
            if (await flip(thunk, mem, flipArgs) !== 0) throw new Error("Flip failed");
            const flipEnd = performance.now();
            drawMs += flipStart - started;
            flipMs += flipEnd - flipStart;
            await queue.onSubmittedWorkDone();
        }
        if (presents - before.presents !== FRAME_COUNT) throw new Error(`Expected one present per flip, got ${presents - before.presents}`);
        if (trial >= 0) {
            drawSubmits = (submits - before.submits) / FRAME_COUNT;
            drawUploads = (uploads - before.uploads) / FRAME_COUNT;
            bufferWrites = (uniformWrites - before.uniformWrites) / FRAME_COUNT;
            blitPasses = (executorStats.blitPasses - before.blitPasses) / FRAME_COUNT;
            if (sprites) spriteUs.push(drawMs * 1000 / (FRAME_COUNT * DRAW_COUNT));
            flipUs.push(flipMs * 1000 / FRAME_COUNT);
            frameUs.push((drawMs + flipMs) * 1000 / FRAME_COUNT);
        }
    }
    const bytes = await pixels();
    if (new Set(new Uint32Array(bytes.buffer)).size < (sprites ? 10 : 1)) throw new Error(`Bad scanout for ${name}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    results[name] = { spriteUs, flipUs, frameUs, drawSubmits, drawUploads, bufferWrites, blitPasses,
        hash: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") };
}

await run("RGB888 alternating padded atlases + flip", RGB888, false, true);
await run("RGB888 CPU flip with exact black key", RGB888, false, false);
await run("RGB565 sprites + flip", RGB565, false, true);
await run("XRGB8888 sprites + flip (CPU fallback)", XRGB, false, true);
await run("GPU HUD sprites + flip", RGB565, true, true);
await run("RGB565 CPU flip", RGB565, false, false);
await run("GPU flip", RGB565, true, false);
await queue.onSubmittedWorkDone();
if (errors.length) throw new Error(errors.join("\n"));
await fetch("/result", { method: "POST", body: JSON.stringify(results) });
