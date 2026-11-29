import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const here = `${root}tools/build-v2synth`;
const emsdk = process.env.EMSDK ?? `${process.env.HOME}/tools/emsdk`;
const clang = `${emsdk}/upstream/bin/clang`;
const sysroot = `${emsdk}/upstream/emscripten/cache/sysroot`;
mkdirSync(`${root}public`, { recursive: true });
function build(shared) {
    const output = `${root}public/v2synth${shared ? '-shared' : ''}.wasm`;

    execFileSync(clang, [
        "--target=wasm32-unknown-unknown", `--sysroot=${sysroot}`,
        "-O2", "-ffp-contract=off", "-fno-fast-math", "-mbulk-memory", "-mnontrapping-fptoint", "-nostdlib",
        ...(shared ? ["-matomics", "-Wl,--shared-memory", "-Wl,--max-memory=4294967296"] : []),
        "-Wl,--no-entry", "-Wl,--import-memory", "-Wl,-z,stack-size=0", "-Wl,--strip-all", "-Wl,--allow-undefined",
        "-Wl,--export=v2_init", "-Wl,--export=v2_render", "-Wl,--export=v2_midi", "-Wl,--export=v2_setglobals",
        `${here}/v2synth.c`, "-o", output,
    ], { stdio: "inherit" });

    const bytes = readFileSync(output);
    const sections = [];
    for (let at = 8; at < bytes.length;) {
        const id = bytes[at++];
        let size = 0;
        for (let shift = 0; ; shift += 7) {
            const b = bytes[at++];
            size |= (b & 0x7f) << shift;
            if (!(b & 0x80)) break;
        }
        sections.push(id);
        at += size;
    }
    for (const [id, name] of [[6, "global"], [11, "data"], [12, "data count"], [8, "start"]]) {
        if (sections.includes(id)) throw new Error(`v2synth: unexpected ${name} section`);
    }
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => `${i.module}.${i.name}`).sort();
    const allowed = ["env.atan2", "env.cos", "env.log", "env.memory", "env.pow", "env.ronan_init", "env.ronan_noteoff", "env.ronan_noteon", "env.ronan_process", "env.ronan_setctl", "env.ronan_setsr", "env.ronan_tick", "env.sin"];
    if (imports.join() !== allowed.join()) throw new Error(`v2synth: unexpected imports ${imports}`);
    console.log(output, bytes.length, "bytes");
}

build(false);
build(true);
