/**
 * Offline game startup comparison. Use one Chromium with cold contexts, a
 * local production preview, and the same WGB/foreign pack in both arms.
 */
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const [localUrl, bundlePath, foreignKey, ...arms] = process.argv.slice(2);
const origin = new URL(localUrl).origin;
if (!["127.0.0.1", "localhost"].includes(new URL(origin).hostname)
    || !bundlePath?.startsWith("/") || !/^[0-9a-f]{16}$/.test(foreignKey ?? "")
    || !arms.length || arms.some(arm => arm !== "off" && arm !== "on")) {
    throw new Error("usage: PLAYWRIGHT_MODULE=path CHROMIUM=path node bench-page-seed.mjs LOCAL_ORIGIN /lab/game.wgb FOREIGN_KEY off on on off");
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM,
    args: ["--mute-audio", "--enable-unsafe-webgpu", "--use-angle=swiftshader", "--autoplay-policy=no-user-gesture-required",
        "--enable-unsafe-swiftshader", "--use-vulkan=swiftshader", "--enable-features=Vulkan",
        "--disable-background-timer-throttling"],
});
const bundle = new URL(bundlePath, origin).href;
const base = new URL(".", bundle).href;
const durationMs = Number(process.env.BENCH_DURATION_MS ?? 30_000);
const frameLimitMs = 100;
const windowMs = 1000;

function steadyAt(frames, minimumFps) {
    for (let i = 0; i < frames.length; i++) {
        let end = i + 1;
        while (end < frames.length && frames[end] - frames[end - 1] <= frameLimitMs) {
            const elapsed = frames[end] - frames[i];
            if (elapsed >= windowMs) {
                if ((end - i) * 1000 / elapsed >= minimumFps) return frames[end];
                break;
            }
            end++;
        }
    }
    return null;
}

async function run(arm) {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
    try {
        const requests = [];
        context.on("response", response => {
            if (response.url().includes("/aot/")) requests.push([new URL(response.url()).pathname, response.status()]);
        });
        await context.route("**/*", async route => {
            const url = route.request().url();
            if (new URL(url).origin !== origin) return route.abort();
            if (url === base + "deployment.json") return route.fulfill({ json: { aotPageSeed: arm === "on" } });
            if (url.endsWith(".bsaot") && !url.endsWith(`/${foreignKey}.bsaot`)) return route.fulfill({ status: 404 });
            return route.continue();
        });
        await context.addInitScript(({ base, bundle }) => {
            window.__bsGameBase = base;
            window.bench = {};
            const NativeWorker = window.Worker;
            window.Worker = class extends NativeWorker {
                constructor(url, options) {
                    super(url, options);
                    if (!String(url).includes("emulator.worker")) return;
                    this.addEventListener("message", ({ data }) => {
                        if (data.type === "error") window.bench.error = data.message;
                        if (data.type === "first_present") window.bench.first = performance.now();
                        if (data.type === "loading_progress" && data.phase === "done") window.bench.done = performance.now();
                    });
                    // Use the normal pending-bundle path so v86 starts with the WGB's
                    // RAM size and does not first allocate the generic dev instance.
                    window.bench.start = performance.now();
                    this.postMessage({ type: "load_bundle", url: bundle });
                }
            };
        }, { base, bundle });

        const page = await context.newPage();
        let failOnCrash;
        const crashed = new Promise((_, reject) => { failOnCrash = reject; });
        void crashed.catch(() => {});
        page.once("crash", () => failOnCrash(new Error("renderer crashed")));
        const orCrash = pending => Promise.race([pending, crashed]);
        page.on("pageerror", error => console.error(`${arm}: ${error.message}`));
        page.on("console", message => {
            if (message.type() === "error" || /\[BOOT\]|RAM from manifest/.test(message.text())) {
                console.error(`${arm}: ${message.text().slice(0, 600)}`);
            }
        });
        await page.goto(origin + "/?game=dev");
        await page.waitForFunction(() => window.__BS__?.harness && window.bench?.start !== undefined, null, { timeout: 30_000 });
        const rpc = (code) => orCrash(page.evaluate(async (code) => {
            const run = await window.__BS__.harness.__runSteps([{ cmd: "evalWorker", args: [code] }]);
            const result = run.steps[0];
            if (!result?.ok) throw new Error(JSON.stringify(result?.error ?? run));
            return result.result;
        }, code));
        await rpc(`
            state.frames = [];
            state.observer = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    if (entry.name === "bottleship.flip") state.frames.push(performance.timeOrigin + entry.startTime);
                }
            });
            state.observer.observe({ type: "mark", buffered: true });
            return true;
        `);
        await orCrash(page.waitForFunction(() => window.bench.done !== undefined || window.bench.error, null, { timeout: 75_000 }));
        const bootError = await page.evaluate(() => window.bench.error);
        if (bootError) throw new Error(bootError);
        const ended = Date.now() + durationMs;
        await orCrash(delay(1000));
        const atStart = await rpc(`return { boot: await dbg.aot("bootStats"), seed: await dbg.aot("seedStatus") };`);
        console.error(`${arm}: early ${JSON.stringify(atStart)}`);
        if (process.env.BENCH_ENTER === "1") {
            while (Date.now() + 3000 < ended) {
                await orCrash(delay(3000));
                await orCrash(page.keyboard.press("Enter"));
            }
        }
        await orCrash(delay(Math.max(0, ended - Date.now())));
        const result = await rpc(`
            state.observer.disconnect();
            return {
                frames: state.frames,
                boot: await dbg.aot("bootStats"),
                seed: await dbg.aot("seedStatus"),
                compile: await dbg.aot("compileStats"),
                version: await dbg.aot("version"),
            };
        `);
        const timing = await page.evaluate(() => ({
            start: performance.timeOrigin + window.bench.start,
            done: window.bench.done - window.bench.start,
            first: window.bench.first === undefined ? null : window.bench.first - window.bench.start,
        }));
        const steady = steadyAt(result.frames, 24);
        const playable = steadyAt(result.frames, 15);
        const steadyMs = steady === null ? null : steady - timing.start;
        const sustained15Ms = playable === null ? null : playable - timing.start;
        const frameCount = result.frames.length;
        delete result.frames;
        return { arm, doneMs: timing.done, firstMs: timing.first, steadyMs, sustained15Ms, frameCount, ...result, requests };
    } finally {
        await context.close();
    }
}

try {
    for (const arm of arms) {
        try {
            console.log(JSON.stringify(await run(arm)));
        } catch (error) {
            console.error(`${arm}: ${error.message}`);
            process.exitCode = 1;
        }
    }
} finally {
    await browser.close();
}
