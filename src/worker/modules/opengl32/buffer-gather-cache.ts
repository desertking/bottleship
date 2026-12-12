import { GLArrayPointer, OpenGLContext, VERT_FLOATS } from "./context";
import {
    BUFFER_SLOT_COLOR,
    BUFFER_SLOT_NORMAL,
    BUFFER_SLOT_TC0,
    BUFFER_SLOT_TC1,
    BUFFER_SLOT_VERTEX,
    getAttributeBuffer,
} from "./buffer-context";
import type { GLBufferObject } from "./buffer-objects";

const KEY_WORDS = 44;
const MAX_ENTRIES = 4096;
const HASH_BUCKETS = 8192;
const ARENA_BYTES = 32 * 1024 * 1024;
const ARENA_FLOATS = ARENA_BYTES >>> 2;

export interface RawBufferGatherDiagnostics {
    lookups: number;
    eligible: number;
    ineligible: number;
    hits: number;
    misses: number;
    hitVertices: number;
    copyBytes: number;
    missStoreBytes: number;
    evictions: number;
    oversized: number;
    capacityBytes: number;
    currentEntries: number;
    typedMetadataBytes: number;
    missViews: number;
    destinationViews: number;
    policy: "fifo-ring";
    lookupMs?: number;
    hitCopyMs?: number;
    missStoreMs?: number;
}

interface GatherCacheState {
    arenaF32: Float32Array;
    arenaU32: Uint32Array;
    keys: Float64Array;
    entryHashes: Uint32Array;
    entryOffset: Uint32Array;
    entryLength: Uint32Array;
    entryAlive: Uint8Array;
    entryViews: (Float32Array | null)[];
    buckets: Int32Array;
    nextInBucket: Int32Array;
    prevInBucket: Int32Array;
    headSlot: number;
    tailSlot: number;
    liveCount: number;
    arenaHead: number;
    arenaTail: number;
    scratchKey: Float64Array;
    pendingKeyReady: boolean;
    pendingHash: number;
    pendingCount: number;
    colorU32: Uint32Array | null;
    colorBuf: ArrayBufferLike | null;
    colorByteOffset: number;
    normalU32: Uint32Array | null;
    normalBuf: ArrayBufferLike | null;
    normalByteOffset: number;
    dstU32: Uint32Array | null;
    dstBuf: ArrayBufferLike | null;
    dstByteOffset: number;
    dstLength: number;
    stats: RawBufferGatherDiagnostics;
}

const cacheByCtx = new WeakMap<OpenGLContext, GatherCacheState>();
let hashOverrideForTest: number | null = null;

export function _setGatherCacheHashOverrideForTest(hash: number | null): void {
    hashOverrideForTest = hash;
}

function isCacheEnabled(): boolean {
    return (globalThis as { __openglVboGatherCache?: boolean }).__openglVboGatherCache === true;
}

function isTimingEnabled(): boolean {
    return (globalThis as { __openglVboGatherCacheTiming?: boolean }).__openglVboGatherCacheTiming === true;
}

function nowMs(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function createCacheState(): GatherCacheState {
    const arenaF32 = new Float32Array(ARENA_FLOATS);
    const buckets = new Int32Array(HASH_BUCKETS);
    buckets.fill(-1);
    const nextInBucket = new Int32Array(MAX_ENTRIES);
    nextInBucket.fill(-1);
    const prevInBucket = new Int32Array(MAX_ENTRIES);
    prevInBucket.fill(-1);
    return {
        arenaF32,
        arenaU32: new Uint32Array(arenaF32.buffer, arenaF32.byteOffset, ARENA_FLOATS),
        keys: new Float64Array(MAX_ENTRIES * KEY_WORDS),
        entryHashes: new Uint32Array(MAX_ENTRIES),
        entryOffset: new Uint32Array(MAX_ENTRIES),
        entryLength: new Uint32Array(MAX_ENTRIES),
        entryAlive: new Uint8Array(MAX_ENTRIES),
        entryViews: new Array<Float32Array | null>(MAX_ENTRIES).fill(null),
        buckets,
        nextInBucket,
        prevInBucket,
        headSlot: 0,
        tailSlot: 0,
        liveCount: 0,
        arenaHead: 0,
        arenaTail: 0,
        scratchKey: new Float64Array(KEY_WORDS),
        pendingKeyReady: false,
        pendingHash: 0,
        pendingCount: 0,
        colorU32: null,
        colorBuf: null,
        colorByteOffset: 0,
        normalU32: null,
        normalBuf: null,
        normalByteOffset: 0,
        dstU32: null,
        dstBuf: null,
        dstByteOffset: 0,
        dstLength: 0,
        stats: {
            lookups: 0,
            eligible: 0,
            ineligible: 0,
            hits: 0,
            misses: 0,
            hitVertices: 0,
            copyBytes: 0,
            missStoreBytes: 0,
            evictions: 0,
            oversized: 0,
            capacityBytes: ARENA_BYTES,
            currentEntries: 0,
            typedMetadataBytes: MAX_ENTRIES * (KEY_WORDS * 8 + 4 * 3 + 1 + 4 * 2) + HASH_BUCKETS * 4 + KEY_WORDS * 8,
            missViews: 0,
            destinationViews: 0,
            policy: "fifo-ring",
        },
    };
}

function ensureCache(ctx: OpenGLContext): GatherCacheState {
    let state = cacheByCtx.get(ctx);
    if (!state) {
        state = createCacheState();
        cacheByCtx.set(ctx, state);
    }
    return state;
}

function writeAttrKey(key: Float64Array, base: number, arr: GLArrayPointer | undefined, buf: GLBufferObject | null): boolean {
    if (!arr || !arr.enabled) {
        key[base] = 0;
        key[base + 1] = 0;
        key[base + 2] = 0;
        key[base + 3] = 0;
        key[base + 4] = 0;
        key[base + 5] = 0;
        key[base + 6] = 0;
        return true;
    }
    if (!buf || buf.mapped) return false;
    key[base] = 1;
    key[base + 1] = buf.serial;
    key[base + 2] = buf.contentEpoch;
    key[base + 3] = arr.pointer;
    key[base + 4] = arr.stride;
    key[base + 5] = arr.size;
    key[base + 6] = arr.type;
    return true;
}

function hashKey(key: Float64Array): number {
    if (hashOverrideForTest !== null) return hashOverrideForTest >>> 0;
    let h = 0x811c9dc5;
    for (let i = 0; i < KEY_WORDS; i++) {
        const v = key[i];
        const lo = v >>> 0;
        const hi = ((v - lo) / 0x100000000) >>> 0;
        h = Math.imul(h ^ lo, 0x01000193);
        if (hi !== 0) {
            h = Math.imul(h ^ hi, 0x01000193);
        }
    }
    return h >>> 0;
}

function keyEquals(keys: Float64Array, slotBase: number, scratch: Float64Array): boolean {
    for (let i = 0; i < KEY_WORDS; i++) {
        if (keys[slotBase + i] !== scratch[i]) return false;
    }
    return true;
}

function evictOldest(cache: GatherCacheState): void {
    const slot = cache.headSlot;
    const b = cache.entryHashes[slot] & (HASH_BUCKETS - 1);
    const prev = cache.prevInBucket[slot];
    const next = cache.nextInBucket[slot];
    if (prev !== -1) cache.nextInBucket[prev] = next;
    else cache.buckets[b] = next;
    if (next !== -1) cache.prevInBucket[next] = prev;
    cache.prevInBucket[slot] = -1;
    cache.nextInBucket[slot] = -1;
    cache.entryViews[slot] = null;
    cache.entryAlive[slot] = 0;
    cache.headSlot = (slot + 1) & (MAX_ENTRIES - 1);
    cache.liveCount--;
    cache.stats.evictions++;
    if (cache.liveCount > 0) {
        cache.arenaHead = cache.entryOffset[cache.headSlot];
    } else {
        cache.arenaHead = 0;
        cache.arenaTail = 0;
    }
}

export function tryCopyRawBufferGather(
    ctx: OpenGLContext,
    min: number,
    count: number,
    dst: Float32Array,
    base: number,
): boolean {
    if (!isCacheEnabled()) return false;

    const timing = isTimingEnabled();
    const t0 = timing ? nowMs() : 0;
    const cache = ensureCache(ctx);
    cache.pendingKeyReady = false;
    cache.stats.lookups++;

    if (count <= 0 || !ctx.vertexArray.enabled) {
        cache.stats.ineligible++;
        if (timing) cache.stats.lookupMs = (cache.stats.lookupMs ?? 0) + (nowMs() - t0);
        return false;
    }

    const key = cache.scratchKey;
    key[0] = min;
    key[1] = count;

    if (!writeAttrKey(key, 2, ctx.vertexArray, getAttributeBuffer(ctx, BUFFER_SLOT_VERTEX))
        || !writeAttrKey(key, 9, ctx.colorArray, getAttributeBuffer(ctx, BUFFER_SLOT_COLOR))
        || !writeAttrKey(key, 16, ctx.normalArray, getAttributeBuffer(ctx, BUFFER_SLOT_NORMAL))
        || !writeAttrKey(key, 23, ctx.texCoordArrays[0], getAttributeBuffer(ctx, BUFFER_SLOT_TC0))
        || !writeAttrKey(key, 30, ctx.texCoordArrays[1], getAttributeBuffer(ctx, BUFFER_SLOT_TC1))) {
        cache.stats.ineligible++;
        if (timing) cache.stats.lookupMs = (cache.stats.lookupMs ?? 0) + (nowMs() - t0);
        return false;
    }

    cache.stats.eligible++;
    const needFloats = count * VERT_FLOATS;
    if (needFloats > ARENA_FLOATS) {
        cache.stats.oversized++;
        if (timing) cache.stats.lookupMs = (cache.stats.lookupMs ?? 0) + (nowMs() - t0);
        return false;
    }

    if (ctx.colorArray.enabled) {
        key[37] = 0; key[38] = 0; key[39] = 0; key[40] = 0;
    } else {
        const cc = ctx.currentColor;
        if (!cache.colorU32 || cache.colorBuf !== cc.buffer || cache.colorByteOffset !== cc.byteOffset) {
            cache.colorBuf = cc.buffer;
            cache.colorByteOffset = cc.byteOffset;
            cache.colorU32 = new Uint32Array(cc.buffer, cc.byteOffset, 4);
        }
        const cu = cache.colorU32;
        key[37] = cu[0] >>> 0; key[38] = cu[1] >>> 0; key[39] = cu[2] >>> 0; key[40] = cu[3] >>> 0;
    }

    if (ctx.normalArray.enabled) {
        key[41] = 0; key[42] = 0; key[43] = 0;
    } else {
        const cn = ctx.currentNormal;
        if (!cache.normalU32 || cache.normalBuf !== cn.buffer || cache.normalByteOffset !== cn.byteOffset) {
            cache.normalBuf = cn.buffer;
            cache.normalByteOffset = cn.byteOffset;
            cache.normalU32 = new Uint32Array(cn.buffer, cn.byteOffset, 3);
        }
        const nu = cache.normalU32;
        key[41] = nu[0] >>> 0; key[42] = nu[1] >>> 0; key[43] = nu[2] >>> 0;
    }

    const hash = hashKey(key);
    let slot = cache.buckets[hash & (HASH_BUCKETS - 1)];
    while (slot !== -1) {
        if (cache.entryHashes[slot] === hash && keyEquals(cache.keys, slot * KEY_WORDS, key)) {
            if (timing) cache.stats.lookupMs = (cache.stats.lookupMs ?? 0) + (nowMs() - t0);
            const tHit = timing ? nowMs() : 0;
            const view = cache.entryViews[slot]!;
            dst.set(view, base);
            cache.stats.hits++;
            cache.stats.hitVertices += count;
            cache.stats.copyBytes += needFloats * 4;
            if (timing) cache.stats.hitCopyMs = (cache.stats.hitCopyMs ?? 0) + (nowMs() - tHit);
            return true;
        }
        slot = cache.nextInBucket[slot];
    }

    if (timing) cache.stats.lookupMs = (cache.stats.lookupMs ?? 0) + (nowMs() - t0);
    cache.stats.misses++;
    cache.pendingKeyReady = true;
    cache.pendingHash = hash;
    cache.pendingCount = count;
    return false;
}

export function storeRawBufferGather(
    ctx: OpenGLContext,
    dst: Float32Array,
    base: number,
    count: number,
): void {
    if (!isCacheEnabled()) return;
    const cache = cacheByCtx.get(ctx);
    if (!cache || !cache.pendingKeyReady || count <= 0 || count !== cache.pendingCount) return;
    cache.pendingKeyReady = false;

    const needFloats = count * VERT_FLOATS;
    if (needFloats > ARENA_FLOATS) return;

    const timing = isTimingEnabled();
    const t0 = timing ? nowMs() : 0;

    if (cache.liveCount === MAX_ENTRIES) {
        evictOldest(cache);
    }

    let offset = 0;
    if (cache.liveCount === 0) {
        cache.arenaHead = 0;
        cache.arenaTail = needFloats;
        offset = 0;
    } else {
        if (cache.arenaTail <= cache.arenaHead) {
            while (cache.liveCount > 0 && cache.arenaTail <= cache.arenaHead && (cache.arenaHead - cache.arenaTail) < needFloats) {
                evictOldest(cache);
            }
        }
        if (cache.liveCount === 0) {
            cache.arenaHead = 0;
            cache.arenaTail = needFloats;
            offset = 0;
        } else if (cache.arenaTail <= cache.arenaHead) {
            offset = cache.arenaTail;
            cache.arenaTail += needFloats;
        } else if (ARENA_FLOATS - cache.arenaTail >= needFloats) {
            offset = cache.arenaTail;
            cache.arenaTail += needFloats;
        } else {
            cache.arenaTail = 0;
            while (cache.liveCount > 0 && cache.arenaHead < needFloats) {
                evictOldest(cache);
            }
            if (cache.liveCount === 0) {
                cache.arenaHead = 0;
            }
            offset = 0;
            cache.arenaTail = needFloats;
        }
    }

    if (!cache.dstU32 || cache.dstBuf !== dst.buffer || cache.dstByteOffset !== dst.byteOffset || cache.dstLength !== dst.length) {
        cache.dstBuf = dst.buffer;
        cache.dstByteOffset = dst.byteOffset;
        cache.dstLength = dst.length;
        cache.dstU32 = new Uint32Array(dst.buffer, dst.byteOffset, dst.length);
        cache.stats.destinationViews++;
    }
    const srcU32 = cache.dstU32;
    const dstU32 = cache.arenaU32;
    // Same typed kind preserves every bit (including signaling NaN payloads).
    // One temporary view per MISS; the hit path allocates no views.
    dstU32.set(srcU32.subarray(base, base + needFloats), offset);

    const slot = cache.tailSlot;
    cache.tailSlot = (slot + 1) & (MAX_ENTRIES - 1);
    cache.liveCount++;
    cache.keys.set(cache.scratchKey, slot * KEY_WORDS);
    cache.entryOffset[slot] = offset;
    cache.entryLength[slot] = needFloats;
    cache.entryAlive[slot] = 1;
    cache.entryViews[slot] = cache.arenaF32.subarray(offset, offset + needFloats);

    const hash = cache.pendingHash;
    const b = hash & (HASH_BUCKETS - 1);
    const head = cache.buckets[b];
    cache.nextInBucket[slot] = head;
    cache.prevInBucket[slot] = -1;
    if (head !== -1) cache.prevInBucket[head] = slot;
    cache.buckets[b] = slot;
    cache.entryHashes[slot] = hash;

    cache.stats.missStoreBytes += needFloats * 4;
    cache.stats.missViews += 2; // temporary source span + retained payload span
    cache.stats.currentEntries = cache.liveCount;
    if (timing) cache.stats.missStoreMs = (cache.stats.missStoreMs ?? 0) + (nowMs() - t0);
}

export function getRawBufferGatherDiagnostics(ctx: OpenGLContext): RawBufferGatherDiagnostics | null {
    const cache = cacheByCtx.get(ctx);
    if (!cache) return null;
    return { ...cache.stats, currentEntries: cache.liveCount };
}

export function resetRawBufferGatherCache(ctx: OpenGLContext): void {
    cacheByCtx.delete(ctx);
}
