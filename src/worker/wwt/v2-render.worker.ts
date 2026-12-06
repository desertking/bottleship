import { createV2Lane, type V2RenderTask } from "./v2-render-lane";

type Request =
    | { module: WebAssembly.Module; relaxed: boolean; compactX87Compare: boolean; limit: number; output: SharedArrayBuffer; queue: Int32Array }
    | { task: V2RenderTask; sequence: number };
const worker = self as unknown as { onmessage: (event: MessageEvent<Request>) => void;
    postMessage: (data: unknown) => void };
// @transient(compiler and private memory owned by the render worker lifetime)
let lane: Awaited<ReturnType<typeof createV2Lane>> | undefined;
// @transient(shared transport owned by the render worker lifetime)
let mailbox: { output: Uint8Array<SharedArrayBuffer>; queue: Int32Array } | undefined;

worker.onmessage = async ({ data }) => {
    try {
        if ("module" in data) {
            lane = await createV2Lane(data.module, data.relaxed, data.limit, data.compactX87Compare);
            mailbox = { output: new Uint8Array(data.output), queue: data.queue };
            worker.postMessage({ ready: true });
            return;
        }
        if (!lane || !mailbox) throw new Error("V2 worker is starting");
        const { output, queue } = mailbox;
        if (Atomics.load(queue, 0) !== data.sequence || Atomics.load(queue, 1) === data.sequence) {
            throw new Error("Unexpected V2 worker request");
        }
        const result = lane.run(data.task, output);
        Atomics.store(queue, 1, data.sequence);
        worker.postMessage({ sequence: data.sequence, cpuMs: result.cpuMs });
    } catch (error) {
        worker.postMessage({ error: String(error) });
    }
};
