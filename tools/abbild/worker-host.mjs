import { Worker as NodeWorker, parentPort, workerData } from "node:worker_threads";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DiskDirectory, diskResponse } from "./opfs.mjs";

const { dist, mirror, storage, site, asset, main, gpuBackend } = workerData;
const origin = new URL(site).origin;
const sitePath = new URL(site).pathname;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, origin);
    if (url.protocol === "blob:" || url.protocol === "data:") return realFetch(input, init);
    if (url.origin === origin && url.pathname.startsWith(sitePath)) {
        if (!mirror) return realFetch(url, init);
        return diskResponse(within(mirror, url.pathname.slice(sitePath.length)), init);
    }
    if (url.origin === origin && url.pathname.startsWith("/")) {
        return diskResponse(within(dist, url.pathname.slice(1)), init);
    }
    if (!mirror && ["http:", "https:"].includes(url.protocol)) return realFetch(url, init);
    throw new Error(`Offline asset outside mirror: ${url.origin}${url.pathname}`);
};
function within(root, path) {
    const file = resolve(root, decodeURIComponent(path));
    if (!file.startsWith(root + sep)) throw new Error("Asset outside data directory");
    return file;
}

const listeners = new EventTarget();
const BASELINE_RPC_ID = -1;
const publish = (message, transfer) => {
    if (message?.type === "harness_reply" && message.id === BASELINE_RPC_ID) {
        parentPort.postMessage({ type: "node_restore_baseline", progress: message.result });
        return;
    }
    if (main && message?.type === "loading_progress" && message.phase === "done") {
        parentPort.postMessage({
            type: "node_restore_report",
            image: globalThis.__bsStartImage,
            restore: globalThis.__bsSavestateRestored,
        });
        if (globalThis.__bsSavestateRestored?.kind === "restored") {
            // Sample on this thread before the first queued guest slice can run.
            receive({ type: "harness_rpc", cmd: "startImageProgress", id: BASELINE_RPC_ID, args: [] });
        }
    }
    parentPort.postMessage(message, transfer);
};
const receive = (data, ports = []) => {
    const event = new MessageEvent("message", { data, ports });
    globalThis.onmessage?.(event);
    listeners.dispatchEvent(event);
};
Object.assign(globalThis, {
    self: globalThis,
    location: new URL(asset, origin),
    crossOriginIsolated: true,
    // Chromium's scheduler.postTask yields to other host work. A self-rearming
    // Node MessageChannel can keep draining its own queue ahead of RPC input.
    scheduler: {
        postTask: callback => new Promise((resolve, reject) => setImmediate(() => {
            try { resolve(callback()); } catch (error) { reject(error); }
        })),
    },
    addEventListener: listeners.addEventListener.bind(listeners),
    removeEventListener: listeners.removeEventListener.bind(listeners),
    dispatchEvent: listeners.dispatchEvent.bind(listeners),
    postMessage: publish,
    requestAnimationFrame: f => setTimeout(() => f(performance.now()), 16),
    cancelAnimationFrame: clearTimeout,
    Worker: class extends EventTarget {
        constructor(url, options) {
            super();
            const childAsset = new URL(url, globalThis.location).pathname;
            this.node = new NodeWorker(new URL(import.meta.url), {
                workerData: { ...workerData, asset: childAsset, main: false },
                name: options?.name,
            });
            this.node.on("message", data => {
                const event = new MessageEvent("message", { data, ports: transferredPorts(data) });
                this.onmessage?.(event);
                this.dispatchEvent(event);
            });
            this.node.on("error", error => {
                const event = new Event("error");
                Object.assign(event, { error, message: error.message });
                this.onerror?.(event);
                this.dispatchEvent(event);
                console.error("Worker child:", error);
            });
        }
        postMessage(data, transfer) { this.node.postMessage(data, transfer); }
        terminate() { void this.node.terminate(); }
    },
});

function transferredPorts(data) {
    if (!data || typeof data !== "object") return [];
    return Object.values(data).filter(value => value instanceof MessagePort);
}

Object.defineProperties(navigator, {
    storage: { value: { getDirectory: async () => new DiskDirectory(storage),
        estimate: async () => ({ quota: Number.MAX_SAFE_INTEGER, usage: 0 }) } },
    hardwareConcurrency: { value: 2 },
});
const emulator = asset.includes("/emulator.worker-");
if (emulator || asset.includes("render-worker")) {
    const [{ create, globals }, { createCanvas, ImageData, DOMMatrix, loadImage }] = await Promise.all([
        import("webgpu"), import("@napi-rs/canvas"),
    ]);
    Object.assign(globalThis, globals, { ImageData, DOMMatrix, OffscreenCanvas: HeadlessCanvas });
    // The Node Dawn binding expects ordinary BufferSource in these methods. V8's
    // N-API pointer for a view into shared WASM memory is not suitable for Dawn.
    for (const name of ["writeTexture", "writeBuffer"]) {
        const write = GPUQueue.prototype[name];
        GPUQueue.prototype[name] = function (...args) {
            const index = name === "writeTexture" ? 1 : 2;
            const data = args[index];
            if (ArrayBuffer.isView(data) && data.buffer instanceof SharedArrayBuffer) {
                args[index] = data.slice();
            } else if (data instanceof SharedArrayBuffer) {
                args[index] = new Uint8Array(data).slice().buffer;
            }
            return write.apply(this, args);
        };
    }

    const writeTexture = GPUQueue.prototype.writeTexture;
    GPUQueue.prototype.copyExternalImageToTexture = function ({ source, origin = [], flipY = false }, dest, size) {
        const width = size.width ?? size[0];
        const height = size.height ?? size[1];
        const x = origin.x ?? origin[0] ?? 0;
        const y = origin.y ?? origin[1] ?? 0;
        const readable = source.getContext?.("2d");
        if (!readable) throw new TypeError("Unsupported headless image source");
        const rgba = readable.getImageData(x, y, width, height).data;
        const bytes = new Uint8Array(rgba.length);
        const bgra = dest.texture.format.startsWith("bgra");
        const stride = width * 4;
        for (let row = 0; row < height; row++) {
            const sourceRow = (flipY ? height - row - 1 : row) * stride;
            bytes.set(rgba.subarray(sourceRow, sourceRow + stride), row * stride);
        }
        if (bgra) {
            for (let i = 0; i < bytes.length; i += 4) {
                const red = bytes[i];
                bytes[i] = bytes[i + 2];
                bytes[i + 2] = red;
            }
        }
        return writeTexture.call(this, dest, bytes, { bytesPerRow: stride, rowsPerImage: height }, size);
    };
    Object.defineProperty(navigator, "gpu", { value: create([`backend=${gpuBackend}`]) });
    class TextureCanvasContext {
        constructor(canvas) { this.canvas = canvas; }
        configure(config) { this.config = config; }
        unconfigure() { this.config = null; }
        getCurrentTexture() {
            return this.config.device.createTexture({
                size: [this.canvas.width, this.canvas.height],
                format: this.config.format,
                usage: this.config.usage ?? GPUTextureUsage.RENDER_ATTACHMENT,
                viewFormats: this.config.viewFormats ?? [],
            });
        }
    }
    function HeadlessCanvas(width, height) {
        const canvas = createCanvas(width, height);
        const getContext = canvas.getContext.bind(canvas);
        const gpu = new TextureCanvasContext(canvas);
        canvas.getContext = (kind, options) => kind === "webgpu" ? gpu : getContext(kind, options);
        canvas.transferToImageBitmap = () => canvas;
        canvas.convertToBlob = async () => new Blob([canvas.toBuffer("image/png")], { type: "image/png" });
        return canvas;
    }
    globalThis.createImageBitmap = async input => {
        if (input instanceof Blob) return loadImage(Buffer.from(await input.arrayBuffer()));
        if (input instanceof ImageData) {
            const target = createCanvas(input.width, input.height);
            target.getContext("2d").putImageData(input, 0, 0);
            return target;
        }
        return input;
    };
    // FontFace is host-only. Draw text with the software canvas's installed fallback fonts.
    globalThis.FontFace = class {
        constructor(family) { this.family = family; }
        async load() { return this; }
    };
    globalThis.fonts = new Set();
}
if (emulator && !main) {
    // ChildSessionTransport receives the foreground port directly. Recreate the
    // canvas on its owner thread because Node cannot transfer an OffscreenCanvas.
    const descriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
    Object.defineProperty(MessagePort.prototype, "onmessage", {
        ...descriptor,
        set(fn) {
            descriptor.set.call(this, typeof fn !== "function" ? fn : event => {
                if (event.data?.type === "child_surface") event.data.canvas = new OffscreenCanvas(640, 480);
                fn(event);
            });
        },
    });
}

const mailbox = [];
let booted = false;
function deliver(data) {
    if (data?.type === "init" && main) data.canvas = new OffscreenCanvas(640, 480);
    receive(data, transferredPorts(data));
}
parentPort.on("message", data => {
    if (booted) deliver(data);
    else mailbox.push(data);
});
await import(pathToFileURL(within(dist, asset.replace(/^\//, ""))).href);
booted = true;
for (const data of mailbox) deliver(data);
parentPort.postMessage({ type: "node_worker_loaded" });
