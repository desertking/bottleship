import rangeUrl from "./index-range.wasm?url";

export type RangeScanner = (address: number, count: number) => bigint;

/** @transient(an optional, read-only module compiled once per worker) */
let rangeModule: WebAssembly.Module | undefined;
/** @transient(while the optional module is loading, callers use the JS decoder) */
let requested = false;
const scanners = new WeakMap<WebAssembly.Memory, RangeScanner | null>();

export function getIndexRangeScanner(memory: WebAssembly.Memory | undefined, bytes: Uint8Array): RangeScanner | null {
    const buffer = memory?.buffer as ArrayBufferLike | undefined;
    if (!memory || typeof SharedArrayBuffer !== "function" || !(bytes.buffer instanceof SharedArrayBuffer)
        || buffer !== bytes.buffer) return null;
    if (!rangeModule) {
        if (!requested) {
            requested = true;
            void fetch(rangeUrl).then(async response => {
                if (response.ok) rangeModule = await WebAssembly.compile(await response.arrayBuffer());
            }).catch(() => { /* Keep the established JS decoder on unsupported hosts. */ });
        }
        return null;
    }

    let scanner = scanners.get(memory);
    if (scanner === undefined) {
        scanner = null;
        try {
            const run = new WebAssembly.Instance(rangeModule, { env: { memory } }).exports.range_u32;
            if (typeof run === "function") scanner = run as RangeScanner;
        } catch { /* The imported shared memory must match the helper's limits. */ }
        scanners.set(memory, scanner);
    }
    return scanner;
}
