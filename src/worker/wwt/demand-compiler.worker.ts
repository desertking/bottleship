import type { DemandCompileJob, DemandCompileResult } from "./demand-compiler";
import { WwtCompiler } from "./translator";
import { warmModule } from "./wasm-warm";

// @transient(worker-local translator for the current emulation session)
let compiler: WwtCompiler;

self.onmessage = ({ data }: MessageEvent<DemandCompileJob | {
    module: WebAssembly.Module; relaxedX87: boolean; compactX87Compare: boolean;
}>) => {
    if ("module" in data) {
        compiler = WwtCompiler.fromAbi11Module(data.module, "", undefined, data.relaxedX87, data.compactX87Compare);
        return;
    }
    const started = performance.now();
    let result: DemandCompileResult;
    try {
        const wasm = data.wasm ?? compiler.translate(data.code, data.address, data.known, data.guestLimit, false, data.opt,
            false, false, data.calls ?? []);
        const translated = performance.now();
        const module = new WebAssembly.Module(wasm);
        warmModule(module, wasm);
        result = { module, translateMs: translated - started, compileMs: performance.now() - translated };
    } catch {
        result = {};
    }
    self.postMessage(result);
};
