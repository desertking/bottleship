import type { GLCommandStream, GLTextureObject, GLVertexArena, OpenGLContext } from "../../../modules/opengl32/context";
import type { PersistentVboFrameTransfer } from "../../../modules/opengl32/deferred-vbo-frame";
import type { OpenGLVboGpuFrame } from "../../../modules/opengl32/deferred-vbo-gpu-frame";

export interface OpenGLFrameInput {
    commands: GLCommandStream;
    /** Backing store of the frame vertex arena; DRAW records index into it. */
    vertArena: Float32Array;
    /** Optional cube R / projective 2D Q, selected by command flags. */
    cubeDirections?: Float32Array | null;
    /** Intermediate Q retained only for exact Worker output dedup. */
    cubeQ?: Float32Array | null;
    thirdTexCoords?: Float32Array;
    gpuVbo?: OpenGLVboGpuFrame;
    /** Live prefix to transfer when the backing arena is reused by the front. */
    usedVertices?: number;
    /** A presenting caller may give the remote executor ownership of this arena's vertex storage. */
    vertexArenaOwner?: GLVertexArena;
    textures: Map<number, GLTextureObject>;
    deferredGeometry?: PersistentVboFrameTransfer | null;
    deferredContext?: OpenGLContext;
}
