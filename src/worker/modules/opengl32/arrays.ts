import { recordDenseBufferCensus } from "./buffer-census";
import { storeRawBufferGather, tryCopyRawBufferGather } from "./buffer-gather-cache";
import { setImmediateCubeDirection } from "./cube-coordinates";
import { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { OpenGLContext, VERT_FLOATS, DF_ELEMENTS_INDEXED } from "./context";
import { selectDraw } from "./selection";
import { createArraySelectionCache, selectionListsEnabled } from "./selection-geometry";
import { immediateMaterialIndex } from "./lighting";
import {
    emitDrawCommandFlat, arenaReserve, emitArenaDraw, immediateReserveVertex,
} from "./immediate";
import {
    gatherArenaTextureSideband, gatherCubeDirections, gatherCubeQ, guestViews, decodeIndices, sequentialIndices, gatherVertices, ensureGatherScratch, gatherSelectionPositions,
    cvaLock, cvaUnlock, VertexSpace, validateClientArrayRange,
    lastIndexMin, lastIndexMax,
} from "./client-arrays";
import {
    BUFFER_SLOT_COLOR, BUFFER_SLOT_NORMAL, BUFFER_SLOT_TC0, BUFFER_SLOT_VERTEX,
    captureArrayBuffer, isBufferFeatureActive, recordBufferDrawStats,
} from "./buffer-context";
import { isDeferredGeometryEnabled, recordDeferredDrawAttempt, recordDeferredFallbackReason, tryEnqueueDeferredVboDraw } from "./deferred-vbo-geometry";
import {
    ArrayImmediateHandlers, decodeElementIndices, executeVboArrayElement, indexElemSize,
} from "./array-list-recording";
import {
    GL_VERTEX_ARRAY, GL_NORMAL_ARRAY, GL_COLOR_ARRAY, GL_TEXTURE_COORD_ARRAY,
    GL_TRIANGLES, GL_TRIANGLE_STRIP, GL_TRIANGLE_FAN, GL_POLYGON, GL_QUADS, GL_QUAD_STRIP,
    GL_INVALID_VALUE, GL_INVALID_ENUM, GL_INVALID_OPERATION, GL_SELECT,
    GL_FLOAT, GL_UNSIGNED_BYTE, GL_UNSIGNED_SHORT, GL_UNSIGNED_INT, GL_RENDER, GL_SMOOTH, GL_FILL, GL_LIGHTING,
    GL_V2F, GL_V3F, GL_C4UB_V2F, GL_C4UB_V3F, GL_C3F_V3F, GL_N3F_V3F, GL_C4F_N3F_V3F,
    GL_T2F_V3F, GL_T4F_V4F, GL_T2F_C4UB_V3F, GL_T2F_C3F_V3F, GL_T2F_N3F_V3F,
    GL_T2F_C4F_N3F_V3F, GL_T4F_C4F_N3F_V4F,
} from "./constants";

/**
 * Vertices a mode consumes straight through, or -1 when it needs primitive assembly.
 * MUST agree with assembleFlatVerts: its default branch copies every source vertex, and
 * GL_TRIANGLES copies whole triangles only. For those the gather can write directly into
 * the frame arena and skip the assembly copy entirely.
 */
function passThroughCount(mode: number, count: number): number {
    switch (mode) {
        case GL_TRIANGLES: return count - (count % 3);
        case GL_TRIANGLE_STRIP: case GL_TRIANGLE_FAN: case GL_POLYGON:
        case GL_QUADS: case GL_QUAD_STRIP: return -1;
        default: return count;
    }
}

interface InterleavedFormat {
    /** Texture-coordinate components, 0 when the format carries none. */
    st: number;
    /** Colour components, 0 when the format carries none. */
    sc: number;
    colorType: number;
    hasNormal: boolean;
    /** Position components (always float). */
    sv: number;
    /** Byte offsets of colour / normal / position within one packed vertex. */
    pc: number; pn: number; pv: number;
    /** Packed stride, used when the caller passes 0. */
    stride: number;
}

/** GL 1.1 table 2.4, with sizeof(GLfloat)=4 and the 4-ubyte colour padded to 4. */
const INTERLEAVED_FORMATS: Record<number, InterleavedFormat> = {
    [GL_V2F]:             { st: 0, sc: 0, colorType: GL_FLOAT,         hasNormal: false, sv: 2, pc: 0,  pn: 0,  pv: 0,  stride: 8 },
    [GL_V3F]:             { st: 0, sc: 0, colorType: GL_FLOAT,         hasNormal: false, sv: 3, pc: 0,  pn: 0,  pv: 0,  stride: 12 },
    [GL_C4UB_V2F]:        { st: 0, sc: 4, colorType: GL_UNSIGNED_BYTE, hasNormal: false, sv: 2, pc: 0,  pn: 0,  pv: 4,  stride: 12 },
    [GL_C4UB_V3F]:        { st: 0, sc: 4, colorType: GL_UNSIGNED_BYTE, hasNormal: false, sv: 3, pc: 0,  pn: 0,  pv: 4,  stride: 16 },
    [GL_C3F_V3F]:         { st: 0, sc: 3, colorType: GL_FLOAT,         hasNormal: false, sv: 3, pc: 0,  pn: 0,  pv: 12, stride: 24 },
    [GL_N3F_V3F]:         { st: 0, sc: 0, colorType: GL_FLOAT,         hasNormal: true,  sv: 3, pc: 0,  pn: 0,  pv: 12, stride: 24 },
    [GL_C4F_N3F_V3F]:     { st: 0, sc: 4, colorType: GL_FLOAT,         hasNormal: true,  sv: 3, pc: 0,  pn: 16, pv: 28, stride: 40 },
    [GL_T2F_V3F]:         { st: 2, sc: 0, colorType: GL_FLOAT,         hasNormal: false, sv: 3, pc: 0,  pn: 0,  pv: 8,  stride: 20 },
    [GL_T4F_V4F]:         { st: 4, sc: 0, colorType: GL_FLOAT,         hasNormal: false, sv: 4, pc: 0,  pn: 0,  pv: 16, stride: 32 },
    [GL_T2F_C4UB_V3F]:    { st: 2, sc: 4, colorType: GL_UNSIGNED_BYTE, hasNormal: false, sv: 3, pc: 8,  pn: 0,  pv: 12, stride: 24 },
    [GL_T2F_C3F_V3F]:     { st: 2, sc: 3, colorType: GL_FLOAT,         hasNormal: false, sv: 3, pc: 8,  pn: 0,  pv: 20, stride: 32 },
    [GL_T2F_N3F_V3F]:     { st: 2, sc: 0, colorType: GL_FLOAT,         hasNormal: true,  sv: 3, pc: 0,  pn: 8,  pv: 20, stride: 32 },
    [GL_T2F_C4F_N3F_V3F]: { st: 2, sc: 4, colorType: GL_FLOAT,         hasNormal: true,  sv: 3, pc: 8,  pn: 24, pv: 36, stride: 48 },
    [GL_T4F_C4F_N3F_V4F]: { st: 4, sc: 4, colorType: GL_FLOAT,         hasNormal: true,  sv: 4, pc: 16, pn: 32, pv: 44, stride: 60 },
};

export function createArrayExports(
    ctx: OpenGLContext,
    getImmediateHandlers?: () => ArrayImmediateHandlers,
): Record<string, ThunkImplementation> {
    const exports: Record<string, ThunkImplementation> = {};
    const selectListArray = createArraySelectionCache();

    // Separate from decodeIndices/sequentialIndices: gathering must not overwrite
    // the source indices before their normalized stream has been published.
    let denseIndices = new Uint32Array(0);

    // idx must come from the index scratch so that [min,max] describes it.
    function draw(mode: number, idx: Uint32Array, count: number, args: number[], elements = false, clientIndexBytes = 0): void {
        if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
            ctx.error = GL_INVALID_OPERATION;
            return;
        }
        recordBufferDrawStats(ctx, count, clientIndexBytes, elements);
        const countedDeferredAttempt = recordDeferredDrawAttempt(ctx);

        const selecting = ctx.renderMode === GL_SELECT;
        if (selecting && !(globalThis as { __noGlSelectionPositionGather?: boolean }).__noGlSelectionPositionGather) {
            if (countedDeferredAttempt) recordDeferredFallbackReason(ctx, "selection", count);
            const positions = gatherSelectionPositions(ctx, idx, count);
            if (!ctx.replayingList || !selectionListsEnabled() || !selectListArray(ctx, args, positions, count)) {
                selectDraw(ctx, mode, positions, 0, count, 4);
            }
            return;
        }

        // Preserve the topology only where vertex processing is independent of
        // primitive/provoking order. Require a substantial net byte saving before
        // adding an index upload. Sparse ranges retain the existing expansion.
        const min = lastIndexMin(), denseCount = lastIndexMax() - min + 1;
        const indexCount = count - count % 3;
        const supportsIndexed = !(globalThis as { __noGlIndexedElements?: boolean }).__noGlIndexedElements && elements && mode === GL_TRIANGLES && ctx.renderMode === GL_RENDER &&
            ctx.shadeModel === GL_SMOOTH && ctx.polygonModeFront === GL_FILL && ctx.polygonModeBack === GL_FILL &&
            !ctx.enableFlags.has(GL_LIGHTING) && denseCount > 0;
        if (supportsIndexed && denseCount * 80 + indexCount * 4 < indexCount * 80 * 0.75) {
            recordDenseBufferCensus(ctx, min, denseCount, indexCount);
            if (isDeferredGeometryEnabled(ctx)) {
                if (tryEnqueueDeferredVboDraw(ctx, mode, idx, indexCount, min, lastIndexMax(), countedDeferredAttempt)) return;
            } else if (countedDeferredAttempt) {
                recordDeferredFallbackReason(ctx, "deferred path disabled", denseCount);
            }
            if (denseIndices.length < denseCount) denseIndices = new Uint32Array(Math.max(denseCount, denseIndices.length * 2));
            for (let i = 0; i < denseCount; i++) denseIndices[i] = min + i;
            const base = arenaReserve(ctx, denseCount);
            let space: VertexSpace;
            if (tryCopyRawBufferGather(ctx, min, denseCount, ctx.vertArena.data, base)) {
                space = VertexSpace.OBJECT;
            } else {
                space = gatherVertices(ctx, denseIndices, denseCount, ctx.vertArena.data, base, true);
                if (space === VertexSpace.OBJECT) {
                    storeRawBufferGather(ctx, ctx.vertArena.data, base, denseCount);
                }
            }
            gatherArenaTextureSideband(ctx, denseIndices, denseCount, base);
            const offset = ctx.commands.appendIndices(idx, indexCount, min);
            emitArenaDraw(ctx, mode, base, denseCount, space === VertexSpace.CLIP, DF_ELEMENTS_INDEXED);
            ctx.commands.setIndexRange(ctx.commands.count - 1, offset, indexCount);
            return;
        }

        const direct = passThroughCount(mode, count);
        if (countedDeferredAttempt) {
            const reason = supportsIndexed ? denseCount <= indexCount * 0.9 ? "sparse indexed triangle range up to 90%"
                : denseCount <= indexCount * 1.1 ? "sparse indexed triangle range up to 110%"
                : denseCount <= indexCount * 1.35 ? "sparse indexed triangle range up to 135%" : "sparse indexed triangle range above 135%"
                : !elements ? "non-indexed draw" : mode !== GL_TRIANGLES ? "other indexed primitive" : "other indexed state";
            recordDeferredFallbackReason(ctx, reason, direct < 0 ? count : direct);
        }
        if (direct >= 0) {
            if (direct === 0) return;
            const base = arenaReserve(ctx, direct);
            const space = gatherVertices(ctx, idx, direct, ctx.vertArena.data, base, !selecting);
            gatherArenaTextureSideband(ctx, idx, direct, base);
            emitArenaDraw(ctx, mode, base, direct, space === VertexSpace.CLIP);
            return;
        }

        const scratch = ensureGatherScratch(count);
        const space = gatherVertices(ctx, idx, count, scratch, 0, !selecting);
        const directions = gatherCubeDirections(ctx, idx, count, scratch, 0);
        emitDrawCommandFlat(ctx, mode, scratch, count, space === VertexSpace.CLIP, false, directions, directions ? gatherCubeQ(ctx, idx, count) : null);
    }

    exports['glVertexPointer'] = (_c, _m, args): number => {
        ctx.vertexArray.size = args[0] | 0;
        ctx.vertexArray.type = args[1] >>> 0;
        ctx.vertexArray.stride = args[2] | 0;
        ctx.vertexArray.pointer = args[3] >>> 0;
        captureArrayBuffer(ctx, BUFFER_SLOT_VERTEX);
        return 0;
    };

    exports['glNormalPointer'] = (_c, _m, args): number => {
        ctx.normalArray.type = args[0] >>> 0;
        ctx.normalArray.stride = args[1] | 0;
        ctx.normalArray.pointer = args[2] >>> 0;
        ctx.normalArray.size = 3;
        captureArrayBuffer(ctx, BUFFER_SLOT_NORMAL);
        return 0;
    };

    exports['glColorPointer'] = (_c, _m, args): number => {
        ctx.colorArray.size = args[0] | 0;
        ctx.colorArray.type = args[1] >>> 0;
        ctx.colorArray.stride = args[2] | 0;
        ctx.colorArray.pointer = args[3] >>> 0;
        captureArrayBuffer(ctx, BUFFER_SLOT_COLOR);
        return 0;
    };

    exports['glTexCoordPointer'] = (_c, _m, args): number => {
        const unit = ctx.clientActiveTextureUnit;
        if (unit < ctx.texCoordArrays.length) {
            ctx.texCoordArrays[unit].size = args[0] | 0;
            ctx.texCoordArrays[unit].type = args[1] >>> 0;
            ctx.texCoordArrays[unit].stride = args[2] | 0;
            ctx.texCoordArrays[unit].pointer = args[3] >>> 0;
            if (unit < 2) captureArrayBuffer(ctx, BUFFER_SLOT_TC0 + unit);
        }
        return 0;
    };

    exports['glEnableClientState'] = (_c, _m, args): number => {
        const cap = args[0] >>> 0;
        switch (cap) {
            case GL_VERTEX_ARRAY: ctx.vertexArray.enabled = true; break;
            case GL_NORMAL_ARRAY: ctx.normalArray.enabled = true; break;
            case GL_COLOR_ARRAY: ctx.colorArray.enabled = true; break;
            case GL_TEXTURE_COORD_ARRAY:
                if (ctx.clientActiveTextureUnit < ctx.texCoordArrays.length)
                    ctx.texCoordArrays[ctx.clientActiveTextureUnit].enabled = true;
                break;
        }
        return 0;
    };

    exports['glDisableClientState'] = (_c, _m, args): number => {
        const cap = args[0] >>> 0;
        switch (cap) {
            case GL_VERTEX_ARRAY: ctx.vertexArray.enabled = false; break;
            case GL_NORMAL_ARRAY: ctx.normalArray.enabled = false; break;
            case GL_COLOR_ARRAY: ctx.colorArray.enabled = false; break;
            case GL_TEXTURE_COORD_ARRAY:
                if (ctx.clientActiveTextureUnit < ctx.texCoordArrays.length)
                    ctx.texCoordArrays[ctx.clientActiveTextureUnit].enabled = false;
                break;
        }
        return 0;
    };

    exports['glArrayElement'] = (sysCtx, mem, args): number => {
        if (isBufferFeatureActive(ctx) && getImmediateHandlers) {
            executeVboArrayElement(ctx, args[0] | 0, getImmediateHandlers(), sysCtx, mem);
            return 0;
        }
        const idx = sequentialIndices(args[0] | 0, 1);
        if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
            ctx.error = GL_INVALID_OPERATION;
            return 0;
        }
        const base = immediateReserveVertex(ctx);
        // The immediate buffer is transformed at glEnd, so object space is mandatory here.
        gatherVertices(ctx, idx, 1, ctx.immediateFlatBuf, base, false);
        const directions = gatherCubeDirections(ctx, idx, 1, ctx.immediateFlatBuf, base);
        if (directions) {
            const q = gatherCubeQ(ctx, idx, 1);
            setImmediateCubeDirection(ctx, base / VERT_FLOATS, directions[0], directions[1], q?.[0] ?? 1, q?.[1] ?? 1);
        }
        ctx.immediateFlatBuf[base+15] = immediateMaterialIndex(ctx);
        return 0;
    };

    exports['glDrawArrays'] = (_c, _m, args): number => {
        const mode = args[0] >>> 0;
        const first = args[1] | 0;
        const count = args[2] | 0;
        if (count <= 0) return 0;
        draw(mode, sequentialIndices(first, count), count, args);
        return 0;
    };

    exports['glDrawElements'] = (_c, _m, args): number => {
        const mode = args[0] >>> 0;
        const count = args[1] | 0;
        const type = args[2] >>> 0;
        const indicesPtr = args[3] >>> 0;
        if (count <= 0) return 0;
        const { idx, clientIndexBytes } = decodeElementIndices(ctx, count, type, indicesPtr);
        if (!idx) return 0;
        draw(mode, idx, count, args, true, clientIndexBytes);
        return 0;
    };

    /**
     * start/end let a driver bound the range it touches without scanning the indices.
     * We decode the indices into a scratch anyway and get the EXACT [min,max] out of
     * that pass for free, which is a tighter bound than the declared one and cannot be
     * wrong — so the declared range is only validated, never used to bound anything.
     */
    exports['glDrawRangeElements'] = (_c, _m, args): number => {
        const mode = args[0] >>> 0;
        const start = args[1] >>> 0;
        const end = args[2] >>> 0;
        const count = args[3] | 0;
        const type = args[4] >>> 0;
        const indicesPtr = args[5] >>> 0;
        if (end < start) { ctx.error = GL_INVALID_VALUE; return 0; }
        if (count <= 0) return 0;
        const { idx, clientIndexBytes } = decodeElementIndices(ctx, count, type, indicesPtr);
        if (!idx) return 0;
        draw(mode, idx, count, args, true, clientIndexBytes);
        return 0;
    };

    /**
     * glInterleavedArrays SETS the four client array pointers and their enables from one
     * packed buffer (GL 1.1 §2.8, table 2.4) — as a no-op it silently leaves whatever the
     * app configured before, so the next draw renders stale geometry.
     */
    exports['glInterleavedArrays'] = (_c, _m, args): number => {
        const format = args[0] >>> 0;
        let stride = args[1] | 0;
        const pointer = args[2] >>> 0;

        const fmt = INTERLEAVED_FORMATS[format];
        if (!fmt) { ctx.error = GL_INVALID_ENUM; return 0; }
        if (stride < 0) { ctx.error = GL_INVALID_VALUE; return 0; }
        if (stride === 0) stride = fmt.stride;

        const unit = ctx.clientActiveTextureUnit;
        const tc = ctx.texCoordArrays[unit];
        if (tc) {
            tc.enabled = fmt.st > 0;
            if (fmt.st > 0) {
                tc.size = fmt.st; tc.type = GL_FLOAT; tc.stride = stride; tc.pointer = pointer;
                if (unit < 2) captureArrayBuffer(ctx, BUFFER_SLOT_TC0 + unit);
            }
        }

        ctx.colorArray.enabled = fmt.sc > 0;
        if (fmt.sc > 0) {
            ctx.colorArray.size = fmt.sc;
            ctx.colorArray.type = fmt.colorType;
            ctx.colorArray.stride = stride;
            ctx.colorArray.pointer = pointer + fmt.pc;
            captureArrayBuffer(ctx, BUFFER_SLOT_COLOR);
        }

        ctx.normalArray.enabled = fmt.hasNormal;
        if (fmt.hasNormal) {
            ctx.normalArray.size = 3;
            ctx.normalArray.type = GL_FLOAT;
            ctx.normalArray.stride = stride;
            ctx.normalArray.pointer = pointer + fmt.pn;
            captureArrayBuffer(ctx, BUFFER_SLOT_NORMAL);
        }

        ctx.vertexArray.enabled = true;
        ctx.vertexArray.size = fmt.sv;
        ctx.vertexArray.type = GL_FLOAT;
        ctx.vertexArray.stride = stride;
        ctx.vertexArray.pointer = pointer + fmt.pv;
        captureArrayBuffer(ctx, BUFFER_SLOT_VERTEX);
        return 0;
    };
    exports['glEdgeFlagPointer'] = (): number => 0;
    exports['glIndexPointer'] = (): number => 0;

    /**
     * EXT_compiled_vertex_array. The lock is the application promising that the arrays
     * enabled RIGHT NOW hold static data over [first, first+count) until the unlock, so
     * each unique vertex can be converted and transformed once and reused across the
     * draws that follow. It is a hint: everything renders identically if it never comes.
     */
    exports['glLockArraysEXT'] = (_c, _m, args): number => {
        cvaLock(ctx, args[0] | 0, args[1] | 0);
        return 0;
    };

    exports['glUnlockArraysEXT'] = (): number => {
        cvaUnlock(ctx);
        return 0;
    };

    return exports;
}
