/** Diagnostic only: bounded metadata model for caching raw OBJECT-space gathers.
 * No vertex bytes are copied, compared, cached, or skipped by this probe.
 * A whole-object epoch intentionally invalidates untouched subranges too.
 */
import type { OpenGLContext, GLArrayPointer } from "./context";
import { peekBufferBindings } from "./buffer-context";

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 4096;
interface Entry { bytes: number; frame: number }
interface Census {
    calls: number; requestedIndices: number; denseVertices: number;
    eligibleDraws: number; eligibleVertices: number; mixedSourceDraws: number;
    hitDraws: number; hitVertices: number; hitGatherBytes: number;
    sameFrameHits: number; acrossFrameHits: number; misses: number;
    evictions: number; oversized: number; modelBytes: number; wallMs: number;
    entries: Map<string, Entry>;
}
const states = new WeakMap<OpenGLContext, Census>();
function state(ctx: OpenGLContext): Census {
    let s = states.get(ctx);
    if (!s) {
        s = { calls: 0, requestedIndices: 0, denseVertices: 0, eligibleDraws: 0,
            eligibleVertices: 0, mixedSourceDraws: 0, hitDraws: 0, hitVertices: 0,
            hitGatherBytes: 0, sameFrameHits: 0, acrossFrameHits: 0, misses: 0,
            evictions: 0, oversized: 0, modelBytes: 0, wallMs: 0, entries: new Map() };
        states.set(ctx, s);
    }
    return s;
}
function bits(v: Float32Array): string {
    return Array.from(new Uint32Array(v.buffer, v.byteOffset, v.length)).join(",");
}
export function recordDenseBufferCensus(ctx: OpenGLContext, min: number, count: number, indices: number): void {
    if ((globalThis as { __openglVboCensus?: boolean }).__openglVboCensus !== true) return;
    const start = performance.now();
    const s = state(ctx);
    s.calls++; s.requestedIndices += indices; s.denseVertices += count;
    const b = peekBufferBindings(ctx);
    const arrays: GLArrayPointer[] = [ctx.vertexArray, ctx.colorArray, ctx.normalArray,
        ctx.texCoordArrays[0], ctx.texCoordArrays[1]];
    const parts = [String(min), String(count)];
    let eligible = ctx.vertexArray.enabled && b?.getAttributeBinding(0) != null;
    for (let slot = 0; slot < arrays.length; slot++) {
        const a = arrays[slot];
        if (!a?.enabled) {
            parts.push(slot === 1 ? bits(ctx.currentColor) : slot === 2 ? bits(ctx.currentNormal) : "off");
            continue;
        }
        const obj = b?.getAttributeBinding(slot);
        if (!obj || obj.mapped) { eligible = false; break; }
        parts.push(`${obj.serial}:${obj.contentEpoch}:${a.pointer}:${a.stride}:${a.size}:${a.type}`);
    }
    if (!eligible) { s.mixedSourceDraws++; s.wallMs += performance.now() - start; return; }
    s.eligibleDraws++; s.eligibleVertices += count;
    const key = parts.join("|");
    const bytes = count * 72;
    const previous = s.entries.get(key);
    if (previous) {
        s.hitDraws++; s.hitVertices += count; s.hitGatherBytes += bytes;
        if (previous.frame === ctx.frameId) s.sameFrameHits++; else s.acrossFrameHits++;
        s.entries.delete(key); s.entries.set(key, { bytes, frame: ctx.frameId });
    } else {
        s.misses++;
        if (bytes > MAX_BYTES) s.oversized++;
        else {
            while (s.modelBytes + bytes > MAX_BYTES || s.entries.size >= MAX_ENTRIES) {
                const oldest = s.entries.keys().next().value!;
                s.modelBytes -= s.entries.get(oldest)!.bytes;
                s.entries.delete(oldest); s.evictions++;
            }
            s.entries.set(key, { bytes, frame: ctx.frameId }); s.modelBytes += bytes;
        }
    }
    s.wallMs += performance.now() - start;
}
export function getDenseBufferCensus(ctx: OpenGLContext) {
    const s = states.get(ctx);
    if (!s) return null;
    const { entries, ...counts } = s;
    return { ...counts, entries: entries.size, maxEntries: MAX_ENTRIES, maxModelBytes: MAX_BYTES,
        scope: "dense raw 72-byte OBJECT gather only; R/Q, TexGen, transform, index decode and GPU upload unchanged",
        invalidation: "conservative whole-object contentEpoch", metadataOnly: true };
}
export function resetDenseBufferCensus(ctx: OpenGLContext): void { states.delete(ctx); }
