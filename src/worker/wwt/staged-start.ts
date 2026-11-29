import { toPlainGuestMemory } from "../core/memory/guest-memory";
import type { V86HandoffSource } from "../../experimental/wwt-handoff";
import { WwtCpu } from "./cpu";
import { BottleShipMachine, type PreparedDemand } from "./machine";
import { WwtCompiler } from "./translator";

const MAX_PREPARED = 128;
const SAMPLE_INTERVAL_MS = 32;

export class StagedWwtStart {
    readonly pendingCode = new Map<number, PreparedDemand>();
    private readonly sampled = new Set<number>();
    private nextSampleAt = 0;
    private compilerBusy = false;
    private readonly worker = new Worker(new URL("./staged-compile.worker.ts", import.meta.url), { type: "module" });
    private readonly compilerUrl = new URL(`${import.meta.env.BASE_URL}wwt-provider/wwt_staged.wasm`, self.location.href).href;
    private readonly compiler = WwtCompiler.load(this.compilerUrl, false);

    constructor(private readonly source: V86HandoffSource) {
        void this.compiler.catch(() => {});
        this.worker.onmessage = ({ data }: MessageEvent<PreparedDemand & { address: number }>) => {
            this.compilerBusy = false;
            if (data.module) this.pendingCode.set(data.address, data);
        };
    }

    sample(address: number, codeEnd: () => number | undefined): void {
        const now = performance.now();
        if (this.compilerBusy || now < this.nextSampleAt ||
            this.sampled.size >= MAX_PREPARED || this.sampled.has(address)) return;
        const end = codeEnd();
        if (end === undefined || end <= address) return;
        const ram = toPlainGuestMemory(this.source.mem8);
        const bytes = ram.slice(address, Math.min(end, (address & ~4095) + 4096));
        if (bytes.length === 0) return;
        this.sampled.add(address);
        this.nextSampleAt = now + SAMPLE_INTERVAL_MS;
        this.compilerBusy = true;
        this.worker.postMessage({ url: this.compilerUrl, address, bytes, ramSize: ram.length }, [bytes.buffer]);
    }

    async createCpu(pageAddress: number, d3d9ArenaExports: WebAssembly.Exports): Promise<{
        cpu: WwtCpu; machine: BottleShipMachine;
    }> {
        const compiler = await this.compiler;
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
        this.worker.terminate();
        this.pendingCode.clear();
    }
}
