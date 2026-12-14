import type { ListMeshDraw } from "./list-mesh";
/**
 * OpenGL 1.3 context state machine.
 * Column-major 4x4 matrices (OpenGL convention). 16-element Float32Array per matrix.
 */

import { Process } from "../../core/process";
import { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import { GLCvaState, createCvaState } from "./client-arrays";
import { GL_MODELVIEW, GL_LESS, GL_ONE, GL_ZERO, GL_ALWAYS, GL_BACK, GL_CCW, GL_SMOOTH,
         GL_FILL, GL_LINEAR, GL_MODULATE, GL_NEAREST, GL_REPEAT, GL_TEXTURE0,
         GL_EYE_LINEAR,
         GL_ADD, GL_REPLACE, GL_ADD_SIGNED, GL_INTERPOLATE, GL_SUBTRACT,
         GL_DOT3_RGB, GL_DOT3_RGBA, GL_DOT3_RGB_EXT, GL_DOT3_RGBA_EXT,
         GL_TEXTURE, GL_CONSTANT, GL_PRIMARY_COLOR, GL_PREVIOUS,
         GL_SRC_COLOR, GL_ONE_MINUS_SRC_COLOR, GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA,
         GL_COMBINE, GL_RENDER, NAME_STACK_MAX_DEPTH,
         GL_COLOR_MATERIAL, GL_FRONT, GL_AMBIENT, GL_DIFFUSE, GL_SPECULAR,
         GL_EMISSION, GL_AMBIENT_AND_DIFFUSE,
       } from "./constants";

// ---- Draw command types ----

/** Floats per vertex in the flat buffer: [x,y,z,w, r,g,b,a, nx,ny,nz, s0,t0,s1,t1, sr,sg,sb]; after
 *  transformFlatVerts with GL_FOG enabled, nx (VERT_FOG_DIST) holds the eye-space |z_e|. */
export const VERT_FLOATS = 18;
/** Separate specular RGB, added after texture application. */
export const VERT_SECONDARY_COLOR = 15;

export const VERT_FOG_DIST = 8;

export const enum GLDrawCommandType {
    CLEAR = 0,
    DRAW = 1,
    VIEWPORT = 2,
    SCISSOR = 3,
    COPY_TEX_IMAGE = 4,
}

// ---- Flat (SoA) command stream ----
//
// A frame's commands are fixed-size records over two parallel typed arrays: one
// Int32Array for enums/handles/bit flags, one Float32Array for the float state.
// Vertices are NOT owned by a command — they live in the per-frame GLVertexArena
// and a DRAW references them as (CI_VERT_OFFSET, CI_VERT_COUNT). Both the stream
// and the arena are reset (not reallocated) at present, so nothing may retain a
// command or an arena slice past executeFrame().

/** Int32 slots per command record. */
export const CMD_I32 = 37;
/** Float32 slots per command record. */
export const LEGACY_CMD_F32 = 18;
export const CMD_F32 = 20;

export const CI_TYPE = 0;

// DRAW — integer state
export const CI_MODE = 1;
/** Float index of the first vertex inside the frame vertex arena. */
export const CI_VERT_OFFSET = 2;
export const CI_VERT_COUNT = 3;
export const CI_FLAGS = 4;
export const CI_DEPTH_FUNC = 5;
export const CI_BLEND_SRC = 6;
export const CI_BLEND_DST = 7;
export const CI_ALPHA_FUNC = 8;
export const CI_CULL_FACE = 9;
export const CI_FRONT_FACE = 10;
export const CI_TEX_ID0 = 11;
export const CI_TEX_ID1 = 12;
export const CI_TEXENV0 = 13;
export const CI_TEXENV1 = 14;
export const CI_SHADE_MODEL = 15;
export const CI_FOG_MODE = 16;
export const CI_POLYGON_MODE = 17;
export const CI_STENCIL_FUNC = 18;
export const CI_STENCIL_REF = 19;
export const CI_STENCIL_MASK = 20;
export const CI_STENCIL_FAIL = 21;
export const CI_STENCIL_ZFAIL = 22;
export const CI_STENCIL_ZPASS = 23;
export const CI_STENCIL_WRITE_MASK = 24;
export const CI_SCISSOR_X = 25;
export const CI_SCISSOR_Y = 26;
export const CI_SCISSOR_W = 27;
export const CI_SCISSOR_H = 28;
/** Viewport active when the draw was emitted; also the VIEWPORT command payload. */
export const CI_VP_X = 29;
export const CI_VP_Y = 30;
export const CI_VP_W = 31;
export const CI_VP_H = 32;
/** Packed GL_COMBINE state per unit (see "Combiner encoding" below). Only read when
 *  the matching CI_TEXENV slot is GL_COMBINE. */
export const CI_COMBINE0_RGB = 33;
export const CI_COMBINE0_ALPHA = 34;
export const CI_COMBINE1_RGB = 35;
export const CI_COMBINE1_ALPHA = 36;

// CLEAR — aliases over the same slots (a record is only ever one command type)
export const CI_CLEAR_MASK = 1;
export const CI_CLEAR_STENCIL = 2;

export const CI_COPY_TEX_ID = 1;
export const CI_COPY_TEX_REPLACING = 2;
export const CI_COPY_TEX_FORMAT = 3;
export const CI_COPY_TEX_X = 4;
export const CI_COPY_TEX_Y = 5;
export const CI_COPY_TEX_W = 6;
export const CI_COPY_TEX_H = 7;
export const CI_COPY_TEX_DST_X = 8;
export const CI_COPY_TEX_DST_Y = 9;
export const CI_COPY_TEX_TEX_W = 10;
export const CI_COPY_TEX_TEX_H = 11;

// DRAW — float state
export const CF_ALPHA_REF = 0;
export const CF_FOG_R = 1;
export const CF_FOG_G = 2;
export const CF_FOG_B = 3;
export const CF_FOG_A = 4;
export const CF_FOG_DENSITY = 5;
export const CF_FOG_START = 6;
export const CF_FOG_END = 7;
export const CF_DEPTH_RANGE_NEAR = 8;
export const CF_DEPTH_RANGE_FAR = 9;
/** GL_TEXTURE_ENV_COLOR per unit — the GL_CONSTANT combiner argument. */
export const CF_ENV_COLOR0 = 10; // ..13
export const CF_ENV_COLOR1 = 14; // ..17
export const CF_POLYGON_OFFSET_FACTOR = 18;
export const CF_POLYGON_OFFSET_UNITS = 19;

// CLEAR — float aliases
export const CF_CLEAR_R = 0;
export const CF_CLEAR_G = 1;
export const CF_CLEAR_B = 2;
export const CF_CLEAR_A = 3;
export const CF_CLEAR_DEPTH = 4;

/** DRAW boolean state, packed into CI_FLAGS. */
export const DF_DEPTH_TEST = 1 << 0;
export const DF_DEPTH_MASK = 1 << 1;
export const DF_BLEND = 1 << 2;
export const DF_ALPHA_TEST = 1 << 3;
export const DF_CULL = 1 << 4;
export const DF_FOG = 1 << 5;
export const DF_COLOR_MASK_R = 1 << 6;
export const DF_COLOR_MASK_G = 1 << 7;
export const DF_COLOR_MASK_B = 1 << 8;
export const DF_COLOR_MASK_A = 1 << 9;
export const DF_STENCIL_TEST = 1 << 10;
export const DF_SCISSOR = 1 << 11;
export const DF_QUADS_INDEXED = 1 << 12;
export const DF_ELEMENTS_INDEXED = 1 << 19;
export const DF_VERTEX_REUSED = 1 << 20;
export const DF_THIRD_TEXTURE = 1 << 21;
export const MAX_VERTEX_REUSE_RANGES = 512;
export const DF_GPU_LIGHTING = 1 << 13;
export const DF_LIST_MESH = 1 << 14;
export const DF_CUBE0 = 1 << 15;
export const DF_CUBE1 = 1 << 16;
export const DF_PROJECTIVE0 = 1 << 17;
export const DF_PROJECTIVE1 = 1 << 18;
export const MAX_LIST_MESH_BYTES = 4 * 1024 * 1024;

export const VERT_LIGHT_MATERIAL = VERT_SECONDARY_COLOR;
export const VERT_LIGHT_BACK = 16;
export const VERT_LIGHT_STATE = 17;
export const MAX_LIGHTING_BYTES = 4 * 1024 * 1024;

/** The enable set, with a byte table in front of it for the capability range the draw
 *  path probes on every glEnd. Still a Set for every other consumer. */
export class GLCapSet extends Set<number> {
    private readonly bits = new Uint8Array(0x10000);
    private readonly seen = new Uint8Array(0x10000);

    override has(cap: number): boolean {
        return cap >>> 0 < 0x10000 ? this.bits[cap] === 1 : super.has(cap);
    }

    override add(cap: number): this {
        if (cap >>> 0 < 0x10000) {
            this.bits[cap] = 1;
            if (this.seen[cap] === 1) return this;
            this.seen[cap] = 1;
        }
        return super.add(cap);
    }

    override delete(cap: number): boolean {
        if (cap >>> 0 < 0x10000) {
            const had = this.bits[cap] === 1;
            this.bits[cap] = 0;
            return had;
        }
        return super.delete(cap);
    }

    override clear(): void {
        this.bits.fill(0);
        this.seen.fill(0);
        super.clear();
    }

    override get size(): number {
        let n = 0;
        for (const cap of super.values()) if (this.has(cap)) n++;
        return n;
    }

    override *values(): SetIterator<number> {
        for (const cap of super.values()) if (this.has(cap)) yield cap;
    }

    override keys(): SetIterator<number> {
        return this.values();
    }

    override *entries(): SetIterator<[number, number]> {
        for (const cap of this.values()) yield [cap, cap];
    }

    override [Symbol.iterator](): SetIterator<number> {
        return this.values();
    }

    override forEach(fn: (value: number, key: number, set: Set<number>) => void, thisArg?: unknown): void {
        for (const cap of this.values()) fn.call(thisArg, cap, cap, this);
    }
}

export interface GLThirdTextureDraw {
    texture: number;
    mode: number;
    rgb: number;
    alpha: number;
    color: Float32Array;
    coordOffset: number;
}

export class GLCommandStream {
    count = 0;
    i32: Int32Array;
    f32: Float32Array;
    private capacity: number;
    lightingData = new Float32Array(0);
    lightingUsed = 0;
    lightingScratch?: Float32Array;
    thirdTextures?: Map<number, GLThirdTextureDraw>;
    readonly listMeshes = new Map<number, ListMeshDraw>();
    listInstances = new Uint32Array(0);
    listInstanceCount = 0;
    /** Optional frame-local element stream; absent on legacy/nonindexed frames. */
    indices: Uint32Array = new Uint32Array(0);
    indexUsed = 0;
    indexRanges: Int32Array = new Int32Array(0);

    appendIndices(source: Uint32Array, count: number, min: number): number {
        const offset = this.indexUsed, end = offset + count;
        if (end > this.indices.length) {
            const next = new Uint32Array(Math.max(256, end, this.indices.length * 2));
            next.set(this.indices.subarray(0, offset));
            this.indices = next;
        }
        for (let i = 0; i < count; i++) this.indices[offset + i] = source[i] - min;
        this.indexUsed = end;
        return offset;
    }

    setIndexRange(command: number, offset: number, count: number): void {
        if (this.indexRanges.length < this.capacity * 2) {
            const next = new Int32Array(this.capacity * 2);
            next.set(this.indexRanges);
            this.indexRanges = next;
        }
        this.indexRanges[command * 2] = offset;
        this.indexRanges[command * 2 + 1] = count;
    }

    restoreIndices(indices?: Uint32Array, ranges?: Int32Array): void {
        this.indexUsed = indices?.length ?? 0;
        if (!this.indexUsed) return;
        if (!ranges || ranges.length !== this.count * 2) throw new Error("opengl32: invalid indexed command ranges");
        this.indices = indices!;
        this.indexRanges = ranges;
    }

    appendListInstance(state: number): number {
        const index = this.listInstanceCount++;
        if (index === this.listInstances.length) {
            const next = new Uint32Array(Math.max(64, index * 2));
            next.set(this.listInstances);
            this.listInstances = next;
        }
        this.listInstances[index] = state;
        return index;
    }

    constructor(capacity = 2048) {
        this.capacity = capacity;
        this.i32 = new Int32Array(capacity * CMD_I32);
        this.f32 = new Float32Array(capacity * CMD_F32);
    }

    /** Reserve one record and return its index. Slots are NOT cleared — the
     *  emitter writes every slot its command type reads. */
    alloc(type: GLDrawCommandType): number {
        if (this.count === this.capacity) this.grow();
        const idx = this.count++;
        this.i32[idx * CMD_I32 + CI_TYPE] = type;
        return idx;
    }

    /** Drop the most recently allocated record (used when a draw merges backwards). */
    pop(): void {
        if (this.count === 0) return;
        this.thirdTextures?.delete(--this.count);
    }

    typeAt(idx: number): number {
        return this.i32[idx * CMD_I32 + CI_TYPE];
    }

    appendLighting(data: Float32Array, length = data.length): boolean {
        const end = this.lightingUsed + length;
        if (end * 4 > MAX_LIGHTING_BYTES) return false;
        if (end > this.lightingData.length) {
            let capacity = Math.max(256, this.lightingData.length);
            while (capacity < end) capacity *= 2;
            const next = new Float32Array(capacity);
            next.set(this.lightingData.subarray(0, this.lightingUsed));
            this.lightingData = next;
        }
        this.lightingData.set(data.subarray(0, length), this.lightingUsed);
        this.lightingUsed = end;
        return true;
    }

    reset(): void {
        this.count = 0;
        this.lightingUsed = 0;
        this.indexUsed = 0;
        this.listMeshes.clear();
        this.thirdTextures?.clear();
        this.listInstanceCount = 0;
    }

    restore(count: number, i32: Int32Array, f32: Float32Array): void {
        this.indexUsed = 0;
        while (this.capacity < count) this.grow();
        this.i32.set(i32.subarray(0, count * CMD_I32));
        this.f32.set(f32.subarray(0, count * CMD_F32));
        this.count = count;
    }

    private grow(): void {
        const capacity = this.capacity * 2;
        const i32 = new Int32Array(capacity * CMD_I32);
        i32.set(this.i32);
        const f32 = new Float32Array(capacity * CMD_F32);
        f32.set(this.f32);
        this.i32 = i32;
        this.f32 = f32;
        this.capacity = capacity;
        if (this.indexRanges.length) {
            const ranges = new Int32Array(capacity * 2);
            ranges.set(this.indexRanges);
            this.indexRanges = ranges;
        }
    }
}

/** Growable per-frame vertex store. Draw commands hold (offset, count) into it. */
export class GLVertexArena {
    /** Transient identity of the current immutable frame prefix. */
    epoch = 0;
    data: Float32Array;
    /** Optional cube R / projective 2D Q per unit and vertex, selected by DRAW flags. */
    cubeDirections: Float32Array | null = null;
    cubeQ: Float32Array | null = null;
    thirdTexCoords?: Float32Array;
    thirdTexCoordUsed = 0;
    /** Reserved logical third-coordinate words whose preparation was deferred. */
    deferredThirdTexCoordUsed = 0;
    /** Write cursor, in floats. */
    used = 0;

    constructor(vertexCapacity = 65536) {
        this.data = new Float32Array(vertexCapacity * VERT_FLOATS);
    }

    /** Guarantee room for `vertexCount` more vertices at the cursor. Doubles on
     *  overflow and preserves written data — earlier commands hold offsets into it. */
    reserve(vertexCount: number): void {
        const need = this.used + vertexCount * VERT_FLOATS;
        if (need <= this.data.length) return;
        let capacity = this.data.length;
        while (capacity < need) capacity *= 2;
        const next = new Float32Array(capacity);
        next.set(this.data.subarray(0, this.used));
        this.data = next;
    }

    reset(): void {
        this.epoch++;
        this.used = 0;
        this.cubeDirections = null;
        this.cubeQ = null;
        this.thirdTexCoordUsed = 0;
        this.deferredThirdTexCoordUsed = 0;
    }

    restore(data: Float32Array): void {
        this.epoch++;
        if (data.length > this.data.length) {
            let capacity = this.data.length;
            while (capacity < data.length) capacity *= 2;
            this.data = new Float32Array(capacity);
        }
        this.data.set(data);
        this.used = data.length;
    }
}

// ---- Texture state ----

export interface GLCubeImage {
    width: number; height: number; internalFormat: number; border: number; data: Uint8Array;
}

export interface GLTextureObject {
    /** Fixed by the first bind; generated names have no target yet. */
    target?: number;
    cubeImages?: Record<string, GLCubeImage>;
    id: number;
    width: number;
    height: number;
    internalFormat: number;
    data: Uint8Array | null; // RGBA8
    wrapS: number;
    wrapT: number;
    minFilter: number;
    magFilter: number;
    dirty: boolean;
    gpuVersion: number;
}

/** GL name 0 is the DEFAULT texture object, not "no texture": it exists per target from
 *  context creation, takes uploads and parameters, and is sampled when texturing is on.
 *  It is only unnameable — glGenTextures never returns it and glDeleteTextures ignores it.
 *  Its storage needs a key outside the generated name space because the command buffer
 *  spells "texturing disabled" as 0, and id Tech 2's Draw_StretchRaw uploads every
 *  cinematic frame into it. */
export const DEFAULT_TEXTURE_STORAGE_ID = 0x7FFFFF01;

export interface GLTextureUnit {
    enabled2d: boolean;
    enabledCube?: boolean;
    /** Unit zero retains the legacy context.textureStack; other units allocate lazily. */
    textureStack: GLMatrixStack | null;
    texGenMask: number;
    texGen: GLTexGenState[];
    boundTexture1d?: number;
    boundTexture3d?: number;
    boundTextureCube?: number;
    boundTexture: number; // texture name (0 = the default texture object)
    texEnvMode: number;
    /** GL_TEXTURE_ENV_COLOR — the GL_CONSTANT combiner argument. */
    envColor: Float32Array;
    // ARB/EXT_texture_env_combine. Defaults are the spec's (GL 1.3 table 3.20), which
    // reproduce GL_MODULATE exactly, so a unit that never sets them behaves as before.
    combineRgb: number;
    combineAlpha: number;
    srcRgb: Int32Array;    // [SOURCE0_RGB, SOURCE1_RGB, SOURCE2_RGB]
    srcAlpha: Int32Array;
    opRgb: Int32Array;     // [OPERAND0_RGB, OPERAND1_RGB, OPERAND2_RGB]
    opAlpha: Int32Array;
    rgbScale: number;      // GL_RGB_SCALE: 1, 2 or 4
    alphaScale: number;    // GL_ALPHA_SCALE
}

/** Generated Q also requires object-space vertices for projective 2D sampling. */
export function hasTexGen(ctx: OpenGLContext): boolean {
    const a = ctx.textureUnits[0], b = ctx.textureUnits[1];
    return !!ctx.textureUnits[2]?.enabled2d || !!ctx.textureUnits[2]?.enabledCube
        || ((a.texGenMask | b.texGenMask) & 11) !== 0
        || !!(a.enabledCube && (a.texGenMask & 4)) || !!(b.enabledCube && (b.texGenMask & 4));
}

/** Storage key for whatever this unit has bound, the default object included. */
export function textureBindingKey(target: number): "boundTexture" | "boundTexture1d" | "boundTexture3d" | "boundTextureCube" {
    return target === 0x0DE0 ? "boundTexture1d" : target === 0x806F ? "boundTexture3d"
        : target === 0x8513 ? "boundTextureCube" : "boundTexture";
}
export function boundTextureStorageId(unit: GLTextureUnit, target = 0x0DE1): number {
    const name = unit[textureBindingKey(target)] ?? 0;
    return name || (DEFAULT_TEXTURE_STORAGE_ID + (target === 0x8513 ? 3 : target === 0x806F ? 2 : target === 0x0DE0 ? 1 : 0));
}

export function createTextureUnit(): GLTextureUnit {
    return {
        enabled2d: false, enabledCube: false, textureStack: null,
        texGenMask: 0,
        texGen: [
            createTexGenState([1, 0, 0, 0]),
            createTexGenState([0, 1, 0, 0]),
            createTexGenState([0, 0, 0, 0]),
            createTexGenState([0, 0, 0, 0]),
        ],
        boundTexture: 0, boundTexture1d: 0, boundTexture3d: 0, boundTextureCube: 0,
        texEnvMode: GL_MODULATE,
        envColor: new Float32Array([0, 0, 0, 0]),
        combineRgb: GL_MODULATE,
        combineAlpha: GL_MODULATE,
        srcRgb: new Int32Array([GL_TEXTURE, GL_PREVIOUS, GL_CONSTANT]),
        srcAlpha: new Int32Array([GL_TEXTURE, GL_PREVIOUS, GL_CONSTANT]),
        opRgb: new Int32Array([GL_SRC_COLOR, GL_SRC_COLOR, GL_SRC_ALPHA]),
        opAlpha: new Int32Array([GL_SRC_ALPHA, GL_SRC_ALPHA, GL_SRC_ALPHA]),
        rgbScale: 1,
        alphaScale: 1,
    };
}

// ---- Combiner encoding ----
//
// The whole per-unit combiner is squeezed into ONE int per channel so a DRAW record
// stays flat and the merge comparison in commandsEqual keeps working by value. The
// executor decodes the same two words in WGSL; the two encodings are defined here and
// mirrored in the shader, so they cannot be edited independently.
//
//   bits 0..3   function        (COMBINER_FN_*)
//   bits 4..5   arg0 source     (COMBINER_SRC_*)
//   bits 6..7   arg0 operand    (COMBINER_OP_*)
//   bits 8..9   arg1 source     bits 10..11 arg1 operand
//   bits 12..13 arg2 source     bits 14..15 arg2 operand
//   bits 16..17 log2(scale)     (0, 1 or 2 => 1x, 2x, 4x)

export const COMBINER_FN_REPLACE = 0;
export const COMBINER_FN_MODULATE = 1;
export const COMBINER_FN_ADD = 2;
export const COMBINER_FN_ADD_SIGNED = 3;
export const COMBINER_FN_INTERPOLATE = 4;
export const COMBINER_FN_SUBTRACT = 5;
export const COMBINER_FN_DOT3_RGB = 6;
export const COMBINER_FN_DOT3_RGBA = 7;

export const COMBINER_SRC_TEXTURE = 0;
export const COMBINER_SRC_CONSTANT = 1;
export const COMBINER_SRC_PRIMARY = 2;
export const COMBINER_SRC_PREVIOUS = 3;

export const COMBINER_OP_SRC_COLOR = 0;
export const COMBINER_OP_ONE_MINUS_SRC_COLOR = 1;
export const COMBINER_OP_SRC_ALPHA = 2;
export const COMBINER_OP_ONE_MINUS_SRC_ALPHA = 3;

function combinerFn(glEnum: number): number {
    switch (glEnum) {
        case GL_REPLACE: return COMBINER_FN_REPLACE;
        case GL_ADD: return COMBINER_FN_ADD;
        case GL_ADD_SIGNED: return COMBINER_FN_ADD_SIGNED;
        case GL_INTERPOLATE: return COMBINER_FN_INTERPOLATE;
        case GL_SUBTRACT: return COMBINER_FN_SUBTRACT;
        case GL_DOT3_RGB: case GL_DOT3_RGB_EXT: return COMBINER_FN_DOT3_RGB;
        case GL_DOT3_RGBA: case GL_DOT3_RGBA_EXT: return COMBINER_FN_DOT3_RGBA;
        default: return COMBINER_FN_MODULATE;
    }
}

function combinerSrc(glEnum: number): number {
    switch (glEnum) {
        case GL_CONSTANT: return COMBINER_SRC_CONSTANT;
        case GL_PRIMARY_COLOR: return COMBINER_SRC_PRIMARY;
        case GL_PREVIOUS: return COMBINER_SRC_PREVIOUS;
        default: return COMBINER_SRC_TEXTURE;
    }
}

function combinerOp(glEnum: number): number {
    switch (glEnum) {
        case GL_ONE_MINUS_SRC_COLOR: return COMBINER_OP_ONE_MINUS_SRC_COLOR;
        case GL_SRC_ALPHA: return COMBINER_OP_SRC_ALPHA;
        case GL_ONE_MINUS_SRC_ALPHA: return COMBINER_OP_ONE_MINUS_SRC_ALPHA;
        default: return COMBINER_OP_SRC_COLOR;
    }
}

function scaleLog2(scale: number): number {
    if (scale >= 4) return 2;
    if (scale >= 2) return 1;
    return 0;
}

function packCombinerWord(fn: number, src: Int32Array, op: Int32Array, scale: number): number {
    return (combinerFn(fn)
        | (combinerSrc(src[0]) << 4) | (combinerOp(op[0]) << 6)
        | (combinerSrc(src[1]) << 8) | (combinerOp(op[1]) << 10)
        | (combinerSrc(src[2]) << 12) | (combinerOp(op[2]) << 14)
        | (scaleLog2(scale) << 16)) | 0;
}

export function packCombinerRgb(unit: GLTextureUnit): number {
    return packCombinerWord(unit.combineRgb, unit.srcRgb, unit.opRgb, unit.rgbScale);
}

export function packCombinerAlpha(unit: GLTextureUnit): number {
    return packCombinerWord(unit.combineAlpha, unit.srcAlpha, unit.opAlpha, unit.alphaScale);
}

/** Neutral combiner word for a synthesized draw that does not use GL_COMBINE. Slots
 *  are never cleared by alloc(), so every DRAW emitter must write them regardless. */
export const COMBINER_WORD_DEFAULT = (COMBINER_FN_MODULATE
    | (COMBINER_SRC_TEXTURE << 4) | (COMBINER_OP_SRC_COLOR << 6)
    | (COMBINER_SRC_PREVIOUS << 8) | (COMBINER_OP_SRC_COLOR << 10)
    | (COMBINER_SRC_CONSTANT << 12) | (COMBINER_OP_SRC_ALPHA << 14)) | 0;

/**
 * Write the combiner + env-colour slots of one DRAW record. Units NOT in GL_COMBINE
 * get the neutral word and a zero constant so two draws that differ only in combiner
 * state they never consult still merge.
 */
export function texEnvSlotsEqual(
    I: Int32Array, F: Float32Array, i: number, f: number,
    unit0: GLTextureUnit, unit1: GLTextureUnit,
): boolean {
    return oneTexEnvSlotEqual(I, F, i + CI_COMBINE0_RGB, i + CI_COMBINE0_ALPHA, f + CF_ENV_COLOR0, unit0)
        && oneTexEnvSlotEqual(I, F, i + CI_COMBINE1_RGB, i + CI_COMBINE1_ALPHA, f + CF_ENV_COLOR1, unit1);
}

function oneTexEnvSlotEqual(
    I: Int32Array, F: Float32Array,
    rgbSlot: number, alphaSlot: number, colorSlot: number, unit: GLTextureUnit,
): boolean {
    if (unit.texEnvMode === GL_COMBINE) {
        const c = unit.envColor;
        return I[rgbSlot] === (packCombinerRgb(unit) | 0)
            && I[alphaSlot] === (packCombinerAlpha(unit) | 0)
            && F[colorSlot] === Math.fround(c[0]!)
            && F[colorSlot + 1] === Math.fround(c[1]!)
            && F[colorSlot + 2] === Math.fround(c[2]!)
            && F[colorSlot + 3] === Math.fround(c[3]!);
    }
    return I[rgbSlot] === (COMBINER_WORD_DEFAULT | 0)
        && I[alphaSlot] === (COMBINER_WORD_DEFAULT | 0)
        && F[colorSlot] === 0 && F[colorSlot + 1] === 0 && F[colorSlot + 2] === 0 && F[colorSlot + 3] === 0;
}

export function writeTexEnvSlots(
    I: Int32Array, F: Float32Array, i: number, f: number,
    unit0: GLTextureUnit, unit1: GLTextureUnit,
): void {
    writeOneTexEnvSlot(I, F, i + CI_COMBINE0_RGB, i + CI_COMBINE0_ALPHA, f + CF_ENV_COLOR0, unit0);
    writeOneTexEnvSlot(I, F, i + CI_COMBINE1_RGB, i + CI_COMBINE1_ALPHA, f + CF_ENV_COLOR1, unit1);
}

function writeOneTexEnvSlot(
    I: Int32Array, F: Float32Array,
    rgbSlot: number, alphaSlot: number, colorSlot: number, unit: GLTextureUnit,
): void {
    if (unit.texEnvMode === GL_COMBINE) {
        I[rgbSlot] = packCombinerRgb(unit);
        I[alphaSlot] = packCombinerAlpha(unit);
        F[colorSlot] = unit.envColor[0];
        F[colorSlot + 1] = unit.envColor[1];
        F[colorSlot + 2] = unit.envColor[2];
        F[colorSlot + 3] = unit.envColor[3];
    } else {
        I[rgbSlot] = COMBINER_WORD_DEFAULT;
        I[alphaSlot] = COMBINER_WORD_DEFAULT;
        F[colorSlot] = 0;
        F[colorSlot + 1] = 0;
        F[colorSlot + 2] = 0;
        F[colorSlot + 3] = 0;
    }
}

// ---- Matrix stack ----

export interface GLMatrixStack {
    stack: Float32Array[];
    top: number;
    maxDepth: number;
}

// ---- Client array descriptor ----

export interface GLArrayPointer {
    size: number;
    type: number;
    stride: number;
    pointer: number; // guest address
    enabled: boolean;
}

// ---- TexGen state ----

export interface GLTexGenState {
    mode: number;              // GL_OBJECT_LINEAR, GL_EYE_LINEAR, GL_SPHERE_MAP, etc.
    objectPlane: Float32Array; // 4 floats
    eyePlane: Float32Array;    // 4 floats (transformed by modelview inverse at set time)
}

// ---- Display list ----

export type GLListCommand = {
    fn: string;
    args: number[];
};

export interface GLDisplayList {
    commands: GLListCommand[];
    prebaked: null;
}

// ---- Frame snapshot for debug ----

export interface GLFrameSnapshot {
    frameId: number;
    drawCalls: number;
    presents: number;
    texUploads: number;
    clearCalls: number;
    vertexCount: number;
}

// ---- Main context ----

export interface OpenGLContext {
    process: Process;
    backend: WebGPUBackend | null;
    executor: any | null; // OpenGLBackendExecutor
    presenter: any | null;
    /** The DC the current WGL context was made current for — the drawable the default
     *  framebuffer belongs to. Kept across an unbind, which does not change what is on
     *  screen (see wglMakeCurrent). */
    drawableDC: number;

    // Error
    error: number; // GL_NO_ERROR = 0

    // Matrix stacks
    matrixMode: number;
    modelviewStack: GLMatrixStack;
    projectionStack: GLMatrixStack;
    textureStack: GLMatrixStack;

    // Current matrix getter
    currentStack(): GLMatrixStack;
    currentMatrix(): Float32Array;

    // Enable flags
    enableFlags: Set<number>;

    // Viewport
    viewportX: number;
    viewportY: number;
    viewportW: number;
    viewportH: number;
    /** The guest has called glViewport / glScissor. Until it does, the rectangle is the
     *  drawable's extent, taken when a context is first made current (see wgl.ts). */
    viewportFromGuest: boolean;
    scissorFromGuest: boolean;
    depthRangeNear: number;
    depthRangeFar: number;

    // Clear values
    clearR: number; clearG: number; clearB: number; clearA: number;
    clearDepth: number;
    clearStencil: number;

    // Depth
    depthFunc: number;
    depthMask: boolean;

    // Blend
    blendSrc: number;
    blendDst: number;

    // Alpha test
    alphaFunc: number;
    alphaRef: number;

    // Cull
    cullFace: number;
    frontFace: number;

    // Shade
    shadeModel: number;

    // Polygon
    polygonModeFront: number;
    polygonModeBack: number;

    // Fog
    fogMode: number;
    fogDensity: number;
    fogStart: number;
    fogEnd: number;
    fogColor: Float32Array;

    // Lighting
    lights: GLLightState[];
    materialFrontAmbient: Float32Array;
    materialFrontDiffuse: Float32Array;
    materialFrontSpecular: Float32Array;
    materialFrontEmission: Float32Array;
    materialFrontShininess: number;
    materialBackAmbient: Float32Array;
    materialBackDiffuse: Float32Array;
    materialBackSpecular: Float32Array;
    materialBackEmission: Float32Array;
    materialBackShininess: number;
    lightModelAmbient: Float32Array;

    // Color material
    colorMaterialFace: number;
    colorMaterialParam: number;

    // Scissor
    scissorX: number; scissorY: number;
    scissorW: number; scissorH: number;

    // Pixel store
    unpackAlignment: number;
    unpackRowLength: number;
    unpackSkipPixels: number;
    unpackSkipRows: number;
    packAlignment: number;
    packRowLength: number;
    packSkipPixels: number;
    packSkipRows: number;

    // Color mask
    colorMaskR: boolean; colorMaskG: boolean; colorMaskB: boolean; colorMaskA: boolean;

    // Texture state
    activeTextureUnit: number;
    clientActiveTextureUnit: number;
    textureUnits: GLTextureUnit[];
    textures: Map<number, GLTextureObject>;
    nextTextureId: number;
    /** 6 user clip plane equations (4 doubles each), in eye coordinates (inverse-transpose modelview at definition time). */
    clipPlanes: Float64Array;

    // ---- Selection / feedback ----
    /** GL_RENDER, GL_SELECT or GL_FEEDBACK. Only GL_RENDER rasterizes. */
    renderMode: number;
    nameStack: Int32Array;
    /** Index of the top entry, -1 when the stack is empty. */
    nameStackTop: number;
    selectBufferPtr: number;
    selectBufferSize: number;
    selectBufferSet: boolean;
    selectWriteOffset: number;
    selectHits: number;
    selectOverflow: boolean;
    selectHit: boolean;
    selectMinZ: number;
    selectMaxZ: number;
    feedbackBufferPtr: number;
    feedbackBufferSize: number;
    feedbackBufferType: number;

    /** GL_PROXY_TEXTURE_2D result of the last proxy glTexImage2D. All zero means the
     *  request would NOT fit — that is the only way glGetTexLevelParameter can say no. */
    proxyTextureWidth: number;
    proxyTextureHeight: number;
    proxyTextureInternalFormat: number;

    // Immediate mode
    immediateMode: boolean;
    immediateFlatBuf: Float32Array;
    immediateCubeDirections: Float32Array | null;
    immediateCubeQ: Float32Array | null;
    immediateFlatCount: number;
    immediatePrimMode: number;
    drawMergeHint: number;
    currentColor: Float32Array;
    currentNormal: Float32Array;
    currentTexCoord: Float32Array[]; // per texture unit

    // Client arrays
    vertexArray: GLArrayPointer;
    normalArray: GLArrayPointer;
    colorArray: GLArrayPointer;
    texCoordArrays: GLArrayPointer[];
    /** EXT_compiled_vertex_array: gathered/transformed cache for the locked range. */
    cva: GLCvaState;

    // Display lists
    displayLists: Map<number, GLDisplayList>;
    nextListId: number;
    listBase: number;
    compilingList: number | null;
    compilingListMode: number;
    compilingCommands: GLListCommand[];
    replayingList: boolean;

    // Command stream for backend + the vertex arena its DRAW records point into
    commands: GLCommandStream;
    vertArena: GLVertexArena;

    // Frame stats
    frameSnapshot: GLFrameSnapshot;
    frameId: number;

    // glGetString cache
    stringCache: Map<number, number>; // GLenum -> guest ptr

    // Hints
    hints: Map<number, number>;

    // Point/line
    pointSize: number;
    lineWidth: number;

    // Stencil
    stencilFunc: number;
    stencilRef: number;
    stencilMask: number;
    stencilFail: number;
    stencilZFail: number;
    stencilZPass: number;
    stencilWriteMask: number;

    // Raster position (window coordinates after MVP transform)
    rasterPosX: number;
    rasterPosY: number;
    rasterPosZ: number;
    rasterPosW: number;
    rasterPosValid: boolean;

    // Pixel zoom
    pixelZoomX: number;
    pixelZoomY: number;

    // Logic op
    logicOp: number;

    // Line stipple
    lineStippleFactor: number;
    lineStipplePattern: number;

    // Polygon offset
    polygonOffsetFactor: number;
    polygonOffsetUnits: number;

}

function copyMaterialColor(target: Float32Array, color: ArrayLike<number>): void {
    for (let i = 0; i < 4; i++) target[i] = color[i];
}

/** Color material is persistent state, not just a lighting-time multiplier. */
export function applyColorMaterial(ctx: OpenGLContext, color: ArrayLike<number> = ctx.currentColor): void {
    if (!ctx.enableFlags.has(GL_COLOR_MATERIAL)) return;
    const front = ctx.colorMaterialFace !== GL_BACK;
    const back = ctx.colorMaterialFace !== GL_FRONT;
    switch (ctx.colorMaterialParam) {
        case GL_AMBIENT:
            if (front) copyMaterialColor(ctx.materialFrontAmbient, color);
            if (back) copyMaterialColor(ctx.materialBackAmbient, color);
            break;
        case GL_DIFFUSE:
            if (front) copyMaterialColor(ctx.materialFrontDiffuse, color);
            if (back) copyMaterialColor(ctx.materialBackDiffuse, color);
            break;
        case GL_SPECULAR:
            if (front) copyMaterialColor(ctx.materialFrontSpecular, color);
            if (back) copyMaterialColor(ctx.materialBackSpecular, color);
            break;
        case GL_EMISSION:
            if (front) copyMaterialColor(ctx.materialFrontEmission, color);
            if (back) copyMaterialColor(ctx.materialBackEmission, color);
            break;
        case GL_AMBIENT_AND_DIFFUSE:
            if (front) { copyMaterialColor(ctx.materialFrontAmbient, color); copyMaterialColor(ctx.materialFrontDiffuse, color); }
            if (back) { copyMaterialColor(ctx.materialBackAmbient, color); copyMaterialColor(ctx.materialBackDiffuse, color); }
            break;
    }
}

export interface GLLightState {
    ambient: Float32Array;
    diffuse: Float32Array;
    specular: Float32Array;
    position: Float32Array;
    spotDirection: Float32Array;
    spotExponent: number;
    spotCutoff: number;
    constantAttenuation: number;
    linearAttenuation: number;
    quadraticAttenuation: number;
}

export function textureStackForUnit(ctx: OpenGLContext, unit = ctx.activeTextureUnit): GLMatrixStack {
    if (unit === 0) return ctx.textureStack;
    return ctx.textureUnits[unit].textureStack ??= createMatrixStack(32);
}

function createMatrixStack(maxDepth: number): GLMatrixStack {
    const initial = new Float32Array(16);
    mat4Identity(initial);
    return { stack: [initial], top: 0, maxDepth };
}

function createLightDefault(index: number): GLLightState {
    return {
        ambient: new Float32Array([0, 0, 0, 1]),
        diffuse: index === 0 ? new Float32Array([1, 1, 1, 1]) : new Float32Array([0, 0, 0, 1]),
        specular: index === 0 ? new Float32Array([1, 1, 1, 1]) : new Float32Array([0, 0, 0, 1]),
        position: new Float32Array([0, 0, 1, 0]),
        spotDirection: new Float32Array([0, 0, -1]),
        spotExponent: 0,
        spotCutoff: 180,
        constantAttenuation: 1,
        linearAttenuation: 0,
        quadraticAttenuation: 0,
    };
}

function defaultArrayPointer(): GLArrayPointer {
    return { size: 4, type: 0x1406/*GL_FLOAT*/, stride: 0, pointer: 0, enabled: false };
}

function createTexGenState(objectPlane: [number, number, number, number]): GLTexGenState {
    return {
        mode: GL_EYE_LINEAR,
        objectPlane: new Float32Array(objectPlane),
        eyePlane: new Float32Array(objectPlane),
    };
}

export function mat4Identity(out: Float32Array): void {
    out.fill(0);
    out[0] = out[5] = out[10] = out[15] = 1;
}

export function mat4Multiply(out: Float32Array, a: Float32Array, b: Float32Array): void {
    const a0 = a[0]!, a1 = a[1]!, a2 = a[2]!, a3 = a[3]!, a4 = a[4]!, a5 = a[5]!, a6 = a[6]!, a7 = a[7]!;
    const a8 = a[8]!, a9 = a[9]!, a10 = a[10]!, a11 = a[11]!, a12 = a[12]!, a13 = a[13]!, a14 = a[14]!, a15 = a[15]!;
    for (let c = 0; c < 16; c += 4) {
        const b0 = b[c]!, b1 = b[c + 1]!, b2 = b[c + 2]!, b3 = b[c + 3]!;
        out[c] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
        out[c + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
        out[c + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
        out[c + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
    }
}

export function createOpenGLContext(process: Process): OpenGLContext {
    const modelviewStack = createMatrixStack(32);
    const projectionStack = createMatrixStack(32);
    const textureStack = createMatrixStack(32);

    const ctx: OpenGLContext = {
        process,
        backend: null,
        executor: null,
        presenter: null,
        drawableDC: 0,

        error: 0,

        matrixMode: GL_MODELVIEW,
        modelviewStack,
        projectionStack,
        textureStack,

        currentStack() {
            switch (this.matrixMode) {
                case GL_MODELVIEW: return this.modelviewStack;
                case 0x1701: return this.projectionStack; // GL_PROJECTION
                case 0x1702: return textureStackForUnit(this); // GL_TEXTURE
                default: return this.modelviewStack;
            }
        },
        currentMatrix() {
            const s = this.currentStack();
            return s.stack[s.top];
        },

        enableFlags: new GLCapSet(),

        viewportX: 0, viewportY: 0, viewportW: 640, viewportH: 480,
        viewportFromGuest: false, scissorFromGuest: false,
        depthRangeNear: 0, depthRangeFar: 1,

        clearR: 0, clearG: 0, clearB: 0, clearA: 0,
        clearDepth: 1,
        clearStencil: 0,

        depthFunc: GL_LESS,
        depthMask: true,

        blendSrc: GL_ONE,
        blendDst: GL_ZERO,

        alphaFunc: GL_ALWAYS,
        alphaRef: 0,

        cullFace: GL_BACK,
        frontFace: GL_CCW,

        shadeModel: GL_SMOOTH,

        polygonModeFront: GL_FILL,
        polygonModeBack: GL_FILL,

        fogMode: GL_LINEAR,
        fogDensity: 1,
        fogStart: 0,
        fogEnd: 1,
        fogColor: new Float32Array([0, 0, 0, 0]),

        lights: Array.from({ length: 8 }, (_, i) => createLightDefault(i)),
        materialFrontAmbient: new Float32Array([0.2, 0.2, 0.2, 1]),
        materialFrontDiffuse: new Float32Array([0.8, 0.8, 0.8, 1]),
        materialFrontSpecular: new Float32Array([0, 0, 0, 1]),
        materialFrontEmission: new Float32Array([0, 0, 0, 1]),
        materialFrontShininess: 0,
        materialBackAmbient: new Float32Array([0.2, 0.2, 0.2, 1]),
        materialBackDiffuse: new Float32Array([0.8, 0.8, 0.8, 1]),
        materialBackSpecular: new Float32Array([0, 0, 0, 1]),
        materialBackEmission: new Float32Array([0, 0, 0, 1]),
        materialBackShininess: 0,
        lightModelAmbient: new Float32Array([0.2, 0.2, 0.2, 1]),

        colorMaterialFace: 0x0408, // GL_FRONT_AND_BACK
        colorMaterialParam: 0x1602, // GL_AMBIENT_AND_DIFFUSE

        scissorX: 0, scissorY: 0, scissorW: 640, scissorH: 480,

        unpackAlignment: 4,
        unpackRowLength: 0,
        unpackSkipPixels: 0,
        unpackSkipRows: 0,
        packAlignment: 4,
        packRowLength: 0,
        packSkipPixels: 0,
        packSkipRows: 0,

        colorMaskR: true, colorMaskG: true, colorMaskB: true, colorMaskA: true,

        activeTextureUnit: 0,
        clientActiveTextureUnit: 0,
        textureUnits: [createTextureUnit(), createTextureUnit()],
        textures: new Map(),
        nextTextureId: 1,
        clipPlanes: new Float64Array(24),
        renderMode: GL_RENDER,
        nameStack: new Int32Array(NAME_STACK_MAX_DEPTH),
        nameStackTop: -1,
        selectBufferPtr: 0,
        selectBufferSize: 0,
        selectBufferSet: false,
        selectWriteOffset: 0,
        selectHits: 0,
        selectOverflow: false,
        selectHit: false,
        selectMinZ: 1,
        selectMaxZ: 0,
        feedbackBufferPtr: 0,
        feedbackBufferSize: 0,
        feedbackBufferType: 0,
        proxyTextureWidth: 0,
        proxyTextureHeight: 0,
        proxyTextureInternalFormat: 0,

        immediateMode: false,
        immediateFlatBuf: new Float32Array(65536 * VERT_FLOATS),
        immediateCubeDirections: null,
        immediateCubeQ: null,
        immediateFlatCount: 0,
        immediatePrimMode: 0,
        drawMergeHint: -2,
        currentColor: new Float32Array([1, 1, 1, 1]),
        currentNormal: new Float32Array([0, 0, 1]),
        currentTexCoord: [new Float32Array([0, 0, 0, 1]), new Float32Array([0, 0, 0, 1])],

        vertexArray: defaultArrayPointer(),
        normalArray: defaultArrayPointer(),
        colorArray: defaultArrayPointer(),
        texCoordArrays: [defaultArrayPointer(), defaultArrayPointer()],
        cva: createCvaState(),

        displayLists: new Map(),
        nextListId: 1,
        listBase: 0,
        compilingList: null,
        compilingListMode: 0,
        compilingCommands: [],
        replayingList: false,

        commands: new GLCommandStream(),
        vertArena: new GLVertexArena(),

        frameSnapshot: { frameId: 0, drawCalls: 0, presents: 0, texUploads: 0, clearCalls: 0, vertexCount: 0 },
        frameId: 0,

        stringCache: new Map(),
        hints: new Map(),

        pointSize: 1,
        lineWidth: 1,

        stencilFunc: GL_ALWAYS,
        stencilRef: 0,
        stencilMask: 0xFFFFFFFF,
        stencilFail: 0x1E00, // GL_KEEP
        stencilZFail: 0x1E00,
        stencilZPass: 0x1E00,
        stencilWriteMask: 0xFFFFFFFF,

        rasterPosX: 0,
        rasterPosY: 0,
        rasterPosZ: 0,
        rasterPosW: 1,
        rasterPosValid: true,

        pixelZoomX: 1,
        pixelZoomY: 1,

        logicOp: 0x1503, // GL_COPY

        lineStippleFactor: 1,
        lineStipplePattern: 0xFFFF,

        polygonOffsetFactor: 0,
        polygonOffsetUnits: 0,
    };

    configuredTextureUnitCount(ctx);
    return ctx;
}

export function configuredTextureUnitCount(ctx: OpenGLContext): number {
    if (ctx.textureUnits.length === 2
        && (globalThis as { __openglThirdTextureUnit?: boolean }).__openglThirdTextureUnit !== false) {
        ctx.textureUnits.push(createTextureUnit());
        ctx.texCoordArrays.push(defaultArrayPointer());
        ctx.currentTexCoord.push(new Float32Array([0, 0, 0, 1]));
    }
    return ctx.textureUnits.length;
}

export function resetOpenGLContext(ctx: OpenGLContext): void {
    // Exports close over this ctx object — rebuild state in place (keep process/backend/presenter).
    try {
        ctx.executor?.destroy();
    } catch {
        /* best-effort GPU teardown */
    }
    const backend = ctx.backend;
    const presenter = ctx.presenter;
    const fresh = createOpenGLContext(ctx.process);
    for (const key of Object.keys(fresh) as (keyof OpenGLContext)[]) {
        if (key === "process" || key === "backend" || key === "presenter" || key === "executor") continue;
        if (typeof fresh[key] === "function") continue;
        (ctx as any)[key] = (fresh as any)[key];
    }
    ctx.backend = backend;
    ctx.presenter = presenter;
    ctx.executor = null;
}
