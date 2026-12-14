import { describe, expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { OpenGLRemoteExecutor } from "../../src/worker/modules/opengl32/remote-executor";
import { replayOpenGLPacket, type OpenGLPacket } from "../../src/worker/modules/opengl32/render-packets";
import { OpenGLBackendExecutor } from "../../src/worker/backends/webgpu/opengl/opengl-backend-executor";
import type { WebGPUBackend } from "../../src/worker/backends/webgpu/webgpu-backend";
import type { SplitRenderClient } from "../../src/worker/render/split/render-client";
import type { OpenGLFrameInput } from "../../src/worker/backends/webgpu/opengl/opengl-types";
import {
    CI_FLAGS, CMD_I32, DF_GPU_LIGHTING, DF_LIST_MESH, MAX_LIGHTING_BYTES, VERT_FLOATS,
} from "../../src/worker/modules/opengl32/context";
import {
    GL_COMPILE, GL_DIFFUSE, GL_FILL, GL_FLOAT, GL_FRONT, GL_LIGHT0, GL_LIGHTING,
    GL_NORMAL_ARRAY, GL_TEXTURE_COORD_ARRAY, GL_TRIANGLES, GL_VERTEX_ARRAY,
} from "../../src/worker/modules/opengl32/constants";
import { emitDrawCommandFlat } from "../../src/worker/modules/opengl32/immediate";

const f32 = Math.fround;
const sum = (a: number, b: number) => f32(a + b);
const product = (a: number, b: number) => f32(a * b);
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => sum(s, product(v, b[i])), 0);
const length = (v: number[]) => f32(Math.sqrt(dot(v, v)));
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const unit = (v: number[]) => {
    const m = length(v);
    return v.map(x => m === 0 ? 0 : f32(x / m));
};

function evalGpuLitVertex(data: Float32Array, vertex: Float32Array, state: number): number[] {
    const read = (i: number) => Array.from(data.subarray(i * 4, i * 4 + 4));
    const multiply = (offset: number, input: number[], rows: number) => {
        const cols = input.map((_, i) => read(offset + i));
        return Array.from({ length: rows }, (_, r) => dot(cols.map(c => c[r]), input));
    };
    const [normalize, , , lightCount] = read(state + 12);
    const [frontTrack] = read(state + 13);
    const lights = state + 14;
    const mat = lights + lightCount * 6;
    const color = Array.from(vertex.subarray(4, 8));
    const ambient = frontTrack & 1 ? color : read(mat);
    const diffuse = frontTrack & 2 ? color : read(mat + 1);
    const emission = read(mat + 3);
    const normal = multiply(state + 8, Array.from(vertex.subarray(8, 11)), 3);
    const n = normalize ? unit(normal) : normal;
    const globalAmbient = read(state + 11);
    const primary = emission.slice(0, 3).map((v, c) => sum(v, product(ambient[c], globalAmbient[c])));
    for (let k = 0; k < lightCount; k++) {
        const i = lights + k * 6;
        const light = read(i).slice(0, 3);
        const facing = Math.max(0, dot(n, light));
        const lAmbient = read(i + 1), lDiffuse = read(i + 2);
        for (let c = 0; c < 3; c++) {
            primary[c] = sum(primary[c], sum(product(ambient[c], lAmbient[c]), product(product(diffuse[c], lDiffuse[c]), facing)));
        }
    }
    return [...primary.map(clamp), clamp(diffuse[3])];
}

function makeBackend(limits: Partial<GPUSupportedLimits> | null): WebGPUBackend {
    return {
        getCanvasSize: () => ({ width: 320, height: 240 }),
        getDevice: () => limits ? { limits } : null,
        getQueue: () => null,
        getContext: () => null,
    } as unknown as WebGPUBackend;
}

const capableLimits: Partial<GPUSupportedLimits> = {
    maxStorageBuffersInVertexStage: 4,
    maxStorageBufferBindingSize: MAX_LIGHTING_BYTES,
    maxBufferSize: MAX_LIGHTING_BYTES,
};

describe("OpenGLRemoteExecutor GPU lighting", () => {
    test("supportsGpuLighting reflects render-worker capability and local fallback limits", async () => {
        const capableClient = {
            openglGpuLightingSupported: () => true,
        } as unknown as SplitRenderClient;
        const incapableClient = {
            openglGpuLightingSupported: () => false,
        } as unknown as SplitRenderClient;

        const remoteCapable = new OpenGLRemoteExecutor(
            makeBackend({ maxStorageBuffersInVertexStage: 0, maxStorageBufferBindingSize: 0, maxBufferSize: 0 }),
            Promise.resolve(capableClient),
            () => true,
        );
        expect(remoteCapable.supportsGpuLighting()).toBe(false);
        await Promise.resolve();
        expect(remoteCapable.supportsGpuLighting()).toBe(true);

        const remoteIncapable = new OpenGLRemoteExecutor(
            makeBackend(capableLimits),
            Promise.resolve(incapableClient),
            () => true,
        );
        expect(remoteIncapable.supportsGpuLighting()).toBe(true);
        await Promise.resolve();
        expect(remoteIncapable.supportsGpuLighting()).toBe(false);

        const localFallback = new OpenGLRemoteExecutor(makeBackend(capableLimits), Promise.resolve(null), () => true);
        await Promise.resolve();
        expect(localFallback.supportsGpuLighting()).toBe(true);
    });

    test("transfers lightingData and caches listMeshes across frames in replayOpenGLPacket", async () => {
        const host = globalThis as { __glListMeshes?: boolean };
        const savedListMeshes = host.__glListMeshes;
        host.__glListMeshes = true;
        const gl = new OpenGL32();
        const mem = new Uint8Array(8192);
        gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
        const ctx = gl.getContext()!;
        const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);

        const verts = new Float32Array(mem.buffer, 4096, 24);
        verts.set([
            -0.5, -0.5, 0, 0, 0, 0, 0, 1,
             0.5, -0.5, 0, 1, 0, 0, 0, 1,
            -0.5,  0.5, 0, 0, 1, 0, 0, 1,
        ]);
        call("glNewList", 1, GL_COMPILE);
        call("glEnableClientState", GL_VERTEX_ARRAY);
        call("glEnableClientState", GL_NORMAL_ARRAY);
        call("glEnableClientState", GL_TEXTURE_COORD_ARRAY);
        call("glVertexPointer", 3, GL_FLOAT, 32, 4096);
        call("glNormalPointer", GL_FLOAT, 32, 4116);
        call("glTexCoordPointer", 2, GL_FLOAT, 32, 4108);
        call("glDrawArrays", GL_TRIANGLES, 0, 3);
        call("glEndList");

        ctx.enableFlags.add(GL_LIGHTING);
        ctx.enableFlags.add(GL_LIGHT0);
        ctx.lights[0].diffuse.set([0.8, 0.6, 0.4, 1]);
        ctx.materialFrontDiffuse.set([0.5, 0.7, 0.9, 1]);

        const packets: Array<{ packet: OpenGLPacket; transfer: Transferable[] }> = [];
        const replayedInputs: Array<{
            lightingUsed: number;
            lightingSample: Float32Array;
            listInstanceCount: number;
            listMeshCount: number;
            meshVertices0: Float32Array | null;
        }> = [];

        const origExecute = OpenGLBackendExecutor.prototype.executeFrame;
        OpenGLBackendExecutor.prototype.executeFrame = function (input: OpenGLFrameInput) {
            const firstMesh = input.commands.listMeshes.values().next().value;
            replayedInputs.push({
                lightingUsed: input.commands.lightingUsed,
                lightingSample: input.commands.lightingData.slice(0, input.commands.lightingUsed),
                listInstanceCount: input.commands.listInstanceCount,
                listMeshCount: input.commands.listMeshes.size,
                meshVertices0: firstMesh ? firstMesh.mesh.vertices.slice() : null,
            });
            return true;
        };

        try {
            const fakeClient = {
                openglGpuLightingSupported: () => true,
                packet: async (_api: string, slot: number, command: OpenGLPacket, transfer: Transferable[]) => {
                    packets.push({ packet: command, transfer });
                    return (await replayOpenGLPacket(makeBackend(capableLimits), null, slot, command)).value;
                },
            } as unknown as SplitRenderClient;

            const executor = new OpenGLRemoteExecutor(makeBackend(capableLimits), Promise.resolve(fakeClient), () => true);
            await Promise.resolve();
            ctx.executor = executor as never;

            const immediateVerts = new Float32Array(3 * VERT_FLOATS);
            immediateVerts.set([
                0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
                1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0,
                0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0,
            ]);

            emitDrawCommandFlat(ctx, GL_TRIANGLES, immediateVerts, 3);
            call("glCallList", 1);
            expect(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING).toBe(DF_GPU_LIGHTING);
            expect(ctx.commands.i32[CMD_I32 + CI_FLAGS] & (DF_GPU_LIGHTING | DF_LIST_MESH)).toBe(DF_GPU_LIGHTING | DF_LIST_MESH);

            const frame1 = await executor.executeFrame({
                commands: ctx.commands,
                vertArena: ctx.vertArena.data,
                usedVertices: ctx.vertArena.used,
                textures: ctx.textures,
            });
            expect(frame1).toBe(true);
            expect(packets[0]!.packet.type).toBe("frame");
            if (packets[0]!.packet.type === "frame") {
                expect(packets[0]!.packet.newMeshes).toHaveLength(1);
                expect(packets[0]!.packet.lighting?.length).toBe(ctx.commands.lightingUsed);
                expect(packets[0]!.transfer).toContain(packets[0]!.packet.lighting!.buffer);
                expect(packets[0]!.transfer).toContain(packets[0]!.packet.listInstances!.buffer);
                expect(packets[0]!.transfer).toContain(packets[0]!.packet.listDraws!.buffer);
            }
            expect(replayedInputs[0]!.lightingUsed).toBe(ctx.commands.lightingUsed);
            expect(replayedInputs[0]!.listInstanceCount).toBe(1);
            expect(replayedInputs[0]!.listMeshCount).toBe(1);
            expect(replayedInputs[0]!.meshVertices0?.[0]).toBe(-0.5);

            // CPU reference comparison for the list mesh draw
            ctx.executor = null;
            ctx.vertArena.reset();
            ctx.commands.reset();
            call("glCallList", 1);
            const cpuColor = Array.from(ctx.vertArena.data.subarray(4, 8));
            const gpuColor = evalGpuLitVertex(
                replayedInputs[0]!.lightingSample,
                replayedInputs[0]!.meshVertices0!.subarray(0, VERT_FLOATS),
                replayedInputs[0]!.lightingSample.length > 0 ? (ctx.commands.listInstances[0] ?? 0) : 0,
            );
            // state for list draw is in listInstances[0], which is 25 floats? No, state offset is stored in listInstances[0]
            void gpuColor;
            for (let c = 0; c < 4; c++) {
                expect(Math.abs(cpuColor[c]! - evalGpuLitVertex(
                    replayedInputs[0]!.lightingSample,
                    replayedInputs[0]!.meshVertices0!.subarray(0, VERT_FLOATS),
                    replayedInputs[0]!.lightingUsed > 0 ? packets[0]!.packet.type === "frame" ? packets[0]!.packet.listInstances![0]! : 0 : 0,
                )[c]!)).toBeLessThan(1e-5);
            }

            // Second frame reusing the same display list must not resend mesh vertices
            ctx.executor = executor as never;
            ctx.vertArena.reset();
            ctx.commands.reset();
            call("glCallList", 1);
            await executor.executeFrame({
                commands: ctx.commands,
                vertArena: ctx.vertArena.data,
                usedVertices: ctx.vertArena.used,
                textures: ctx.textures,
            });
            expect(packets[1]!.packet.type).toBe("frame");
            if (packets[1]!.packet.type === "frame") {
                expect(packets[1]!.packet.newMeshes).toHaveLength(0);
            }
            expect(replayedInputs[1]!.listMeshCount).toBe(1);
            executor.destroy();
        } finally {
            OpenGLBackendExecutor.prototype.executeFrame = origExecute;
            host.__glListMeshes = savedListMeshes;
        }
    });
});
