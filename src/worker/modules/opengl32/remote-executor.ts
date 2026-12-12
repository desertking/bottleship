import { acknowledgeDeferredVboFrame, completeDeferredNativeFrame,
    onDeferredVboTransportError, recordDeferredFrameSubmitted, recordDeferredThirdReceipt } from "./deferred-vbo-geometry";
import type { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import type { OpenGLFrameInput } from "../../backends/webgpu/opengl/opengl-types";
import type { GLWorkExecutorAudit } from "./work-digest";
import { CMD_I32, VERT_FLOATS, CMD_F32, type GLTextureObject, type OpenGLContext } from "./context";
import { repaintLocalOpenGLSlot, replayOpenGLPacket, type OpenGLPacket, type OpenGLFrameReply } from "./render-packets";
import { OpenGLBackendExecutor } from "../../backends/webgpu/opengl/opengl-backend-executor";
import { acquireSplitRenderClient, type SplitRenderClient } from "../../render/split/render-client";
import { PacketScreen } from "../../render/split/packet-screen";
import { Logger, LogCategory } from "../../core/logger";
import { System } from "../../core/system";

const owner = { kind: "opengl", label: "OpenGL", logCategory: LogCategory.SYSTEM, packetOnly: true };
const MIN_VERTEX_TRANSFER_BYTES = 8 * 1024 * 1024;
const MAX_VERTEX_STORAGE_BYTES = 40 * 1024 * 1024;
/** @transient(render address, unique for each executor as long as this worker exists) */
let nextSlot = 1;

export function createOpenGLExecutor(ctx: OpenGLContext, backend: WebGPUBackend) {
    if ((globalThis as { __openglRenderWorker?: boolean }).__openglRenderWorker !== false &&
        typeof OffscreenCanvas !== "undefined" && typeof OffscreenCanvas.prototype.transferToImageBitmap === "function") {
        return new OpenGLRemoteExecutor(backend, acquireSplitRenderClient(ctx.process.dispatcher, owner),
            () => System.getInstance().services.render.getActive() === ctx.presenter);
    }
    return new OpenGLBackendExecutor(backend);
}

export class OpenGLRemoteExecutor {
    readonly supportsDeferredVboGeometry = true;
    private deferredInFlight = 0;
    private readonly slot = nextSlot++;
    private readonly screen: PacketScreen;
    private readonly textures = new Map<number, GLTextureObject>();
    private tail: Promise<void> = Promise.resolve();
    private width = 0;
    private height = 0;
    private pendingPresentation = false;
    private destroyed = false;
    private local = false;
    private resetTextures = false;
    private renderSpace: OpenGLFrameReply["space"] | null = null;
    private workerFrames = 0;
    private workerReads = 0;
    private readonly gpuVbo = { draws: 0, vertices: 0, sourceBytes: 0, clipBytes: 0, reusedClipVertices: 0 };
    private renderedThirdTextureDraws = 0;

    getRenderedThirdTextureDraws(): number {
        return this.renderedThirdTextureDraws;
    }
    /** @transient(worker-owned scratch storage until the packet reply returns it) */
    private spareVertexStorage?: Float32Array<ArrayBuffer>;

    getTransportStats(): { frames: number; reads: number; localFallback: boolean } {
        return { frames: this.workerFrames, reads: this.workerReads, localFallback: this.local };
    }

    getGpuVboStats() { return { ...this.gpuVbo }; }

    constructor(private readonly backend: WebGPUBackend, private readonly ready: Promise<SplitRenderClient | null>,
        private readonly isActive: () => boolean) {
        this.screen = new PacketScreen(backend);
    }

    setDrawableSize(width: number, height: number): void {
        if (width > 0 && height > 0) { this.width = width; this.height = height; }
    }

    getDrawableSize(): [number, number] {
        if (this.width > 0 && this.height > 0) return [this.width, this.height];
        const canvas = this.backend.getCanvasSize();
        return [canvas.width, canvas.height];
    }

    getRenderSpace(): OpenGLFrameReply["space"] {
        const [guestW, guestH] = this.getDrawableSize();
        return this.renderSpace ?? { guestW, guestH, renderW: 0, renderH: 0, scale: 1 };
    }

    hasPendingPresentation(): boolean { return this.pendingPresentation; }

    private enqueue(packet: OpenGLPacket, transfer: Transferable[] = []): Promise<unknown> {
        const next = this.tail.then(async () => {
            const client = await this.ready;
            if (!client) {
                this.local = true;
                if (packet.type === "frame") packet.gpuVbo = false;
                return (await replayOpenGLPacket(this.backend, null, this.slot, packet)).value;
            }
            const value = await client.packet("opengl", this.slot, packet, transfer);
            if (value && typeof value === "object" && "error" in value) throw new Error(String(value.error));
            if (packet.type === "read" && value instanceof Uint8Array) this.workerReads++;
            return value;
        });
        this.tail = next.then(() => {}, () => {});
        return next;
    }

    private takeVertexStorage(input: OpenGLFrameInput, present: boolean, used: number): Float32Array<ArrayBuffer> | undefined {
        const source = input.vertArena;
        const arena = input.vertexArenaOwner;
        if (!present || !this.workerFrames || this.local || arena?.data !== source
            || !(source.buffer instanceof ArrayBuffer) || source.byteOffset !== 0 || source.byteLength !== source.buffer.byteLength
            || !Number.isInteger(used) || used > source.length || used * Float32Array.BYTES_PER_ELEMENT < MIN_VERTEX_TRANSFER_BYTES
            || source.byteLength > MAX_VERTEX_STORAGE_BYTES) return;
        const spare = this.spareVertexStorage;
        if (!spare || spare.length < source.length) {
            try { arena.data = new Float32Array(source.length); }
            catch { return; }
        } else {
            arena.data = spare;
        }
        this.spareVertexStorage = undefined;
        return new Float32Array(source.buffer, 0, used);
    }

    executeFrame(input: OpenGLFrameInput, audit?: GLWorkExecutorAudit, present = true): Promise<boolean> {
        const { commands, vertArena } = input;
        const [width, height] = this.getDrawableSize();
        const i32 = commands.i32.slice(0, commands.count * CMD_I32);
        const f32 = commands.f32.slice(0, commands.count * CMD_F32);
        const used = Math.min(input.usedVertices ?? vertArena.length, vertArena.length);
        const cubeDirections = input.cubeDirections?.slice(0, used / VERT_FLOATS * 2);
        const transfer: Transferable[] = [i32.buffer, f32.buffer];
        if (cubeDirections) transfer.push(cubeDirections.buffer);
        const deferredMode = !!input.deferredContext;
        const cubeQ = deferredMode ? input.cubeQ?.slice(0, used / VERT_FLOATS * 2) : undefined;
        if (cubeQ) transfer.push(cubeQ.buffer);
        const deferredGeometry = input.deferredGeometry ?? undefined;
        if (deferredGeometry) transfer.push(deferredGeometry.buffer);
        const gpuVbo = !!deferredGeometry && (globalThis as { __openglVboGpuPrep?: boolean }).__openglVboGpuPrep === true;
        const reuseGpuClip = gpuVbo && (globalThis as { __openglVboClipReuse?: boolean }).__openglVboClipReuse === true;
        const residentGpuSource = gpuVbo && (globalThis as { __openglVboResidentSource?: boolean }).__openglVboResidentSource === true;
        if (deferredMode) recordDeferredFrameSubmitted(input.deferredContext, ++this.deferredInFlight);
        const thirdTexCoords = input.thirdTexCoords?.slice();
        const thirdTextures = commands.thirdTextures?.size ? [...commands.thirdTextures] : undefined;
        if (thirdTexCoords) transfer.push(thirdTexCoords.buffer);
        if (thirdTextures) for (const [, draw] of thirdTextures) transfer.push(draw.color.buffer as ArrayBuffer);
        const indices = commands.indexUsed ? commands.indices.slice(0, commands.indexUsed) : undefined;
        const indexRanges = indices ? commands.indexRanges.slice(0, commands.count * 2) : undefined;
        if (indices && indexRanges) transfer.push(indices.buffer, indexRanges.buffer);
        const changed: GLTextureObject[] = [], removed: number[] = [];
        for (const id of this.textures.keys()) {
            if (!input.textures.has(id)) { this.textures.delete(id); removed.push(id); }
        }
        for (const [id, tex] of input.textures) {
            const old = this.textures.get(id);
            if (old?.gpuVersion === tex.gpuVersion && old.data === tex.data &&
                old.width === tex.width && old.height === tex.height && old.internalFormat === tex.internalFormat &&
                old.wrapS === tex.wrapS && old.wrapT === tex.wrapT &&
                old.minFilter === tex.minFilter && old.magFilter === tex.magFilter) continue;
            this.textures.set(id, { ...tex });
            const data = tex.data?.slice() ?? null;
            if (data) transfer.push(data.buffer);
            const cubeImages = tex.cubeImages && Object.fromEntries(Object.entries(tex.cubeImages).map(([key, image]) => {
                const copy = image.data.slice(); transfer.push(copy.buffer);
                return [key, { ...image, data: copy }];
            }));
            changed.push({ ...tex, data, cubeImages });
        }
        this.pendingPresentation = !present;
        const resetTextures = this.resetTextures;
        this.resetTextures = false;
        const ownedVertices = this.takeVertexStorage(input, present, used);
        const vertices = ownedVertices ?? vertArena.slice(0, used);
        transfer.push(vertices.buffer);
        return this.enqueue({ type: "frame", width, height, present, audit: !!audit,
            count: commands.count, i32, f32, vertices, recycleVertexStorage: !!ownedVertices,
            cubeDirections, thirdTexCoords, thirdTextures, cubeQ, deferredGeometry, deferredMode, gpuVbo, residentGpuSource, reuseGpuClip, indices, indexRanges, changed, removed, resetTextures }, transfer).then(raw => {
            const reply = raw as OpenGLFrameReply;
            if (reply.thirdTextureDraws) this.renderedThirdTextureDraws += reply.thirdTextureDraws;
            if (reply.gpuVboReply) {
                this.gpuVbo.draws += reply.gpuVboReply.draws;
                this.gpuVbo.vertices += reply.gpuVboReply.vertices;
                this.gpuVbo.sourceBytes += reply.gpuVboReply.sourceBytes;
                this.gpuVbo.clipBytes += reply.gpuVboReply.clipBytes;
                this.gpuVbo.reusedClipVertices += reply.gpuVboReply.reusedClipVertices;
            }
            if (deferredMode) {
                this.deferredInFlight--;
                if (!reply.deferredReply) onDeferredVboTransportError(input.deferredContext);
                else if (deferredGeometry) acknowledgeDeferredVboFrame(input.deferredContext,
                    reply.deferredReply.buffer, reply.deferredReply.frameId,
                    reply.deferredReply.completedDraws, reply.deferredReply.errors, deferredGeometry.poolId, reply.deferredReply);
                else if (input.deferredContext) completeDeferredNativeFrame(input.deferredContext);
            }
            if (deferredMode) recordDeferredThirdReceipt(input.deferredContext, reply.thirdGeometry);
            if (!this.destroyed && reply.recycledVertexStorage instanceof ArrayBuffer) {
                this.spareVertexStorage = new Float32Array(reply.recycledVertexStorage);
            }
            this.renderSpace = reply.space;
            if (audit && reply.audit) Object.assign(audit, reply.audit);
            if (!reply.bitmap) return reply.submitted;
            this.workerFrames++;
            if (this.destroyed || !this.isActive()) { reply.bitmap.close(); return false; }
            return this.screen.import(reply.bitmap, reply.rect);
        }, error => {
            if (deferredMode) {
                this.deferredInFlight--;
                onDeferredVboTransportError(input.deferredContext);
            }
            // The worker may not hold the textures this frame carried: replace its whole set.
            this.textures.clear();
            this.resetTextures = true;
            throw error;
        });
    }

    readPixels(x: number, y: number, width: number, height: number): Promise<Uint8Array | null> {
        return this.enqueue({ type: "read", x, y, width, height }) as Promise<Uint8Array | null>;
    }

    seedColor(rgba: Uint8Array, width: number, height: number): void {
        const copy = rgba.slice();
        void this.enqueue({ type: "seed", rgba: copy, width, height }, [copy.buffer]).catch(error =>
            Logger.warn(LogCategory.SYSTEM, `OpenGL seed: ${String(error)}`));
    }

    repaintLastFrame(): void {
        if (this.pendingPresentation || this.destroyed) return;
        if (this.local) repaintLocalOpenGLSlot(this.slot);
        else this.screen.repaint();
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.screen.destroy();
        this.spareVertexStorage = undefined;
        this.textures.clear();
        void this.enqueue({ type: "drop" }).catch(error =>
            Logger.warn(LogCategory.SYSTEM, `OpenGL drop: ${String(error)}`));
    }
}
