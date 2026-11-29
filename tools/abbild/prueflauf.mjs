import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { readdirSync, writeSync } from "node:fs";
import { join } from "node:path";

const config = JSON.parse(process.argv[2]);
const assets = readdirSync(join(config.dist, "assets")).filter(name => /^emulator\.worker-.*\.js$/.test(name));
if (assets.length !== 1) throw new Error("Expected one built emulator worker in dist/assets");
const worker = new Worker(new URL("./worker-host.mjs", import.meta.url), {
    workerData: { ...config, main: true, asset: "/assets/" + assets[0] },
    stdout: true, stderr: true,
});
let failure, loaded = false, running = false, lastPhase = "";
const started = performance.now();
const pending = new Map();
let endpoint = worker;
let childReady = false, rootRestore, rootBaseline;
let id = 0;
const details = {};
function fail(reason) { failure ??= String(reason); }
for (const stream of [worker.stdout, worker.stderr]) {
    let tail = "";
    stream.setEncoding("utf8");
    stream.on("data", part => {
        process.stderr.write(part);
        const lines = (tail + part).split("\n");
        tail = lines.pop();
        const guard = lines.find(line => /\[(?:STACK-GUARD|TICK-HOOK|WWT-GUARD|EXEC-GUARD)\]|Worker child:/.test(line));
        if (guard) fail(guard);
    });
}
worker.on("error", error => fail(error.stack ?? error));
worker.on("exit", code => fail(`Worker exited (${code})`));
worker.on("message", message => receive(message, worker));
function receive(message, source) {
    switch (message.type) {
        case "node_worker_loaded": loaded = true; break;
        case "node_restore_report": rootRestore = [message.image, message.restore]; break;
        case "node_restore_baseline": rootBaseline = message.progress; break;
        case "cpu_backend_ready":
            if (message.backend !== "wwt") fail("Candidate did not start the WWT CPU");
            break;
        case "loading_progress":
            if (message.phase !== lastPhase) console.error("Phase:", message.phase);
            lastPhase = message.phase;
            if (lastPhase === "done") running = true;
            break;
        case "error": case "wasm_trap":
            fail(message.message ?? JSON.stringify(message));
            break;
        case "process_exit":
            if (source === endpoint && !message.broker) fail(message.fault?.reason ?? `Guest exited (${message.exitCode})`);
            break;
        case "start_image_failed": fail(message.reason); break;
        case "harness_event":
            if (message.event === "fault" && message.data?.reason) fail(message.data.reason);
            break;
        case "harness_reply": {
            const accept = pending.get(message.id);
            if (accept) {
                pending.delete(message.id);
                accept(message);
            }
            break;
        }
        case "network_consent_request":
            source.postMessage({ type: "network_consent_result", id: message.id, granted: false });
            break;
        case "audio_play": case "audio_play_encoded":
            source.postMessage({ type: "audio_started", id: message.id });
            break;
        case "child_session":
            endpoint = message.port;
            childReady = false;
            endpoint.on("message", data => receive(data, message.port));
            endpoint.postMessage({ type: "child_surface", inputBuffer: new SharedArrayBuffer(4096) });
            break;
        case "child_surface_ready":
            childReady = true;
            break;
    }
}

async function waitFor(test, label, limit = config.timeout * 1000) {
    const deadline = performance.now() + limit;
    while (performance.now() < deadline) {
        if (failure) throw new Error(failure);
        if (test()) return;
        await delay(50);
    }
    throw new Error(`Timeout: ${label} (phase: ${lastPhase || "initialization"})`);
}
async function rpcTo(target, cmd, ...args) {
    const token = ++id;
    let reply;
    pending.set(token, message => { reply = message; });
    target.postMessage({ type: "harness_rpc", id: token, cmd, args });
    try {
        await waitFor(() => reply, cmd, 20_000);
        if (!reply.ok) throw new Error(reply.error?.message ?? cmd);
        return reply.result;
    } finally {
        pending.delete(token);
    }
}
const rpc = (cmd, ...args) => rpcTo(endpoint, cmd, ...args);
const sample = () => rpc("startImageProgress");

async function restoreReport() {
    if (endpoint === worker) return rootRestore ?? [null, null];
    await waitFor(() => childReady, "child restore");
    return Promise.all([rpc("startImageStatus"), rpc("savestateLastLoad")]);
}
const counterDelta = (a, b) => ((b ?? 0) - (a ?? 0)) >>> 0;

try {
    await waitFor(() => loaded, "worker import");
    worker.postMessage({ type: "set_cpu_backend", backend: "wwt" });
    worker.postMessage({ type: "set_network_consent", mode: "ask" });
    worker.postMessage({ type: "set_debug_flag", key: "__savestates", value: true });
    worker.postMessage({ type: "set_debug_flag", key: "__startImage", value: true });
    worker.postMessage({ type: "init", gameBase: config.gameBase, inputBuffer: new SharedArrayBuffer(4096) });
    worker.postMessage({ type: "load_bundle", url: config.wgb, wwtWarm: config.warm, io: { mode: "stream" } });
    await waitFor(() => running, "restore");
    let [image, restore] = await restoreReport();
    if (endpoint === worker && image?.kind === "none") {
        try {
            await waitFor(() => endpoint !== worker, "child session", config.childWait * 1000);
            [image, restore] = await restoreReport();
        } catch (error) {
            if (failure) throw error;
        }
    }
    details.image = image;
    details.restore = restore;
    if (image?.kind !== "staged" || restore?.kind !== "restored" || !restore.participants) {
        throw new Error(restore?.error ?? image?.reason ?? "Start image was not restored");
    }
    const before = endpoint === worker && rootBaseline ? rootBaseline : await sample();
    let instructions = 0, presents = 0, rendererFrames = 0, previous = before;
    const end = performance.now() + config.seconds * 1000;
    do {
        await delay(220);
        const now = await sample();
        instructions += now.instructions == null ? 0 : counterDelta(previous.instructions, now.instructions);
        presents += now.presents == null ? 0 : counterDelta(previous.presents, now.presents);
        if (now.renderer === previous.renderer || previous.rendererFrames == null) {
            rendererFrames += Math.max(0, (now.rendererFrames ?? 0) - (previous.rendererFrames ?? 0));
        }
        previous = now;
    } while (config.frames ? Math.max(presents, rendererFrames) < config.frames && performance.now() < end : performance.now() < end);
    Object.assign(details, { instructions, presents, rendererFrames });
    const report = await rpc("report");
    if (report.crash || report.stackGuardViolations?.length) throw new Error(report.crash?.reason ?? report.stackGuardViolations[0]);
    const frames = Math.max(presents, rendererFrames);
    if (config.frames ? frames < config.frames : !frames && instructions < 32) {
        throw new Error("No required guest progress");
    }
    if (config.checksum) details.checksum = await rpc("screenRegionHash", { x: 0, y: 0, w: 16384, h: 16384 });
    // Pause guest CPU work while the real loader finishes reading and compiling
    // the package. The foreground sample above runs concurrently with warmup.
    if (endpoint !== worker) await rpc("pause");
    await rpcTo(worker, "pause");
    let warm = (await rpcTo(worker, "wwtJitStats"))?.warmPackage;
    const warmDeadline = started + config.timeout * 1000 - 2000;
    while (warm?.demandPending && performance.now() < warmDeadline) {
        await delay(250);
        warm = (await rpcTo(worker, "wwtJitStats"))?.warmPackage;
    }
    details.warm = warm;
    if (!warm?.manifestLoaded || warm.errors || warm.demandPending) {
        throw new Error("Warm package missing, invalid or incomplete");
    }
    if (failure) throw new Error(failure);
    finish({ ok: true, ...details });
} catch (error) {
    writeSync(2, String(error.stack ?? error) + "\n");
    finish({ ok: false, error: error.message, phase: lastPhase, ...details });
}

function finish(result) {
    // Each game owns this whole process. Forcibly terminating a JS worker can
    // race Dawn teardown against its native GPU threads.
    writeSync(1, "AB2_RESULT " + JSON.stringify(result) + "\n");
    process.kill(process.pid, "SIGTERM");
}
