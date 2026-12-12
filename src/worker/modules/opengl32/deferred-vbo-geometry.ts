import type { DeferredThirdReceipt } from "./deferred-vbo-replay";
import { isGLFrameCaptureArmed } from "./frame-capture";
import { isGLWorkDigestArmed } from "./work-digest";
import type { OpenGLContext } from "./context";
import { isBufferFeatureActive } from "./buffer-context";
import { emitDeferredIndexedDrawCommand } from "./immediate";
import {
    createPersistentVboLedger,
    PersistentVboFrame,
    type PersistentVboLedger,
    type PersistentVboFrameTransfer,
} from "./deferred-vbo-frame";

export interface DeferredGeometryStats {
    fallbackReasons?: Record<string, { draws: number; vertices: number; thirdVertices: number }>;
    acceptedDraws: number;
    acceptedThirdDraws: number;
    acceptedThirdVertices: number;
    completedThirdDraws: number;
    completedThirdVertices: number;
    nativeThirdCopiedBytes: number;
    nativeThirdForwardedBytes: number;
    completedDraws: number;
    deferredFrames: number;
    fallbackDraws: number;
    queueHighWaterMark: number;
    submittedFrames: number;
    completedFrames: number;
    resourceBytes: number;
    indexBytes: number;
    errors: number;
    mainDataBytes: number;
    mainSubDataBytes: number;
    workerDataBytes: number;
    workerSubDataBytes: number;
    subDataHits: number;
    subDataFallbacks: number;
    journalHeaderBytes: number;
    journalSnapshots: number;
    journalRevisions: number;
    journalPayloadBytes: number;
    journalFallbacks: number;
}

interface DeferredContextState {
    collector: PersistentVboFrame;
    pools: PersistentVboFrame[];
    knownEpochs: Map<number, number>;
    ledger: PersistentVboLedger;
    disabled: boolean;
    stats: DeferredGeometryStats;
}

const contextStates = new WeakMap<OpenGLContext, DeferredContextState>();
const pendingContexts = new Set<OpenGLContext>();
const contextGuards = new WeakMap<OpenGLContext, () => boolean>();
export function configureDeferredGeometryContext(ctx: OpenGLContext, guard: () => boolean): void {
    contextGuards.set(ctx, guard);
}
export function hasPendingDeferredGeometry(ctx?: OpenGLContext): boolean {
    return ctx ? pendingContexts.has(ctx) : pendingContexts.size > 0;
}
export function isDeferredGeometryEnabled(ctx: OpenGLContext): boolean {
    return (globalThis as { __openglDeferredVboGeometry?: boolean }).__openglDeferredVboGeometry === true &&
        isBufferFeatureActive(ctx) && executorSupportsDeferredVboGeometry(ctx.executor) &&
        !contextStates.get(ctx)?.disabled && (contextGuards.get(ctx)?.() ?? true) && !isGLFrameCaptureArmed(ctx) && !isGLWorkDigestArmed(ctx);
}
export function disposeDeferredVboGeometry(ctx: OpenGLContext): void {
    pendingContexts.delete(ctx);
    contextStates.delete(ctx);
    contextGuards.delete(ctx);
}
export function recordDeferredDrawAttempt(ctx: OpenGLContext): boolean {
    if ((globalThis as { __openglDeferredVboGeometry?: boolean }).__openglDeferredVboGeometry !== true ||
        !executorSupportsDeferredVboGeometry(ctx.executor)) return false;
    getOrCreateState(ctx).stats.fallbackDraws++;
    return true;
}
export function recordDeferredFallbackReason(ctx: OpenGLContext, reason: string, vertices: number): void {
    if ((globalThis as { __openglDeferredFallbackCensus?: boolean }).__openglDeferredFallbackCensus !== true) return;
    const stats = getOrCreateState(ctx).stats;
    const reasons = stats.fallbackReasons ??= Object.create(null);
    const row = reasons[reason] ??= { draws: 0, vertices: 0, thirdVertices: 0 };
    row.draws++;
    row.vertices += vertices;
    if (ctx.textureUnits[2]?.enabled2d) row.thirdVertices += vertices;
}
export function completeDeferredNativeFrame(ctx: OpenGLContext): void {
    const state = contextStates.get(ctx);
    if (state) state.stats.completedFrames++;
}

function getOrCreateState(ctx: OpenGLContext): DeferredContextState {
    let state = contextStates.get(ctx);
    if (!state) {
        const collector = new PersistentVboFrame();
        state = {
            collector,
            pools: [collector],
            knownEpochs: new Map(),
            ledger: createPersistentVboLedger(),
            disabled: false,
            stats: {
                acceptedDraws: 0,
                acceptedThirdDraws: 0,
                acceptedThirdVertices: 0,
                completedThirdDraws: 0,
                completedThirdVertices: 0,
                nativeThirdCopiedBytes: 0,
                nativeThirdForwardedBytes: 0,
                completedDraws: 0,
                deferredFrames: 0,
                fallbackDraws: 0,
                queueHighWaterMark: 0,
                submittedFrames: 0,
                completedFrames: 0,
                resourceBytes: 0,
                indexBytes: 0,
                errors: 0,
                mainDataBytes: 0,
                mainSubDataBytes: 0,
                workerDataBytes: 0,
                workerSubDataBytes: 0,
                subDataHits: 0,
                subDataFallbacks: 0,
                journalHeaderBytes: 0,
                journalSnapshots: 0,
                journalRevisions: 0,
                journalPayloadBytes: 0,
                journalFallbacks: 0,
            },
        };
        contextStates.set(ctx, state);
    }
    return state;
}

export function executorSupportsDeferredVboGeometry(executor: unknown): boolean {
    return !!executor && (executor as { supportsDeferredVboGeometry?: boolean }).supportsDeferredVboGeometry === true;
}

export function tryEnqueueDeferredVboDraw(
    ctx: OpenGLContext,
    mode: number,
    idx: Uint32Array,
    indexCount: number,
    min: number,
    max: number,
    countedAttempt = false,
): boolean {
    if (!isBufferFeatureActive(ctx) || !executorSupportsDeferredVboGeometry(ctx.executor)) {
        recordDeferredFallbackReason(ctx, "backend unavailable", max - min + 1);
        return false;
    }
    const state = getOrCreateState(ctx);
    if (state.disabled) {
        recordDeferredFallbackReason(ctx, "context disabled", max - min + 1);
        if (!countedAttempt) state.stats.fallbackDraws++;
        return false;
    }
    if (!state.collector.canWrite()) {
        let available = state.pools.find(pool => pool.canWrite());
        if (!available && state.pools.length < 3) {
            try { available = new PersistentVboFrame(); state.pools.push(available); }
            catch { /* Native fallback keeps the call synchronous if allocation fails. */ }
        }
        if (!available) {
            recordDeferredFallbackReason(ctx, "pool exhausted", max - min + 1);
            if (!countedAttempt) state.stats.fallbackDraws++;
            return false;
        }
        state.collector = available;
    }
    const res = state.collector.addDrawAtomic(ctx, idx, indexCount, min, max, state.knownEpochs, state.ledger);
    if (!res.ok) {
        recordDeferredFallbackReason(ctx, res.reason, max - min + 1);
        if (!countedAttempt) state.stats.fallbackDraws++;
        return false;
    }
    const denseCount = max - min + 1;
    const cmdIdx = emitDeferredIndexedDrawCommand(ctx, mode, denseCount);
    if (cmdIdx < 0) {
        recordDeferredFallbackReason(ctx, "command rejected", max - min + 1);
        if (!countedAttempt) state.stats.fallbackDraws++;
        return false;
    }
    state.collector.setDrawCommandIndex(res.index, cmdIdx);
    if (countedAttempt) state.stats.fallbackDraws--;
    state.stats.acceptedDraws++;
    if (ctx.textureUnits[2]?.enabled2d) {
        state.stats.acceptedThirdDraws++;
        state.stats.acceptedThirdVertices += denseCount;
    }
    pendingContexts.add(ctx);
    return true;
}

export function takeDeferredVboFrame(ctx: OpenGLContext): PersistentVboFrameTransfer | null {
    const state = contextStates.get(ctx);
    if (!state || state.disabled || !state.collector.hasPendingDraws()) return null;
    const res = state.collector.takeTransfer();
    if (!res.ok) {
        state.stats.errors++;
        return null;
    }
    pendingContexts.delete(ctx);
    res.transfer.poolId = state.pools.indexOf(state.collector);
    state.stats.deferredFrames++;
    state.stats.resourceBytes += res.transfer.resourceBytesUsed;
    state.stats.indexBytes += res.transfer.indexWordsUsed * Uint32Array.BYTES_PER_ELEMENT;
    state.stats.mainDataBytes += res.transfer.mainDataBytes;
    state.stats.mainSubDataBytes += res.transfer.mainSubDataBytes;
    state.stats.subDataHits += res.transfer.subDataHits;
    state.stats.subDataFallbacks += res.transfer.subDataFallbacks;
    state.stats.journalHeaderBytes += res.transfer.journalHeaderBytes;
    state.stats.journalSnapshots += res.transfer.journalSnapshots;
    state.stats.journalRevisions += res.transfer.journalRevisions;
    state.stats.journalPayloadBytes += res.transfer.journalPayloadBytes;
    state.stats.journalFallbacks += res.transfer.journalFallbacks;
    return res.transfer;
}

export function recordDeferredFrameSubmitted(ctx: OpenGLContext | undefined, inFlightCount: number): void {
    if (!ctx) return;
    const state = getOrCreateState(ctx);
    state.stats.submittedFrames++;
    if (inFlightCount > state.stats.queueHighWaterMark) {
        state.stats.queueHighWaterMark = inFlightCount;
    }
}

export function acknowledgeDeferredVboFrame(
    ctx: OpenGLContext | undefined,
    buffer: ArrayBuffer | undefined,
    frameId: number | undefined,
    completedDraws: number,
    errors: number,
    poolId = 0,
    applied?: { workerDataBytes?: number; workerSubDataBytes?: number },
): void {
    if (!ctx) return;
    const state = contextStates.get(ctx);
    if (!state) return;
    if (!(buffer instanceof ArrayBuffer) || frameId === undefined) {
        state.stats.errors += Math.max(1, errors);
        state.disabled = true;
        return;
    }
    const collector = state.pools[poolId];
    const ack = collector?.acknowledgeReturned(buffer, frameId);
    if (!ack?.ok) {
        state.stats.errors += 1 + errors;
        state.disabled = true;
        return;
    }
    state.stats.completedFrames++;
    state.stats.completedDraws += completedDraws;
    state.stats.workerDataBytes += applied?.workerDataBytes ?? 0;
    state.stats.workerSubDataBytes += applied?.workerSubDataBytes ?? 0;
    if (errors > 0) {
        state.stats.errors += errors;
        state.disabled = true;
    }
}

export function onDeferredVboTransportError(ctx: OpenGLContext | undefined): void {
    if (!ctx) return;
    const state = contextStates.get(ctx);
    if (!state) return;
    state.stats.errors++;
    state.disabled = true;
}

export function resetDeferredVboGeometry(ctx: OpenGLContext): void {
    const state = contextStates.get(ctx);
    if (!state) return;
    pendingContexts.delete(ctx);
    for (const pool of state.pools) pool.reset();
    state.collector = state.pools[0];
    state.knownEpochs.clear();
    state.ledger.sizesBySerial.clear();
    state.ledger.totalBytes = 0;
    state.disabled = false;
}

export function getDeferredVboGeometryStats(ctx: OpenGLContext): DeferredGeometryStats {
    const state = contextStates.get(ctx);
    if (!state) {
        return {
            acceptedDraws: 0,
            acceptedThirdDraws: 0,
            acceptedThirdVertices: 0,
            completedThirdDraws: 0,
            completedThirdVertices: 0,
            nativeThirdCopiedBytes: 0,
            nativeThirdForwardedBytes: 0,
            completedDraws: 0,
            deferredFrames: 0,
            fallbackDraws: 0,
            queueHighWaterMark: 0,
            submittedFrames: 0,
            completedFrames: 0,
            resourceBytes: 0,
            indexBytes: 0,
            errors: 0,
            mainDataBytes: 0,
            mainSubDataBytes: 0,
            workerDataBytes: 0,
            workerSubDataBytes: 0,
            subDataHits: 0,
            subDataFallbacks: 0,
            journalHeaderBytes: 0,
            journalSnapshots: 0,
            journalRevisions: 0,
            journalPayloadBytes: 0,
            journalFallbacks: 0,
        };
    }
    const reasons = state.stats.fallbackReasons;
    return { ...state.stats, fallbackReasons: reasons && Object.fromEntries(
        Object.entries(reasons).map(([reason, counts]) => [reason, { ...counts }])) };
}

/** Completed render-worker receipts; counters do not time the measured path. */
export function recordDeferredThirdReceipt(ctx: OpenGLContext | undefined, receipt?: DeferredThirdReceipt): void {
    if (!ctx || !receipt) return;
    const state = contextStates.get(ctx);
    if (!state) return;
    state.stats.completedThirdDraws += receipt.completedDraws;
    state.stats.completedThirdVertices += receipt.completedVertices;
    state.stats.nativeThirdCopiedBytes += receipt.nativeCopiedBytes;
    state.stats.nativeThirdForwardedBytes += receipt.nativeForwardedBytes;
}
