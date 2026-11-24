import { RootNetworkNamespace } from "../../src/worker/core/network-namespace";
import { LanNetwork } from "../../src/worker/net/lan-network";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { Msvcrt } from "../../src/worker/modules/msvcrt";
import { createWsaActorTable } from "../../src/worker/modules/wsa-actor-table";
import { makeNetworkSocketExports } from "../../src/worker/modules/wsa-network-api";
import { ipv4Address, WSA } from "../../src/worker/modules/wsa-network";
import { createOpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createStateExports } from "../../src/worker/modules/opengl32/state";
import { createTextureExports } from "../../src/worker/modules/opengl32/texture";
import { GL_BGRA, GL_RGBA, GL_TEXTURE_2D, GL_UNSIGNED_BYTE } from "../../src/worker/modules/opengl32/constants";

const mem = new Uint8Array(new SharedArrayBuffer(0x40000));
const view = new DataView(mem.buffer);
Mem.bind(() => mem, (ptr, length) => ptr >= 0 && ptr + length <= mem.length);
const frame = {} as never;

function measure(name: string, count: number, run: (count: number) => void, warmup = Math.min(10000, count)): void {
    run(warmup);
    const samples = Array.from({ length: 7 }, () => {
        const start = performance.now();
        run(count);
        return (performance.now() - start) * 1000 / count;
    }).sort((a, b) => a - b);
    console.log(name, samples.map(value => value.toFixed(3)).join(" "), "µs/call");
}

const crt = new Msvcrt();
Object.assign(crt, { registerDataExports() {} });
let next = 0x1000;
crt.initialize({
    resetGeneration: 0, environment: new Map(),
    memory: { alloc: (size: number) => { const ptr = next; next += size; return ptr; } },
    v86: { cpu: { wasm_memory: new WebAssembly.Memory({ initial: 1 }) } },
} as never);
const strings = ["0.125", "  -1.625e+12", "2.2250738585072014e-308", "-0", "14.2323232suffix"];
const crtArgs = strings.map((value, i) => {
    const ptr = 0x18000 + 256 * i;
    mem.set(new TextEncoder().encode(value), ptr);
    return [ptr, 0x19000];
});
for (const name of ["atof", "strtod"]) {
    const impl = crt.exports[name]!;
    measure(name, 200000, count => {
        for (let i = 0; i < count; i++) impl(frame, mem, crtArgs[i % crtArgs.length]!);
    });
}

const ctx = createOpenGLContext({ getCurrentMemory: () => mem } as never);
const gl = { ...createStateExports(ctx), ...createTextureExports(ctx) };
gl.glTexImage2D!(frame, mem, [GL_TEXTURE_2D, 0, GL_RGBA, 256, 256, 0, GL_RGBA, GL_UNSIGNED_BYTE, 0]);
mem.fill(91, 0x20000, 0x24000);
for (const [name, format, width, height] of [
    ["RGBA 64×64", GL_RGBA, 64, 64],
    ["BGRA 64×64", GL_BGRA, 64, 64],
    ["RGBA 4×4", GL_RGBA, 4, 4],
] as const) {
    const args = [GL_TEXTURE_2D, 0, 4, 8, width, height, format, GL_UNSIGNED_BYTE, 0x20000];
    measure("glTexSubImage2D " + name, 30000, count => {
        for (let i = 0; i < count; i++) gl.glTexSubImage2D!(frame, mem, args);
    });
}
const viewports = [[0, 0, 800, 600], [0, 0, 640, 480]];
for (const alternating of [false, true]) {
    const name = "glViewport " + (alternating ? "alternating" : "repeated");
    measure(name, 1024000, count => {
        for (let i = 0; i < count; i++) {
            if ((i & 255) === 0) ctx.commands.reset();
            gl.glViewport!(frame, mem, viewports[alternating ? i & 1 : 0]!);
        }
    });
    console.log(name + " commands in final batch", ctx.commands.count);
}

const network = new LanNetwork();
const root = new RootNetworkNamespace(network, 16);
const boot = root.socketActorClient();
const table = createWsaActorTable(network, boot);
let error = 0;
const sockets = makeNetworkSocketExports(table, value => { error = value; }, { started: true }, () => 0);
const recv = sockets.recvfrom!;
const dst = ipv4Address(Uint8Array.of(127, 0, 0, 1), 6218);
try {
    const receiver = table.socket(2), sender = table.socket(2);
    table.bind(receiver, dst);
    table.setNonBlocking(receiver, true);
    const args = [receiver, 0x1a000, 1400, 0, 0x1a600, 0x1a620];
    view.setUint32(args[5]!, 16, true);
    measure("recvfrom empty actor UDP", 400, count => {
        for (let i = 0; i < count; i++) {
            if (recv(frame, mem, args) !== -1 || error !== WSA.EWOULDBLOCK) throw new Error("Expected WSAEWOULDBLOCK");
        }
    });

    const realWait = Atomics.wait;
    const postMessage = boot.port.postMessage.bind(boot.port);
    let waits = 0, requests = 0, waitMs = 0;
    const commands = new Map<string, number>();
    try {
        boot.port.postMessage = ((...args: Parameters<typeof postMessage>) => {
            requests++;
            const command = args[0].command;
            commands.set(command, (commands.get(command) ?? 0) + 1);
            return postMessage(...args);
        }) as typeof postMessage;
        Atomics.wait = ((array: Int32Array, index: number, value: number, timeout?: number) => {
            waits++;
            const start = performance.now();
            const result = realWait(array, index, value, timeout);
            waitMs += performance.now() - start;
            return result;
        }) as typeof Atomics.wait;
        const count = 400, start = performance.now();
        for (let i = 0; i < count; i++) recv(frame, mem, args);
        console.log("recvfrom empty instrumentation", { requests, waits, waitMs, totalMs: performance.now() - start, count, commands: Object.fromEntries(commands) });
    } finally {
        Atomics.wait = realWait;
        boot.port.postMessage = postMessage;
    }

    const payload = new Uint8Array(64).fill(0x5a), count = 100, receiveSamples: number[] = [], loopbackSamples: number[] = [];
    let immediate = 0;
    for (let i = 0; i < count; i++) {
        const sent = performance.now();
        table.send(sender, payload, dst);
        let start = performance.now();
        let result = recv(frame, mem, args);
        if (result === payload.length) immediate++;
        else {
            const deadline = performance.now() + 2000;
            do {
                await Bun.sleep(1);
                start = performance.now();
                result = recv(frame, mem, args);
                if (performance.now() > deadline) throw new Error("Loopback delivery timed out");
            } while (result === -1 && error === WSA.EWOULDBLOCK);
        }
        if (result !== payload.length || mem[args[1]!] !== 0x5a) throw new Error("Wrong loopback payload");
        const now = performance.now();
        receiveSamples.push((now - start) * 1000);
        loopbackSamples.push((now - sent) * 1000);
    }
    const median = (samples: number[]) => samples.sort((a, b) => a - b)[count / 2];
    console.log("recvfrom loopback UDP64", { receiveMedianUs: median(receiveSamples), loopbackMedianUs: median(loopbackSamples), immediate, count });
} finally {
    table.reset();
    await root.close();
}
