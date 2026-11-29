import { WwtCompiler } from "./translator";

/** @transient(single staged-translation worker, terminated with the startup controller) */
let compiler: Promise<WwtCompiler> | undefined;

const scheduler = (self as typeof self & {
    scheduler?: { postTask<T>(task: () => Promise<T>, options: { priority: "background" }): Promise<T> };
}).scheduler;

self.onmessage = async ({ data }: MessageEvent<{
    url: string; address: number; bytes: Uint8Array; ramSize: number; relaxedX87: boolean;
}>) => {
    const { url, address, bytes, ramSize, relaxedX87 } = data;
    try {
        const translator = await (compiler ??= WwtCompiler.load(url, false, false, relaxedX87));
        const compile = () => WebAssembly.compile(translator.translate(bytes, address, [], ramSize, false, 0, true));
        const module = await (scheduler ? scheduler.postTask(compile, { priority: "background" }) : compile());
        self.postMessage({ address, bytes, module });
    } catch {
        self.postMessage({ address });
    }
};
