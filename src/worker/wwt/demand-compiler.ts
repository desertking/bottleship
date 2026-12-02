import type { WwtCompiler } from "./translator";

export interface DemandCompileJob {
    address: number;
    code: Uint8Array<ArrayBuffer>;
    known: number[];
    guestLimit: number;
    opt: number;
}

export type DemandCompileResult = {
    module?: undefined;
} | {
    module: WebAssembly.Module;
    translateMs: number;
    compileMs: number;
};

interface CompilerWorker {
    worker: Worker;
    pending?: (result: DemandCompileResult) => void;
}

/** Each worker owns its compiler heap and holds at most one speculative region. */
export class WwtDemandCompiler {
    private readonly workers: CompilerWorker[] = [];

    constructor(compiler: WwtCompiler) {
        const count = Math.min(2, Math.max(0, (globalThis.navigator?.hardwareConcurrency ?? 2) - 2));
        for (let i = 0; i < count; i++) {
            try {
                const worker = new Worker(new URL("./demand-compiler.worker.ts", import.meta.url), { type: "module" });
                const slot: CompilerWorker = { worker };
                worker.onmessage = ({ data }: MessageEvent<DemandCompileResult>) => {
                    const complete = slot.pending;
                    slot.pending = undefined;
                    complete?.(data);
                };
                worker.onerror = worker.onmessageerror = () => {
                    worker.terminate();
                    this.workers.splice(this.workers.indexOf(slot), 1);
                    const complete = slot.pending;
                    slot.pending = undefined;
                    complete?.({});
                };
                this.workers.push(slot);
                worker.postMessage({ module: compiler.module, relaxedX87: compiler.relaxedX87, compactX87Compare: compiler.compactX87Compare });
            } catch {
                this.dispose();
                break;
            }
        }
    }

    get available(): boolean { return this.workers.length > 0; }
    get hasIdleWorker(): boolean { return this.workers.some(slot => !slot.pending); }

    submit(job: DemandCompileJob, complete: (result: DemandCompileResult) => void): void {
        const slot = this.workers.find(candidate => !candidate.pending);
        if (!slot) return;
        slot.pending = complete;
        try {
            slot.worker.postMessage(job);
        } catch {
            slot.pending = undefined;
            complete({});
        }
    }

    dispose(): void {
        for (const slot of this.workers) {
            slot.pending = undefined;
            slot.worker.terminate();
        }
        this.workers.length = 0;
    }
}
