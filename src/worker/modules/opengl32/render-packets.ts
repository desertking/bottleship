import type { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import { OpenGLBackendExecutor } from "../../backends/webgpu/opengl/opengl-backend-executor";
import { GLCommandStream, type GLTextureObject } from "./context";
import type { ListMesh } from "./list-mesh";
import type { GLWorkExecutorAudit } from "./work-digest";
import type { RenderPacketReply } from "../../render/split/render-packets";
import { getPresentRect, type PublishedPresentRect } from "../../backends/webgpu/shared/present-geometry";

export interface OpenGLListMeshPacket {
    id: number;
    count: number;
    vertices: Float32Array<ArrayBuffer>;
    clientState: ListMesh["clientState"];
}

export type OpenGLPacket =
    | { type: "frame"; width: number; height: number; present: boolean; audit: boolean;
        count: number; i32: Int32Array; f32: Float32Array; vertices: Float32Array;
        changed: GLTextureObject[]; removed: number[]; resetTextures?: boolean;
        lighting?: Float32Array<ArrayBuffer> | null; listInstances?: Uint32Array<ArrayBuffer> | null;
        listDraws?: Int32Array<ArrayBuffer> | null; newMeshes?: OpenGLListMeshPacket[];
        removedMeshes?: number[]; resetMeshes?: boolean }
    | { type: "read"; x: number; y: number; width: number; height: number }
    | { type: "seed"; rgba: Uint8Array; width: number; height: number }
    | { type: "drop" };

export interface OpenGLFrameReply {
    submitted: boolean;
    bitmap: ImageBitmap | null;
    audit?: GLWorkExecutorAudit;
    space: ReturnType<OpenGLBackendExecutor["getRenderSpace"]>;
    rect: PublishedPresentRect | null;
}

type Renderer = {
    executor: OpenGLBackendExecutor;
    commands: GLCommandStream;
    textures: Map<number, GLTextureObject>;
    meshes: Map<number, ListMesh>;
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
        renderer = { executor: new OpenGLBackendExecutor(backend), commands: new GLCommandStream(), textures: new Map(), meshes: new Map() };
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
    if (packet.resetMeshes) renderer.meshes.clear();
    if (packet.removedMeshes) for (const id of packet.removedMeshes) renderer.meshes.delete(id);
    if (packet.newMeshes) {
        for (const mesh of packet.newMeshes) {
            renderer.meshes.set(mesh.id, { vertices: mesh.vertices, clientState: mesh.clientState, count: mesh.count });
        }
    }
    commands.restore(packet.count, packet.i32, packet.f32);
    if (packet.lighting) {
        commands.lightingData = packet.lighting;
        commands.lightingUsed = packet.lighting.length;
    } else {
        commands.lightingUsed = 0;
    }
    if (packet.listInstances) {
        commands.listInstances = packet.listInstances;
        commands.listInstanceCount = packet.listInstances.length;
    } else {
        commands.listInstanceCount = 0;
    }
    commands.listMeshes.clear();
    if (packet.listDraws) {
        for (let i = 0; i < packet.listDraws.length; i += 4) {
            const mesh = renderer.meshes.get(packet.listDraws[i + 1]);
            if (mesh) {
                commands.listMeshes.set(packet.listDraws[i], {
                    mesh,
                    firstInstance: packet.listDraws[i + 2],
                    instances: packet.listDraws[i + 3],
                });
            }
        }
    }
    executor.setDrawableSize(packet.width, packet.height);
    const audit: GLWorkExecutorAudit | undefined = packet.audit
        ? { encodedDraws: 0, encodedVertices: 0, submissions: 0, fallback: false }
        : undefined;
    const submitted = executor.executeFrame({ commands, vertArena: packet.vertices, textures }, audit, packet.present);
    const bitmap = submitted && packet.present ? canvas?.transferToImageBitmap() ?? null : null;
    const value: OpenGLFrameReply = { submitted, bitmap, audit, space: executor.getRenderSpace(), rect: bitmap ? getPresentRect() : null };
    return { value, transfer: bitmap ? [bitmap] : [] };
}
