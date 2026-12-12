import {
    boundTextureStorageId, packCombinerAlpha, packCombinerRgb, textureStackForUnit, VERT_FLOATS,
    type GLThirdTextureDraw, type OpenGLContext,
} from "./context";
import { GL_EYE_LINEAR, GL_FILL, GL_OBJECT_LINEAR, GL_TRIANGLES } from "./constants";

export const MAX_THIRD_COORD_WORDS = 2 * 1024 * 1024;

function isIdentity(matrix: Float32Array): boolean {
    return matrix.every((value, i) => value === (i % 5 === 0 ? 1 : 0));
}

interface ThirdTextureStats {
    draws: number;
    vertices: number;
    frames: number;
    lastFrame: number;
    rejected: number;
}

const textureStats = new WeakMap<OpenGLContext, ThirdTextureStats>();

export function readThirdTextureStats(ctx: OpenGLContext | null): ThirdTextureStats | null {
    if (!ctx) return null;
    const counters = textureStats.get(ctx);
    return counters ? { ...counters } : null;
}

/** Call-time GPU state; coordinates may be prepared later on the render worker. */
export function captureThirdTextureMetadata(ctx: OpenGLContext): GLThirdTextureDraw | undefined {
    const unit = ctx.textureUnits[2];
    if (!unit || (!unit.enabled2d && !unit.enabledCube)) return;
    return {
        texture: boundTextureStorageId(unit), mode: unit.texEnvMode,
        rgb: packCombinerRgb(unit), alpha: packCombinerAlpha(unit),
        color: unit.envColor.slice(), coordOffset: 0,
    };
}

/** The private capability probe handles generated 2D coordinates on triangle draws. */
export function generateThirdTextureCoordinates(
    ctx: OpenGLContext, mode: number, base: number, count: number, preTransformed: boolean,
): number {
    const unit = ctx.textureUnits[2];
    let stats = textureStats.get(ctx);
    if (!stats) {
        stats = { draws: 0, vertices: 0, frames: 0, lastFrame: -1, rejected: 0 };
        textureStats.set(ctx, stats);
    }
    if (unit.enabledCube || ctx.texCoordArrays[2].enabled || preTransformed || mode !== GL_TRIANGLES
        || ctx.polygonModeFront !== GL_FILL || ctx.polygonModeBack !== GL_FILL) {
        stats.rejected++;
        throw new Error(`OpenGL third-texture probe: unsupported source or raster state (mode ${mode}, cube ${unit.enabledCube}, array ${ctx.texCoordArrays[2].enabled}, transformed ${preTransformed})`);
    }
    const textureMatrix = textureStackForUnit(ctx, 2);
    if (!isIdentity(textureMatrix.stack[textureMatrix.top])) {
        stats.rejected++;
        throw new Error("OpenGL third-texture probe: unsupported texture matrix");
    }

    const arena = ctx.vertArena;
    const coordOffset = arena.thirdTexCoordUsed;
    const end = coordOffset + count * 3;
    if (end + arena.deferredThirdTexCoordUsed > MAX_THIRD_COORD_WORDS) {
        stats.rejected++;
        throw new Error("OpenGL third-texture probe: coordinate arena cap");
    }
    let output = arena.thirdTexCoords;
    if (!output || output.length < end) {
        const previous = output;
        output = new Float32Array(Math.min(MAX_THIRD_COORD_WORDS, Math.max(4096, end, (previous?.length ?? 0) * 2)));
        if (previous) output.set(previous.subarray(0, coordOffset));
        arena.thirdTexCoords = output;
    }

    const objectPositions = arena.data;
    const modelview = ctx.modelviewStack.stack[ctx.modelviewStack.top];
    const current = ctx.currentTexCoord[2];
    for (let lane = 0; lane < 3; lane++) {
        const coord = lane === 2 ? 3 : lane;
        const state = unit.texGen[coord];
        const generated = (unit.texGenMask & (1 << coord)) !== 0;
        let a = 0, b = 0, c = 0, d = 0;
        if (generated) {
            if (state.mode === GL_OBJECT_LINEAR) {
                [a, b, c, d] = state.objectPlane;
            } else if (state.mode === GL_EYE_LINEAR) {
                const p = state.eyePlane;
                a = p[0] * modelview[0] + p[1] * modelview[1] + p[2] * modelview[2] + p[3] * modelview[3];
                b = p[0] * modelview[4] + p[1] * modelview[5] + p[2] * modelview[6] + p[3] * modelview[7];
                c = p[0] * modelview[8] + p[1] * modelview[9] + p[2] * modelview[10] + p[3] * modelview[11];
                d = p[0] * modelview[12] + p[1] * modelview[13] + p[2] * modelview[14] + p[3] * modelview[15];
            } else {
                stats.rejected++;
                throw new Error("OpenGL third-texture probe: unsupported texture coordinate generation");
            }
        }
        let source = base, destination = coordOffset + lane;
        for (let vertex = 0; vertex < count; vertex++, source += VERT_FLOATS, destination += 3) {
            output[destination] = generated ? a * objectPositions[source] + b * objectPositions[source + 1]
                + c * objectPositions[source + 2] + d * objectPositions[source + 3] : current[coord];
        }
    }
    arena.thirdTexCoordUsed = end;
    stats.draws++;
    stats.vertices += count;
    if (stats.lastFrame !== ctx.frameId) {
        stats.lastFrame = ctx.frameId;
        stats.frames++;
    }
    return coordOffset;
}

export function captureThirdTexture(
    ctx: OpenGLContext, mode: number, base: number, count: number, preTransformed: boolean,
): GLThirdTextureDraw | undefined {
    const unit = ctx.textureUnits[2];
    if (!unit || (!unit.enabled2d && !unit.enabledCube)) return;
    const coordOffset = generateThirdTextureCoordinates(ctx, mode, base, count, preTransformed);
    const metadata = captureThirdTextureMetadata(ctx)!;
    metadata.coordOffset = coordOffset;
    return metadata;
}
