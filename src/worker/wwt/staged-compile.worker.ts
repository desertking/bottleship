import { WwtCompiler } from "./translator";

/** @transient(single staged-translation worker, terminated with the startup controller) */
let compiler: Promise<WwtCompiler> | undefined;

self.onmessage = async ({ data }: MessageEvent<{
    url: string; address: number; bytes: Uint8Array; ramSize: number;
}>) => {
    const { url, address, bytes, ramSize } = data;
    try {
        const translator = await (compiler ??= WwtCompiler.load(url, false));
        const code = translator.translate(bytes, address, [], ramSize, false, 0, true);
        const module = await WebAssembly.compile(code);
        self.postMessage({ address, bytes, module });
    } catch {
        self.postMessage({ address });
    }
};
