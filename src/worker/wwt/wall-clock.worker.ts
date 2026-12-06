import { postHostTask } from "../core/host-task";

interface ClockControl {
    buffer: SharedArrayBuffer;
    address: number;
}

// @transient(this dedicated ticker worker owns one CPU clock until disposal)
let cell: Uint32Array;
// @transient(ticker epoch replaced on each clock reset command)
let origin = 0;
// @transient(ticker work is armed only while the guest runs)
let running = false;
// @transient(pending host task belongs to this ticker worker)
let armQueued = false;
// @transient(browser timer handle is cleared on pause and rebuilt on resume)
let timer: ReturnType<typeof setTimeout> | undefined;

function update(): void {
    Atomics.store(cell, 0, Math.min(0xffffffff, Math.max(0, performance.now() - origin)));
}

function scheduleUpdate(): void {
    if (!running || armQueued || timer !== undefined) return;
    armQueued = true;
    // A host task resets the browser's timer nesting level. A repeating 1 ms
    // interval otherwise becomes a 4 ms clock and can turn a 5 ms slice into 8 ms.
    postHostTask(() => {
        armQueued = false;
        if (!running) return;
        timer = setTimeout(() => {
            timer = undefined;
            update();
            scheduleUpdate();
        }, 1);
    });
}

self.onmessage = ({ data }: MessageEvent<ClockControl | "resume" | "pause" | { resetAt: number }>) => {
    if (typeof data !== "string" && "buffer" in data) {
        cell = new Uint32Array(data.buffer, data.address, 1);
        origin = performance.now();
        update();
        self.postMessage("ready");
        return;
    }
    if (typeof data !== "string") {
        origin = performance.now() - data.resetAt;
        update();
        self.postMessage("ready");
    } else if (data === "resume") {
        update();
        running = true;
        scheduleUpdate();
    } else {
        running = false;
        clearTimeout(timer);
        timer = undefined;
    }
};
export {};
