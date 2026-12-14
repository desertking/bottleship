import type { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import type { OpenGLFrameInput } from "../../backends/webgpu/opengl/opengl-types";
import type { GLWorkExecutorAudit } from "./work-digest";
import { CMD_I32, CMD_F32, type GLTextureObject, type OpenGLContext } from "./context";
import type { ListMesh } from "./list-mesh";
import {
    repaintLocalOpenGLSlot, replayOpenGLPacket, type OpenGLPacket, type OpenGLFrameReply, type OpenGLListMeshPacket,
} from "./render-packets";
import { gpuLightingSupported, OpenGLBackendExecutor } from "../../backends/webgpu/opengl/opengl-backend-executor";
import { acquireSplitRenderClient, type SplitRenderClient } from "../../render/split/render-client";
import { PacketScreen } from "../../render/split/packet-screen";
import { Logger, LogCategory } from "../../core/logger";
import { System } from "../../core/system";

const owner = { kind: "opengl", label: "OpenGL", logCategory: LogCategory.SYSTEM, packetOnly: true };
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
    private readonly slot = nextSlot++;
    private readonly screen: PacketScreen;
    private readonly textures = new Map<number, GLTextureObject>();
    private meshIds = new WeakMap<ListMesh, number>();
    private nextMeshId = 1;
    private readonly removedMeshes: number[] = [];
    private readonly meshRegistry = typeof FinalizationRegistry !== "undefined"
        ? new FinalizationRegistry<number>(id => { this.removedMeshes.push(id); })
        : null;
    private client: SplitRenderClient | null = null;
    private tail: Promise<void> = Promise.resolve();
    private width = 0;
    private height = 0;
    private pendingPresentation = false;
    private destroyed = false;
    private local = false;
    private resetTextures = false;
    private resetMeshes = false;
    private renderSpace: OpenGLFrameReply["space"] | null = null;
    private workerFrames = 0;
    private workerReads = 0;

    getTransportStats(): { frames: number; reads: number } {
        return { frames: this.workerFrames, reads: this.workerReads };
    }

    constructor(private readonly backend: WebGPUBackend, private readonly ready: Promise<SplitRenderClient | null>,
        private readonly isActive: () => boolean) {
        this.screen = new PacketScreen(backend);
        void ready.then(client => { this.client = client; });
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

    supportsGpuLighting(): boolean {
        if (this.client?.openglGpuLightingSupported) return this.client.openglGpuLightingSupported();
        return gpuLightingSupported(this.backend.getDevice()?.limits);
    }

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

    executeFrame(input: OpenGLFrameInput, audit?: GLWorkExecutorAudit, present = true): Promise<boolean> {
        const { commands, vertArena } = input;
        const [width, height] = this.getDrawableSize();
        const i32 = commands.i32.slice(0, commands.count * CMD_I32);
        const f32 = commands.f32.slice(0, commands.count * CMD_F32);
        const vertices = vertArena.slice(0, input.usedVertices);
        const transfer: Transferable[] = [i32.buffer, f32.buffer, vertices.buffer];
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
            changed.push({ ...tex, data });
        }
        const lighting = commands.lightingUsed > 0 ? commands.lightingData.slice(0, commands.lightingUsed) : null;
        if (lighting) transfer.push(lighting.buffer);
        const listInstances = commands.listInstanceCount > 0
            ? commands.listInstances.slice(0, commands.listInstanceCount) : null;
        if (listInstances) transfer.push(listInstances.buffer);
        const newMeshes: OpenGLListMeshPacket[] = [];
        let listDraws: Int32Array<ArrayBuffer> | null = null;
        if (commands.listMeshes.size > 0) {
            listDraws = new Int32Array(commands.listMeshes.size * 4);
            let cursor = 0;
            for (const [command, draw] of commands.listMeshes) {
                let meshId = this.meshIds.get(draw.mesh);
                if (meshId === undefined) {
                    meshId = this.nextMeshId++;
                    this.meshIds.set(draw.mesh, meshId);
                    this.meshRegistry?.register(draw.mesh, meshId);
                    const vertices = draw.mesh.vertices.slice();
                    transfer.push(vertices.buffer);
                    newMeshes.push({
                        id: meshId,
                        count: draw.mesh.count,
                        vertices,
                        clientState: draw.mesh.clientState,
                    });
                }
                listDraws[cursor++] = command;
                listDraws[cursor++] = meshId;
                listDraws[cursor++] = draw.firstInstance;
                listDraws[cursor++] = draw.instances;
            }
            transfer.push(listDraws.buffer);
        }
        const removedMeshes = this.removedMeshes.length > 0 ? this.removedMeshes.splice(0) : [];
        this.pendingPresentation = !present;
        const resetTextures = this.resetTextures;
        this.resetTextures = false;
        const resetMeshes = this.resetMeshes;
        this.resetMeshes = false;
        return this.enqueue({
            type: "frame", width, height, present, audit: !!audit,
            count: commands.count, i32, f32, vertices, changed, removed, resetTextures,
            lighting, listInstances, listDraws, newMeshes, removedMeshes, resetMeshes,
        }, transfer).then(raw => {
            const reply = raw as OpenGLFrameReply;
            this.renderSpace = reply.space;
            if (audit && reply.audit) Object.assign(audit, reply.audit);
            if (!reply.bitmap) return reply.submitted;
            this.workerFrames++;
            if (this.destroyed || !this.isActive()) { reply.bitmap.close(); return false; }
            return this.screen.import(reply.bitmap, reply.rect);
        }, error => {
            // The worker may not hold the textures this frame carried: replace its whole set.
            this.textures.clear();
            this.resetTextures = true;
            this.meshIds = new WeakMap();
            this.resetMeshes = true;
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
        this.textures.clear();
        this.meshIds = new WeakMap();
        this.removedMeshes.length = 0;
        void this.enqueue({ type: "drop" }).catch(error =>
            Logger.warn(LogCategory.SYSTEM, `OpenGL drop: ${String(error)}`));
    }
}
