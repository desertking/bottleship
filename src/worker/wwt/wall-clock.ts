import { publishWwtWallTick } from "./wall-clock-tick";

export const WWT_WALL_QUANTUM_MS = 20;

// The upstream i386 preemption check compares unsigned millisecond values.
// Rotate the epoch between guest slices, while no translated code is active.
const EPOCH_END = 0xffff0000;

export class WwtWallClock {
    private worker?: Worker;
    private error?: Error;
    private resetting = false;
    private running = false;
    private origin = 0;
    private readonly cell: Uint32Array;
    private readonly controlBuffer = new SharedArrayBuffer(16);
    private readonly control = new Int32Array(this.controlBuffer, 0, 2);
    private readonly resetAt = new Float64Array(this.controlBuffer, 0, 2);

    constructor(memory: WebAssembly.Memory, readonly address: number) {
        this.cell = new Uint32Array(memory.buffer, address, 1);
    }

    async init(): Promise<void> {
        const worker = new Worker(new URL("./wall-clock.worker.ts", import.meta.url), { type: "module" });
        this.worker = worker;
        try {
            await new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error("WWT clock did not initialize")), 5000);
                worker.onmessage = ({ data }) => {
                    if (data !== "ready") return;
                    clearTimeout(timeout);
                    this.resetting = false;
                    resolve();
                };
                worker.onerror = event => {
                    clearTimeout(timeout);
                    this.error = new Error(event.message || "WWT clock worker failed");
                    reject(this.error);
                };
<<<<<<< HEAD
                worker.postMessage({ buffer: this.cell.buffer, address: this.address, control: this.controlBuffer });
=======
                this.origin = performance.now();
                worker.postMessage({ buffer: this.cell.buffer, address: this.address,
                    origin: performance.timeOrigin + this.origin });
>>>>>>> upstream/develop
            });
        } catch (error) {
            this.dispose();
            throw error;
        }
    }

    setRunning(running: boolean): void {
        if (this.running === running) return;
        this.running = running;
        Atomics.store(this.control, 0, running ? 1 : 0);
        Atomics.notify(this.control, 0);
    }

    arm(durationMs: number): number | undefined {
        if (this.error) throw this.error;
        if (this.resetting) return undefined;
        const now = this.now();
        if (now >= EPOCH_END) {
            this.reset();
            return undefined;
        }
        return now + Math.ceil(durationMs);
    }

    now(): number { return Atomics.load(this.cell, 0); }

<<<<<<< HEAD
    reset(at = 0): void {
=======
    publish(now: number): void {
        if (this.worker && !this.resetting) publishWwtWallTick(this.cell, now - this.origin);
    }

    reset(): void {
>>>>>>> upstream/develop
        if (this.resetting) return;
        const offset = at < EPOCH_END ? at : 0;
        if (!this.worker) {
            Atomics.store(this.cell, 0, offset);
            return;
        }
        this.resetting = true;
<<<<<<< HEAD
        this.resetAt[1] = offset;
        Atomics.add(this.control, 1, 1);
        Atomics.notify(this.control, 1);
        Atomics.notify(this.control, 0);
=======
        this.origin = performance.now();
        this.worker.postMessage({ origin: performance.timeOrigin + this.origin });
>>>>>>> upstream/develop
    }

    dispose(): void {
        this.worker?.terminate();
        this.worker = undefined;
        this.running = false;
    }
}
