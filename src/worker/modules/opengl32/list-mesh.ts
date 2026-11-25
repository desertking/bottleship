import type { GLArrayPointer, GLDisplayList, OpenGLContext } from "./context";
import {
    CMD_F32, CMD_I32, CI_VERT_COUNT, CI_VERT_OFFSET, DF_GPU_LIGHTING, DF_LIST_MESH,
    GLDrawCommandType, MAX_LIST_MESH_BYTES, VERT_FLOATS,
} from "./context";
import {
    GL_FILL, GL_NORMAL_ARRAY, GL_TEXTURE_COORD_ARRAY, GL_TEXTURE_GEN_S, GL_TEXTURE_GEN_T,
    GL_TRIANGLES, GL_VERTEX_ARRAY,
} from "./constants";
import { createArrayExports } from "./arrays";
import { gatherVertices, sequentialIndices, validateClientArrayRange } from "./client-arrays";
import { drawFlags, drawRecordMatches, writeDrawRecord } from "./immediate";
import { captureGLDrawEmissionIfArmed } from "./frame-capture";
import { queueListLighting } from "./lighting";

type ClientState = {
    vertexArray: GLArrayPointer;
    normalArray: GLArrayPointer;
    texCoordArray: GLArrayPointer;
};

export type ListMesh = {
    vertices: Float32Array<ArrayBuffer>;
    clientState: ClientState;
    count: number;
};

export type ListMeshDraw = {
    mesh: ListMesh;
    firstInstance: number;
    instances: number;
};

// @transient(constant command name table)
const arrayCommands = new Set([
    "glVertexPointer", "glNormalPointer", "glTexCoordPointer", "glEnableClientState", "glDisableClientState",
]);

// Keep client-state side effects of the legacy recording wrapper. A single draw
// with explicit vertex, normal and unit-zero UV sources can own all its vertices.
// Current color, matrices, lights and materials still belong to the caller.
export function compileListMesh(ctx: OpenGLContext, list: GLDisplayList, budget: number): ListMesh | null {
    if (ctx.clientActiveTextureUnit !== 0 || ctx.colorArray.enabled || ctx.texCoordArrays[1].enabled || ctx.cva.active) {
        return null;
    }
    // Validate the command form before gathering. The arrays must be fully
    // defined before the draw, independent of the caller's array pointers.
    let draws = 0;
    for (const { fn, args } of list.commands) {
        if (fn === "glDrawArrays" && args[0] === GL_TRIANGLES && ++draws === 1) continue;
        if (!arrayCommands.has(fn)) return null;
        if ((fn === "glEnableClientState" || fn === "glDisableClientState") &&
            args[0] !== GL_VERTEX_ARRAY && args[0] !== GL_NORMAL_ARRAY && args[0] !== GL_TEXTURE_COORD_ARRAY) return null;
    }
    if (draws !== 1) return null;

    const vertexArray = { ...ctx.vertexArray, enabled: false, pointer: 0 };
    const normalArray = { ...ctx.normalArray, enabled: false, pointer: 0 };
    const texCoordArray = { ...ctx.texCoordArrays[0], enabled: false, pointer: 0 };
    const shadow: OpenGLContext = {
        ...ctx, vertexArray, normalArray, texCoordArrays: [texCoordArray, ctx.texCoordArrays[1]],
        currentColor: new Float32Array(4),
    };
    const arrays = createArrayExports(shadow);
    let vertices: Float32Array<ArrayBuffer> | undefined;
    let count = 0;
    for (const { fn, args } of list.commands) {
        if (fn !== "glDrawArrays") {
            // These exports access only the shadow descriptors.
            arrays[fn](undefined!, undefined!, args);
            continue;
        }
        const first = args[1] | 0;
        const requested = args[2] | 0;
        if (first < 0 || requested < 3 || requested * VERT_FLOATS * 4 > Math.min(budget, MAX_LIST_MESH_BYTES)) return null;
        if (!vertexArray.enabled || !vertexArray.pointer || !normalArray.enabled || !normalArray.pointer ||
            !texCoordArray.enabled || !texCoordArray.pointer ||
            !validateClientArrayRange(shadow, first, first + requested - 1)) return null;
        count = requested - requested % 3;
        vertices = new Float32Array(count * VERT_FLOATS);
        gatherVertices(shadow, sequentialIndices(first, count), count, vertices, 0, false);
        for (const value of vertices) if (!Number.isFinite(value)) return null;
    }
    if (vertices) return { vertices, clientState: { vertexArray, normalArray, texCoordArray }, count };
    return null;
}

export function drawListMesh(ctx: OpenGLContext, mesh: ListMesh): boolean {
    if (ctx.immediateMode || ctx.polygonModeFront !== GL_FILL ||
        ctx.clientActiveTextureUnit !== 0 || ctx.cva.active || ctx.colorArray.enabled || ctx.texCoordArrays[1].enabled ||
        ctx.enableFlags.has(GL_TEXTURE_GEN_S) || ctx.enableFlags.has(GL_TEXTURE_GEN_T) ||
        !ctx.executor?.supportsGpuLighting()) return false;

    const state = queueListLighting(ctx);
    if (state < 0) return false;
    Object.assign(ctx.vertexArray, mesh.clientState.vertexArray);
    Object.assign(ctx.normalArray, mesh.clientState.normalArray);
    Object.assign(ctx.texCoordArrays[0], mesh.clientState.texCoordArray);

    const capture = captureGLDrawEmissionIfArmed(ctx, -1, mesh.count, mesh.vertices);
    const flags = drawFlags(ctx) | DF_GPU_LIGHTING | DF_LIST_MESH;
    const stream = ctx.commands;
    const instance = stream.appendListInstance(state);
    const last = stream.count - 1;
    const previous = stream.listMeshes.get(last);
    ctx.frameSnapshot.vertexCount += mesh.count;
    // Only batch adjacent commands. Preserve draw order even across a clear or
    // an intervening draw with a different mesh, texture or raster state.
    if (previous?.mesh === mesh && drawRecordMatches(ctx, stream.i32, stream.f32, last * CMD_I32, last * CMD_F32,
        GL_TRIANGLES, flags)) {
        previous.instances++;
        if (capture) capture.commandIndex = last;
        return true;
    }
    const index = stream.alloc(GLDrawCommandType.DRAW);
    const offset = index * CMD_I32;
    writeDrawRecord(ctx, stream.i32, stream.f32, offset, index * CMD_F32, GL_TRIANGLES, flags);
    stream.i32[offset + CI_VERT_OFFSET] = 0;
    stream.i32[offset + CI_VERT_COUNT] = mesh.count;
    stream.listMeshes.set(index, { mesh, firstInstance: instance, instances: 1 });
    if (capture) capture.commandIndex = index;
    ctx.frameSnapshot.drawCalls++;
    return true;
}
