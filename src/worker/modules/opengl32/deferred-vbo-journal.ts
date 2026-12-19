import type { SessionBinding } from "../../savestate/session-binding";
import type { GLBufferNamespace, GLBufferObject } from "./buffer-objects";

export const JOURNAL_RING_ENTRIES = 128;
export const JOURNAL_ENTRY_BYTES = JOURNAL_RING_ENTRIES * (Float64Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT * 2);
export const JOURNAL_MAX_NAMESPACE_BYTES = 4 * 1024 * 1024;

interface ObjectJournal {
    namespace: GLBufferNamespace;
    epochs: Float64Array;
    starts: Uint32Array;
    ends: Uint32Array;
    head: number;
    count: number;
    storeSize: number;
}

const journals: SessionBinding<"@refuse(live VBO mutation journal)", WeakMap<GLBufferObject, ObjectJournal>> = new WeakMap();
const namespaceBytes: SessionBinding<"@refuse(live VBO journal accounting)", WeakMap<GLBufferNamespace, number>> = new WeakMap();

export function isSubDataJournalEnabled(): boolean {
    return (globalThis as { __openglDeferredVboSubDataJournal?: boolean }).__openglDeferredVboSubDataJournal !== false;
}

export function recordJournalSubData(
    ns: GLBufferNamespace,
    obj: GLBufferObject,
    predecessorEpoch: number,
    newEpoch: number,
    offset: number,
    size: number,
): void {
    if (!isSubDataJournalEnabled() || size <= 0) return;
    if (!Number.isSafeInteger(predecessorEpoch) || !Number.isSafeInteger(newEpoch)
        || predecessorEpoch < 1 || newEpoch !== predecessorEpoch + 1
        || offset < 0 || offset + size > obj.size || obj.data.byteLength !== obj.size) return;
    let j = journals.get(obj);
    if (!j) {
        const used = namespaceBytes.get(ns) ?? 0;
        if (used + JOURNAL_ENTRY_BYTES > JOURNAL_MAX_NAMESPACE_BYTES) return;
        try {
            j = {
                namespace: ns,
                epochs: new Float64Array(JOURNAL_RING_ENTRIES),
                starts: new Uint32Array(JOURNAL_RING_ENTRIES),
                ends: new Uint32Array(JOURNAL_RING_ENTRIES),
                head: 0,
                count: 0,
                storeSize: obj.size,
            };
        } catch {
            return;
        }
        journals.set(obj, j);
        namespaceBytes.set(ns, used + JOURNAL_ENTRY_BYTES);
    }
    if (j.namespace !== ns) return;
    if (j.storeSize !== obj.size || (j.count > 0 && j.epochs[(j.head + j.count - 1) % JOURNAL_RING_ENTRIES] !== predecessorEpoch)) {
        j.head = 0;
        j.count = 0;
        j.storeSize = obj.size;
    }
    let idx: number;
    if (j.count < JOURNAL_RING_ENTRIES) {
        idx = (j.head + j.count) % JOURNAL_RING_ENTRIES;
        j.count++;
    } else {
        idx = j.head;
        j.head = (j.head + 1) % JOURNAL_RING_ENTRIES;
    }
    j.epochs[idx] = newEpoch;
    j.starts[idx] = offset;
    j.ends[idx] = offset + size;
}

export function invalidateJournal(obj: GLBufferObject): void {
    const j = journals.get(obj);
    if (!j) return;
    j.head = 0;
    j.count = 0;
    j.storeSize = obj.size;
}

export function reclaimJournal(ns: GLBufferNamespace, obj: GLBufferObject): void {
    const j = journals.get(obj);
    if (!j || j.namespace !== ns || !journals.delete(obj)) return;
    const used = namespaceBytes.get(ns) ?? 0;
    namespaceBytes.set(ns, Math.max(0, used - JOURNAL_ENTRY_BYTES));
}

export function lookupJournalUnion(
    obj: GLBufferObject,
    knownEpoch: number,
    output: Uint32Array,
    outputOffset = 0,
): number {
    const j = journals.get(obj);
    if (!j || j.count === 0 || j.storeSize !== obj.size || obj.size !== obj.data.byteLength) return 0;
    const steps = obj.contentEpoch - knownEpoch;
    if (!Number.isSafeInteger(knownEpoch) || knownEpoch < 1 || !Number.isSafeInteger(obj.contentEpoch)
        || !Number.isInteger(steps) || steps <= 0 || steps > j.count) return 0;
    let minStart = 0xffff_ffff;
    let maxEnd = 0;
    for (let k = 0; k < steps; k++) {
        const idx = (j.head + j.count - 1 - k) % JOURNAL_RING_ENTRIES;
        if (j.epochs[idx] !== obj.contentEpoch - k) return 0;
        if (j.starts[idx] < minStart) minStart = j.starts[idx];
        if (j.ends[idx] > maxEnd) maxEnd = j.ends[idx];
    }
    if (minStart >= maxEnd || maxEnd > obj.size) return 0;
    output[outputOffset] = minStart;
    output[outputOffset + 1] = maxEnd;
    return steps;
}
