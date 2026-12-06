import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [browser, entry = "bench.ts"] = process.argv.slice(2);
if (!browser) throw new Error("Pass the path to a Chromium executable");
const built = await Bun.build({ entrypoints: [join(import.meta.dir, entry)], target: "browser", define: { "import.meta.env": "{}", "import.meta.glob": "(() => ({}))" } });
if (!built.success) throw new Error(built.logs.join("\n"));

const { promise, resolve } = Promise.withResolvers<string>();
const isolation = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
};
const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/bench.js") return new Response(built.outputs[0], { headers: { ...isolation, "Content-Type": "text/javascript" } });
        if (path === "/result" && request.method === "POST") {
            resolve(await request.text());
            return new Response(null, { status: 204 });
        }
        return new Response(`<script>
            const report = error => fetch("/result", { method: "POST", body: JSON.stringify({ error: String(error), stack: error?.stack }) });
            import("/bench.js").catch(report);
            </script>`, { headers: { ...isolation, "Content-Type": "text/html" } });
    },
});
const profile = await mkdtemp(join(tmpdir(), "legacy-graphics-"));
const proc = Bun.spawn([browser, "--headless", "--mute-audio", "--disable-dev-shm-usage",
    "--no-first-run", "--disable-background-networking", "--disable-sync", "--disable-features=PushMessaging,Translate", "--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    `--user-data-dir=${profile}`, server.url.href + (process.env.BENCH_QUERY ?? "")], { stderr: "inherit", stdout: "inherit" });
let timeout: Timer | undefined;
try {
    const raw = await Promise.race([
        promise,
        proc.exited.then(code => { throw new Error(`Chromium exited with ${code}`); }),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Benchmark timed out")), 180_000); }),
    ]);
    const result = JSON.parse(raw);
    if (result.error) throw new Error(result.stack ?? result.error);
    console.log(JSON.stringify(result, null, 2));
} finally {
    clearTimeout(timeout);
    server.stop(true);
    proc.kill();
    await proc.exited;
    await rm(profile, { recursive: true, force: true });
}
