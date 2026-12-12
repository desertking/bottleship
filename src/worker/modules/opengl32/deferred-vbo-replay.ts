import { JOURNAL_RING_ENTRIES } from "./deferred-vbo-journal";
import { createContextBufferExports, peekBufferBindings } from "./buffer-context";
import type { GLBufferBindings, GLBufferObject } from "./buffer-objects";
import { OpenGLVboGpuFrameBuilder, type OpenGLVboGpuFrame } from "./deferred-vbo-gpu-frame";
import {
    elemSize,
    gatherArenaTextureSideband,
    gatherVertices,
    sequentialIndices,
    VertexSpace,
} from "./client-arrays";
import { GL_EYE_LINEAR, GL_OBJECT_LINEAR, GL_TRIANGLES } from "./constants";
import {
    CI_FLAGS,
    CI_VERT_COUNT,
    CI_VERT_OFFSET,
    CMD_I32,
    createOpenGLContext,
    createTextureUnit,
    DF_THIRD_TEXTURE,
    DF_ELEMENTS_INDEXED,
    DF_GPU_VBO,
    DF_VERTEX_REUSED,
    GLDrawCommandType,
    textureStackForUnit,
    VERT_FLOATS,
    type GLArrayPointer,
    type GLCommandStream,
    type OpenGLContext,
} from "./context";
import { applyCubeTextureMatrices, prepareGeneratedQ, publishProjectiveQ, reserveCubeDirections } from "./cube-coordinates";
import { applyTexGenFlat, transformFlatVerts } from "./immediate";
import { applyLightingFlat } from "./lighting";
import { generateThirdTextureCoordinates, MAX_THIRD_COORD_WORDS } from "./third-texture";
import { dedupEmittedVertices } from "./vertex-dedup";
import {
    createPersistentVboFrameView, PERSISTENT_VBO_MAX_BYTES, PERSISTENT_VBO_MAX_OBJECTS,
    EVENT_DATA,
    EVENT_DELETE,
    EVENT_DRAW,
    EVENT_F64_STRIDE,
    EVENT_I32_STRIDE,
    EVENT_SUBDATA,
    EVENT_SUBDATA_SNAPSHOT,
    JOURNAL_HEADER_BYTES,
    unpackFlatCpuPrepState,
    VDF64_SLOTS_BASE,
    VDI_ARRAYS_BASE,
    VDI_COMMAND_INDEX,
    VDI_DENSE_COUNT,
    VDI_ENABLE_BITS,
    VDI_INDEX_COUNT,
    VDI_INDEX_OFFSET_WORDS,
    VDI_MIN,
    VDI_TEX0_BITS,
    VDI_TEX1_BITS,
    VDI_TEX2_BITS,
    VDI_TEXGEN0_MODES,
    VDI_TEXGEN1_MODES,
    type PackedTextureUnitState,
    type PersistentVboFrameTransfer,
    type PersistentVboFrameView,
} from "./deferred-vbo-frame";

const GL_ARRAY_BUFFER = 0x8892;
const DEFAULT_WORKER_VBO_MAX_BYTES = PERSISTENT_VBO_MAX_BYTES;
const DEFAULT_WORKER_VBO_MAX_OBJECTS = PERSISTENT_VBO_MAX_OBJECTS;
const EMPTY_MEMORY = new Uint8Array(0);

interface WorkerVboEntry {
    serial: number;
    epoch: number;
    byteLength: number;
    obj: GLBufferObject;
}

export interface DeferredThirdReceipt {
    completedDraws: number;
    completedVertices: number;
    nativeCopiedBytes: number;
    nativeForwardedBytes: number;
}

export interface DeferredMaterializeResult {
    vertArena: Float32Array;
    cubeDirections: Float32Array | null;
    thirdTexCoords: Float32Array | null;
    usedVertices: number;
    completedDraws: number;
    errors: number;
    thirdGeometry: DeferredThirdReceipt;
    gpuFrame?: OpenGLVboGpuFrame;
    workerDataBytes: number;
    workerSubDataBytes: number;
}

function copyArrayDescriptor(dst: GLArrayPointer, src: GLArrayPointer): void {
    dst.size = src.size;
    dst.type = src.type;
    dst.stride = src.stride;
    dst.pointer = src.pointer;
    dst.enabled = src.enabled;
}

function restoreTextureUnitForReplay(ctx: OpenGLContext, unitIndex: number, src: PackedTextureUnitState): void {
    const unit = ctx.textureUnits[unitIndex];
    unit.enabled2d = src.enabled2d;
    unit.enabledCube = src.enabledCube;
    unit.texGenMask = src.texGenMask;
    for (let c = 0; c < 4; c++) {
        unit.texGen[c].mode = src.texGen[c].mode;
        unit.texGen[c].objectPlane.set(src.texGen[c].objectPlane);
        unit.texGen[c].eyePlane.set(src.texGen[c].eyePlane);
    }
    const stack = textureStackForUnit(ctx, unitIndex);
    stack.stack[stack.top].set(src.textureMatrix);
}

function restoreThirdTexture(ctx: OpenGLContext, bits: number, data: Float32Array, base: number): void {
    if (!(bits & 1)) {
        if (ctx.textureUnits[2]) {
            ctx.textureUnits[2].enabled2d = false;
            ctx.textureUnits[2].enabledCube = false;
            ctx.textureUnits[2].texGenMask = 0;
        }
        return;
    }
    if (!ctx.textureUnits[2]) {
        ctx.textureUnits.push(createTextureUnit());
        ctx.texCoordArrays.push({ enabled: false, size: 4, type: 0x1406, stride: 0, pointer: 0 });
        ctx.currentTexCoord.push(new Float32Array([0, 0, 0, 1]));
    }
    const unit = ctx.textureUnits[2];
    unit.enabled2d = true;
    unit.enabledCube = false;
    unit.texGenMask = (bits >>> 1) & 0xf;
    ctx.currentTexCoord[2].set(data.subarray(base + 144, base + 148));
    for (let lane = 0; lane < 3; lane++) {
        const coord = lane === 2 ? 3 : lane;
        unit.texGen[coord].mode = bits & (1 << (5 + lane)) ? GL_EYE_LINEAR : GL_OBJECT_LINEAR;
        unit.texGen[coord].objectPlane.set(data.subarray(base + 148 + lane * 8, base + 152 + lane * 8));
        unit.texGen[coord].eyePlane.set(data.subarray(base + 152 + lane * 8, base + 156 + lane * 8));
    }
}

export class DeferredVboReplaySession {
    readonly ctx: OpenGLContext;
    readonly bindings: GLBufferBindings;
    private readonly maxBytes: number;
    private readonly maxObjects: number;
    private readonly entries = new Map<number, WorkerVboEntry>();
    private outputIndices: Uint32Array = new Uint32Array(4096);
    private outputIndexRanges: Int32Array = new Int32Array(0);
    private liveBytes = 0;
    private indexScratch = new Uint32Array(0);
    private gpuBuilder?: OpenGLVboGpuFrameBuilder;

    constructor(maxBytes = DEFAULT_WORKER_VBO_MAX_BYTES, maxObjects = DEFAULT_WORKER_VBO_MAX_OBJECTS) {
        this.maxBytes = maxBytes;
        this.maxObjects = maxObjects;
        type MockProcess = Parameters<typeof createOpenGLContext>[0];
        const mockProcess = { getCurrentMemory: () => EMPTY_MEMORY } as unknown as MockProcess;
        this.ctx = createOpenGLContext(mockProcess);

        const dummyMem = new Uint8Array(8);
        const exports = createContextBufferExports(this.ctx);
        type ThunkArgs = Parameters<typeof exports.glBindBuffer>;
        exports.glBindBuffer({} as ThunkArgs[0], dummyMem, [GL_ARRAY_BUFFER, 1] as unknown as ThunkArgs[2]);
        exports.glBindBuffer({} as ThunkArgs[0], dummyMem, [GL_ARRAY_BUFFER, 0] as unknown as ThunkArgs[2]);

        const bindings = peekBufferBindings(this.ctx);
        if (!bindings) {
            throw new Error("Failed to initialize worker GLBufferBindings");
        }
        bindings.namespace.deleteName(1, bindings);
        this.bindings = bindings;
    }

    private applyData(serial: number, epoch: number, src: Uint8Array): boolean {
        const existing = this.entries.get(serial);
        if (!existing && this.entries.size >= this.maxObjects) return false;
        if (existing && epoch <= existing.epoch) return false;
        const prevBytes = existing ? existing.byteLength : 0;
        const nextLiveBytes = this.liveBytes - prevBytes + src.byteLength;
        if (nextLiveBytes > this.maxBytes) return false;

        const ownedCopy = new Uint8Array(src.byteLength);
        if (src.byteLength > 0) ownedCopy.set(src);

        const obj = existing?.obj ?? this.bindings.namespace.getOrCreateOnBind(serial);
        this.bindings.namespace.checkAndApplyData(obj, ownedCopy.byteLength, obj.usage, ownedCopy);
        obj.contentEpoch = epoch;

        this.liveBytes = nextLiveBytes;
        this.entries.set(serial, { serial, epoch, byteLength: ownedCopy.byteLength, obj });
        return true;
    }

    private applySubData(serial: number, epoch: number, dstOffset: number, src: Uint8Array): boolean {
        const entry = this.entries.get(serial);
        if (!entry || epoch !== entry.epoch + 1) return false;
        if (dstOffset < 0 || dstOffset + src.byteLength > entry.byteLength) return false;
        if (src.byteLength > 0) entry.obj.data.set(src, dstOffset);
        entry.epoch = epoch;
        entry.obj.contentEpoch = epoch;
        return true;
    }

    /** One validated range contains the final values for every revision after predecessor. */
    private applySubDataSnapshot(
        serial: number, targetEpoch: number, dstOffset: number,
        bytes: Uint8Array, header: DataView, srcOff: number, length: number,
    ): boolean {
        const predecessor = header.getFloat64(srcOff, true);
        const logicalSize = header.getUint32(srcOff + 8, true);
        const entry = this.entries.get(serial);
        if (!entry || !Number.isSafeInteger(predecessor) || predecessor < 1
            || !Number.isSafeInteger(targetEpoch) || targetEpoch <= predecessor || targetEpoch - predecessor > JOURNAL_RING_ENTRIES
            || entry.epoch !== predecessor || entry.obj.contentEpoch !== predecessor
            || entry.obj.mapped || logicalSize !== entry.byteLength || entry.obj.size !== logicalSize || entry.obj.data.byteLength !== logicalSize
            || length <= 0 || dstOffset < 0 || dstOffset + length > logicalSize) return false;
        entry.obj.data.set(bytes.subarray(srcOff + JOURNAL_HEADER_BYTES, srcOff + JOURNAL_HEADER_BYTES + length), dstOffset);
        entry.epoch = targetEpoch;
        entry.obj.contentEpoch = targetEpoch;
        return true;
    }

    private applyDelete(serial: number): void {
        const entry = this.entries.get(serial);
        if (!entry) return;
        this.liveBytes -= entry.byteLength;
        this.entries.delete(serial);
        this.bindings.namespace.deleteName(serial, this.bindings);
    }

    private getNormalizedIndices(src: Uint32Array, min: number): Uint32Array {
        if (this.indexScratch.length < src.length) {
            this.indexScratch = new Uint32Array(src.length);
        }
        const out = this.indexScratch.subarray(0, src.length);
        for (let i = 0; i < src.length; i++) {
            out[i] = src[i] - min;
        }
        return out;
    }

    private materializeNativeCommand(
        commands: GLCommandStream, cmdIdx: number, nativeVertices: Float32Array,
        nativeCubeDirections: Float32Array | undefined, nativeIndices: Uint32Array | undefined,
        nativeIndexRanges: Int32Array | undefined, nativeCubeQ: Float32Array | undefined,
    ): void {
        if (commands.typeAt(cmdIdx) !== GLDrawCommandType.DRAW) return;
        const I = commands.i32, at = cmdIdx * CMD_I32;
        const flags = I[at + CI_FLAGS], count = I[at + CI_VERT_COUNT];
        const oldBase = I[at + CI_VERT_OFFSET], arena = this.ctx.vertArena;
        const floats = count * VERT_FLOATS;
        if (!Number.isSafeInteger(oldBase) || oldBase < 0 || !Number.isSafeInteger(count) || count < 0 ||
            oldBase + floats > nativeVertices.length) throw new Error("Invalid native geometry range");
        const base = arena.used;
        arena.reserve(count);
        arena.data.set(nativeVertices.subarray(oldBase, oldBase + floats), base);
        const oldSide = oldBase / VERT_FLOATS * 2, newSide = base / VERT_FLOATS * 2;
        const sideEnd = newSide + count * 2;
        if (nativeCubeDirections || arena.cubeDirections) {
            const out = reserveCubeDirections(arena, sideEnd);
            out.fill(0, newSide, sideEnd);
            if (nativeCubeDirections && oldSide + count * 2 <= nativeCubeDirections.length) {
                out.set(nativeCubeDirections.subarray(oldSide, oldSide + count * 2), newSide);
            }
        }
        if (nativeCubeQ || arena.cubeQ) {
            if (!arena.cubeQ || arena.cubeQ.length < sideEnd) {
                const next = new Float32Array(Math.max(sideEnd, (arena.cubeQ?.length ?? 128) * 2)).fill(1);
                if (arena.cubeQ) next.set(arena.cubeQ);
                arena.cubeQ = next;
            }
            arena.cubeQ.fill(1, newSide, sideEnd);
            if (nativeCubeQ && oldSide + count * 2 <= nativeCubeQ.length) {
                arena.cubeQ.set(nativeCubeQ.subarray(oldSide, oldSide + count * 2), newSide);
            }
        }
        arena.used = base + floats;
        I[at + CI_VERT_OFFSET] = base;
        // Recreate the immutable logical output, including previously reused Main
        // ranges, then apply one ordered Worker dedup pass to the final arena.
        I[at + CI_FLAGS] = flags & ~DF_VERTEX_REUSED;
        if (flags & DF_ELEMENTS_INDEXED) {
            if (!nativeIndices || !nativeIndexRanges) throw new Error("Missing native indices");
            const off = nativeIndexRanges[cmdIdx * 2], n = nativeIndexRanges[cmdIdx * 2 + 1];
            if (off < 0 || n < 0 || off + n > nativeIndices.length) throw new Error("Invalid native index range");
            const output = commands.appendIndices(nativeIndices.subarray(off, off + n), n, 0);
            commands.setIndexRange(cmdIdx, output, n);
        }
        dedupEmittedVertices(this.ctx, cmdIdx);
    }

    private materializeDeferredDraw(
        view: PersistentVboFrameView,
        commands: GLCommandStream,
        drawIndex: number,
        cmdIdx: number,
        gpuBuilder?: OpenGLVboGpuFrameBuilder,
    ): boolean {
        if (drawIndex < 0 || drawIndex >= view.drawCount || cmdIdx < 0 || cmdIdx >= commands.count) {
            return false;
        }
        const { layout, descI32, descU32, descF64, indexU32, stateF32 } = view;
        const dBase = drawIndex * layout.descWordsStride;
        const f64Base = drawIndex * (layout.descWordsStride >>> 1) + VDF64_SLOTS_BASE;

        const min = descI32[dBase + VDI_MIN];
        const denseCount = descI32[dBase + VDI_DENSE_COUNT];
        const indexOffsetWords = descI32[dBase + VDI_INDEX_OFFSET_WORDS];
        const indexCount = descI32[dBase + VDI_INDEX_COUNT];
        if (denseCount <= 0 || indexOffsetWords < 0 || indexCount <= 0 || indexOffsetWords + indexCount > view.indexWordsUsed) {
            return false;
        }

        const ptrs: GLArrayPointer[] = new Array(5);
        for (let slot = 0; slot < 5; slot++) {
            const off = dBase + VDI_ARRAYS_BASE + slot * 5;
            const enabled = descI32[off + 0] !== 0;
            const size = descI32[off + 1];
            const type = descI32[off + 2];
            const stride = descI32[off + 3];
            const rawPtr = descU32[off + 4];
            const serial = descF64[f64Base + slot * 2];
            const expectedEpoch = descF64[f64Base + slot * 2 + 1];

            if (!enabled) {
                this.bindings.setAttributeBinding(slot, null);
                ptrs[slot] = { enabled: false, size, type, stride, pointer: 0 };
                continue;
            }
            const entry = this.entries.get(serial);
            if (!entry || entry.epoch !== expectedEpoch) return false;
            const comps = slot === 2 ? 3 : size;
            const effStride = stride > 0 ? stride : comps * elemSize(type);
            const adjustedPtr = rawPtr + min * effStride;
            if (stride < 0 || adjustedPtr + (denseCount - 1) * effStride + comps * elemSize(type) > entry.byteLength) {
                return false;
            }
            this.bindings.setAttributeBinding(slot, entry.obj);
            ptrs[slot] = { enabled: true, size, type, stride, pointer: adjustedPtr };
        }

        const state = unpackFlatCpuPrepState(
            descI32,
            dBase + VDI_ENABLE_BITS,
            dBase + VDI_TEX0_BITS,
            dBase + VDI_TEX1_BITS,
            dBase + VDI_TEXGEN0_MODES,
            dBase + VDI_TEXGEN1_MODES,
            stateF32,
            drawIndex * layout.stateF32Stride,
        );

        const ctx = this.ctx;
        ctx.enableFlags.clear();
        for (const cap of state.enableFlags) ctx.enableFlags.add(cap);
        ctx.modelviewStack.stack[ctx.modelviewStack.top].set(state.modelview);
        ctx.projectionStack.stack[ctx.projectionStack.top].set(state.projection);
        ctx.currentColor.set(state.currentColor);
        ctx.currentNormal.set(state.currentNormal);
        ctx.currentTexCoord[0].set(state.currentTexCoord[0]);
        ctx.currentTexCoord[1].set(state.currentTexCoord[1]);
        restoreTextureUnitForReplay(ctx, 0, state.textureUnits[0]);
        restoreTextureUnitForReplay(ctx, 1, state.textureUnits[1]);
        const thirdBits = descI32[dBase + VDI_TEX2_BITS];
        restoreThirdTexture(ctx, thirdBits, stateF32, drawIndex * layout.stateF32Stride);

        copyArrayDescriptor(ctx.vertexArray, ptrs[0]);
        copyArrayDescriptor(ctx.colorArray, ptrs[1]);
        copyArrayDescriptor(ctx.normalArray, ptrs[2]);
        copyArrayDescriptor(ctx.texCoordArrays[0], ptrs[3]);
        copyArrayDescriptor(ctx.texCoordArrays[1], ptrs[4]);

        // The third fixed unit retains the original CPU coordinate path.
        const accelerated = thirdBits & 1 ? undefined : gpuBuilder?.tryAdd(ctx, this.bindings, denseCount);
        if (accelerated) {
            const at = cmdIdx * CMD_I32;
            commands.i32[at + CI_VERT_OFFSET] = accelerated.first * VERT_FLOATS;
            commands.i32[at + CI_VERT_COUNT] = denseCount;
            commands.i32[at + CI_FLAGS] |= DF_GPU_VBO | accelerated.flags;
            const indices = indexU32.subarray(indexOffsetWords, indexOffsetWords + indexCount);
            commands.setIndexRange(cmdIdx, commands.appendIndices(indices, indexCount, min), indexCount);
            return true;
        }

        const seqIdx = sequentialIndices(0, denseCount);
        const arena = ctx.vertArena;
        const base = arena.used;
        arena.reserve(denseCount);

        const vertexSpace = gatherVertices(ctx, seqIdx, denseCount, arena.data, base, false);
        gatherArenaTextureSideband(ctx, seqIdx, denseCount, base);
        arena.used = base + denseCount * VERT_FLOATS;

        if (thirdBits & 1) {
            const metadata = commands.thirdTextures?.get(cmdIdx);
            if (!view.thirdDrawCount || !metadata || vertexSpace === VertexSpace.CLIP || !(commands.i32[cmdIdx * CMD_I32 + CI_FLAGS] & DF_THIRD_TEXTURE)) {
                return false;
            }
            metadata.coordOffset = generateThirdTextureCoordinates(ctx, GL_TRIANGLES, base, denseCount, false);
        }
        prepareGeneratedQ(ctx, base, denseCount);
        applyTexGenFlat(ctx, arena.data, base, denseCount, arena.cubeDirections, arena.cubeQ);
        if (arena.cubeDirections && (ctx.textureUnits[0].enabledCube || ctx.textureUnits[1].enabledCube)) {
            applyCubeTextureMatrices(ctx, base, denseCount);
        }
        const extraFlags = publishProjectiveQ(ctx, base, denseCount);
        applyLightingFlat(ctx, arena.data, base, denseCount, GL_TRIANGLES, false);
        if (vertexSpace !== VertexSpace.CLIP) {
            transformFlatVerts(ctx, arena.data, base, denseCount);
        }

        const I = commands.i32;
        const at = cmdIdx * CMD_I32;
        I[at + CI_VERT_OFFSET] = base;
        I[at + CI_VERT_COUNT] = denseCount;
        I[at + CI_FLAGS] |= extraFlags;

        const normIdx = this.getNormalizedIndices(
            indexU32.subarray(indexOffsetWords, indexOffsetWords + indexCount),
            min,
        );
        const newIdxOff = commands.appendIndices(normIdx, indexCount, 0);
        commands.setIndexRange(cmdIdx, newIdxOff, indexCount);

        dedupEmittedVertices(ctx, cmdIdx);
        return true;
    }

    resetGpuPreparation(): void {
        this.gpuBuilder = undefined;
    }

    commitGpuSourceWrites(): void {
        this.gpuBuilder?.commitSourceWrites();
    }

    materializeFrame(
        commands: GLCommandStream,
        transfer: PersistentVboFrameTransfer | null,
        nativeVertices: Float32Array,
        nativeCubeDirections: Float32Array | undefined,
        nativeIndices: Uint32Array | undefined,
        nativeIndexRanges: Int32Array | undefined,
        nativeCubeQ?: Float32Array,
        nativeThirdTexCoords?: Float32Array,
        gpuPreparation = false,
        residentGpuSource = false,
        reuseGpuClip = false,
    ): DeferredMaterializeResult {
        const view = transfer ? createPersistentVboFrameView(transfer) : null;
        if (gpuPreparation && (this.gpuBuilder?.resident !== residentGpuSource || this.gpuBuilder.reuseClip !== reuseGpuClip)) {
            this.gpuBuilder = new OpenGLVboGpuFrameBuilder(residentGpuSource, reuseGpuClip);
        }
        const gpuBuilder = gpuPreparation ? this.gpuBuilder : undefined;
        gpuBuilder?.reset();
        this.ctx.vertArena.reset();
        const arena = this.ctx.vertArena;
        const hasDeferredThird = (view?.thirdDrawCount ?? 0) > 0;
        const nativeThirdBytes = nativeThirdTexCoords?.byteLength ?? 0;
        const thirdGeometry: DeferredThirdReceipt = {
            completedDraws: 0, completedVertices: 0,
            nativeCopiedBytes: hasDeferredThird ? nativeThirdBytes : 0,
            nativeForwardedBytes: hasDeferredThird ? 0 : nativeThirdBytes,
        };
        if (hasDeferredThird && nativeThirdTexCoords?.length) {
            if (nativeThirdTexCoords.length > MAX_THIRD_COORD_WORDS) throw new Error("Invalid native third-coordinate prefix");
            if (!arena.thirdTexCoords || arena.thirdTexCoords.length < nativeThirdTexCoords.length) {
                arena.thirdTexCoords = new Float32Array(Math.min(MAX_THIRD_COORD_WORDS,
                    Math.max(4096, nativeThirdTexCoords.length, (arena.thirdTexCoords?.length ?? 0) * 2)));
            }
            arena.thirdTexCoords.set(nativeThirdTexCoords);
            arena.thirdTexCoordUsed = nativeThirdTexCoords.length;
        }
        this.ctx.commands = commands;
        commands.indices = this.outputIndices;
        commands.indexUsed = 0;
        if (this.outputIndexRanges.length < commands.count * 2) {
            this.outputIndexRanges = new Int32Array(Math.max(commands.count * 2, this.outputIndexRanges.length * 2));
        }
        commands.indexRanges = this.outputIndexRanges;

        let nextNativeCmd = 0;
        let completedDraws = 0;
        let errors = 0;
        let workerDataBytes = 0, workerSubDataBytes = 0;
        let resourceDV: DataView | null = null;

        for (let e = 0; view && e < view.eventCount; e++) {
            const iBase = e * EVENT_I32_STRIDE;
            const fBase = e * EVENT_F64_STRIDE;
            const kind = view.eventI32[iBase + 0];

            if (kind === EVENT_DATA) {
                const srcOff = view.eventI32[iBase + 1];
                const len = view.eventI32[iBase + 2];
                const serial = view.eventF64[fBase + 0];
                const epoch = view.eventF64[fBase + 1];
                if (srcOff < 0 || len < 0 || srcOff + len > view.resourceBytesUsed ||
                    !this.applyData(serial, epoch, view.resourceU8.subarray(srcOff, srcOff + len))) {
                    errors++;
                } else workerDataBytes += len;
            } else if (kind === EVENT_SUBDATA) {
                const srcOff = view.eventI32[iBase + 1];
                const len = view.eventI32[iBase + 2];
                const dstOff = view.eventI32[iBase + 3] >>> 0;
                const serial = view.eventF64[fBase + 0];
                const epoch = view.eventF64[fBase + 1];
                if (srcOff < 0 || len < 0 || srcOff + len > view.resourceBytesUsed ||
                    !this.applySubData(serial, epoch, dstOff, view.resourceU8.subarray(srcOff, srcOff + len))) {
                    errors++;
                } else workerSubDataBytes += len;
            } else if (kind === EVENT_SUBDATA_SNAPSHOT) {
                const srcOff = view.eventI32[iBase + 1];
                const length = view.eventI32[iBase + 2];
                const dstOffset = view.eventI32[iBase + 3] >>> 0;
                if (srcOff < 0 || length <= 0
                    || srcOff + JOURNAL_HEADER_BYTES + length > view.resourceBytesUsed
                    || !this.applySubDataSnapshot(view.eventF64[fBase], view.eventF64[fBase + 1], dstOffset,
                        view.resourceU8, resourceDV ??= new DataView(view.resourceU8.buffer, view.resourceU8.byteOffset, view.resourceBytesUsed),
                        srcOff, length)) errors++;
                else workerSubDataBytes += length;
            } else if (kind === EVENT_DELETE) {
                this.applyDelete(view.eventF64[fBase + 0]);
            } else if (kind === EVENT_DRAW) {
                const drawIndex = view.eventI32[iBase + 1];
                const targetCmd = drawIndex >= 0 && drawIndex < view.drawCount
                    ? view.descI32[drawIndex * view.layout.descWordsStride + VDI_COMMAND_INDEX]
                    : -1;
                if (targetCmd < nextNativeCmd || targetCmd >= commands.count) {
                    errors++;
                    continue;
                }
                while (nextNativeCmd < targetCmd) {
                    this.materializeNativeCommand(
                        commands, nextNativeCmd++, nativeVertices, nativeCubeDirections, nativeIndices, nativeIndexRanges, nativeCubeQ,
                    );
                }
                if (this.materializeDeferredDraw(view, commands, drawIndex, targetCmd, gpuBuilder)) {
                    completedDraws++;
                    if (hasDeferredThird && (view.descI32[drawIndex * view.layout.descWordsStride + VDI_TEX2_BITS] & 1)) {
                        thirdGeometry.completedDraws++;
                        thirdGeometry.completedVertices += view.descI32[drawIndex * view.layout.descWordsStride + VDI_DENSE_COUNT];
                    }
                } else {
                    errors++;
                }
                nextNativeCmd = targetCmd + 1;
            } else {
                errors++;
            }
        }

        while (nextNativeCmd < commands.count) {
            this.materializeNativeCommand(
                commands, nextNativeCmd++, nativeVertices, nativeCubeDirections, nativeIndices, nativeIndexRanges, nativeCubeQ,
            );
        }

        if (thirdGeometry.completedDraws !== (view?.thirdDrawCount ?? 0)) errors++;
        this.outputIndices = commands.indices;
        this.outputIndexRanges = commands.indexRanges;
        return {
            vertArena: arena.data.subarray(0, arena.used),
            cubeDirections: arena.cubeDirections?.subarray(0, arena.used / VERT_FLOATS * 2) ?? null,
            thirdTexCoords: hasDeferredThird
                ? arena.thirdTexCoordUsed ? arena.thirdTexCoords!.subarray(0, arena.thirdTexCoordUsed) : null
                : nativeThirdTexCoords ?? null,
            thirdGeometry,
            usedVertices: arena.used,
            completedDraws,
            errors,
            gpuFrame: gpuBuilder?.frame(),
            workerDataBytes,
            workerSubDataBytes,
        };
    }
}
