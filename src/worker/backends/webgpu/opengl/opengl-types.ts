import type { GLCommandStream, GLTextureObject, GLVertexArena, OpenGLContext } from "../../../modules/opengl32/context";
import type { PersistentVboFrameTransfer } from "../../../modules/opengl32/deferred-vbo-frame";

export interface OpenGLFrameInput {
    commands: GLCommandStream;
    /** Backing store of the frame vertex arena; DRAW records index into it. */
    vertArena: Float32Array;
    cubeDirections?: Float32Array | null;
    cubeQ?: Float32Array | null;
    thirdTexCoords?: Float32Array;
    /** Live prefix to transfer when the backing arena is reused by the front. */
    usedVertices?: number;
    vertexArenaOwner?: GLVertexArena;
    textures: Map<number, GLTextureObject>;
    deferredGeometry?: PersistentVboFrameTransfer | null;
    deferredContext?: OpenGLContext;
}
