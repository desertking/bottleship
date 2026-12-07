import { expect, test } from "bun:test";
import { WwtWallClock } from "../../src/worker/wwt/wall-clock";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("the wall clock ticks only while running and honours resets", async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const clock = new WwtWallClock(memory, 64);
    await clock.init();
    try {
        const start = clock.now();
        await sleep(30);
        expect(clock.now() - start).toBeLessThanOrEqual(1);
        clock.setRunning(true);
        await sleep(60);
        const running = clock.now();
        expect(running - start).toBeGreaterThanOrEqual(40);
        clock.setRunning(false);
        await sleep(5);
        const paused = clock.now();
        await sleep(40);
        expect(clock.now()).toBe(paused);
        clock.reset(5000);
        for (let i = 0; i < 100 && clock.arm(1) === undefined; i++) await sleep(2);
        expect(clock.now()).toBeGreaterThanOrEqual(5000);
        expect(clock.now()).toBeLessThan(5010);
        clock.setRunning(true);
        await sleep(30);
        expect(clock.now()).toBeGreaterThanOrEqual(5020);
    } finally {
        clock.dispose();
    }
});

test("a reset right after start is answered", async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    for (let round = 0; round < 20; round++) {
        const clock = new WwtWallClock(memory, 64);
        await clock.init();
        try {
            clock.reset(7000 + round);
            let armed: number | undefined;
            for (let i = 0; i < 200 && (armed = clock.arm(1)) === undefined; i++) await sleep(1);
            expect(armed).toBeDefined();
            expect(clock.now()).toBeGreaterThanOrEqual(7000 + round);
        } finally {
            clock.dispose();
        }
    }
});

test("a running clock advances in steps of a few milliseconds", async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const clock = new WwtWallClock(memory, 64);
    await clock.init();
    try {
        clock.setRunning(true);
        await sleep(20);
        const seen = new Set<number>();
        const end = performance.now() + 120;
        while (performance.now() < end) {
            seen.add(clock.now());
            await sleep(0);
        }
        expect(seen.size).toBeGreaterThanOrEqual(20);
    } finally {
        clock.dispose();
    }
});
