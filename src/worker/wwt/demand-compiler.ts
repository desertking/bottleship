import type { WwtCompiler } from "./translator";

export interface DemandCompileJob {
    address: number;
    code: Uint8Array<ArrayBuffer>;
    known: number[];
    guestLimit: number;
    opt: number;
    calls?: number[];
    wasm?: Uint8Array<ArrayBuffer>;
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

const MAX_QUEUED_JOBS = 64;

/** Each worker owns its compiler heap and holds at most one speculative region. */
export class WwtDemandCompiler {
    private readonly workers: CompilerWorker[] = [];
    private readonly queue: [DemandCompileJob, (result: DemandCompileResult) => void][] = [];
    private readonly priority: [DemandCompileJob, (result: DemandCompileResult) => void][] = [];

    constructor(compiler: WwtCompiler, createWorker: () => Worker = () =>
        new Worker(new URL("./demand-compiler.worker.ts", import.meta.url), { type: "module" }),
        count = Math.min(2, Math.max(0, (globalThis.navigator?.hardwareConcurrency ?? 2) - 2))) {
        for (let i = 0; i < count; i++) {
            try {
                const worker = createWorker();
                const slot: CompilerWorker = { worker };
                worker.onmessage = ({ data }: MessageEvent<DemandCompileResult>) => {
                    const complete = slot.pending;
                    slot.pending = undefined;
                    complete?.(data);
                    const next = this.priority.shift() ?? this.queue.pop();
                    if (next) this.post(slot, ...next);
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

    get queued(): number { return this.queue.length; }

    submit(job: DemandCompileJob, complete: (result: DemandCompileResult) => void, keep = false): void {
        const slot = this.workers.find(candidate => !candidate.pending);
        if (slot) {
            this.post(slot, job, complete);
            return;
        }
        if (!this.workers.length) {
            if (keep) complete({});
            return;
        }
        if (keep) {
            this.priority.push([job, complete]);
            return;
        }
        if (this.queue.length >= MAX_QUEUED_JOBS) this.queue.shift()![1]({});
        this.queue.push([job, complete]);
    }

    compileModule(wasm: Uint8Array<ArrayBuffer>): Promise<WebAssembly.Module> {
        return new Promise((resolve, reject) => this.submit(
            { address: 0, code: new Uint8Array(0), known: [], guestLimit: 0, opt: 0, wasm },
            result => result.module ? resolve(result.module) : reject(new Error("WWT pool compile failed")), true));
    }

    private post(slot: CompilerWorker, job: DemandCompileJob, complete: (result: DemandCompileResult) => void): void {
        slot.pending = complete;
        try {
            slot.worker.postMessage(job);
        } catch {
            slot.pending = undefined;
            complete({});
        }
    }

    dispose(): void {
        this.queue.length = 0;
        for (const [, complete] of this.priority.splice(0)) complete({});
        for (const slot of this.workers) {
            slot.pending = undefined;
            slot.worker.terminate();
        }
        this.workers.length = 0;
    }
}
