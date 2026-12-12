import { DeferredVboReplaySession } from "./deferred-vbo-replay";
import type { PersistentVboFrameTransfer } from "./deferred-vbo-frame";
import type { OpenGLVboGpuFrame } from "./deferred-vbo-gpu-frame";
import type { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import { OpenGLBackendExecutor } from "../../backends/webgpu/opengl/opengl-backend-executor";
import { GLCommandStream, type GLTextureObject, type GLThirdTextureDraw } from "./context";
import type { GLWorkExecutorAudit } from "./work-digest";
import type { RenderPacketReply } from "../../render/split/render-packets";
import { getPresentRect, type PublishedPresentRect } from "../../backends/webgpu/shared/present-geometry";

export type OpenGLPacket =
    | { type: "frame"; width: number; height: number; present: boolean; audit: boolean;
        count: number; i32: Int32Array; f32: Float32Array; vertices: Float32Array; cubeDirections?: Float32Array; indices?: Uint32Array; indexRanges?: Int32Array;
        thirdTexCoords?: Float32Array; thirdTextures?: Array<[number, GLThirdTextureDraw]>;
        recycleVertexStorage?: boolean;
        deferredGeometry?: PersistentVboFrameTransfer; deferredMode?: boolean; cubeQ?: Float32Array; gpuVbo?: boolean; residentGpuSource?: boolean; reuseGpuClip?: boolean;
        changed: GLTextureObject[]; removed: number[]; resetTextures?: boolean }
    | { type: "read"; x: number; y: number; width: number; height: number }
    | { type: "seed"; rgba: Uint8Array; width: number; height: number }
    | { type: "drop" };

export interface OpenGLFrameReply {
    submitted: boolean;
    thirdTextureDraws?: number;
    thirdGeometry?: import("./deferred-vbo-replay").DeferredThirdReceipt;
    bitmap: ImageBitmap | null;
    audit?: GLWorkExecutorAudit;
    recycledVertexStorage?: ArrayBuffer;
    deferredReply?: { buffer?: ArrayBuffer; frameId?: number; completedDraws: number; errors: number; workerDataBytes: number; workerSubDataBytes: number };
    gpuVboReply?: { draws: number; vertices: number; sourceBytes: number; clipBytes: number; reusedClipVertices: number };
    space: ReturnType<OpenGLBackendExecutor["getRenderSpace"]>;
    rect: PublishedPresentRect | null;
}

type Renderer = {
    executor: OpenGLBackendExecutor;
    commands: GLCommandStream;
    textures: Map<number, GLTextureObject>;
    deferred?: DeferredVboReplaySession;
    gpuVboDevice?: GPUDevice | null;
};
/** @transient(render-worker resources keyed by the lifetime of a front executor) */
const renderers = new Map<number, Renderer>();

export function repaintLocalOpenGLSlot(slot: number): void {
    renderers.get(slot)?.executor.repaintLastFrame();
}

export async function replayOpenGLPacket(
    backend: WebGPUBackend, canvas: OffscreenCanvas | null, slot: number, packet: OpenGLPacket,
): Promise<RenderPacketReply> {
    let renderer = renderers.get(slot);
    if (packet.type === "drop") {
        renderer?.executor.destroy();
        renderers.delete(slot);
        return { value: true, transfer: [] };
    }
    if (!renderer) {
        renderer = { executor: new OpenGLBackendExecutor(backend), commands: new GLCommandStream(), textures: new Map() };
        renderers.set(slot, renderer);
    }

    const { executor, commands, textures } = renderer;
    if (packet.type === "seed") {
        executor.seedColor(packet.rgba, packet.width, packet.height);
        return { value: true, transfer: [] };
    }
    if (packet.type === "read") {
        const rgba = await executor.readPixels(packet.x, packet.y, packet.width, packet.height);
        return { value: rgba, transfer: rgba?.buffer instanceof ArrayBuffer ? [rgba.buffer] : [] };
    }

    if (packet.resetTextures) textures.clear();
    for (const id of packet.removed) textures.delete(id);
    for (const tex of packet.changed) textures.set(tex.id, tex);
    commands.restore(packet.count, packet.i32, packet.f32);
    if (!packet.deferredMode) commands.restoreIndices(packet.indices, packet.indexRanges);
    commands.thirdTextures = packet.thirdTextures ? new Map(packet.thirdTextures) : undefined;
    executor.setDrawableSize(packet.width, packet.height);
    const audit: GLWorkExecutorAudit | undefined = packet.audit
        ? { encodedDraws: 0, encodedVertices: 0, submissions: 0, fallback: false }
        : undefined;
    const renderedThirdBefore = packet.thirdTextures?.length ? executor.getRenderedThirdTextureDraws() : undefined;
    let vertices = packet.vertices, directions = packet.cubeDirections, thirdTexCoords = packet.thirdTexCoords;
    let gpuVbo: OpenGLVboGpuFrame | undefined;
    let deferredReply: OpenGLFrameReply["deferredReply"];
    let thirdGeometry: OpenGLFrameReply["thirdGeometry"];
    if (packet.deferredMode) {
        const session = renderer.deferred ??= new DeferredVboReplaySession();
        const gpuDevice = packet.gpuVbo === true && packet.deferredGeometry ? backend.getDevice() : null;
        if (renderer.gpuVboDevice !== gpuDevice) {
            renderer.gpuVboDevice = gpuDevice;
            session.resetGpuPreparation();
        }
        const gpuEnabled = !!gpuDevice && await executor.enableGpuVboPreparation();
        const result = session.materializeFrame(commands, packet.deferredGeometry ?? null,
            packet.vertices, packet.cubeDirections, packet.indices, packet.indexRanges, packet.cubeQ, packet.thirdTexCoords,
            gpuEnabled, packet.residentGpuSource === true, packet.reuseGpuClip === true);
        if (result.errors) throw new Error(`OpenGL deferred geometry: ${result.errors} invalid events`);
        vertices = result.vertArena;
        directions = result.cubeDirections ?? undefined;
        thirdTexCoords = result.thirdTexCoords ?? undefined;
        thirdGeometry = result.thirdGeometry;
        gpuVbo = result.gpuFrame;
        deferredReply = { buffer: packet.deferredGeometry?.buffer, frameId: packet.deferredGeometry?.frameId,
            completedDraws: result.completedDraws, errors: 0,
            workerDataBytes: result.workerDataBytes, workerSubDataBytes: result.workerSubDataBytes };
    }
    const gpuDrawsBefore = gpuVbo ? executor.getRenderedGpuVboDraws() : 0;
    const submitted = executor.executeFrame({ commands, vertArena: vertices, cubeDirections: directions,
        usedVertices: vertices.length, thirdTexCoords, textures, gpuVbo }, audit, packet.present);
    const bitmap = submitted && packet.present ? canvas?.transferToImageBitmap() ?? null : null;
    const value: OpenGLFrameReply = { submitted, bitmap, audit, deferredReply, thirdGeometry, space: executor.getRenderSpace(), rect: bitmap ? getPresentRect() : null };
    if (renderedThirdBefore !== undefined) value.thirdTextureDraws = executor.getRenderedThirdTextureDraws() - renderedThirdBefore;
    if (gpuVbo) {
        const draws = executor.getRenderedGpuVboDraws() - gpuDrawsBefore;
        if (submitted && draws > 0) renderer.deferred?.commitGpuSourceWrites();
        value.gpuVboReply = { draws, vertices: gpuVbo.vertexCount, sourceBytes: gpuVbo.source.byteLength,
            clipBytes: gpuVbo.clip.byteLength, reusedClipVertices: gpuVbo.reusedClipVertices };
    }
    const transfer: Transferable[] = bitmap ? [bitmap] : [];
    if (deferredReply?.buffer) transfer.push(deferredReply.buffer);
    if (packet.recycleVertexStorage && packet.vertices.buffer instanceof ArrayBuffer) {
        value.recycledVertexStorage = packet.vertices.buffer;
        transfer.push(value.recycledVertexStorage);
    }
    return { value, transfer };
}
