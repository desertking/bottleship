/** Opt-in metadata only: no guest bytes, ranges, buffer identities or pointers leave this module. */
import type { GLBufferObject } from "./buffer-objects";

export const SNAPSHOT_REASON_NAMES = [
    "noKnownEpoch", "lastBufferDataSource", "lastBufferDataNull", "subDataAcrossBarrier",
    "subDataEpochGap", "subDataSingleRevision", "subDataInvariant", "mapOrUnmap", "unknown",
] as const;
export const SNAPSHOT_CENSUS_WORDS = SNAPSHOT_REASON_NAMES.length * 3;
export interface SnapshotReasonRow { reason: string; events: number; bytes: number; revisions: number }

const DATA_SOURCE = 1, DATA_NULL = 2, SUBDATA = 3, MAP = 4, UNMAP = 5;
interface Provenance {
    kind: number;
    epoch: number;
    /** Epoch before the first consecutive, fully observed SubData mutation. */
    runPredecessor: number;
    size: number;
}
// Weak keys follow the existing bounded buffer namespace/lifetime; no retained history.
const provenance = new WeakMap<GLBufferObject, Provenance>();

export function snapshotCensusEnabled(): boolean {
    return (globalThis as { __openglDeferredVboFullSnapshotCensus?: boolean }).__openglDeferredVboFullSnapshotCensus === true;
}

export function recordSnapshotMutation(obj: GLBufferObject, kind: "data" | "subdata" | "map" | "unmap", nullSource = false): void {
    if (!snapshotCensusEnabled()) return;
    let state = provenance.get(obj);
    if (!state) {
        state = { kind: 0, epoch: -1, runPredecessor: obj.contentEpoch, size: obj.size };
        provenance.set(obj, state);
    }
    if (kind === "subdata") {
        if (state.kind !== SUBDATA || state.epoch !== obj.contentEpoch - 1 || state.size !== obj.size) {
            state.runPredecessor = obj.contentEpoch - 1;
        }
        state.kind = SUBDATA;
    } else {
        state.runPredecessor = obj.contentEpoch;
        state.kind = kind === "data" ? nullSource ? DATA_NULL : DATA_SOURCE : kind === "map" ? MAP : UNMAP;
    }
    state.epoch = obj.contentEpoch;
    state.size = obj.size;
}

/** Called once per successfully committed unique full snapshot, never on a failed preflight. */
export function recordFullSnapshotReason(
    counters: Float64Array, obj: GLBufferObject, knownEpoch: number | undefined, knownSize: number | undefined,
    payloadBytes: number,
): void {
    const state = provenance.get(obj);
    let reason = 8;
    if (knownEpoch === undefined) reason = 0;
    else if (knownEpoch >= obj.contentEpoch || !state || state.epoch !== obj.contentEpoch) reason = 8;
    else if (state.kind === DATA_SOURCE) reason = 1;
    else if (state.kind === DATA_NULL) reason = 2;
    else if (state.kind === MAP || state.kind === UNMAP) reason = 7;
    else if (state.kind === SUBDATA) {
        if (knownEpoch < state.runPredecessor) reason = 3;
        else if (state.size !== obj.size || obj.data.byteLength !== obj.size || knownSize !== obj.size) reason = 6;
        else if (knownEpoch < obj.contentEpoch - 1) reason = 4;
        else if (knownEpoch === obj.contentEpoch - 1) reason = 5;
    }
    const at = reason * 3;
    counters[at]++;
    counters[at + 1] += payloadBytes;
    counters[at + 2] += knownEpoch === undefined ? 0 : Math.max(0, obj.contentEpoch - knownEpoch);
}

export function createSnapshotReasonRows(): SnapshotReasonRow[] {
    return SNAPSHOT_REASON_NAMES.map(reason => ({ reason, events: 0, bytes: 0, revisions: 0 }));
}
