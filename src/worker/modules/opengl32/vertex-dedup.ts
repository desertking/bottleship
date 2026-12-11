/** Frame-local deduplication of fully processed geometry. Guest memory is never cached. */
import {
    CI_FLAGS, CI_MODE, CI_VERT_COUNT, CI_VERT_OFFSET, CMD_I32, DF_CUBE0, DF_CUBE1,
    DF_ELEMENTS_INDEXED, DF_GPU_LIGHTING, DF_PROJECTIVE0, DF_PROJECTIVE1,
    DF_VERTEX_REUSED, MAX_VERTEX_REUSE_RANGES, VERT_FLOATS, type OpenGLContext,
} from './context';
import { GL_TRIANGLES } from './constants';
import type { GLDrawEmissionCapture } from './frame-capture';

const MAX_ENTRIES = MAX_VERTEX_REUSE_RANGES;
const MAX_CANDIDATES = 4;
const MAX_COMPARE_WORDS = 2_000_000;
const SIDE_FLAGS = DF_CUBE0 | DF_CUBE1 | DF_PROJECTIVE0 | DF_PROJECTIVE1;

export class GLVertexDedup {
    private epoch = -1;
    private readonly heads = new Map<number, number>();
    private readonly starts = new Int32Array(MAX_ENTRIES);
    private readonly links = new Int32Array(MAX_ENTRIES);
    private readonly counts = new Int32Array(MAX_ENTRIES);
    private readonly sideFlags = new Int32Array(MAX_ENTRIES);
    private entries = 0;
    private compared = 0;
    private hits = 0;
    private savedFloats = 0;
    private vertexSource: Float32Array | null = null;
    private vertexWords: Uint32Array | null = null;
    private rSource: Float32Array | null = null;
    private rWords: Uint32Array | null = null;
    private qSource: Float32Array | null = null;
    private qWords: Uint32Array | null = null;

    report() {
        return { epoch: this.epoch, entries: this.entries, comparedWords: this.compared,
            hits: this.hits, savedVertexBytes: this.savedFloats * 4,
            maxEntries: MAX_ENTRIES, maxCompareWords: MAX_COMPARE_WORDS };
    }

    process(ctx: OpenGLContext, command: number, capture?: GLDrawEmissionCapture): void {
        const arena = ctx.vertArena, I = ctx.commands.i32, at = command * CMD_I32;
        const flags = I[at + CI_FLAGS], count = I[at + CI_VERT_COUNT], base = I[at + CI_VERT_OFFSET];
        if (count < 64 || !(flags & DF_ELEMENTS_INDEXED) || (flags & DF_GPU_LIGHTING)
            || I[at + CI_MODE] !== GL_TRIANGLES || arena.used !== base + count * VERT_FLOATS) return;
        if (arena.epoch !== this.epoch) {
            this.epoch = arena.epoch;
            this.heads.clear(); this.entries = this.compared = this.hits = this.savedFloats = 0;
        }
        if (this.compared + count * VERT_FLOATS > MAX_COMPARE_WORDS) return;
        if (this.vertexSource !== arena.data) {
            this.vertexSource = arena.data;
            this.vertexWords = new Uint32Array(arena.data.buffer, arena.data.byteOffset, arena.data.length);
        }
        const words = this.vertexWords!;
        const side = flags & SIDE_FLAGS;
        let hash = Math.imul(count, 16777619) ^ side;
        const last = base + (count - 1) * VERT_FLOATS;
        for (let k = 0; k < VERT_FLOATS; k++) {
            hash = Math.imul(hash ^ words[base + k], 16777619);
            hash = Math.imul(hash ^ words[last + k], 16777619);
        }
        const r = arena.cubeDirections;
        const q = arena.cubeQ;
        if (this.rSource !== r) {
            this.rSource = r;
            this.rWords = r ? new Uint32Array(r.buffer, r.byteOffset, r.length) : null;
        }
        if (this.qSource !== q) {
            this.qSource = q;
            this.qWords = q ? new Uint32Array(q.buffer, q.byteOffset, q.length) : null;
        }
        const rb = this.rWords, qb = this.qWords;
        const needed = count * (VERT_FLOATS + (rb ? 2 : 0) + (qb ? 2 : 0));
        let entry = this.heads.get(hash) ?? -1;
        for (let attempt = 0; entry >= 0 && attempt < MAX_CANDIDATES; attempt++, entry = this.links[entry]) {
            if (this.compared + needed > MAX_COMPARE_WORDS) break;
            if (this.counts[entry] !== count || this.sideFlags[entry] !== side) continue;
            const prior = this.starts[entry];
            // All candidates precede the last reservation and are immutable this epoch.
            if (prior + count * VERT_FLOATS > base) continue;
            let examined = 0, k = 0;
            const vertexWords = count * VERT_FLOATS;
            for (; k < vertexWords; k++) if (words[prior + k] !== words[base + k]) break;
            examined += Math.min(k + 1, vertexWords);
            let equal = k === vertexWords;
            const oldSide = prior / VERT_FLOATS * 2, newSide = base / VERT_FLOATS * 2;
            if (equal && rb) {
                for (k = 0; k < count * 2; k++) if ((rb[oldSide + k] ?? 0) !== (rb[newSide + k] ?? 0)) break;
                examined += Math.min(k + 1, count * 2);
                equal = k === count * 2;
            }
            if (equal && qb) {
                for (k = 0; k < count * 2; k++) if ((qb[oldSide + k] ?? 0x3f800000) !== (qb[newSide + k] ?? 0x3f800000)) break;
                examined += Math.min(k + 1, count * 2);
                equal = k === count * 2;
            }
            this.compared += examined;
            if (!equal) continue;
            I[at + CI_VERT_OFFSET] = prior;
            I[at + CI_FLAGS] |= DF_VERTEX_REUSED;
            arena.used = base;
            // A later draw may not write a sideband. Restore the unused tail's
            // fresh-allocation defaults, especially Q after TexGen is disabled.
            r?.fill(0, newSide, newSide + count * 2);
            q?.fill(1, newSide, newSide + count * 2);
            if (capture) capture.vertexOffset = prior;
            this.hits++; this.savedFloats += count * VERT_FLOATS;
            return;
        }
        if (this.entries === MAX_ENTRIES) return;
        const next = this.entries++;
        this.starts[next] = base;
        this.counts[next] = count; this.sideFlags[next] = side;
        this.links[next] = this.heads.get(hash) ?? -1;
        this.heads.set(hash, next);
    }
}

/** @transient(post-output range index, bounded and invalidated by arena reset/restore) */
const deduplicators = new WeakMap<OpenGLContext, GLVertexDedup>();
export function dedupEmittedVertices(ctx: OpenGLContext, command: number, capture?: GLDrawEmissionCapture): void {
    if ((globalThis as { __noGlVertexDedup?: boolean }).__noGlVertexDedup) return;
    let dedup = deduplicators.get(ctx);
    if (!dedup) { dedup = new GLVertexDedup(); deduplicators.set(ctx, dedup); }
    dedup.process(ctx, command, capture);
}
export function vertexDedupReport(ctx: OpenGLContext) { return deduplicators.get(ctx)?.report() ?? null; }
