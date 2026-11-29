import { createV2Lane, type V2RenderTask } from "./v2-render-lane";

type Request =
    | { module: WebAssembly.Module; relaxed: boolean; limit: number; output: SharedArrayBuffer; queue: Int32Array }
    | { task: V2RenderTask; sequence: number };
const worker = self as unknown as { onmessage: (event: MessageEvent<Request>) => void;
    postMessage: (data: unknown) => void };
let lane: Awaited<ReturnType<typeof createV2Lane>> | undefined;
let mailbox: { output: Uint8Array<SharedArrayBuffer>; queue: Int32Array } | undefined;

worker.onmessage = async ({ data }) => {
    try {
        if ("module" in data) {
            lane = await createV2Lane(data.module, data.relaxed, data.limit);
            mailbox = { output: new Uint8Array(data.output), queue: data.queue };
            worker.postMessage({ ready: true });
            return;
        }
        if (!lane || !mailbox) throw new Error("V2 worker is starting");
        const { output, queue } = mailbox;
        if (Atomics.load(queue, 0) !== data.sequence || Atomics.load(queue, 1) === data.sequence) {
            throw new Error("Unexpected V2 worker request");
        }
        const result = lane.run(data.task);
        output.set(result.state);
        for (const [index, slice] of result.slices.entries()) {
            output.set(slice.bytes, data.task.slices[index].bytes.byteOffset);
        }
        Atomics.store(queue, 1, data.sequence);
        worker.postMessage({ sequence: data.sequence, cpuMs: result.cpuMs });
    } catch (error) {
        worker.postMessage({ error: String(error) });
    }
};
