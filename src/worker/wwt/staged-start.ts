import { toPlainGuestMemory } from "../core/memory/guest-memory";
import type { V86HandoffSource } from "../../experimental/wwt-handoff";
import { WwtCpu } from "./cpu";
import { BottleShipMachine, type PreparedDemand } from "./machine";
import { WwtCompiler } from "./translator";

const PAGE = 4096;
const MAX_PREPARED = 512;
const COMPILE_INTERVAL_MS = 24;
const PROFILE_INTERVAL_MS = 500;
const PRESENT_WINDOW_MS = 1500;
const MAX_PRESENT_GAP_MS = 750;
const MIN_PRESENTS = 8;
export const MIN_STAGED_COVERAGE = 0.9;

type Census = {
    set_dispatch_stats(on: number): void;
    get_dispatch_stats(): number;
    entry_eip_census_reset(): void;
    entry_eip_census_slots(): number;
    entry_eip_census_addr(slot: number): number;
    entry_eip_census_hits(slot: number): number;
};

type HotEntry = { address: number; hits: number; end: number };

export class StagedWwtStart {
    readonly pendingCode = new Map<number, PreparedDemand>();
    private readonly failed = new Set<number>();
    private hot: HotEntry[] = [];
    private nextProfileAt = 0;
    private nextCompileAt = 0;
    private compilerBusy = false;
    private presentSerial = 0;
    private presentKind: string | null = null;
    private firstPresentAt = 0;
    private lastPresentAt = 0;
    private presentCount = 0;
    private priorDispatchStats: number | undefined;
    private readonly worker = new Worker(new URL("./staged-compile.worker.ts", import.meta.url), { type: "module" });
    private readonly compilerUrl = new URL(`${import.meta.env.BASE_URL}wwt-provider/wwt_staged.wasm`, self.location.href).href;

    constructor(private readonly source: V86HandoffSource, readonly relaxedX87 = false) {
        this.worker.onmessage = ({ data }: MessageEvent<PreparedDemand & { address: number }>) => {
            this.compilerBusy = false;
            this.nextCompileAt = performance.now() + COMPILE_INTERVAL_MS;
            if (!data.module) {
                this.failed.add(data.address);
                return;
            }
            this.pendingCode.set(data.address, data);
            if (this.pendingCode.size > MAX_PREPARED) {
                this.pendingCode.delete(this.pendingCode.keys().next().value!);
            }
        };
    }

    private get census(): Census {
        return this.source.wm.exports as unknown as Census;
    }

    observePresents(now: number, serial: number, kind: string | null): boolean {
        if (serial !== this.presentSerial) {
            if (kind !== this.presentKind || now - this.lastPresentAt > MAX_PRESENT_GAP_MS ||
                serial < this.presentSerial || this.presentCount === 0) {
                this.firstPresentAt = now;
                this.presentKind = kind;
                this.presentCount = 1;
            } else {
                this.presentCount += serial - this.presentSerial;
            }
            this.presentSerial = serial;
            this.lastPresentAt = now;
        }
        return this.presentCount >= MIN_PRESENTS && this.lastPresentAt - this.firstPresentAt >= PRESENT_WINDOW_MS &&
            now - this.lastPresentAt <= MAX_PRESENT_GAP_MS && kind !== "video";
    }

    warm(now: number, codeEnd: (address: number) => number | undefined): boolean {
        const census = this.census;
        if (this.priorDispatchStats === undefined) {
            this.priorDispatchStats = census.get_dispatch_stats();
            if (!this.priorDispatchStats) census.entry_eip_census_reset();
            census.set_dispatch_stats(1);
            this.nextProfileAt = now + PROFILE_INTERVAL_MS;
        }
        const refreshed = now >= this.nextProfileAt;
        if (refreshed) {
            this.nextProfileAt = now + PROFILE_INTERVAL_MS;
            this.hot = [];
            this.failed.clear();
            const slots = census.entry_eip_census_slots();
            for (let slot = 0; slot < slots; slot++) {
                const hits = census.entry_eip_census_hits(slot);
                if (!hits) continue;
                const address = census.entry_eip_census_addr(slot) >>> 0;
                const end = codeEnd(address);
                if (end !== undefined && end > address) this.hot.push({ address, hits, end });
            }
            if (!this.priorDispatchStats) census.entry_eip_census_reset();
            this.hot.sort((a, b) => b.hits - a.hits);
        }
        if (this.compilerBusy || now < this.nextCompileAt) return refreshed;
        const entry = this.hot.find(({ address }) => !this.pendingCode.has(address) && !this.failed.has(address));
        if (!entry) return refreshed;
        const { address, end } = entry;
        const ram = toPlainGuestMemory(this.source.mem8);
        const bytes = ram.slice(address, Math.min(end, address + PAGE));
        if (!bytes.length) return refreshed;
        this.compilerBusy = true;
        this.worker.postMessage({ url: this.compilerUrl, address, bytes, ramSize: ram.length,
            relaxedX87: this.relaxedX87 }, [bytes.buffer]);
        return refreshed;
    }

    coverage(): { coverage: number; sampledEntries: number; sampledHits: number } {
        const ram = toPlainGuestMemory(this.source.mem8);
        let covered = 0;
        let sampledHits = 0;
        for (const { address, hits, end } of this.hot) {
            sampledHits += hits;
            const entry = this.pendingCode.get(address);
            if (!entry) continue;
            if (address + entry.bytes.length <= end && entry.bytes.every((byte, i) => ram[address + i] === byte)) {
                covered += hits;
            } else {
                this.pendingCode.delete(address);
            }
        }
        return { coverage: sampledHits ? covered / sampledHits : 0, sampledEntries: this.hot.length, sampledHits };
    }

    async createCpu(pageAddress: number, d3d9ArenaExports: WebAssembly.Exports): Promise<{
        cpu: WwtCpu; machine: BottleShipMachine;
    }> {
        if (typeof this.census.entry_eip_census_slots !== "function") throw new Error("v86 dispatch census is unavailable");
        const compiler = await WwtCompiler.load(this.compilerUrl, false, false, this.relaxedX87);
        const ram = toPlainGuestMemory(this.source.mem8);
        const machine = new BottleShipMachine(compiler, ram.length, 4096, 0, {
            memory: this.source.wasm_memory, offset: ram.byteOffset,
        });
        try {
            await machine.init();
            const cpu = new WwtCpu(machine, ram.length, {
                pageAddress,
                d3d9ArenaExports,
                supportsHandler: () => false,
                dispatch: () => false,
                dispatchInteger: () => null,
            }, machine.nativeAlloc(4096, 4096));
            return { cpu, machine };
        } catch (error) {
            machine.dispose();
            throw error;
        }
    }

    dispose(): void {
        if (this.priorDispatchStats === 0) this.census.set_dispatch_stats(0);
        this.worker.terminate();
        this.pendingCode.clear();
    }
}
