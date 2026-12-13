import { publishWwtWallTick } from "./wall-clock-tick";

interface ClockSetup {
    buffer: SharedArrayBuffer;
    address: number;
    control: SharedArrayBuffer;
}

const CLOCK_RUN = 0;
const CLOCK_GENERATION = 1;
const CLOCK_RESET_AT = 1;
const CLOCK_ORIGIN = 2;
const TICK_MS = 1;

// @transient(this dedicated ticker worker owns one CPU clock until disposal)
let cell: Uint32Array;
// @transient(control words shared with the CPU that owns the clock)
let control: Int32Array;
// @transient(reset target and epoch shared with the CPU that owns the clock)
let shared: Float64Array;
// @transient(ticker epoch replaced on each clock reset)
let origin = 0;
// @transient(last reset request this ticker has answered)
let generation = 0;

function update(): void {
    publishWwtWallTick(cell, performance.now() - origin);
}

function tick(): void {
    const current = Atomics.load(control, CLOCK_GENERATION);
    if (current !== generation) {
        generation = current;
        origin = shared[CLOCK_ORIGIN]! - performance.timeOrigin;
        Atomics.store(cell, 0, Math.max(0, Math.floor(shared[CLOCK_RESET_AT]!)));
        update();
        self.postMessage("ready");
        return;
    }
    if (Atomics.load(control, CLOCK_RUN) !== 0) update();
}

self.onmessage = ({ data }: MessageEvent<ClockSetup>) => {
    cell = new Uint32Array(data.buffer, data.address, 1);
    control = new Int32Array(data.control, 0, 2);
    shared = new Float64Array(data.control, 0, 3);
    generation = Atomics.load(control, CLOCK_GENERATION);
    origin = shared[CLOCK_ORIGIN]! - performance.timeOrigin;
    Atomics.store(cell, 0, 0);
    update();
    self.postMessage("ready");
    setInterval(tick, TICK_MS);
};
export {};
