<<<<<<< HEAD
interface ClockSetup {
    buffer: SharedArrayBuffer;
    address: number;
    control: SharedArrayBuffer;
=======
import { publishWwtWallTick } from "./wall-clock-tick";

interface ClockControl {
    buffer: SharedArrayBuffer;
    address: number;
    origin: number;
>>>>>>> upstream/develop
}

const CLOCK_RUN = 0;
const CLOCK_GENERATION = 1;
const CLOCK_RESET_AT = 1;
const TICK_MS = 1;

// @transient(this dedicated ticker worker owns one CPU clock until disposal)
let cell: Uint32Array;
// @transient(control words shared with the CPU that owns the clock)
let control: Int32Array;
// @transient(reset target shared with the CPU that owns the clock)
let resetAt: Float64Array;
// @transient(ticker epoch replaced on each clock reset)
let origin = 0;
// @transient(last reset request this ticker has answered)
let generation = 0;

function update(): void {
    publishWwtWallTick(cell, performance.now() - origin);
}

<<<<<<< HEAD
function tick(): void {
    const current = Atomics.load(control, CLOCK_GENERATION);
    if (current !== generation) {
        generation = current;
        origin = performance.now() - resetAt[CLOCK_RESET_AT];
        update();
        self.postMessage("ready");
        return;
    }
    if (Atomics.load(control, CLOCK_RUN) !== 0) update();
}

self.onmessage = ({ data }: MessageEvent<ClockSetup>) => {
    cell = new Uint32Array(data.buffer, data.address, 1);
    control = new Int32Array(data.control, 0, 2);
    resetAt = new Float64Array(data.control, 0, 2);
    generation = Atomics.load(control, CLOCK_GENERATION);
    origin = performance.now();
    update();
    self.postMessage("ready");
    setInterval(tick, TICK_MS);
=======
self.onmessage = ({ data }: MessageEvent<ClockControl | { origin: number } | "resume" | "pause">) => {
    if (typeof data !== "string") {
        if ("buffer" in data) cell = new Uint32Array(data.buffer, data.address, 1);
        origin = data.origin - performance.timeOrigin;
        Atomics.store(cell, 0, 0);
        update();
        self.postMessage("ready");
    } else if (data === "resume") {
        update();
        interval ??= setInterval(update, 1);
    } else {
        clearInterval(interval);
        interval = undefined;
    }
>>>>>>> upstream/develop
};
export {};
