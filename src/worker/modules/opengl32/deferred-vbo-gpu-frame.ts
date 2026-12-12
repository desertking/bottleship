import { needsTextureSideband } from "./cube-coordinates";
import type { GLBufferBindings, GLBufferObject } from "./buffer-objects";
import { PERSISTENT_VBO_MAX_OBJECTS, VBO_MAX_DRAWS } from "./deferred-vbo-frame";
import { GL_FLOAT, GL_FOG, GL_LIGHTING, GL_OBJECT_LINEAR, GL_UNSIGNED_BYTE } from "./constants";
import { DF_PROJECTIVE0, DF_PROJECTIVE1, mat4Multiply, textureStackForUnit, type GLArrayPointer, type OpenGLContext } from "./context";

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
export const RESIDENT_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_VERTICES = 512 * 1024;
const MAX_GROUPS = 8192;
export const GL_VBO_GPU_DRAW_WORDS = 68;

export interface OpenGLVboGpuFrame {
    source: Uint8Array<ArrayBuffer>;
    sourceWriteOffset: number;
    sourceCapacity: number;
    clip: Float32Array<ArrayBuffer>;
    draws: Uint32Array<ArrayBuffer>;
    groups: Uint32Array<ArrayBuffer>;
    vertexCount: number;
    reusedClipVertices: number;
}

function identity(matrix: Float32Array): boolean {
    for (let lane = 0; lane < 16; lane++) if (matrix[lane] !== (lane % 5 === 0 ? 1 : 0)) return false;
    return true;
}

interface SourceVersion { epoch: number; offset: number }

/** Local to the render worker. Earlier draw ranges own the bytes of their resource revision. */
export class OpenGLVboGpuFrameBuilder {
    private readonly versions = new Map<number, SourceVersion>();
    private readonly mvp = new Float32Array(16);
    private readonly mvpWords = new Uint32Array(this.mvp.buffer);
    private readonly clipLookup: Map<number, number> | undefined;
    private readonly clipMatrices: Uint32Array | undefined;
    private clipCount = 0;
    private reusedClipVertices = 0;
    private source = new Uint8Array(0);
    private readonly floatViews = new WeakMap<Uint8Array, Float32Array>();
    private sourceWriteOffset = 0;
    private sourceCommitted = false;
    private sourceUsed = 0;
    private clip = new Float32Array(0);
    private drawWords = new Uint32Array(0);
    private drawFloats = new Float32Array(0);
    private groupWords = new Uint32Array(0);
    private draws = 0;
    private groups = 0;
    private vertices = 0;

    constructor(readonly resident: boolean, readonly reuseClip = false) {
        if (reuseClip) {
            this.clipLookup = new Map();
            this.clipMatrices = new Uint32Array(16 * VBO_MAX_DRAWS);
        }
    }

    reset(): void {
        const nextOffset = this.sourceWriteOffset + this.sourceUsed;
        // Reuse only bytes queued for upload in the last encoded frame. The next frame
        // still has a full frame's capacity, even if it writes all sources anew.
        if (this.resident && this.sourceCommitted && nextOffset <= RESIDENT_SOURCE_BYTES - MAX_SOURCE_BYTES
            && this.versions.size <= PERSISTENT_VBO_MAX_OBJECTS) {
            this.sourceWriteOffset = nextOffset;
        } else {
            this.sourceWriteOffset = 0;
            this.versions.clear();
        }
        this.sourceCommitted = false;
        this.clipLookup?.clear();
        this.clipCount = this.reusedClipVertices = 0;
        this.sourceUsed = this.draws = this.groups = this.vertices = 0;
    }

    commitSourceWrites(): void {
        this.sourceCommitted = true;
    }

    private store(object: GLBufferObject): number {
        const known = this.versions.get(object.serial);
        if (known?.epoch === object.contentEpoch) return known.offset;
        const offset = this.sourceUsed;
        const end = (offset + object.data.byteLength + 3) & ~3;
        if (end > MAX_SOURCE_BYTES) return -1;
        if (end > this.source.length) {
            const next = new Uint8Array(Math.min(MAX_SOURCE_BYTES, Math.max(4096, end, this.source.length * 2)));
            next.set(this.source.subarray(0, offset));
            this.source = next;
        }
        this.source.set(object.data, offset);
        this.source.fill(0, offset + object.data.byteLength, end);
        this.sourceUsed = end;
        const gpuOffset = this.sourceWriteOffset + offset;
        this.versions.set(object.serial, { epoch: object.contentEpoch, offset: gpuOffset });
        return gpuOffset;
    }

    tryAdd(ctx: OpenGLContext, bindings: GLBufferBindings, count: number): { first: number; flags: number } | null {
        const first = this.vertices;
        const end = first + count;
        const lastGroup = this.groups + Math.ceil(count / 64);
        if (end > MAX_VERTICES || lastGroup > MAX_GROUPS || ctx.normalArray.enabled
            || ctx.enableFlags.has(GL_FOG) || ctx.enableFlags.has(GL_LIGHTING)) return null;

        const position = ctx.vertexArray;
        const color = ctx.colorArray;
        const tex0 = ctx.texCoordArrays[0];
        const tex1 = ctx.texCoordArrays[1];
        if (!position.enabled || position.type !== GL_FLOAT || (position.size !== 3 && position.size !== 4)
            || (color.enabled && (color.type !== GL_UNSIGNED_BYTE || color.size !== 4))) return null;

        const sideband = needsTextureSideband(ctx);
        let flags = 0;
        let projectiveMask = 0;
        for (let index = 0; index < 2; index++) {
            const array = ctx.texCoordArrays[index];
            const unit = ctx.textureUnits[index];
            if (array.enabled && (array.type !== GL_FLOAT || array.size < 2 || array.size > 4)) return null;
            const matrix = textureStackForUnit(ctx, index);
            if (unit.enabledCube && !identity(matrix.stack[matrix.top])) return null;
            for (let lane = 0; lane < 4; lane++) {
                if ((unit.texGenMask & (1 << lane)) && unit.texGen[lane].mode !== GL_OBJECT_LINEAR) return null;
            }
            const arrayQ = array.enabled ? array.size === 4 : ctx.currentTexCoord[index][3] !== 1;
            if (unit.enabled2d && !unit.enabledCube && ((unit.texGenMask & 8) || arrayQ)) {
                projectiveMask |= 1 << index;
                flags |= index ? DF_PROJECTIVE1 : DF_PROJECTIVE0;
            }
        }

        const wordsNeeded = (this.draws + 1) * GL_VBO_GPU_DRAW_WORDS;
        if (this.drawWords.length < wordsNeeded) {
            const next = new Uint32Array(Math.max(wordsNeeded, this.drawWords.length * 2, 1024));
            next.set(this.drawWords);
            this.drawWords = next;
            this.drawFloats = new Float32Array(next.buffer);
        }
        const base = this.draws * GL_VBO_GPU_DRAW_WORDS;
        const positionObject = bindings.getAttributeBinding(0);
        if (!positionObject || !this.setSource(base, position, positionObject)
            || !this.setSource(base + 4, color, bindings.getAttributeBinding(1))
            || !this.setSource(base + 8, tex0, bindings.getAttributeBinding(3))
            || !this.setSource(base + 12, tex1, bindings.getAttributeBinding(4))) return null;

        if (this.groupWords.length < lastGroup * 2) {
            const next = new Uint32Array(Math.min(MAX_GROUPS * 2, Math.max(lastGroup * 2, this.groupWords.length * 2, 256)));
            next.set(this.groupWords.subarray(0, this.groups * 2));
            this.groupWords = next;
        }

        this.drawWords[base + 16] = first;
        this.drawWords[base + 17] = count;
        this.drawFloats.set(ctx.currentColor, base + 20);
        this.drawFloats.set(ctx.currentNormal, base + 56);
        for (let index = 0; index < 2; index++) {
            const unit = ctx.textureUnits[index];
            const active = unit.enabled2d || unit.enabledCube;
            this.drawWords[base + 18 + index] = (unit.enabled2d ? 1 : 0) | (unit.enabledCube ? 2 : 0)
                | (unit.texGenMask << 2) | (projectiveMask & (1 << index) ? 64 : 0);
            const currentBase = base + 60 + index * 4;
            if (sideband && active) {
                this.drawFloats.set(ctx.currentTexCoord[index], currentBase);
            } else {
                this.drawFloats.fill(0, currentBase, currentBase + 3);
                this.drawFloats[currentBase + 3] = 1;
            }
            for (let lane = 0; lane < 4; lane++) {
                this.drawFloats.set(unit.texGen[lane].objectPlane, base + 24 + index * 16 + lane * 4);
            }
        }

        this.drawWords[base + 3] = this.prepareClip(ctx, position, positionObject.data, base, count);
        for (let local = 0; local < count; local += 64) {
            const group = this.groups++ * 2;
            this.groupWords[group] = this.draws;
            this.groupWords[group + 1] = local;
        }
        this.draws++;
        this.vertices = end;
        return { first, flags };
    }

    private prepareClip(ctx: OpenGLContext, position: GLArrayPointer, positionData: Uint8Array, base: number, count: number): number {
        // The CPU path's clip arithmetic is reproduced without an intermediate vertex expansion.
        // This keeps GL_EQUAL depth comparisons compatible with draws which remain on the CPU path.
        const mv = ctx.modelviewStack, projection = ctx.projectionStack;
        mat4Multiply(this.mvp, projection.stack[projection.top], mv.stack[mv.top]);
        const m = this.mvp;
        const clipMatrices = this.clipMatrices;
        const source = this.drawWords[base];
        if (this.clipLookup && clipMatrices) {
            const old = this.clipLookup.get(source);
            if (old !== undefined && this.sameClipDraw(old, base, count, clipMatrices)) {
                this.reusedClipVertices += count;
                return this.drawWords[old + 3];
            }
            this.clipLookup.set(source, base);
            clipMatrices.set(this.mvpWords, (base / GL_VBO_GPU_DRAW_WORDS) * 16);
        }
        const first = this.clipCount;
        const end = first + count;
        if (this.clip.length < end * 4) {
            const next = new Float32Array(Math.min(MAX_VERTICES * 4, Math.max(end * 4, this.clip.length * 2, 1024)));
            next.set(this.clip.subarray(0, first * 4));
            this.clip = next;
        }
        let raw = this.floatViews.get(positionData);
        if (!raw) {
            raw = new Float32Array(positionData.buffer, positionData.byteOffset, Math.floor(positionData.byteLength / 4));
            this.floatViews.set(positionData, raw);
        }
        let cursor = position.pointer / 4;
        const stride = this.drawWords[base + 1];
        for (let vertex = first; vertex < end; vertex++, cursor += stride) {
            const x = raw[cursor], y = raw[cursor + 1], z = raw[cursor + 2], w = position.size === 4 ? raw[cursor + 3] : 1;
            const out = vertex * 4;
            this.clip[out]     = m[0]*x + m[4]*y + m[8]*z  + m[12]*w;
            this.clip[out + 1] = m[1]*x + m[5]*y + m[9]*z  + m[13]*w;
            this.clip[out + 2] = m[2]*x + m[6]*y + m[10]*z + m[14]*w;
            this.clip[out + 3] = m[3]*x + m[7]*y + m[11]*z + m[15]*w;
        }
        this.clipCount = end;
        return first;
    }

    private sameClipDraw(old: number, current: number, count: number, matrices: Uint32Array): boolean {
        if (this.drawWords[old + 1] !== this.drawWords[current + 1] || this.drawWords[old + 2] !== this.drawWords[current + 2]
            || this.drawWords[old + 17] !== count) return false;
        const offset = (old / GL_VBO_GPU_DRAW_WORDS) * 16;
        for (let lane = 0; lane < 16; lane++) if (matrices[offset + lane] !== this.mvpWords[lane]) return false;
        return true;
    }

    private setSource(base: number, attribute: GLArrayPointer, object: GLBufferObject | null): boolean {
        if (!attribute.enabled) {
            this.drawWords[base + 2] = 0;
            return true;
        }
        const stride = attribute.stride || attribute.size * (attribute.type === GL_FLOAT ? 4 : 1);
        if (!object || ((stride | attribute.pointer | object.data.byteOffset) & 3) !== 0) return false;
        const offset = this.store(object);
        if (offset < 0) return false;
        this.drawWords[base] = (offset + attribute.pointer) / 4;
        this.drawWords[base + 1] = stride / 4;
        this.drawWords[base + 2] = attribute.size;
        return true;
    }

    frame(): OpenGLVboGpuFrame | undefined {
        if (this.draws === 0) return undefined;
        return {
            source: this.source.subarray(0, this.sourceUsed), sourceWriteOffset: this.sourceWriteOffset,
            sourceCapacity: this.resident ? RESIDENT_SOURCE_BYTES : 0,
            clip: this.clip.subarray(0, this.clipCount * 4),
            draws: this.drawWords.subarray(0, this.draws * GL_VBO_GPU_DRAW_WORDS), groups: this.groupWords.subarray(0, this.groups * 2),
            vertexCount: this.vertices, reusedClipVertices: this.reusedClipVertices,
        };
    }
}
