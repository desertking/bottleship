/** Offline cost triage only; does not predict game FPS or Chrome behavior. */
import { createOpenGLContext } from "../src/worker/modules/opengl32/context";
import { createContextBufferExports, captureArrayBuffer } from "../src/worker/modules/opengl32/buffer-context";
import { gatherVertices } from "../src/worker/modules/opengl32/client-arrays";
import { tryCopyRawBufferGather, storeRawBufferGather, getRawBufferGatherDiagnostics } from "../src/worker/modules/opengl32/buffer-gather-cache";
import { GL_FLOAT, GL_UNSIGNED_BYTE } from "../src/worker/modules/opengl32/constants";

function fixture(count: number) {
    const mem = new Uint8Array(count * 64 + 4096);
    const dv = new DataView(mem.buffer);
    for (let i = 4096; i + 4 <= mem.length; i += 4) dv.setFloat32(i, (i % 173) / 19, true);
    const process: any = { getCurrentMemory: () => mem, memory: { alloc: () => 2048, free() {} } };
    const ctx = createOpenGLContext(process);
    const exports = createContextBufferExports(ctx);
    exports.glBindBuffer(null as any, mem, [0x8892, 1]);
    exports.glBufferData(null as any, mem, [0x8892, count * 64, 4096, 0x88e4]);
    const arrays = [ctx.vertexArray, ctx.colorArray, ctx.normalArray, ...ctx.texCoordArrays];
    const sizes = [3, 4, 3, 2, 3], offsets = [8, 56, 20, 0, 32];
    arrays.forEach((a, slot) => {
        a.enabled = true; a.size = sizes[slot]; a.stride = 64;
        a.type = slot === 1 ? GL_UNSIGNED_BYTE : GL_FLOAT; a.pointer = offsets[slot];
        captureArrayBuffer(ctx, slot);
    });
    const idx = Uint32Array.from({ length: count }, (_, i) => i);
    const out = new Float32Array(count * 18);
    return { ctx, exports, mem, idx, out };
}
const flags = globalThis as any;
flags.__openglVboGatherCache = true;
flags.__openglVboCensus = false;
const reports: any[] = [];
for (const count of [128, 512, 2048, 8192]) {
    for (const missEvery of [0, 8, 1]) {
        const f = fixture(count);
        const run = (cached: boolean, n: number) => {
            const started = performance.now();
            for (let i = 0; i < n; i++) {
                if (missEvery && i % missEvery === 0) {
                    f.exports.glBufferSubData(null as any, f.mem, [0x8892, 0, 4, 4096]);
                }
                if (!cached || !tryCopyRawBufferGather(f.ctx, 0, count, f.out, 0)) {
                    gatherVertices(f.ctx, f.idx, count, f.out, 0, true);
                    if (cached) storeRawBufferGather(f.ctx, f.out, 0, count);
                }
            }
            return performance.now() - started;
        };
        run(false, 128); run(true, 128);
        const n = Math.max(256, Math.floor(2_000_000 / count));
        const arms = [false, true, true, false].map(cached => ({ cached, ms: run(cached, n) }));
        reports.push({ count, missEvery, iterations: n, arms,
            diagnostics: getRawBufferGatherDiagnostics(f.ctx), outputBits: new Uint32Array(f.out.buffer)[0] });
    }
}
console.log(JSON.stringify({ kind: "offline triage, no game/Chrome FPS claim", node: process.version,
    v8: process.versions.v8, reports }, null, 2));
