import { expect, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { GuestCursorRenderer, type CursorGeometry } from "../../src/app/guest-cursor";
import { INPUT_BUFFER_SIZE, INPUT_INDEX } from "../../src/input/sab-layout";
import { VirtualInputDevice } from "../../src/input/virtual-device";

const frameMs = 1000 / 60;
const geometry: CursorGeometry = {
    left: 100, top: 50, width: 800, height: 600, originLeft: 20, originTop: 10,
    spaceLeft: 40, spaceTop: 30, spaceWidth: 400, spaceHeight: 300,
};
const initial = { x: 90, y: 80 };
const moved = { x: 150, y: 120 };

function withFrames(run: (frame: () => void, canvas: HTMLCanvasElement) => void): void {
    let time = 0;
    let id = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const context = { putImageData() {}, clearRect() {}, drawImage() {} };
    const canvas = () => ({ style: {}, getContext: () => context }) as unknown as HTMLCanvasElement;
    const stubs = {
        window: { devicePixelRatio: 1 },
        document: { createElement: canvas },
        ImageData: class {},
        requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; },
        cancelAnimationFrame: (frameId: number) => { frames.delete(frameId); },
    };
    const descriptors = Object.keys(stubs).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(stubs)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    try {
        run(() => {
            time += frameMs;
            for (const frameId of [...frames.keys()]) {
                const callback = frames.get(frameId);
                frames.delete(frameId);
                callback?.(time);
            }
        }, canvas());
    } finally {
        for (const [key, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test("host motion reaches the canvas within one rAF while the worker is blocked", async () => {
    const buffer = new SharedArrayBuffer(INPUT_BUFFER_SIZE);
    const view = new Int32Array(buffer);
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(`
        const { parentPort, workerData } = require("node:worker_threads");
        const gate = new Int32Array(workerData.gate);
        const input = new Int32Array(workerData.buffer);
        parentPort.postMessage("blocked");
        Atomics.wait(gate, 0, 0);
        parentPort.postMessage({
            x: input[workerData.xIndex],
            y: input[workerData.yIndex],
        });
    `, {
        eval: true,
        workerData: { gate: gate.buffer, buffer, xIndex: INPUT_INDEX.mouseX, yIndex: INPUT_INDEX.mouseY },
    });
    let sprite = initial;
    const resumed = new Promise<typeof initial>((resolve, reject) => {
        worker.once("error", reject);
        worker.on("message", message => {
            if (message !== "blocked") {
                sprite = message;
                resolve(message);
            }
        });
    });
    try {
        const ready = await Promise.race([
            new Promise(resolve => worker.once("message", resolve)),
            resumed,
        ]);
        expect(ready).toBe("blocked");

        withFrames((frame, canvas) => {
            const legacyCanvas = { ...canvas, style: {} } as HTMLCanvasElement;
            const inputCanvas = { ...canvas, style: {} } as HTMLCanvasElement;
            const source = {
                getPosition: () => ({ x: view[INPUT_INDEX.mouseX], y: view[INPUT_INDEX.mouseY] }),
                getGeometry: () => geometry,
            };
            const legacy = new GuestCursorRenderer({ ...source, getPosition: () => sprite });
            const inputOnly = new GuestCursorRenderer(source);
            const renderer = new GuestCursorRenderer(source);
            renderer.attach(canvas);
            legacy.attach(legacyCanvas);
            inputOnly.attach(inputCanvas);
            renderer.setDevicePosition(sprite);
            const input = new VirtualInputDevice();
            input.attach(view, () => { renderer.syncInputPublication(); legacy.sync(); inputOnly.sync(); });
            input.setPointerBounds({ x: 40, y: 30, width: 400, height: 300 });
            input.setPointerAbsolute(initial.x, initial.y);
            input.commitNow();
            renderer.setPointerInside(true);
            legacy.setPointerInside(true);
            inputOnly.setPointerInside(true);

            renderer.setHostPosition({ x: 320, y: 230 }, { x: 0, y: 0 });
            input.setPointerAbsolute(moved.x, moved.y);
            let beforePublication = "";
            requestAnimationFrame(() => {
                beforePublication = canvas.style.transform;
                expect(source.getPosition()).toEqual(initial);
            });
            input.commit();
            expect(canvas.style.transform).toBe("translate3d(180px, 140px, 0)");

            let firstFrame = 0;
            for (let frameNumber = 1; frameNumber <= 8; frameNumber++) {
                frame();
                if (!firstFrame && canvas.style.transform === "translate3d(300px, 220px, 0)") {
                    firstFrame = frameNumber;
                }
                if (frameNumber === 1) expect(inputCanvas.style.transform).toBe("translate3d(300px, 220px, 0)");
            }
            expect([view[INPUT_INDEX.mouseX], view[INPUT_INDEX.mouseY]]).toEqual([moved.x, moved.y]);
            expect(sprite).toEqual(initial);
            expect(legacyCanvas.style.transform).toBe("translate3d(180px, 140px, 0)");
            console.info(`Cursor latency at 60 Hz with blocked worker: host ${firstFrame ? `${firstFrame} rAF (${(firstFrame * frameMs).toFixed(2)} ms)` : "over 8 rAF"}; device-position path over 8 rAF (133.33 ms).`);
            expect(firstFrame).toBe(1);
            expect(beforePublication).toBe("translate3d(300px, 220px, 0)");
        });

        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        expect(await resumed).toEqual(moved);
    } finally {
        await worker.terminate();
    }
});

test("a guest warp wins until real mouse movement resumes from the warped position", () => {
    withFrames((frame, canvas) => {
        let inputPosition = initial;
        const renderer = new GuestCursorRenderer({ getPosition: () => inputPosition, getGeometry: () => geometry });
        renderer.attach(canvas);
        renderer.setPointerInside(true);
        renderer.setHostPosition({ x: 320, y: 230 }, { x: 0, y: 0 });
        frame();
        expect(renderer.status).toMatchObject(moved);

        renderer.useGuestPosition();
        inputPosition = { x: 200, y: 180 };
        renderer.syncInputPublication();
        renderer.setHostPosition({ x: 320, y: 230 }, { x: 50, y: 60 });
        frame();
        expect(renderer.status).toMatchObject(inputPosition);

        renderer.setHostPosition({ x: 340, y: 240 }, { x: 50, y: 60 });
        frame();
        expect(renderer.status).toMatchObject({ x: 210, y: 185 });
        expect(inputPosition).toEqual({ x: 200, y: 180 });
    });
});

test("device cursor updates take priority until the next host movement", () => {
    withFrames((frame, canvas) => {
        const renderer = new GuestCursorRenderer({ getPosition: () => initial, getGeometry: () => geometry });
        renderer.attach(canvas);
        renderer.setPointerInside(true);
        renderer.setHostPosition({ x: 320, y: 230 }, { x: 0, y: 0 });
        frame();
        expect(renderer.status).toMatchObject(moved);

        const device = { x: 180, y: 175 };
        renderer.setDevicePosition(device);
        frame();
        expect(renderer.status).toMatchObject(device);

        renderer.setHostPosition({ x: 340, y: 240 }, { x: 0, y: 0 });
        frame();
        expect(renderer.status).toMatchObject({ x: 160, y: 125 });

        renderer.useGuestPosition();
        frame();
        expect(renderer.status).toMatchObject(initial);
    });
});

test("pointer lock follows guest positions and discards absolute samples across lock changes", () => {
    withFrames((frame, canvas) => {
        let inputPosition = initial;
        const renderer = new GuestCursorRenderer({ getPosition: () => inputPosition, getGeometry: () => geometry });
        renderer.attach(canvas);
        renderer.setPointerInside(true);
        renderer.setHostPosition({ x: 320, y: 230 }, { x: 0, y: 0 });
        renderer.setPointerLocked(true);
        renderer.setHostPosition({ x: 340, y: 240 }, { x: 0, y: 0 });
        inputPosition = { x: 110, y: 100 };
        frame();
        expect(renderer.status).toMatchObject(inputPosition);

        const device = { x: 180, y: 175 };
        renderer.setDevicePosition(device);
        frame();
        expect(renderer.status).toMatchObject(device);

        renderer.setDevicePosition(null);
        renderer.setPointerLocked(false);
        frame();
        expect(renderer.status).toMatchObject(inputPosition);
        renderer.setHostPosition({ x: 340, y: 240 }, { x: 0, y: 0 });
        frame();
        expect(renderer.status).toMatchObject({ x: 160, y: 125 });
    });
});

test("an input position published outside the host device supersedes a host sample", () => {
    withFrames((frame, canvas) => {
        let inputPosition = initial;
        const renderer = new GuestCursorRenderer({ getPosition: () => inputPosition, getGeometry: () => geometry });
        renderer.attach(canvas);
        renderer.setPointerInside(true);
        renderer.setHostPosition({ x: 320, y: 230 }, { x: 0, y: 0 });
        frame();
        expect(renderer.status).toMatchObject(moved);

        inputPosition = { x: 96, y: 91 };
        frame();
        expect(renderer.status).toMatchObject(inputPosition);
    });
});
