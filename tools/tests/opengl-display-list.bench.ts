import { CI_FLAGS, DF_GPU_LIGHTING } from "../../src/worker/modules/opengl32/context";
import { OpenGL32 } from "../../src/worker/modules/opengl32";

const mem = new Uint8Array(4096);
const gl = new OpenGL32();
gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
const ctx = gl.getContext()!;
const gpuLighting = process.argv.includes("--gpu-lighting");
if (gpuLighting) ctx.executor = { supportsGpuLighting: () => true } as typeof ctx.executor;
const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
const float = new Float32Array(1);
const uint = new Uint32Array(float.buffer);
const bits = (value: number) => { float[0] = value; return uint[0]; };
const ids = { parent: 1, mesh: 2 };
const material = new Float32Array(mem.buffer, 256, 4);
material.set([0.6, 0.4, 0.2, 1]);

call("glNewList", ids.mesh, 0x1300);
call("glEnable", 0x0b50);
call("glEnable", 0x4000);
call("glMaterialfv", 0x0408, 0x1201, 256);
call("glBegin", 4);
for (let i = 0; i < 500; i++) {
    const x = (i % 25) / 25;
    const y = Math.floor(i / 25) / 20;
    call("glNormal3f", bits(i % 2 ? 0.2 : 0), bits(0), bits(1));
    call("glVertex3f", bits(x), bits(y), bits(0));
    call("glVertex3f", bits(x + 0.03), bits(y), bits(0));
    call("glVertex3f", bits(x), bits(y + 0.03), bits(0));
}
call("glEnd");
call("glEndList");
call("glNewList", ids.parent, 0x1300);
call("glCallList", ids.mesh);
if (ctx.compilingCommands.length === 0) {
    ctx.compilingCommands.push({ fn: "glCallList", args: [ids.mesh] });
}
call("glEndList");

const callsPerBatch = 225;
const reset = () => {
    ctx.vertArena.reset();
    ctx.commands.reset();
    ctx.frameSnapshot.vertexCount = 0;
    ctx.frameSnapshot.drawCalls = 0;
};
const batch = () => {
    reset();
    const start = performance.now();
    for (let i = 0; i < callsPerBatch; i++) {
        call("glTranslatef", bits((i % 3) * 0.01), 0, 0);
        call("glCallList", ids.parent);
        call("glTranslatef", bits(-(i % 3) * 0.01), 0, 0);
    }
    const elapsed = performance.now() - start;
    if (ctx.frameSnapshot.vertexCount !== callsPerBatch * 1500) throw new Error("Unexpected vertex count");
    if (Boolean(ctx.commands.i32[CI_FLAGS] & DF_GPU_LIGHTING) !== gpuLighting || ctx.commands.count !== 1) {
        throw new Error("Unexpected lighting path or draw count");
    }
    return elapsed / callsPerBatch;
};

for (let i = 0; i < 8; i++) batch();
const samples = Array.from({ length: 15 }, batch).sort((a, b) => a - b);
console.log(`${gpuLighting ? "GPU" : "CPU"} lighting: median ${samples[7].toFixed(4)} ms/call (min ${samples[0].toFixed(4)}, max ${samples[14].toFixed(4)})`);

const counts: Record<string, number> = {};
let endTime = 0;
for (const name of ["glCallList", "glBegin", "glEnd", "glNormal3f", "glVertex3f", "glMaterialfv"]) {
    const impl = gl.exports[name];
    gl.exports[name] = (...args) => {
        counts[name] = (counts[name] ?? 0) + 1;
        if (name !== "glEnd") return impl(...args);
        const start = performance.now();
        try { return impl(...args); } finally { endTime += performance.now() - start; }
    };
}
batch();
console.log(JSON.stringify({
    counts,
    endMsPerCall: endTime / callsPerBatch,
    drawCommands: ctx.frameSnapshot.drawCalls,
    arenaBytes: ctx.vertArena.used * 4,
    lightingBytes: ctx.commands.lightingUsed * 4,
}));
