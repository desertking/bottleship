import { MAX_THIRD_COORD_WORDS } from "./third-texture";
import { isSubDataJournalEnabled, lookupJournalUnion } from "./deferred-vbo-journal";
import { elemSize } from "./client-arrays";
import {
    GL_EYE_LINEAR,
    GL_OBJECT_LINEAR,
    GL_FILL,
    GL_FOG,
    GL_LIGHTING,
    GL_NORMALIZE,
    GL_RENDER,
    GL_RESCALE_NORMAL,
    GL_SMOOTH,
} from "./constants";
import {
    textureStackForUnit,
    type GLArrayPointer,
    type OpenGLContext,
} from "./context";
import { peekBufferBindings } from "./buffer-context";
import type { GLBufferObject } from "./buffer-objects";

export const RESOURCE_ARENA_BYTES = 16 * 1024 * 1024;
export const VBO_INDEX_ARENA_BYTES = 16 * 1024 * 1024;
export const VBO_INDEX_ARENA_WORDS = VBO_INDEX_ARENA_BYTES >>> 2;
export const VBO_MAX_DRAWS = 4096;
export const VBO_MAX_EVENTS = 8192;
export const PERSISTENT_VBO_MAX_BYTES = 64 * 1024 * 1024;
export const PERSISTENT_VBO_MAX_OBJECTS = 16384;
export const VBO_DRAW_DESC_WORDS = 64;
export const DRAW_STATE_F32_STRIDE = 172;
export const MAX_EXPANDED_VBO_VERTICES_PER_FRAME = 65536;

export const EVENT_I32_STRIDE = 4;
export const EVENT_F64_STRIDE = 2;

export const EVENT_DATA = 1;
export const EVENT_SUBDATA = 2;
export const EVENT_DELETE = 3;
export const EVENT_DRAW = 4;
export const EVENT_SUBDATA_SNAPSHOT = 5;
export const JOURNAL_HEADER_BYTES = 12;

// Draw descriptor word offsets (relative to draw * 64)
export const VDI_MIN = 0;
export const VDI_DENSE_COUNT = 1;
export const VDI_INDEX_OFFSET_WORDS = 2;
export const VDI_INDEX_COUNT = 3;
export const VDI_ENABLE_BITS = 4;
export const VDI_TEX0_BITS = 5;
export const VDI_TEX1_BITS = 6;
export const VDI_TEXGEN0_MODES = 7; // 7..10
export const VDI_TEXGEN1_MODES = 11; // 11..14
export const VDI_COMMAND_INDEX = 15;
export const VDI_TEX2_BITS = 62; // after the five Float64 serial/epoch pairs
export const VDI_EXPANDED = 63;
export const VDI_ARRAYS_BASE = 16; // 5 * 5 words = 25 words -> 16..40
// 41 reserved for 8-byte alignment
export const VDF64_SLOTS_BASE = 21; // Float64 index (= word 42 / 2), 5 * 2 F64s -> 21..30

const EN_BIT_LIGHTING = 1 << 0;
const EN_BIT_NORMALIZE = 1 << 1;
const EN_BIT_RESCALE_NORMAL = 1 << 2;
const EN_BIT_FOG = 1 << 3;

export interface PersistentVboFrameLayout {
    resourceByteOffset: number;
    resourceByteLength: number;
    indexByteOffset: number;
    indexWordLength: number;
    eventI32ByteOffset: number;
    eventF64ByteOffset: number;
    maxEvents: number;
    descByteOffset: number;
    descWordsStride: number;
    stateByteOffset: number;
    stateF32Stride: number;
    maxDraws: number;
    totalBytes: number;
}

export function createPersistentVboLayout(overrides: Partial<Pick<
    PersistentVboFrameLayout,
    "resourceByteLength" | "indexWordLength" | "maxEvents" | "maxDraws"
>> = {}): PersistentVboFrameLayout {
    const resourceByteLength = overrides.resourceByteLength ?? RESOURCE_ARENA_BYTES;
    const indexWordLength = overrides.indexWordLength ?? VBO_INDEX_ARENA_WORDS;
    const maxEvents = overrides.maxEvents ?? VBO_MAX_EVENTS;
    const maxDraws = overrides.maxDraws ?? VBO_MAX_DRAWS;

    for (const [value, cap] of [
        [resourceByteLength, RESOURCE_ARENA_BYTES],
        [indexWordLength, VBO_INDEX_ARENA_WORDS],
        [maxEvents, VBO_MAX_EVENTS],
        [maxDraws, VBO_MAX_DRAWS],
    ]) {
        if (!Number.isSafeInteger(value) || value <= 0 || value > cap) {
            throw new RangeError("invalid bounded VBO layout");
        }
    }
    const align8 = (n: number) => (n + 7) & ~7;
    const resourceByteOffset = 0;
    const indexByteOffset = align8(resourceByteOffset + resourceByteLength);
    const eventI32ByteOffset = align8(indexByteOffset + indexWordLength * Uint32Array.BYTES_PER_ELEMENT);
    const eventF64ByteOffset = align8(eventI32ByteOffset + maxEvents * EVENT_I32_STRIDE * Int32Array.BYTES_PER_ELEMENT);
    const descByteOffset = align8(eventF64ByteOffset + maxEvents * EVENT_F64_STRIDE * Float64Array.BYTES_PER_ELEMENT);
    const stateByteOffset = align8(descByteOffset + maxDraws * VBO_DRAW_DESC_WORDS * Uint32Array.BYTES_PER_ELEMENT);
    const totalBytes = align8(stateByteOffset + maxDraws * DRAW_STATE_F32_STRIDE * Float32Array.BYTES_PER_ELEMENT);

    return {
        resourceByteOffset,
        resourceByteLength,
        indexByteOffset,
        indexWordLength,
        eventI32ByteOffset,
        eventF64ByteOffset,
        maxEvents,
        descByteOffset,
        descWordsStride: VBO_DRAW_DESC_WORDS,
        stateByteOffset,
        stateF32Stride: DRAW_STATE_F32_STRIDE,
        maxDraws,
        totalBytes,
    };
}

export const PERSISTENT_VBO_FRAME_LAYOUT: Readonly<PersistentVboFrameLayout> = createPersistentVboLayout();

export interface PersistentVboFrameTransfer {
    poolId?: number;
    buffer: ArrayBuffer;
    frameId: number;
    eventCount: number;
    drawCount: number;
    thirdDrawCount?: number;
    resourceBytesUsed: number;
    indexWordsUsed: number;
    mainDataBytes: number;
    mainSubDataBytes: number;
    subDataHits: number;
    subDataFallbacks: number;
    journalHeaderBytes: number;
    journalSnapshots: number;
    journalRevisions: number;
    journalPayloadBytes: number;
    journalFallbacks: number;
    layout: PersistentVboFrameLayout;
}

export interface PersistentVboFrameView {
    buffer: ArrayBuffer;
    frameId: number;
    eventCount: number;
    drawCount: number;
    thirdDrawCount?: number;
    resourceBytesUsed: number;
    indexWordsUsed: number;
    layout: PersistentVboFrameLayout;
    resourceU8: Uint8Array;
    indexU32: Uint32Array;
    eventI32: Int32Array;
    eventF64: Float64Array;
    descI32: Int32Array;
    descU32: Uint32Array;
    descF64: Float64Array;
    stateF32: Float32Array;
}

export interface PackedTexGenState {
    mode: number;
    objectPlane: Float32Array;
    eyePlane: Float32Array;
}

export interface PackedTextureUnitState {
    enabled2d: boolean;
    enabledCube: boolean;
    texGenMask: number;
    texGen: PackedTexGenState[];
    textureMatrix: Float32Array;
}

export interface PackedCpuPrepState {
    modelview: Float32Array;
    projection: Float32Array;
    currentColor: Float32Array;
    currentNormal: Float32Array;
    currentTexCoord: [Float32Array, Float32Array];
    enableFlags: number[];
    textureUnits: [PackedTextureUnitState, PackedTextureUnitState];
}

export type FrameOpResult =
    | { ok: true; index: number }
    | { ok: false; reason: string };

export type TakePersistentTransferResult =
    | { ok: true; transfer: PersistentVboFrameTransfer }
    | { ok: false; reason: string };

export type AckPersistentResult =
    | { ok: true }
    | { ok: false; reason: string };

export interface PersistentVboLedger {
    sizesBySerial: Map<number, number>;
    totalBytes: number;
    maxBytes: number;
    maxObjects: number;
}

export function createPersistentVboLedger(
    maxBytes = PERSISTENT_VBO_MAX_BYTES,
    maxObjects = PERSISTENT_VBO_MAX_OBJECTS,
): PersistentVboLedger {
    return { sizesBySerial: new Map(), totalBytes: 0, maxBytes, maxObjects };
}

function isPositiveSafeInt(n: number): boolean {
    return Number.isSafeInteger(n) && n > 0;
}

function isNonNegativeU32(n: number): boolean {
    return Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff;
}

export function packFlatCpuPrepState(
    ctx: OpenGLContext,
    stateF32: Float32Array,
    fBase: number,
    descI32: Int32Array,
    enableWordIdx: number,
    tex0WordIdx: number,
    tex1WordIdx: number,
    texGen0BaseIdx: number,
    texGen1BaseIdx: number,
): void {
    const en = ctx.enableFlags;
    descI32[enableWordIdx] =
        (en.has(GL_LIGHTING) ? EN_BIT_LIGHTING : 0) |
        (en.has(GL_NORMALIZE) ? EN_BIT_NORMALIZE : 0) |
        (en.has(GL_RESCALE_NORMAL) ? EN_BIT_RESCALE_NORMAL : 0) |
        (en.has(GL_FOG) ? EN_BIT_FOG : 0);

    const u0 = ctx.textureUnits[0];
    const u1 = ctx.textureUnits[1];
    descI32[tex0WordIdx] = (u0.enabled2d ? 1 : 0) | (u0.enabledCube ? 2 : 0) | ((u0.texGenMask & 0xf) << 2);
    descI32[tex1WordIdx] = (u1.enabled2d ? 1 : 0) | (u1.enabledCube ? 2 : 0) | ((u1.texGenMask & 0xf) << 2);
    for (let c = 0; c < 4; c++) {
        descI32[texGen0BaseIdx + c] = u0.texGen[c].mode;
        descI32[texGen1BaseIdx + c] = u1.texGen[c].mode;
    }

    const mv = ctx.modelviewStack.stack[ctx.modelviewStack.top];
    const pr = ctx.projectionStack.stack[ctx.projectionStack.top];
    const tm0Stack = textureStackForUnit(ctx, 0);
    const tm1Stack = textureStackForUnit(ctx, 1);
    const tm0 = tm0Stack.stack[tm0Stack.top];
    const tm1 = tm1Stack.stack[tm1Stack.top];

    stateF32.set(mv, fBase);
    stateF32.set(pr, fBase + 16);
    stateF32.set(tm0, fBase + 32);
    stateF32.set(tm1, fBase + 48);

    const cc = ctx.currentColor;
    const cn = ctx.currentNormal;
    const ct0 = ctx.currentTexCoord[0];
    const ct1 = ctx.currentTexCoord[1];
    stateF32[fBase + 64] = cc[0];
    stateF32[fBase + 65] = cc[1];
    stateF32[fBase + 66] = cc[2];
    stateF32[fBase + 67] = cc[3];
    stateF32[fBase + 68] = cn[0];
    stateF32[fBase + 69] = cn[1];
    stateF32[fBase + 70] = cn[2];
    stateF32[fBase + 71] = 0;
    stateF32.set(ct0, fBase + 72);
    stateF32.set(ct1, fBase + 76);

    let off = fBase + 80;
    for (let u = 0; u < 2; u++) {
        const unit = ctx.textureUnits[u];
        for (let c = 0; c < 4; c++, off += 8) {
            if (!(unit.texGenMask & (1 << c))) continue;
            const generator = unit.texGen[c];
            if (generator.mode === GL_OBJECT_LINEAR) stateF32.set(generator.objectPlane, off);
            if (generator.mode === GL_EYE_LINEAR) stateF32.set(generator.eyePlane, off + 4);
        }
    }
    const u2 = ctx.textureUnits[2];
    const tex2Word = enableWordIdx - VDI_ENABLE_BITS + VDI_TEX2_BITS;
    descI32[tex2Word] = 0;
    if (u2?.enabled2d) {
        let bits = 1 | ((u2.texGenMask & 0xf) << 1);
        stateF32.set(ctx.currentTexCoord[2], fBase + 144);
        for (let lane = 0; lane < 3; lane++) {
            const coord = lane === 2 ? 3 : lane;
            if (u2.texGen[coord].mode === GL_EYE_LINEAR) bits |= 1 << (5 + lane);
            stateF32.set(u2.texGen[coord].objectPlane, fBase + 148 + lane * 8);
            stateF32.set(u2.texGen[coord].eyePlane, fBase + 152 + lane * 8);
        }
        descI32[tex2Word] = bits;
    }
}

export function unpackFlatCpuPrepState(
    descI32: Int32Array,
    enableWordIdx: number,
    tex0WordIdx: number,
    tex1WordIdx: number,
    texGen0BaseIdx: number,
    texGen1BaseIdx: number,
    stateF32: Float32Array,
    fBase: number,
): PackedCpuPrepState {
    const enBits = descI32[enableWordIdx];
    const enableFlags: number[] = [];
    if (enBits & EN_BIT_LIGHTING) enableFlags.push(GL_LIGHTING);
    if (enBits & EN_BIT_NORMALIZE) enableFlags.push(GL_NORMALIZE);
    if (enBits & EN_BIT_RESCALE_NORMAL) enableFlags.push(GL_RESCALE_NORMAL);
    if (enBits & EN_BIT_FOG) enableFlags.push(GL_FOG);

    const t0 = descI32[tex0WordIdx];
    const t1 = descI32[tex1WordIdx];

    const makeUnit = (bits: number, genBase: number, matOff: number, planeBase: number): PackedTextureUnitState => {
        const texGen: PackedTexGenState[] = new Array(4);
        for (let c = 0; c < 4; c++) {
            const pOff = planeBase + c * 8;
            texGen[c] = {
                mode: descI32[genBase + c],
                objectPlane: stateF32.subarray(pOff, pOff + 4),
                eyePlane: stateF32.subarray(pOff + 4, pOff + 8),
            };
        }
        return {
            enabled2d: (bits & 1) !== 0,
            enabledCube: (bits & 2) !== 0,
            texGenMask: (bits >>> 2) & 0xf,
            texGen,
            textureMatrix: stateF32.subarray(matOff, matOff + 16),
        };
    };

    return {
        modelview: stateF32.subarray(fBase, fBase + 16),
        projection: stateF32.subarray(fBase + 16, fBase + 32),
        currentColor: stateF32.subarray(fBase + 64, fBase + 68),
        currentNormal: stateF32.subarray(fBase + 68, fBase + 71),
        currentTexCoord: [
            stateF32.subarray(fBase + 72, fBase + 76),
            stateF32.subarray(fBase + 76, fBase + 80),
        ],
        enableFlags,
        textureUnits: [
            makeUnit(t0, texGen0BaseIdx, fBase + 32, fBase + 80),
            makeUnit(t1, texGen1BaseIdx, fBase + 48, fBase + 112),
        ],
    };
}

let nextPersistentFrameId = 1;

export class PersistentVboFrame {
    readonly layout: PersistentVboFrameLayout;

    private buffer: ArrayBuffer;
    private resourceU8: Uint8Array;
    private indexU32: Uint32Array;
    private eventI32: Int32Array;
    private eventF64: Float64Array;
    private descI32: Int32Array;
    private descU32: Uint32Array;
    private descF64: Float64Array;
    private stateF32: Float32Array;

    private owned = true;
    private pendingFrameId: number | null = null;
    private currentFrameId = 0;

    private eventCount = 0;
    private drawCount = 0;
    private thirdDrawCount = 0;
    private expandedVertexCount = 0;
    private resourceByteCursor = 0;
    private indexWordCursor = 0;
    private mainDataBytes = 0;
    private mainSubDataBytes = 0;
    private subDataHits = 0;
    private subDataFallbacks = 0;
    private journalHeaderBytes = 0;
    private journalSnapshots = 0;
    private journalRevisions = 0;
    private journalPayloadBytes = 0;
    private journalFallbacks = 0;
    private resourceDV: DataView | null = null;

    private readonly slotSerials = new Float64Array(5);
    private readonly slotEpochs = new Float64Array(5);
    private readonly slotArrays: (GLArrayPointer | null)[] = [null, null, null, null, null];
    private readonly slotObjects: (GLBufferObject | null)[] = [null, null, null, null, null];
    private readonly slotEventKind = new Uint8Array(5);
    private readonly slotPayloadOffset = new Int32Array(5);
    private readonly slotPayloadLength = new Int32Array(5);
    private readonly slotJournalRevisions = new Int32Array(5);
    private readonly slotJournalUnion = new Uint32Array(10);

    constructor(layout?: PersistentVboFrameLayout) {
        this.layout = { ...(layout ?? PERSISTENT_VBO_FRAME_LAYOUT) };
        this.buffer = new ArrayBuffer(this.layout.totalBytes);
        this.resourceU8 = new Uint8Array(0);
        this.indexU32 = new Uint32Array(0);
        this.eventI32 = new Int32Array(0);
        this.eventF64 = new Float64Array(0);
        this.descI32 = new Int32Array(0);
        this.descU32 = new Uint32Array(0);
        this.descF64 = new Float64Array(0);
        this.stateF32 = new Float32Array(0);
        this.rebindBuffer(this.buffer);
        this.currentFrameId = nextPersistentFrameId++;
    }

    canWrite(): boolean { return this.isUsable(); }

    hasPendingDraws(): boolean {
        return this.isUsable() && this.drawCount > 0;
    }

    isUsable(): boolean {
        return this.owned && this.buffer.byteLength === this.layout.totalBytes;
    }

    private rebindBuffer(buffer: ArrayBuffer): void {
        const l = this.layout;
        this.buffer = buffer;
        this.resourceU8 = new Uint8Array(buffer, l.resourceByteOffset, l.resourceByteLength);
        this.resourceDV = null;
        this.indexU32 = new Uint32Array(buffer, l.indexByteOffset, l.indexWordLength);
        this.eventI32 = new Int32Array(buffer, l.eventI32ByteOffset, l.maxEvents * EVENT_I32_STRIDE);
        this.eventF64 = new Float64Array(buffer, l.eventF64ByteOffset, l.maxEvents * EVENT_F64_STRIDE);
        this.descI32 = new Int32Array(buffer, l.descByteOffset, l.maxDraws * l.descWordsStride);
        this.descU32 = new Uint32Array(buffer, l.descByteOffset, l.maxDraws * l.descWordsStride);
        this.descF64 = new Float64Array(buffer, l.descByteOffset, (l.maxDraws * l.descWordsStride) >>> 1);
        this.stateF32 = new Float32Array(buffer, l.stateByteOffset, l.maxDraws * l.stateF32Stride);
    }

    private resetCursors(): void {
        this.eventCount = 0;
        this.drawCount = 0;
        this.thirdDrawCount = 0;
        this.expandedVertexCount = 0;
        this.resourceByteCursor = 0;
        this.indexWordCursor = 0;
        this.mainDataBytes = 0;
        this.mainSubDataBytes = 0;
        this.subDataHits = 0;
        this.subDataFallbacks = 0;
        this.journalHeaderBytes = 0;
        this.journalSnapshots = 0;
        this.journalRevisions = 0;
        this.journalPayloadBytes = 0;
        this.journalFallbacks = 0;
    }

    takeTransfer(): TakePersistentTransferResult {
        if (!this.isUsable()) {
            return { ok: false, reason: "frame buffer not owned" };
        }
        const frameId = this.currentFrameId;
        this.owned = false;
        this.pendingFrameId = frameId;
        return {
            ok: true,
            transfer: {
                buffer: this.buffer,
                frameId,
                eventCount: this.eventCount,
                drawCount: this.drawCount,
                thirdDrawCount: this.thirdDrawCount,
                resourceBytesUsed: this.resourceByteCursor,
                indexWordsUsed: this.indexWordCursor,
                mainDataBytes: this.mainDataBytes,
                mainSubDataBytes: this.mainSubDataBytes,
                subDataHits: this.subDataHits,
                subDataFallbacks: this.subDataFallbacks,
                journalHeaderBytes: this.journalHeaderBytes,
                journalSnapshots: this.journalSnapshots,
                journalRevisions: this.journalRevisions,
                journalPayloadBytes: this.journalPayloadBytes,
                journalFallbacks: this.journalFallbacks,
                layout: this.layout,
            },
        };
    }

    acknowledgeReturned(buffer: ArrayBuffer, frameId: number): AckPersistentResult {
        if (this.owned || this.pendingFrameId === null) {
            return { ok: false, reason: "no pending transfer" };
        }
        if (frameId !== this.pendingFrameId) {
            return { ok: false, reason: "mismatched frameId" };
        }
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== this.layout.totalBytes) {
            return { ok: false, reason: "invalid or mismatched buffer capacity" };
        }
        this.rebindBuffer(buffer);
        this.owned = true;
        this.pendingFrameId = null;
        this.resetCursors();
        this.currentFrameId = nextPersistentFrameId++;
        return { ok: true };
    }

    reset(): void {
        if (!this.isUsable()) {
            this.rebindBuffer(new ArrayBuffer(this.layout.totalBytes));
        }
        this.owned = true;
        this.pendingFrameId = null;
        this.resetCursors();
        this.currentFrameId = nextPersistentFrameId++;
    }

    setDrawCommandIndex(drawIndex: number, commandIndex: number): void {
        this.descI32[drawIndex * this.layout.descWordsStride + VDI_COMMAND_INDEX] = commandIndex;
    }

    /**
     * Atomically validate eligibility, caps, and required VBO generations, then
     * copy any unseen generations + indices + draw state. If anything fails,
     * zero bytes/events/draws are committed.
     */
    addDrawAtomic(
        ctx: OpenGLContext,
        idx: Uint32Array,
        indexCount: number,
        min: number,
        max: number,
        knownEpochs: Map<number, number>,
        ledger?: PersistentVboLedger,
        expand = false,
    ): FrameOpResult {
        if (!this.isUsable()) {
            return { ok: false, reason: "frame buffer not owned" };
        }
        const third = ctx.textureUnits[2];
        if (ctx.textureUnits.length < 2 || ctx.textureUnits.length > 3 || ctx.texCoordArrays.length !== ctx.textureUnits.length
            || ctx.texCoordArrays[2]?.enabled) {
            return { ok: false, reason: "unsupported coordinate-unit packet layout" };
        }
        if (third && (third.enabled2d || third.enabledCube)) {
            if ((globalThis as { __openglDeferredThirdTexture?: boolean }).__openglDeferredThirdTexture === false
                || !third.enabled2d || third.enabledCube) {
                return { ok: false, reason: "unsupported third texture unit state" };
            }
            const matrix = textureStackForUnit(ctx, 2);
            if (!matrix.stack[matrix.top].every((v, i) => v === (i % 5 === 0 ? 1 : 0))) {
                return { ok: false, reason: "unsupported third texture matrix" };
            }
            for (let lane = 0; lane < 3; lane++) {
                const coord = lane === 2 ? 3 : lane;
                const mode = third.texGen[coord].mode;
                if ((third.texGenMask & (1 << coord)) && mode !== GL_OBJECT_LINEAR && mode !== GL_EYE_LINEAR) {
                    return { ok: false, reason: "unsupported third texgen mode" };
                }
            }
        }
        if (ctx.renderMode !== GL_RENDER || ctx.enableFlags.has(GL_LIGHTING) ||
            ctx.shadeModel !== GL_SMOOTH || ctx.polygonModeFront !== GL_FILL ||
            ctx.polygonModeBack !== GL_FILL || ctx.immediateMode || ctx.replayingList) {
            return { ok: false, reason: "ineligible GL state" };
        }
        if (indexCount <= 0 || indexCount > idx.length || !Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min) {
            return { ok: false, reason: "invalid index range" };
        }
        const denseCount = max - min + 1;
        if (!Number.isSafeInteger(denseCount) || denseCount <= 0) {
            return { ok: false, reason: "invalid dense vertex count" };
        }
        const outputCount = expand ? indexCount : denseCount;
        if (expand && this.expandedVertexCount + outputCount > MAX_EXPANDED_VBO_VERTICES_PER_FRAME) {
            return { ok: false, reason: "expanded vertex cap exceeded" };
        }

        if (third?.enabled2d && ctx.vertArena.thirdTexCoordUsed + ctx.vertArena.deferredThirdTexCoordUsed
            + outputCount * 3 > MAX_THIRD_COORD_WORDS) {
            return { ok: false, reason: "third coordinate arena cap" };
        }

        const bindings = peekBufferBindings(ctx);
        if (!bindings || bindings.elementBinding !== null) {
            return { ok: false, reason: "missing bindings or element buffer bound" };
        }

        this.slotArrays[0] = ctx.vertexArray;
        this.slotArrays[1] = ctx.colorArray;
        this.slotArrays[2] = ctx.normalArray;
        this.slotArrays[3] = ctx.texCoordArrays[0];
        this.slotArrays[4] = ctx.texCoordArrays[1];

        let neededEvents = 1; // EVENT_DRAW
        let neededResourceBytes = 0;
        let neededNewObjects = 0;
        let ledgerByteDelta = 0;
        const allowSubData = (globalThis as { __openglDeferredVboSubDataRanges?: boolean }).__openglDeferredVboSubDataRanges === true;

        const allowJournal = isSubDataJournalEnabled();
        for (let slot = 0; slot < 5; slot++) {
            const arr = this.slotArrays[slot]!;
            if (!arr.enabled) {
                this.slotSerials[slot] = 0;
                this.slotEpochs[slot] = 0;
                this.slotObjects[slot] = null;
                this.slotEventKind[slot] = 0;
                continue;
            }
            const obj = bindings.getAttributeBinding(slot);
            if (!obj || obj.mapped) {
                return { ok: false, reason: `slot ${slot} unowned or mapped` };
            }
            if (!isPositiveSafeInt(obj.serial) || !isPositiveSafeInt(obj.contentEpoch)) {
                return { ok: false, reason: `slot ${slot} invalid serial/epoch` };
            }
            if (!isNonNegativeU32(arr.pointer) || !Number.isInteger(arr.stride) || arr.stride < 0) {
                return { ok: false, reason: `slot ${slot} invalid pointer/stride` };
            }
            const comps = slot === 2 ? 3 : arr.size;
            if (!Number.isInteger(comps) || comps <= 0) {
                return { ok: false, reason: `slot ${slot} invalid size` };
            }
            const es = elemSize(arr.type);
            const effStride = arr.stride > 0 ? arr.stride : comps * es;
            const end = arr.pointer + max * effStride + comps * es;
            if (!Number.isSafeInteger(end) || end > obj.size || end > obj.data.byteLength || !isNonNegativeU32(obj.data.byteLength)) {
                return { ok: false, reason: `slot ${slot} out of VBO bounds` };
            }

            this.slotSerials[slot] = obj.serial;
            this.slotEpochs[slot] = obj.contentEpoch;
            this.slotObjects[slot] = obj;

            // Count each distinct (serial, contentEpoch) not yet recorded/confirmed.
            let duplicateInDraw = false;
            for (let prev = 0; prev < slot; prev++) {
                if (this.slotObjects[prev] && this.slotSerials[prev] === obj.serial) {
                    duplicateInDraw = true;
                    break;
                }
            }
            const prevEpoch = knownEpochs.get(obj.serial);
            if (duplicateInDraw || prevEpoch === obj.contentEpoch) {
                this.slotEventKind[slot] = 0;
                continue;
            }

            const stamp = obj.lastSubDataStamp;
            const useSubData = allowSubData
                && prevEpoch !== undefined
                && stamp.valid
                && stamp.predecessorEpoch === prevEpoch
                && stamp.newEpoch === obj.contentEpoch
                && stamp.newEpoch === prevEpoch + 1
                && stamp.logicalStoreSize === obj.size
                && stamp.logicalStoreSize === obj.data.byteLength
                && (!ledger || ledger.sizesBySerial.get(obj.serial) === stamp.logicalStoreSize)
                && stamp.size > 0
                && stamp.offset >= 0
                && stamp.offset + stamp.size <= obj.data.byteLength;

            const revisions = !useSubData && allowJournal && prevEpoch !== undefined
                && ledger?.sizesBySerial.get(obj.serial) === obj.size
                ? lookupJournalUnion(obj, prevEpoch, this.slotJournalUnion, slot * 2) : 0;
            const dirtyStart = this.slotJournalUnion[slot * 2];
            const dirtyLength = revisions ? this.slotJournalUnion[slot * 2 + 1] - dirtyStart : 0;
            if (revisions && dirtyLength + JOURNAL_HEADER_BYTES < obj.data.byteLength) {
                this.slotEventKind[slot] = EVENT_SUBDATA_SNAPSHOT;
                this.slotPayloadOffset[slot] = dirtyStart;
                this.slotPayloadLength[slot] = dirtyLength;
                this.slotJournalRevisions[slot] = revisions;
                neededEvents++;
                neededResourceBytes += JOURNAL_HEADER_BYTES + dirtyLength;
            } else if (useSubData) {
                this.slotEventKind[slot] = EVENT_SUBDATA;
                this.slotPayloadOffset[slot] = stamp.offset;
                this.slotPayloadLength[slot] = stamp.size;
                neededEvents++;
                neededResourceBytes += stamp.size;
            } else {
                this.slotEventKind[slot] = EVENT_DATA;
                this.slotPayloadOffset[slot] = 0;
                this.slotPayloadLength[slot] = obj.data.byteLength;
                neededEvents++;
                neededResourceBytes += obj.data.byteLength;
                if (ledger) {
                    const prevSize = ledger.sizesBySerial.get(obj.serial);
                    if (prevSize === undefined) {
                        neededNewObjects++;
                        ledgerByteDelta += obj.data.byteLength;
                    } else {
                        ledgerByteDelta += obj.data.byteLength - prevSize;
                    }
                }
            }
        }

        if (this.eventCount + neededEvents > this.layout.maxEvents) {
            return { ok: false, reason: "event cap exceeded" };
        }
        if (this.drawCount + 1 > this.layout.maxDraws) {
            return { ok: false, reason: "draw cap exceeded" };
        }
        if (this.resourceByteCursor + neededResourceBytes > this.layout.resourceByteLength) {
            return { ok: false, reason: "resource arena cap exceeded" };
        }
        if (ledger) {
            if (ledger.sizesBySerial.size + neededNewObjects > ledger.maxObjects) {
                return { ok: false, reason: "persistent VBO object cap exceeded" };
            }
            if (ledger.totalBytes + ledgerByteDelta > ledger.maxBytes) {
                return { ok: false, reason: "persistent VBO byte cap exceeded" };
            }
        }
        const nextIndexCursor = this.indexWordCursor + indexCount;
        if (nextIndexCursor > this.layout.indexWordLength) {
            return { ok: false, reason: "index arena cap exceeded" };
        }

        // All checks passed: commit resource events, indices, and draw descriptor atomically.
        for (let slot = 0; slot < 5; slot++) {
            const kind = this.slotEventKind[slot];
            if (kind === 0) continue;
            const obj = this.slotObjects[slot]!;
            const payloadOff = this.slotPayloadOffset[slot];
            const payloadLen = this.slotPayloadLength[slot];
            const srcOff = this.resourceByteCursor;

            if (kind === EVENT_SUBDATA) {
                this.resourceU8.set(obj.data.subarray(payloadOff, payloadOff + payloadLen), srcOff);
                this.mainSubDataBytes += payloadLen;
                this.subDataHits++;
                this.resourceByteCursor = srcOff + payloadLen;
            } else if (kind === EVENT_SUBDATA_SNAPSHOT) {
                const header = this.resourceDV ??= new DataView(this.buffer, this.layout.resourceByteOffset, this.layout.resourceByteLength);
                header.setFloat64(srcOff, knownEpochs.get(obj.serial)!, true);
                header.setUint32(srcOff + 8, obj.size, true);
                this.resourceU8.set(obj.data.subarray(payloadOff, payloadOff + payloadLen), srcOff + JOURNAL_HEADER_BYTES);
                this.mainSubDataBytes += payloadLen;
                this.journalPayloadBytes += payloadLen;
                this.journalHeaderBytes += JOURNAL_HEADER_BYTES;
                this.journalSnapshots++;
                this.journalRevisions += this.slotJournalRevisions[slot];
                this.resourceByteCursor = srcOff + JOURNAL_HEADER_BYTES + payloadLen;
            } else {
                if (payloadLen > 0) {
                    this.resourceU8.set(obj.data, srcOff);
                }
                this.mainDataBytes += payloadLen;
                this.subDataFallbacks++;
                if (allowJournal) this.journalFallbacks++;
                this.resourceByteCursor = srcOff + payloadLen;
            }
            const evIdx = this.eventCount++;
            const iBase = evIdx * EVENT_I32_STRIDE;
            const fBase = evIdx * EVENT_F64_STRIDE;
            this.eventI32[iBase + 0] = kind;
            this.eventI32[iBase + 1] = srcOff;
            this.eventI32[iBase + 2] = payloadLen;
            this.eventI32[iBase + 3] = (kind === EVENT_SUBDATA || kind === EVENT_SUBDATA_SNAPSHOT) ? payloadOff : 0;
            this.eventF64[fBase + 0] = obj.serial;
            this.eventF64[fBase + 1] = obj.contentEpoch;
            knownEpochs.set(obj.serial, obj.contentEpoch);
            if (ledger && kind === EVENT_DATA) {
                const fullLen = obj.data.byteLength;
                const prevSize = ledger.sizesBySerial.get(obj.serial) ?? 0;
                ledger.totalBytes += fullLen - prevSize;
                ledger.sizesBySerial.set(obj.serial, fullLen);
            }
        }

        const indexBase = this.indexWordCursor;
        this.indexU32.set(indexCount === idx.length ? idx : idx.subarray(0, indexCount), indexBase);
        this.indexWordCursor = nextIndexCursor;

        const drawIndex = this.drawCount++;
        if (expand) this.expandedVertexCount += outputCount;
        if (third?.enabled2d) this.thirdDrawCount++;
        const dBase = drawIndex * this.layout.descWordsStride;
        const descI32 = this.descI32;
        const descU32 = this.descU32;
        const descF64 = this.descF64;

        descI32[dBase + VDI_MIN] = min;
        descI32[dBase + VDI_DENSE_COUNT] = denseCount;
        descI32[dBase + VDI_INDEX_OFFSET_WORDS] = indexBase;
        descI32[dBase + VDI_INDEX_COUNT] = indexCount;
        descI32[dBase + VDI_COMMAND_INDEX] = -1;
        descI32[dBase + VDI_EXPANDED] = expand ? 1 : 0;

        const f64Base = drawIndex * (this.layout.descWordsStride >>> 1) + VDF64_SLOTS_BASE;
        for (let slot = 0; slot < 5; slot++) {
            const arr = this.slotArrays[slot]!;
            const off = dBase + VDI_ARRAYS_BASE + slot * 5;
            descI32[off + 0] = arr.enabled ? 1 : 0;
            descI32[off + 1] = arr.size;
            descI32[off + 2] = arr.type;
            descI32[off + 3] = arr.stride;
            descU32[off + 4] = arr.pointer >>> 0;
            descF64[f64Base + slot * 2] = this.slotSerials[slot];
            descF64[f64Base + slot * 2 + 1] = this.slotEpochs[slot];
        }

        packFlatCpuPrepState(
            ctx,
            this.stateF32,
            drawIndex * this.layout.stateF32Stride,
            descI32,
            dBase + VDI_ENABLE_BITS,
            dBase + VDI_TEX0_BITS,
            dBase + VDI_TEX1_BITS,
            dBase + VDI_TEXGEN0_MODES,
            dBase + VDI_TEXGEN1_MODES,
        );

        const evIdx = this.eventCount++;
        const eBase = evIdx * EVENT_I32_STRIDE;
        const efBase = evIdx * EVENT_F64_STRIDE;
        this.eventI32[eBase + 0] = EVENT_DRAW;
        this.eventI32[eBase + 1] = drawIndex;
        this.eventI32[eBase + 2] = 0;
        this.eventI32[eBase + 3] = 0;
        this.eventF64[efBase + 0] = 0;
        this.eventF64[efBase + 1] = 0;

        return { ok: true, index: drawIndex };
    }
}

export function createPersistentVboFrameView(transfer: PersistentVboFrameTransfer): PersistentVboFrameView {
    const { buffer, frameId, eventCount, drawCount, resourceBytesUsed, indexWordsUsed, layout } = transfer;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== layout.totalBytes) {
        throw new Error(`Invalid persistent VBO frame buffer capacity: expected ${layout.totalBytes}, got ${buffer?.byteLength}`);
    }
    if (!Number.isInteger(eventCount) || eventCount < 0 || eventCount > layout.maxEvents) {
        throw new Error(`Invalid eventCount: ${eventCount}`);
    }
    if (!Number.isInteger(drawCount) || drawCount < 0 || drawCount > layout.maxDraws) {
        throw new Error(`Invalid drawCount: ${drawCount}`);
    }
    const thirdDrawCount = transfer.thirdDrawCount ?? 0;
    if (!Number.isInteger(thirdDrawCount) || thirdDrawCount < 0 || thirdDrawCount > drawCount) {
        throw new Error("Invalid deferred third draw count");
    }
    return {
        buffer,
        frameId,
        thirdDrawCount,
        eventCount,
        drawCount,
        resourceBytesUsed,
        indexWordsUsed,
        layout,
        resourceU8: new Uint8Array(buffer, layout.resourceByteOffset, layout.resourceByteLength),
        indexU32: new Uint32Array(buffer, layout.indexByteOffset, layout.indexWordLength),
        eventI32: new Int32Array(buffer, layout.eventI32ByteOffset, layout.maxEvents * EVENT_I32_STRIDE),
        eventF64: new Float64Array(buffer, layout.eventF64ByteOffset, layout.maxEvents * EVENT_F64_STRIDE),
        descI32: new Int32Array(buffer, layout.descByteOffset, layout.maxDraws * layout.descWordsStride),
        descU32: new Uint32Array(buffer, layout.descByteOffset, layout.maxDraws * layout.descWordsStride),
        descF64: new Float64Array(buffer, layout.descByteOffset, (layout.maxDraws * layout.descWordsStride) >>> 1),
        stateF32: new Float32Array(buffer, layout.stateByteOffset, layout.maxDraws * layout.stateF32Stride),
    };
}
