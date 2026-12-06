import { toPlainGuestMemory } from "../memory/guest-memory";
import type { LoadedPEModule } from "../module-registry";
import { sha256HexSync } from "../../savestate/sha256";
import { AOT_HINT_MAX_BYTES, AOT_HINT_PAGE_SIZE, readAotPageHints, type AotPageHint, type AotPageHints } from "./aot-hint-format";

const PAGE_SIZE = AOT_HINT_PAGE_SIZE;
const SLICE_MS = 2;
const MIN_INTERVAL_MS = 20;
const RETRY_MS = 250;
const RETRY_MAX_MS = 4_000;
const MAX_CHECKS_PER_SLICE = 8;
// Matches the Rust seed entry buffer. Further offsets use ordinary JIT discovery.
const MAX_SEED_ENTRIES = 64;
const PLAY_WINDOW_MS = 500;
const PLAY_MIN_PRESENTS = 8;
const PLAY_BUDGET_MS = 3;
const PLAY_SLICE_LIMIT_MS = 4;
const PLAY_MAX_TIMER_LAG_MS = 2;
const PLAY_START_MS_PER_ENTRY = 1;
const PRESENT_RING = 16;

/** @transient(present timestamps of the running guest, rebuilt from the next frames) */
const presents = { at: new Float64Array(PRESENT_RING), count: 0 };

export function aotSeedNotePresent(): void {
    presents.at[presents.count++ % PRESENT_RING] = performance.now();
}

function frameState(now: number): { playing: boolean; intervalMs: number; sinceMs: number } {
    const n = Math.min(presents.count, PRESENT_RING);
    if (n < 2) return { playing: false, intervalMs: 0, sinceMs: Infinity };
    const last = presents.at[(presents.count - 1) % PRESENT_RING];
    let recent = 0;
    let first = last;
    for (let i = 0; i < n; i++) {
        const at = presents.at[i];
        if (now - at > PLAY_WINDOW_MS) continue;
        recent++;
        if (at < first) first = at;
    }
    const playing = recent >= PLAY_MIN_PRESENTS;
    return { playing, intervalMs: playing ? (last - first) / (recent - 1) : 0, sinceMs: now - last };
}

type SeedEngine = {
    memory: WebAssembly.Memory;
    jit_seed_resolve(linear: number): number;
    jit_seed_context(): number;
    jit_seed_entries_ptr(): number;
    jit_seed_page(linear: number, physical: number, context: number, count: number): number;
    jit_seed_page_seen?(physical: number): number;
    codegen_is_compiling(): number;
};

type SeedLimit = { maxEntries: number; seen: boolean } | null;

function runtime() {
    const g = globalThis as any;
    const process = g.System?.getInstance?.()?.process ?? g.__bsSystem?.process;
    const cpu = process?.v86?.cpu ?? process?.v86?.v86?.cpu;
    const engine = g.preemption?.getWasmExports?.();
    return { process, cpu, engine };
}

function hasSeedBridge(engine: any): engine is SeedEngine {
    return engine?.memory instanceof WebAssembly.Memory && typeof engine.jit_seed_page === "function"
        && typeof engine.jit_seed_resolve === "function" && typeof engine.jit_seed_context === "function"
        && typeof engine.jit_seed_entries_ptr === "function" && typeof engine.codegen_is_compiling === "function";
}

async function fetchHintText(url: string, signal: AbortSignal): Promise<string | null> {
    try {
        const response = await fetch(url, { cache: "no-cache", signal });
        if (!response.ok || !response.body) return null;
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let bytes = 0;
        let json = "";
        try {
            for (;;) {
                const chunk = await reader.read();
                if (chunk.done) break;
                bytes += chunk.value.length;
                if (bytes > AOT_HINT_MAX_BYTES) return null;
                json += decoder.decode(chunk.value, { stream: true });
            }
            json += decoder.decode();
        } finally {
            await reader.cancel().catch(() => {});
        }
        return json;
    } catch {
        return null;
    }
}

function quickPageHash(mem: Uint8Array, physical: number): number {
    const words = new Int32Array(mem.buffer, mem.byteOffset + physical, PAGE_SIZE >> 2);
    let h = 0x811c9dc5 | 0;
    for (let i = 0; i < words.length; i += 7) h = Math.imul(h ^ words[i], 0x01000193);
    return h >>> 0;
}

/** @transient(last quick page fingerprint per hint, re-derived on the next attempt) */
const lastQuick = new WeakMap<AotPageHint, number>();

function resolveAndSeed(hint: AotPageHint, mem: Uint8Array, engine: SeedEngine, modules: LoadedPEModule[], limit: SeedLimit): number {
    const context = hint.decode === "flat32-supervisor" ? 1 : 2;
    if (engine.jit_seed_context() !== context) return 1;

    const identityAddress = hint.kind === "phys" ? hint.physPage * PAGE_SIZE : null;
    const linearAddresses = hint.kind === "phys" ? [hint.physPage * PAGE_SIZE] : modules
        .filter(module => (module.isExecutable || module.isRealDll) && module.contentHash === hint.imageHash
            && hint.rva + Math.max(...hint.entries) < module.size)
        .map(module => module.baseAddress + hint.rva);
    for (const linear of linearAddresses) {
        if (linear < 0 || linear > 0xfffff000 || linear % PAGE_SIZE !== 0) continue;
        const physical = engine.jit_seed_resolve(linear) >>> 0;
        if ((identityAddress !== null && identityAddress !== physical) || physical % PAGE_SIZE !== 0
            || physical + PAGE_SIZE > mem.length) continue;

        // Resolve, hash and submit in one worker turn. The guest cannot change mappings
        // or bytes while this code runs. Rust rechecks the translation before codegen.
        if (limit && !(engine.jit_seed_page_seen?.(physical) ?? 0)) {
            limit.seen = false;
            continue;
        }
        const quick = (mem.byteOffset + physical) % 4 === 0 ? quickPageHash(mem, physical) ^ physical : -1;
        if (quick !== -1 && lastQuick.get(hint) === quick) continue;
        if (sha256HexSync(mem.subarray(physical, physical + PAGE_SIZE)) !== hint.sha) {
            if (quick !== -1) lastQuick.set(hint, quick);
            continue;
        }
        const entries = hint.entries.slice(0, Math.min(MAX_SEED_ENTRIES, limit?.maxEntries ?? MAX_SEED_ENTRIES));
        new Uint16Array(engine.memory.buffer, engine.jit_seed_entries_ptr() >>> 0, entries.length).set(entries);
        return engine.jit_seed_page(linear, physical, context, entries.length);
    }
    return 1; // A DLL load, patch or unpacking step may still install the recorded bytes.
}

function emptyStats() {
    return {
        total: 0, pending: 0, submitted: 0, alreadyCompiled: 0, discarded: 0, maxSliceMs: 0, workMs: 0, passes: 0, lastProgressMs: 0,
        playSubmitted: 0, playMaxSliceMs: 0, playOverLimit: 0, playUnseen: 0, playNoSlack: 0, playTrimmed: 0, msPerEntry: PLAY_START_MS_PER_ENTRY,
    };
}

class AotPageSeed {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private fetchController: AbortController | undefined;
    private stats = emptyStats();

    status() { return { ...this.stats }; }

    reset(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.fetchController?.abort();
        this.fetchController = undefined;
        this.stats = emptyStats();
    }

    start(url: string, bootAllowsSeed: Promise<boolean>): void {
        this.reset();
        const controller = new AbortController();
        this.fetchController = controller;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
        void Promise.all([fetchHintText(url, signal), bootAllowsSeed]).then(([json, allowed]) => {
            if (controller.signal.aborted) return;
            this.fetchController = undefined;
            if (!allowed || !json) return;
            this.timer = setTimeout(() => {
                try {
                    const hints = readAotPageHints(JSON.parse(json));
                    if (hints?.pages.length) this.schedule(hints);
                } catch { /* Invalid optional hint document. */ }
            }, MIN_INTERVAL_MS);
        });
    }

    private schedule(hints: AotPageHints): void {
        const { process, cpu, engine } = runtime();
        const stats = this.stats = emptyStats();
        stats.total = hints.pages.length;
        stats.pending = hints.pages.length;
        if (!toPlainGuestMemory(cpu?.mem8) || !hasSeedBridge(engine)) {
            stats.discarded = stats.total;
            stats.pending = 0;
            return;
        }

        let pages = hints.pages;
        let retry: AotPageHint[] = [];
        let cursor = 0;
        let retryDelay = RETRY_MS;
        let progressInPass = false;
        let moduleCount = -1;
        let dueAt = 0;
        const startedAt = performance.now();
        const later = (ms: number) => {
            dueAt = performance.now() + ms;
            this.timer = setTimeout(slice, ms);
        };
        const slice = () => {
            const live = runtime();
            if (process !== live.process || cpu !== live.cpu || engine !== live.engine) {
                this.reset();
                return;
            }
            const start = performance.now();
            const lag = start - dueAt;
            if (process.isPaused || (globalThis as any).System?.getInstance?.()?.isPaused || engine.codegen_is_compiling()) {
                later(MIN_INTERVAL_MS);
                return;
            }
            const frame = frameState(start);
            let limit: SeedLimit = null;
            let budget = PLAY_BUDGET_MS;
            if (frame.playing) {
                const slack = frame.intervalMs - frame.sinceMs - 1;
                if (lag > PLAY_MAX_TIMER_LAG_MS || slack < PLAY_BUDGET_MS) {
                    stats.playNoSlack++;
                    later(Math.max(1, Math.min(frame.intervalMs, frame.intervalMs - frame.sinceMs + 1)));
                    return;
                }
                limit = { maxEntries: 1, seen: true };
                budget = Math.min(PLAY_BUDGET_MS, slack);
            }

            let modules: LoadedPEModule[] | undefined;
            try {
                for (let checks = 0; cursor < pages.length && checks < MAX_CHECKS_PER_SLICE; checks++) {
                    const hint = pages[cursor++];
                    const before = performance.now();
                    if (limit) {
                        limit.seen = true;
                        limit.maxEntries = Math.floor((budget - (before - start)) / stats.msPerEntry);
                        if (limit.maxEntries < 1) {
                            cursor--;
                            break;
                        }
                    }
                    const result = resolveAndSeed(hint, toPlainGuestMemory(cpu.mem8), engine, hint.kind === "pe"
                        ? (modules ??= process.moduleRegistry?.getAllModules() ?? []) : [], limit);
                    if (result === 2) {
                        const count = Math.min(hint.entries.length, MAX_SEED_ENTRIES, limit?.maxEntries ?? MAX_SEED_ENTRIES);
                        const perEntry = (performance.now() - before) / count;
                        stats.msPerEntry += (perEntry - stats.msPerEntry) * (perEntry > stats.msPerEntry ? 0.5 : 0.2);
                        if (limit) {
                            stats.playSubmitted++;
                            if (count < Math.min(hint.entries.length, MAX_SEED_ENTRIES)) stats.playTrimmed++;
                        }
                    }
                    if (limit && !limit.seen) stats.playUnseen++;
                    if (result === 1) retry.push(hint);
                    else {
                        stats.pending--;
                        progressInPass = true;
                        stats.lastProgressMs = Math.round(performance.now() - startedAt);
                        if (result === 2) stats.submitted++;
                        else if (result === 3) stats.alreadyCompiled++;
                        else stats.discarded++;
                    }
                    if (result === 2 || performance.now() - start >= SLICE_MS) break;
                }
            } catch {
                stats.discarded += stats.pending;
                stats.pending = 0;
                return;
            }
            const elapsed = performance.now() - start;
            stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed);
            stats.workMs += elapsed;
            if (limit) {
                stats.playMaxSliceMs = Math.max(stats.playMaxSliceMs, elapsed);
                if (elapsed > PLAY_SLICE_LIMIT_MS) stats.playOverLimit++;
            }
            if (cursor === pages.length) {
                stats.passes++;
                if (!retry.length) return;
                pages = retry;
                retry = [];
                cursor = 0;
                const count = process.moduleRegistry?.getAllModules?.()?.length ?? 0;
                if (progressInPass || count !== moduleCount) retryDelay = RETRY_MS;
                else retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2);
                moduleCount = count;
                progressInPass = false;
                later(retryDelay);
            } else {
                later(Math.max(MIN_INTERVAL_MS, elapsed * 8));
            }
        };
        later(MIN_INTERVAL_MS);
    }
}

/** @transient(background hint work, cancelled on game switch) */
export const aotPageSeed = new AotPageSeed();
