import type { SessionBinding } from "../../savestate/session-binding";
import type { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { OpenGLContext, VERT_FLOATS } from "./context";
import {
    BUFFER_SLOT_COLOR, BUFFER_SLOT_NORMAL, BUFFER_SLOT_TC0, BUFFER_SLOT_TC1, BUFFER_SLOT_VERTEX,
    bufferViews, getElementBuffer, hasArraySource,
} from "./buffer-context";
import {
    decodeDrawIndicesSimd, decodeIndices, ensureGatherScratch, gatherTexCoordRQ, gatherVertices, guestViews,
    lastIndexMax, lastIndexMin, sequentialIndices, validateClientArrayRange,
} from "./client-arrays";
import {
    GL_INVALID_ENUM, GL_INVALID_OPERATION, GL_INVALID_VALUE, GL_TEXTURE0,
    GL_UNSIGNED_BYTE, GL_UNSIGNED_INT, GL_UNSIGNED_SHORT,
} from "./constants";

export const INTERNAL_LIST_BARRIER = "__glListSnapshotBarrier";
export const MAX_LIST_CAPTURE_BYTES = 64 * 1024 * 1024;
const GL_OUT_OF_MEMORY = 0x0505;

const _f32: SessionBinding<"@transient(floating point conversion scratch)", Float32Array<ArrayBuffer>> = new Float32Array(1);
const _u32: SessionBinding<"@transient(bit view of conversion scratch)", Uint32Array<ArrayBuffer>> = new Uint32Array(_f32.buffer);

function f32Bits(v: number): number {
    _f32[0] = v;
    return _u32[0] >>> 0;
}

function estimateCommandBytes(argCount: number): number {
    return 64 + argCount * 8;
}

interface ListRecordingState {
    listId: number | null;
    inBegin: boolean;
    bytes: number;
}

const recordingStates: SessionBinding<"@refuse(VBO list recording requires live bindings)", WeakMap<OpenGLContext, ListRecordingState>> = new WeakMap();

function getRecordingState(ctx: OpenGLContext): ListRecordingState {
    let state = recordingStates.get(ctx);
    if (!state || state.listId !== ctx.compilingList) {
        state = { listId: ctx.compilingList, inBegin: false, bytes: 0 };
        recordingStates.set(ctx, state);
    }
    return state;
}

export function resetListRecordingState(ctx: OpenGLContext): void {
    recordingStates.delete(ctx);
}

export function notifyListRecordingCommand(ctx: OpenGLContext, name: string, argCount: number): void {
    const state = getRecordingState(ctx);
    state.bytes += estimateCommandBytes(argCount);
    if (name === "glBegin") {
        state.inBegin = true;
    } else if (name === "glEnd") {
        state.inBegin = false;
    }
}

export function indexElemSize(type: number): number {
    switch (type) {
        case GL_UNSIGNED_BYTE: return 1;
        case GL_UNSIGNED_SHORT: return 2;
        case GL_UNSIGNED_INT: return 4;
        default: return 0;
    }
}

export function decodeElementIndices(
    ctx: OpenGLContext,
    count: number,
    type: number,
    indicesPtr: number,
    allowBorrow = false,
): { idx: Uint32Array | null; clientIndexBytes: number } {
    const elemBuf = getElementBuffer(ctx);
    if (elemBuf !== null) {
        if (elemBuf.mapped) {
            ctx.error = GL_INVALID_OPERATION;
            return { idx: null, clientIndexBytes: 0 };
        }
        const es = indexElemSize(type);
        if (es === 0) {
            ctx.error = GL_INVALID_ENUM;
            return { idx: null, clientIndexBytes: 0 };
        }
        if (indicesPtr + count * es > elemBuf.size) {
            ctx.error = GL_INVALID_OPERATION;
            return { idx: null, clientIndexBytes: 0 };
        }
        return { idx: decodeIndices(bufferViews(elemBuf), indicesPtr, type, count), clientIndexBytes: 0 };
    }
    if (!indicesPtr) return { idx: null, clientIndexBytes: 0 };
    const views = guestViews(ctx);
    const direct = allowBorrow && (globalThis as { __openglSimdDrawIndexRange?: boolean }).__openglSimdDrawIndexRange !== false
        ? decodeDrawIndicesSimd(ctx.process.v86?.cpu?.wasm_memory, views, indicesPtr, type, count) : null;
    const idx = direct ?? decodeIndices(views, indicesPtr, type, count);
    if (!idx) {
        ctx.error = GL_INVALID_ENUM;
        return { idx: null, clientIndexBytes: 0 };
    }
    return { idx, clientIndexBytes: count * indexElemSize(type) };
}

export interface ArrayImmediateHandlers {
    color4f?: ThunkImplementation;
    normal3f?: ThunkImplementation;
    vertex4f?: ThunkImplementation;
    multiTexCoord4f?: ThunkImplementation;
}

export function executeVboArrayElement(
    ctx: OpenGLContext,
    index: number,
    handlers: ArrayImmediateHandlers,
    sysCtx: Parameters<ThunkImplementation>[0],
    mem: Parameters<ThunkImplementation>[1],
): void {
    const idx = sequentialIndices(index, 1);
    if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
        ctx.error = GL_INVALID_OPERATION;
        return;
    }
    const scratch = ensureGatherScratch(1);
    gatherVertices(ctx, idx, 1, scratch, 0, false);

    const colEnabled = hasArraySource(ctx, BUFFER_SLOT_COLOR, ctx.colorArray);
    const nrmEnabled = hasArraySource(ctx, BUFFER_SLOT_NORMAL, ctx.normalArray);
    const tc0Enabled = !!ctx.texCoordArrays[0] && hasArraySource(ctx, BUFFER_SLOT_TC0, ctx.texCoordArrays[0]);
    const tc1Enabled = !!ctx.texCoordArrays[1] && hasArraySource(ctx, BUFFER_SLOT_TC1, ctx.texCoordArrays[1]);
    const posEnabled = hasArraySource(ctx, BUFFER_SLOT_VERTEX, ctx.vertexArray);

    const tc0RQ = tc0Enabled ? gatherTexCoordRQ(ctx, 0, idx, 1) : null;
    const tc1RQ = tc1Enabled ? gatherTexCoordRQ(ctx, 1, idx, 1) : null;

    if (colEnabled && handlers.color4f) {
        handlers.color4f(sysCtx, mem, [f32Bits(scratch[4]), f32Bits(scratch[5]), f32Bits(scratch[6]), f32Bits(scratch[7])]);
    }
    if (nrmEnabled && handlers.normal3f) {
        handlers.normal3f(sysCtx, mem, [f32Bits(scratch[8]), f32Bits(scratch[9]), f32Bits(scratch[10])]);
    }
    if (tc0Enabled && tc0RQ && handlers.multiTexCoord4f) {
        handlers.multiTexCoord4f(sysCtx, mem, [GL_TEXTURE0, f32Bits(scratch[11]), f32Bits(scratch[12]), f32Bits(tc0RQ[0]), f32Bits(tc0RQ[1])]);
    }
    if (tc1Enabled && tc1RQ && handlers.multiTexCoord4f) {
        handlers.multiTexCoord4f(sysCtx, mem, [GL_TEXTURE0 + 1, f32Bits(scratch[13]), f32Bits(scratch[14]), f32Bits(tc1RQ[0]), f32Bits(tc1RQ[1])]);
    }
    if (ctx.immediateMode && posEnabled && handlers.vertex4f) {
        handlers.vertex4f(sysCtx, mem, [f32Bits(scratch[0]), f32Bits(scratch[1]), f32Bits(scratch[2]), f32Bits(scratch[3])]);
    }
}

function emitSnapshottedVertices(
    ctx: OpenGLContext,
    idx: Uint32Array,
    count: number,
    wrapBeginMode: number | null,
    emitVertex: boolean,
): void {
    const posEnabled = hasArraySource(ctx, BUFFER_SLOT_VERTEX, ctx.vertexArray);
    if (wrapBeginMode !== null && !posEnabled) return;

    const colEnabled = hasArraySource(ctx, BUFFER_SLOT_COLOR, ctx.colorArray);
    const nrmEnabled = hasArraySource(ctx, BUFFER_SLOT_NORMAL, ctx.normalArray);
    const tc0Enabled = !!ctx.texCoordArrays[0] && hasArraySource(ctx, BUFFER_SLOT_TC0, ctx.texCoordArrays[0]);
    const tc1Enabled = !!ctx.texCoordArrays[1] && hasArraySource(ctx, BUFFER_SLOT_TC1, ctx.texCoordArrays[1]);

    const state = getRecordingState(ctx);
    let perVertexBytes = 0;
    if (colEnabled) perVertexBytes += estimateCommandBytes(4);
    if (nrmEnabled) perVertexBytes += estimateCommandBytes(3);
    if (tc0Enabled) perVertexBytes += estimateCommandBytes(5);
    if (tc1Enabled) perVertexBytes += estimateCommandBytes(5);
    if (emitVertex && posEnabled) perVertexBytes += estimateCommandBytes(4);

    const overheadBytes = wrapBeginMode !== null
        ? estimateCommandBytes(1) + estimateCommandBytes(0) + estimateCommandBytes(0)
        : (state.inBegin ? estimateCommandBytes(0) : 0);
    const addedBytes = overheadBytes + count * perVertexBytes;
    if (state.bytes + addedBytes > MAX_LIST_CAPTURE_BYTES) {
        ctx.error = GL_OUT_OF_MEMORY;
        return;
    }

    const scratch = ensureGatherScratch(count);
    gatherVertices(ctx, idx, count, scratch, 0, false);
    const tc0RQ = tc0Enabled ? gatherTexCoordRQ(ctx, 0, idx, count) : null;
    const tc1RQ = tc1Enabled ? gatherTexCoordRQ(ctx, 1, idx, count) : null;

    if (wrapBeginMode !== null) {
        ctx.compilingCommands.push({ fn: "glBegin", args: [wrapBeginMode] });
        ctx.compilingCommands.push({ fn: INTERNAL_LIST_BARRIER, args: [] });
    } else if (state.inBegin) {
        ctx.compilingCommands.push({ fn: INTERNAL_LIST_BARRIER, args: [] });
    }

    for (let i = 0; i < count; i++) {
        const b = i * VERT_FLOATS;
        if (colEnabled) {
            ctx.compilingCommands.push({
                fn: "glColor4f",
                args: [f32Bits(scratch[b + 4]), f32Bits(scratch[b + 5]), f32Bits(scratch[b + 6]), f32Bits(scratch[b + 7])],
            });
        }
        if (nrmEnabled) {
            ctx.compilingCommands.push({
                fn: "glNormal3f",
                args: [f32Bits(scratch[b + 8]), f32Bits(scratch[b + 9]), f32Bits(scratch[b + 10])],
            });
        }
        if (tc0Enabled && tc0RQ) {
            ctx.compilingCommands.push({
                fn: "glMultiTexCoord4f",
                args: [GL_TEXTURE0, f32Bits(scratch[b + 11]), f32Bits(scratch[b + 12]), f32Bits(tc0RQ[i * 2]), f32Bits(tc0RQ[i * 2 + 1])],
            });
        }
        if (tc1Enabled && tc1RQ) {
            ctx.compilingCommands.push({
                fn: "glMultiTexCoord4f",
                args: [GL_TEXTURE0 + 1, f32Bits(scratch[b + 13]), f32Bits(scratch[b + 14]), f32Bits(tc1RQ[i * 2]), f32Bits(tc1RQ[i * 2 + 1])],
            });
        }
        if (emitVertex && posEnabled) {
            ctx.compilingCommands.push({
                fn: "glVertex4f",
                args: [f32Bits(scratch[b]), f32Bits(scratch[b + 1]), f32Bits(scratch[b + 2]), f32Bits(scratch[b + 3])],
            });
        }
    }

    if (wrapBeginMode !== null) {
        ctx.compilingCommands.push({ fn: "glEnd", args: [] });
    }
    state.bytes += addedBytes;
}

export function recordArrayListCommand(ctx: OpenGLContext, name: string, args: number[]): boolean {
    if (name === "glDrawArrays" || name === "glDrawElements" || name === "glDrawRangeElements") {
        const count = (name === "glDrawArrays" ? args[2] : name === "glDrawRangeElements" ? args[3] : args[1]) | 0;
        if ((args[0] >>> 0) > 9) {
            ctx.error ||= GL_INVALID_ENUM;
            return true;
        }
        if (name === "glDrawArrays" && (args[1] | 0) < 0) {
            ctx.error ||= GL_INVALID_VALUE;
            return true;
        }
        if (count < 0) {
            ctx.error ||= GL_INVALID_VALUE;
            return true;
        }
        if (getRecordingState(ctx).inBegin) {
            ctx.error ||= GL_INVALID_OPERATION;
            return true;
        }
        if (count > Math.floor(MAX_LIST_CAPTURE_BYTES / estimateCommandBytes(4))) {
            ctx.error ||= GL_OUT_OF_MEMORY;
            return true;
        }
    }
    if (name === "glArrayElement") {
        const idx = sequentialIndices(args[0] | 0, 1);
        if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
            ctx.error = GL_INVALID_OPERATION;
            return true;
        }
        const state = getRecordingState(ctx);
        emitSnapshottedVertices(ctx, idx, 1, null, state.inBegin);
        return true;
    }
    if (name === "glDrawArrays") {
        const mode = args[0] >>> 0;
        const first = args[1] | 0;
        const count = args[2] | 0;
        if (count <= 0) return true;
        const idx = sequentialIndices(first, count);
        if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
            ctx.error = GL_INVALID_OPERATION;
            return true;
        }
        emitSnapshottedVertices(ctx, idx, count, mode, true);
        return true;
    }
    if (name === "glDrawElements" || name === "glDrawRangeElements") {
        const isRange = name === "glDrawRangeElements";
        const mode = args[0] >>> 0;
        if (isRange && (args[2] >>> 0) < (args[1] >>> 0)) {
            ctx.error = GL_INVALID_VALUE;
            return true;
        }
        const count = (isRange ? args[3] : args[1]) | 0;
        const type = (isRange ? args[4] : args[2]) >>> 0;
        const indicesPtr = (isRange ? args[5] : args[3]) >>> 0;
        if (count <= 0) return true;
        const { idx } = decodeElementIndices(ctx, count, type, indicesPtr);
        if (!idx) return true;
        if (!validateClientArrayRange(ctx, lastIndexMin(), lastIndexMax())) {
            ctx.error = GL_INVALID_OPERATION;
            return true;
        }
        emitSnapshottedVertices(ctx, idx, count, mode, true);
        return true;
    }
    return false;
}
