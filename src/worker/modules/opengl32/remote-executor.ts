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
const MIN_PRESENT_TRANSFER_BYTES = 256 * 1024;
const MAX_VERTEX_STORAGE_BYTES = 40 * 1024 * 1024;
const MAX_SIDEBAND_STORAGE_BYTES = 8 * 1024 * 1024;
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
    private renderedThirdTextureDraws = 0;

    getRenderedThirdTextureDraws(): number {
        return this.renderedThirdTextureDraws;
    }
    /** @transient(worker-owned scratch storage until the packet reply returns it) */
    private spareVertexStorage?: Float32Array<ArrayBuffer>;
    /** @transient(recycled third-coordinate arena from the last successful present) */
    private spareThirdStorage?: Float32Array<ArrayBuffer>;
    private ownedVertexBytes = 0;
    private ownedSidebandBytes = 0;

    getTransportStats(): { frames: number; reads: number; localFallback: boolean; ownedVertexBytes: number; ownedSidebandBytes: number } {
        return { frames: this.workerFrames, reads: this.workerReads, localFallback: this.local,
            ownedVertexBytes: this.ownedVertexBytes, ownedSidebandBytes: this.ownedSidebandBytes };
    }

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

    private takeVertexStorage(input: OpenGLFrameInput, present: boolean, used: number, minimumBytes: number): Float32Array<ArrayBuffer> | undefined {
        const source = input.vertArena;
        const arena = input.vertexArenaOwner;
        if (!present || !this.workerFrames || this.local || arena?.data !== source
            || !(source.buffer instanceof ArrayBuffer) || source.byteOffset !== 0 || source.byteLength !== source.buffer.byteLength
            || !Number.isInteger(used) || used > source.length || used * Float32Array.BYTES_PER_ELEMENT < minimumBytes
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

    private takeSideband(view: Float32Array | undefined | null, owner: Float32Array | undefined | null,
        words: number, usedBuffers: Set<ArrayBufferLike>): Float32Array<ArrayBuffer> | undefined {
        const buffer = view?.buffer;
        if (!view || !(buffer instanceof ArrayBuffer) || !owner || owner.buffer !== buffer || view.byteOffset !== 0
            || owner.byteOffset !== 0 || owner.byteLength !== buffer.byteLength || usedBuffers.has(buffer)
            || buffer.byteLength > MAX_SIDEBAND_STORAGE_BYTES) return;
        const length = Math.min(view.length, words);
        if (length * Float32Array.BYTES_PER_ELEMENT < MIN_PRESENT_TRANSFER_BYTES) return;
        usedBuffers.add(buffer);
        return new Float32Array(buffer, 0, length);
    }

    executeFrame(input: OpenGLFrameInput, audit?: GLWorkExecutorAudit, present = true): Promise<boolean> {
        const { commands, vertArena } = input;
        const [width, height] = this.getDrawableSize();
        const i32 = commands.i32.slice(0, commands.count * CMD_I32);
        const f32 = commands.f32.slice(0, commands.count * CMD_F32);
        const used = Math.min(input.usedVertices ?? vertArena.length, vertArena.length);
        const arena = input.vertexArenaOwner;
        const takePresentStorage = (globalThis as { __openglTransferPresentStorage?: boolean }).__openglTransferPresentStorage === true
            && present && this.workerFrames !== 0 && !this.local && arena?.data === vertArena;
        const usedSidebandBuffers = takePresentStorage ? new Set([vertArena.buffer]) : undefined;
        const cubeWords = used / VERT_FLOATS * 2;
        const ownedDirections = usedSidebandBuffers && this.takeSideband(input.cubeDirections, arena?.cubeDirections, cubeWords, usedSidebandBuffers);
        const cubeDirections = ownedDirections ?? input.cubeDirections?.slice(0, cubeWords);
        const transfer: Transferable[] = [i32.buffer, f32.buffer];
        if (cubeDirections) transfer.push(cubeDirections.buffer);
        const deferredMode = !!input.deferredContext;
        const ownedQ = deferredMode && usedSidebandBuffers
            ? this.takeSideband(input.cubeQ, arena?.cubeQ, cubeWords, usedSidebandBuffers) : undefined;
        const cubeQ = deferredMode ? ownedQ ?? input.cubeQ?.slice(0, cubeWords) : undefined;
        if (cubeQ) transfer.push(cubeQ.buffer);
        const deferredGeometry = input.deferredGeometry ?? undefined;
        if (deferredGeometry) transfer.push(deferredGeometry.buffer);
        if (deferredMode) recordDeferredFrameSubmitted(input.deferredContext, ++this.deferredInFlight);
        const thirdLength = input.thirdTexCoords?.length;
        const ownedThird = usedSidebandBuffers && thirdLength !== undefined && thirdLength === arena?.thirdTexCoordUsed
            ? this.takeSideband(input.thirdTexCoords, arena.thirdTexCoords, thirdLength, usedSidebandBuffers) : undefined;
        const thirdTexCoords = ownedThird ?? input.thirdTexCoords?.slice();
        if (ownedThird && arena) {
            arena.thirdTexCoords = this.spareThirdStorage;
            this.spareThirdStorage = undefined;
        }
        this.ownedSidebandBytes += (ownedDirections?.byteLength ?? 0) + (ownedQ?.byteLength ?? 0) + (ownedThird?.byteLength ?? 0);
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
        const ownedVertices = this.takeVertexStorage(input, present, used,
            takePresentStorage ? MIN_PRESENT_TRANSFER_BYTES : MIN_VERTEX_TRANSFER_BYTES);
        this.ownedVertexBytes += ownedVertices?.byteLength ?? 0;
        const vertices = ownedVertices ?? vertArena.slice(0, used);
        transfer.push(vertices.buffer);
        return this.enqueue({ type: "frame", width, height, present, audit: !!audit,
            count: commands.count, i32, f32, vertices, recycleVertexStorage: !!ownedVertices, recycleThirdStorage: !!ownedThird,
            cubeDirections, thirdTexCoords, thirdTextures, cubeQ, deferredGeometry, deferredMode, indices, indexRanges, changed, removed, resetTextures }, transfer).then(raw => {
            const reply = raw as OpenGLFrameReply;
            if (reply.thirdTextureDraws) this.renderedThirdTextureDraws += reply.thirdTextureDraws;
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
            if (!this.destroyed && reply.recycledThirdStorage instanceof ArrayBuffer) {
                this.spareThirdStorage = new Float32Array(reply.recycledThirdStorage);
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
        this.spareThirdStorage = undefined;
        this.textures.clear();
        void this.enqueue({ type: "drop" }).catch(error =>
            Logger.warn(LogCategory.SYSTEM, `OpenGL drop: ${String(error)}`));
    }
}
