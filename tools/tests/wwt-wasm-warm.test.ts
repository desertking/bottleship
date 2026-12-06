import { expect, test } from "bun:test";
import { warmModule } from "../../src/worker/wwt/wasm-warm";
import { WwtCompiler } from "../../src/worker/wwt/translator";

test("warming a translated module calls its functions against scratch imports only", async () => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const code = Uint8Array.of(0x85, 0xc9, 0x74, 0x03, 0x49, 0x75, 0xfd, 0x8b, 0x01, 0xc3);
    for (const opt of [0, 1]) {
        const wasm = compiler.translate(code, 0x20000, [0x20004], 64 << 20, false, opt);
        const module = new WebAssembly.Module(wasm);
        expect(warmModule(module, wasm)).toBeGreaterThan(0);
    }
});
