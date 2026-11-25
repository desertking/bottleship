import { DDrawWebGPUExecutor } from "../../src/worker/backends/webgpu/ddraw/ddraw-backend-executor";
import { createRenderTarget } from "../../src/worker/backends/webgpu/shared/surface-factory";
import { decodeSurfaceFormatToRgba8 } from "../../src/worker/backends/webgpu/shared/texture-formats";
import { WebGPUBackend } from "../../src/worker/backends/webgpu/webgpu-backend";
import { Logger } from "../../src/worker/core/logger";
import { System } from "../../src/worker/core/system";
import { setAuthorityGpu } from "../../src/worker/modules/ddraw/surface-sync";

const W = 10, H = 6;
const background = [48, 108, 152, 255];
const xrgb = { bpp: 32, rMask: 0xff0000, gMask: 0xff00, bMask: 0xff, aMask: 0 };
const rgb565 = { bpp: 16, rMask: 0xf800, gMask: 0x07e0, bMask: 0x1f, aMask: 0 };

const cases = [
    { name: "RGBA8 XRGB8888, key with alpha discarded", gpu: "rgba8unorm", format: xrgb,
        src: [0x770000ff, 0xff000100, 0xff000000, 0xff000100, 0x88000000, 0xaa00ffff], low: 0xff000000, high: 0xff000000,
        keyed: [false, true, false, true] },
    { name: "BGRA8 XRGB8888, adjacent byte survives", gpu: "bgra8unorm", format: xrgb,
        src: [0x770000ff, 0xfffe00ff, 0x66ff00ff, 0xfffe00ff, 0xffff00ff, 0xaa00ffff], low: 0xff00ff, high: 0xff00ff,
        keyed: [false, true, false, true] },
    { name: "RGBA8 RGB565, packed range crosses a channel boundary", gpu: "rgba8unorm", format: rgb565,
        src: [0x001f, 0x07df, 0x07ff, 0x0800, 0x0801, 0xf81f], low: 0x07ff, high: 0x0800,
        keyed: [false, true, true, false] },
    { name: "BGRA8 RGB565, non-extreme exact key", gpu: "bgra8unorm", format: rgb565,
        src: [0x001f, 0x39e7, 0x39e8, 0x39e7, 0x39e7, 0xf81f], low: 0x39e7, high: 0x39e7,
        keyed: [true, false, true, true] },
] as const;

async function hash(bytes: Uint8Array) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function run() {
    Logger.setGlobalEnabled(false);
    const backend = new WebGPUBackend();
    System.getInstance = () => ({ services: { render: { getBackend: () => backend } } } as unknown as System);
    await backend.initialize(new OffscreenCanvas(W, H));
    const device = backend.getDevice()!;
    const renderer = new DDrawWebGPUExecutor(backend);
    const preview = new OffscreenCanvas(W * 24, H * 24 * cases.length);
    const ctx = preview.getContext("2d")!;
    const tile = new OffscreenCanvas(W, H);
    ctx.imageSmoothingEnabled = false;
    const results = [];

    for (const [index, fixture] of cases.entries()) {
        device.pushErrorScope("validation");
        const bpp = fixture.format.bpp / 8;
        const raw = new Uint8Array(fixture.src.length * bpp);
        const rawView = new DataView(raw.buffer);
        fixture.src.forEach((value, i) => {
            if (bpp === 2) rawView.setUint16(i * bpp, value, true);
            else rawView.setUint32(i * bpp, value, true);
        });
        // Nonuniform R/B values at both edges of the atlas catch swapped channels
        // and accidental reads outside the source subrect.
        const rgba = decodeSurfaceFormatToRgba8(raw, 0, fixture.src.length, 1, raw.length, fixture.format);
        const src = createRenderTarget(fixture.src.length, 1);
        src.format = fixture.format;
        src.gpuTextureFormat = fixture.gpu;
        src.gpuTexture = device.createTexture({ size: [fixture.src.length, 1], format: fixture.gpu,
            usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
        src.gpuTextureView = src.gpuTexture.createView();
        const srcBytes = new Uint8Array(rgba);
        if (fixture.gpu === "bgra8unorm") {
            for (let i = 0; i < srcBytes.length; i += 4) {
                [srcBytes[i], srcBytes[i + 2]] = [srcBytes[i + 2], srcBytes[i]];
            }
        }
        device.queue.writeTexture({ texture: src.gpuTexture }, srcBytes, {}, [fixture.src.length, 1]);
        setAuthorityGpu(src);

        const dst = createRenderTarget(W, H);
        dst.gpuTextureFormat = "rgba8unorm";
        dst.gpuTexture = device.createTexture({ size: [W, H], format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
        dst.gpuTextureView = dst.gpuTexture.createView();
        const want = new Uint8Array(W * H * 4);
        for (let i = 0; i < want.length; i += 4) want.set(background, i);
        device.queue.writeTexture({ texture: dst.gpuTexture }, want, { bytesPerRow: W * 4 }, [W, H]);
        setAuthorityGpu(dst);

        // Four atlas texels stretch to seven output pixels at an offset.
        renderer.blitWithColorKey(src, dst, { left: 1, top: 0, right: 5, bottom: 1 },
            { left: 2, top: 1, right: 9, bottom: 5 }, { low: fixture.low, high: fixture.high });
        renderer.flush();
        for (let y = 1; y < 5; y++) for (let x = 0; x < 7; x++) {
            const sample = Math.floor(x * 4 / 7);
            if (!fixture.keyed[sample]) want.set(rgba.subarray((sample + 1) * 4, (sample + 2) * 4), (y * W + x + 2) * 4);
        }

        const pitch = 256;
        const buffer = device.createBuffer({ size: pitch * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: dst.gpuTexture }, { buffer, bytesPerRow: pitch }, [W, H]);
        device.queue.submit([encoder.finish()]);
        const validation = await device.popErrorScope();
        if (validation) throw new Error(validation.message);
        await buffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(buffer.getMappedRange());
        const actual = new Uint8Array(want.length);
        for (let y = 0; y < H; y++) actual.set(mapped.subarray(y * pitch, y * pitch + W * 4), y * W * 4);
        const differencePixels = Array.from({ length: W * H }, (_, i) => i * 4).filter(offset =>
            actual.subarray(offset, offset + 4).some((byte, i) => byte !== want[offset + i])).length;
        results.push({ case: fixture.name, differencePixels, actual: await hash(actual), expected: await hash(want) });
        tile.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(actual), W, H), 0, 0);
        ctx.drawImage(tile, 0, index * H * 24, W * 24, H * 24);
        buffer.destroy();
        src.gpuTexture.destroy();
        dst.gpuTexture.destroy();
    }
    const png = new Uint8Array(await (await preview.convertToBlob()).arrayBuffer());
    return { adapter: { vendor: device.adapterInfo.vendor, architecture: device.adapterInfo.architecture, device: device.adapterInfo.device, description: device.adapterInfo.description }, results, pngBase64: btoa(String.fromCharCode(...png)) };
}

try {
    await fetch("/result", { method: "POST", body: JSON.stringify(await run()) });
} catch (error) {
    await fetch("/result", { method: "POST", body: JSON.stringify({ error: String(error), stack: (error as Error).stack }) });
}
