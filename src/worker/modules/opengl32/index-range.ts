import type { SessionBinding } from "../../savestate/session-binding";
import rangeUrl from "./index-range.wasm?url";

export type RangeScanner = (address: number, count: number) => bigint;

let rangeModule: SessionBinding<"@transient(optional compiled decoder)", WebAssembly.Module | undefined>;
let requested: SessionBinding<"@transient(decoder request in flight)", boolean> = false;
const scanners: SessionBinding<"@transient(decoder rebuilt per memory)", WeakMap<WebAssembly.Memory, RangeScanner | null>> = new WeakMap();

export function getIndexRangeScanner(memory: WebAssembly.Memory | undefined, bytes: Uint8Array): RangeScanner | null {
    const buffer = memory?.buffer as ArrayBufferLike | undefined;
    if (!memory || typeof SharedArrayBuffer !== "function" || !(bytes.buffer instanceof SharedArrayBuffer)
        || buffer !== bytes.buffer) return null;
    if (!rangeModule) {
        if (!requested) {
            requested = true;
            void fetch(rangeUrl).then(async response => {
                if (response.ok) rangeModule = await WebAssembly.compile(await response.arrayBuffer());
            }).catch(() => {  });
        }
        return null;
    }

    let scanner = scanners.get(memory);
    if (scanner === undefined) {
        scanner = null;
        try {
            const run = new WebAssembly.Instance(rangeModule, { env: { memory } }).exports.range_u32;
            if (typeof run === "function") scanner = run as RangeScanner;
        } catch {  }
        scanners.set(memory, scanner);
    }
    return scanner;
}
