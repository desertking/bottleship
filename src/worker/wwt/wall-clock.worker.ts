interface ClockSetup {
    buffer: SharedArrayBuffer;
    address: number;
    control: SharedArrayBuffer;
}

const CLOCK_RUN = 0;
const CLOCK_GENERATION = 1;

// @transient(this dedicated ticker worker owns one CPU clock until disposal)
let cell: Uint32Array;
// @transient(run flag and reset generation shared with the CPU that owns the clock)
let control: Int32Array;
// @transient(ticker epoch replaced on each clock reset)
let origin = 0;
// @transient(last reset request this ticker has answered)
let generation = 0;

function update(): void {
    Atomics.store(cell, 0, Math.min(0xffffffff, Math.max(0, performance.now() - origin)));
}

// The ticker sleeps in Atomics.wait instead of chaining timers: a 1 ms setInterval
// is clamped to 4 ms by the browser, and a host-task chain keeps a core busy.
function tick(): void {
    for (;;) {
        const current = Atomics.load(control, CLOCK_GENERATION);
        if (current !== generation) {
            generation = current;
            origin = performance.now();
            update();
            self.postMessage("ready");
        }
        if (Atomics.load(control, CLOCK_RUN) === 0) {
            Atomics.wait(control, CLOCK_RUN, 0);
            if (Atomics.load(control, CLOCK_RUN) !== 0) update();
            continue;
        }
        update();
        Atomics.wait(control, CLOCK_GENERATION, generation, 1);
    }
}

self.onmessage = ({ data }: MessageEvent<ClockSetup>) => {
    cell = new Uint32Array(data.buffer, data.address, 1);
    control = new Int32Array(data.control, 0, 2);
    generation = Atomics.load(control, CLOCK_GENERATION);
    origin = performance.now();
    update();
    self.postMessage("ready");
    tick();
};
export {};
