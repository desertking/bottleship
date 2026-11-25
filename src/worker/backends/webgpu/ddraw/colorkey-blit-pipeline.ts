/**
 * Colorkey Blit Pipeline for DirectDraw WebGPU backend.
 * Handles GPU-accelerated blitting with colorkey transparency using a render pass
 * with a fragment shader that discards colorkey-matching pixels.
 *
 * This solves the problem of copyTextureToTexture not supporting per-pixel transparency,
 * which caused colorkey blits (DDBLT_KEYSRC) to fall back to slow CPU path.
 */

import { DDPF_FOURCC } from "../../../modules/ddraw/constants";
import { detectPixelFormat, PixelFormat, type FormatInfo } from "../../../modules/ddraw/gpu-texture-utils";
import { Logger, LogCategory } from "../../../core/logger";
import { generateColorKeyBlitShaderCode, generateSpriteBlitShaderCode } from "./shader-generator";

export interface PackedBlitColorKey {
    low: number;
    high: number;
    /** R, G and B fields, each encoded as (channel maximum << 5) | bit shift. */
    channels: readonly [number, number, number];
}

function blitColorField(mask: number): number {
    if (!mask) return 0;
    const shift = 31 - Math.clz32(mask & -mask);
    const max = mask >>> shift;
    return max <= 255 && (max & (max + 1)) === 0 ? (max << 5) | shift : 0;
}

export function packBlitColorKey(format: FormatInfo, key: { low: number; high: number }): PackedBlitColorKey {
    const pixelFormat = detectPixelFormat(format);
    if (pixelFormat === PixelFormat.LUMINANCE8) {
        return { ...key, channels: [255 << 5, 0, 0] };
    }
    const r = blitColorField(format.rMask);
    const g = blitColorField(format.gMask);
    const b = blitColorField(format.bMask);
    if (format.bpp > 8 && r && g && b && !((format.flags ?? 0) & DDPF_FOURCC)) {
        const mask = format.rMask | format.gMask | format.bMask;
        return { low: (key.low & mask) >>> 0, high: (key.high & mask) >>> 0, channels: [r, g, b] };
    }

    // Expanded indexed/block textures do not retain their native codes. Preserve
    // the legacy magenta fallback for these GPU-only blits.
    return { low: 0xff00ff, high: 0xff00ff, channels: [blitColorField(0xff0000), blitColorField(0xff00), blitColorField(0xff)] };
}

export interface ColorKeyBlitConfig {
    srcView: GPUTextureView;
    dstView: GPUTextureView;
    dstFormat: GPUTextureFormat;
    srcRect: { left: number; top: number; right: number; bottom: number };
    dstRect: { left: number; top: number; right: number; bottom: number };
    colorKey?: PackedBlitColorKey;
    /** D3D9 copies use the API filter and sample at destination pixel centres. */
    filter?: GPUFilterMode;
    opaqueSprite?: boolean;
    rgb565Scanout?: boolean;
}

// Four vec4u uniforms: source XYWH, destination XYWH, RGB fields + key enable,
// inclusive packed key bounds + optional D3D9 sampler mode.
const UNIFORM_SIZE = 64;
const UNIFORM_WORDS = UNIFORM_SIZE / 4;

/**
 * Blits between two submits each read their own slot of the uniform ring, addressed by a
 * dynamic offset. A slot is written again RING_SLOTS blits later, so no more than that many
 * blits may sit in unsubmitted encoders at once: the caller asks hasFreeSlot() before a
 * blit, submits when it is false, and reports every submit through slotsSubmitted().
 */
const RING_SLOTS = 256;
const SPRITE_TEXTURES = 4;

/**
 * Colorkey blit pipeline manager.
 * Caches pipelines by destination format and provides efficient GPU blitting with colorkey transparency.
 */
export class ColorKeyBlitPipeline {
    private device: GPUDevice;
    private queue: GPUQueue;

    /** Pipeline cache by destination format */
    private pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

    /** Shared resources */
    private shaderModule: GPUShaderModule | null = null;
    private bindGroupLayout: GPUBindGroupLayout | null = null;
    private pipelineLayout: GPUPipelineLayout | null = null;
    private linearSampler: GPUSampler | null = null;
    private uniformBuffer: GPUBuffer | null = null;
    private vertexBuffer: GPUBuffer | null = null;

    /** Byte distance between two ring slots: UNIFORM_SIZE rounded up to the device's
     *  uniform offset alignment. */
    private slotStride = 256;
    private nextSlot = 0;
    /** Slots written since the caller's last submit. */
    private unsubmittedSlots = 0;
    /** One blit's uniforms; written to the ring slot and reused by the next blit. */
    private readonly uniformScratch = new Uint32Array(UNIFORM_WORDS);
    private readonly dynamicOffset = [0];
    private stagedUniforms?: Uint32Array;
    private stagedSlots = 0;
    private spriteModule?: GPUShaderModule;
    private spriteLayout?: GPUBindGroupLayout;
    private spritePipelineLayout?: GPUPipelineLayout;
    private readonly spritePipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
    private spriteGroups = new WeakMap<GPUTextureView, GPUBindGroup>();
    private spriteRun: {
        pass: GPURenderPassEncoder; views: GPUTextureView[]; format: GPUTextureFormat;
        start: number; count: number; width: number; height: number;
    } | null = null;
    /** Bind groups by source view. They hold the view, so the map must not: an entry
     *  goes when the surface's view is replaced or destroyed. */
    private bindGroups = new WeakMap<GPUTextureView, GPUBindGroup>();

    constructor(device: GPUDevice, queue: GPUQueue, private readonly batchUploads = false) {
        this.device = device;
        this.queue = queue;
        this.initialize();
    }

    private initialize(): void {
        // Create shader module
        const shaderCode = generateColorKeyBlitShaderCode();
        this.shaderModule = this.device.createShaderModule({ code: shaderCode });

        // Create bind group layout
        this.bindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                // binding 0: uniform buffer
                {
                    binding: 0,
                    visibility: GPUShaderStage.FRAGMENT,
                    buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: UNIFORM_SIZE },
                },
                // binding 1: source texture
                {
                    binding: 1,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: { sampleType: "float" },
                },
                { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
            ],
        });
        this.linearSampler = this.device.createSampler({ minFilter: "linear", magFilter: "linear" });

        // Create pipeline layout
        this.pipelineLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [this.bindGroupLayout],
        });

        // Uniform ring: one slot per blit, so blits recorded into the same encoder do not
        // share (and overwrite) their parameters.
        const alignment = Math.max(1, this.device.limits?.minUniformBufferOffsetAlignment ?? 256);
        this.slotStride = Math.ceil(UNIFORM_SIZE / alignment) * alignment;
        const size = this.slotStride * RING_SLOTS;
        if (this.batchUploads) this.stagedUniforms = new Uint32Array(size / 4);
        this.uniformBuffer = this.device.createBuffer({
            size,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | (this.batchUploads ? GPUBufferUsage.STORAGE : 0),
        });

        // Create vertex buffer for full-screen quad (4 vertices, 2 floats each)
        // Vertices: (-1,-1), (1,-1), (-1,1), (1,1) for triangle strip
        const vertices = new Float32Array([
            -1.0, -1.0,
             1.0, -1.0,
            -1.0,  1.0,
             1.0,  1.0,
        ]);
        this.vertexBuffer = this.device.createBuffer({
            size: vertices.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.queue.writeBuffer(this.vertexBuffer, 0, vertices);

        Logger.log(LogCategory.DDRAW, `ColorKeyBlitPipeline: Initialized`);
    }

    /**
     * Get or create a render pipeline for the specified destination format
     */
    private getPipelineForFormat(format: GPUTextureFormat): GPURenderPipeline {
        let pipeline = this.pipelines.get(format);
        if (pipeline) return pipeline;

        pipeline = this.device.createRenderPipeline({
            layout: this.pipelineLayout!,
            vertex: {
                module: this.shaderModule!,
                entryPoint: "vs_main",
                buffers: [
                    {
                        arrayStride: 8, // 2 floats * 4 bytes
                        attributes: [
                            { shaderLocation: 0, offset: 0, format: "float32x2" },
                        ],
                    },
                ],
            },
            fragment: {
                module: this.shaderModule!,
                entryPoint: "fs_main",
                targets: [
                    {
                        format,
                        // No blending - we're doing discard for transparency
                        // Write directly to destination
                    },
                ],
            },
            primitive: {
                topology: "triangle-strip",
                stripIndexFormat: undefined,
            },
        });

        this.pipelines.set(format, pipeline);
        Logger.log(LogCategory.DDRAW, `ColorKeyBlitPipeline: Created pipeline for format ${format}`);
        return pipeline;
    }

    /**
     * Open a render pass on a blit destination, loading it (destination pixels stay under
     * transparent areas). Consecutive blits to the same destination are encoded into this one pass.
     */
    beginPass(encoder: GPUCommandEncoder, dstView: GPUTextureView): GPURenderPassEncoder {
        return encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: dstView,
                    loadOp: "load",
                    storeOp: "store",
                },
            ],
        });
    }

    /** Encode one blit into an open pass on `config.dstView`. */
    encode(pass: GPURenderPassEncoder, config: ColorKeyBlitConfig): void {
        if (!this.uniformBuffer || !this.vertexBuffer || !this.bindGroupLayout) return;

        this.finishSpriteRun();
        const pipeline = this.getPipelineForFormat(config.dstFormat);
        const offset = this.writeSlot(config);
        this.dynamicOffset[0] = offset;

        const bindGroup = this.bindGroupFor(config.srcView);

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup, this.dynamicOffset);
        pass.setVertexBuffer(0, this.vertexBuffer);

        // Set viewport and scissor to destination rect for correct clipping
        const rectWidth = config.dstRect.right - config.dstRect.left;
        const rectHeight = config.dstRect.bottom - config.dstRect.top;
        pass.setViewport(config.dstRect.left, config.dstRect.top, rectWidth, rectHeight, 0, 1);
        pass.setScissorRect(config.dstRect.left, config.dstRect.top, rectWidth, rectHeight);

        pass.draw(4, 1, 0, 0);
    }

    /** Keep consecutive atlas sprites together without reordering overlapping writes. */
    encodeSprite(pass: GPURenderPassEncoder, config: ColorKeyBlitConfig, width: number, height: number): void {
        let run = this.spriteRun;
        let source = run?.views.indexOf(config.srcView) ?? -1;
        if (!run || run.pass !== pass || (source < 0 && run.views.length === SPRITE_TEXTURES)) {
            this.finishSpriteRun();
            run = { pass, views: [], format: config.dstFormat, start: this.nextSlot, count: 0, width, height };
            this.spriteRun = run;
            source = -1;
        }
        if (source < 0) {
            source = run.views.length;
            run.views.push(config.srcView);
        }
        this.writeSlot(config, width, height, source);
        run.count++;
    }

    finishSpriteRun(): void {
        const run = this.spriteRun;
        if (!run) return;
        this.spriteRun = null;
        if (!this.spriteLayout) {
            this.spriteModule = this.device.createShaderModule({ code: generateSpriteBlitShaderCode(this.slotStride, SPRITE_TEXTURES) });
            this.spriteLayout = this.device.createBindGroupLayout({ entries: [
                { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
                ...Array.from({ length: SPRITE_TEXTURES }, (_, index): GPUBindGroupLayoutEntry =>
                    ({ binding: index + 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } })),
            ] });
            this.spritePipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.spriteLayout] });
        }
        let pipeline = this.spritePipelines.get(run.format);
        if (!pipeline) {
            pipeline = this.device.createRenderPipeline({
                layout: this.spritePipelineLayout!,
                vertex: { module: this.spriteModule!, entryPoint: "vs_main" },
                fragment: { module: this.spriteModule!, entryPoint: "fs_main", targets: [{ format: run.format }] },
                primitive: { topology: "triangle-strip" },
            });
            this.spritePipelines.set(run.format, pipeline);
        }
        const first = run.views[0];
        let group = run.views.length === 1 ? this.spriteGroups.get(first) : undefined;
        if (!group) {
            group = this.device.createBindGroup({
                layout: this.spriteLayout,
                entries: [
                    { binding: 0, resource: { buffer: this.uniformBuffer! } },
                    ...Array.from({ length: SPRITE_TEXTURES }, (_, index) =>
                        ({ binding: index + 1, resource: run.views[index] ?? first })),
                ],
            });
            if (run.views.length === 1) this.spriteGroups.set(first, group);
        }
        run.pass.setPipeline(pipeline);
        run.pass.setBindGroup(0, group);
        run.pass.setViewport(0, 0, run.width, run.height, 0, 1);
        run.pass.setScissorRect(0, 0, run.width, run.height);
        run.pass.draw(4, run.count, 0, run.start);
    }

    private writeSlot(config: ColorKeyBlitConfig, targetWidth = 0, targetHeight = 0, source = 0): number {
        const src = config.srcRect;
        const dst = config.dstRect;
        const key = config.colorKey;
        const u = this.uniformScratch;
        u[0] = src.left; u[1] = src.top;
        u[2] = src.right - src.left; u[3] = src.bottom - src.top;
        u[4] = dst.left; u[5] = dst.top;
        u[6] = dst.right - dst.left; u[7] = dst.bottom - dst.top;
        u[8] = key?.channels[0] ?? 0;
        u[9] = key?.channels[1] ?? 0;
        u[10] = key?.channels[2] ?? 0;
        u[11] = targetWidth ? source | (config.rgb565Scanout ? 4 : config.opaqueSprite ? 8 : 0) : key ? 1 : 0;
        u[12] = key?.low ?? 0;
        u[13] = key?.high ?? 0;
        u[14] = targetWidth || (config.filter === "linear" ? 2 : config.filter === "nearest" ? 1 : 0);
        u[15] = targetHeight;
        const offset = this.nextSlot * this.slotStride;
        this.nextSlot = (this.nextSlot + 1) % RING_SLOTS;
        this.unsubmittedSlots++;
        if (this.stagedUniforms) {
            this.stagedUniforms.set(u, offset / 4);
            this.stagedSlots++;
        } else {
            this.queue.writeBuffer(this.uniformBuffer!, offset, u);
        }
        return offset;
    }

    /** One blit in a pass of its own. */
    blit(encoder: GPUCommandEncoder, config: ColorKeyBlitConfig): void {
        if (!this.uniformBuffer) {
            Logger.warn(LogCategory.DDRAW, `ColorKeyBlitPipeline: Not initialized`);
            return;
        }
        const pass = this.beginPass(encoder, config.dstView);
        this.encode(pass, config);
        pass.end();
    }

    /** False when the next blit would overwrite a slot an unsubmitted blit still reads. */
    hasFreeSlot(): boolean {
        return this.unsubmittedSlots < RING_SLOTS;
    }

    /** The executor owns this ring from slot zero through its next submit. */
    flushStagedUniforms(): void {
        if (this.stagedSlots === 0) return;
        this.queue.writeBuffer(this.uniformBuffer!, 0, this.stagedUniforms!, 0,
            ((this.stagedSlots - 1) * this.slotStride + UNIFORM_SIZE) / 4);
    }

    /** Every blit recorded so far has been submitted. */
    slotsSubmitted(): void {
        this.unsubmittedSlots = 0;
        this.nextSlot = 0;
        this.stagedSlots = 0;
    }

    private bindGroupFor(srcView: GPUTextureView): GPUBindGroup {
        let group = this.bindGroups.get(srcView);
        if (!group) {
            group = this.device.createBindGroup({
                layout: this.bindGroupLayout!,
                entries: [
                    { binding: 0, resource: { buffer: this.uniformBuffer!, size: UNIFORM_SIZE } },
                    { binding: 1, resource: srcView },
                    { binding: 2, resource: this.linearSampler! },
                ],
            });
            this.bindGroups.set(srcView, group);
        }
        return group;
    }

    /**
     * Release GPU resources
     */
    destroy(): void {
        if (this.uniformBuffer) {
            this.uniformBuffer.destroy();
            this.uniformBuffer = null;
        }
        if (this.vertexBuffer) {
            this.vertexBuffer.destroy();
            this.vertexBuffer = null;
        }
        // The cached bind groups reference the ring that was just destroyed.
        this.bindGroups = new WeakMap();
        this.linearSampler = null;
        this.shaderModule = null;
        this.bindGroupLayout = null;
        this.pipelineLayout = null;
        this.pipelines.clear();
        this.spriteRun = null;
        this.spriteModule = undefined;
        this.spriteLayout = undefined;
        this.spritePipelineLayout = undefined;
        this.spritePipelines.clear();
        this.spriteGroups = new WeakMap();

        Logger.log(LogCategory.DDRAW, `ColorKeyBlitPipeline: Destroyed`);
    }
}
