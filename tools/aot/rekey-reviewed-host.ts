/** Copy a shipped pack for a reviewed host-only change with the same guest JIT contract. */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { decodeAotPack, encodeAotPack } from "../../src/worker/core/cpu/aot-cache";

const [packPath, reviewedSourceHost, targetVersionPath, outputDir] = process.argv.slice(2);
if (!packPath || !reviewedSourceHost || !targetVersionPath || !outputDir) {
    throw new Error("usage: bun tools/aot/rekey-reviewed-host.ts PACK REVIEWED_SOURCE_HOST_SHA256 TARGET_VERSION_JSON OUTPUT_DIR");
}

const sha256 = /^[a-f0-9]{64}$/;
const stored = await readFile(packPath);
const compressed = stored[0] === 0x1f && stored[1] === 0x8b;
const pack = decodeAotPack(compressed ? gunzipSync(stored) : stored);
if (!pack?.units.length) throw new Error("Invalid or empty BSAOT1 pack");

const fields = ["abi", "engine", "host", "jitConfigAbi", "jitConfigSupportedMask",
    "jitCodegenFingerprintLo", "jitCodegenFingerprintHi", "ramSize", "mem8Base"] as const;

function version(value: unknown): Record<typeof fields[number], unknown> {
    if (!value || typeof value !== "object") throw new Error("Missing AOT version");
    const keys = Object.keys(value);
    if (keys.length !== fields.length || fields.some((key, i) => keys[i] !== key)) {
        throw new Error("Expected the complete AOT identity in runtime field order");
    }
    const record = value as Record<typeof fields[number], unknown>;
    for (const key of fields) {
        const entry = record[key];
        const valid = key === "host" || key === "engine"
            ? typeof entry === "string" && sha256.test(entry)
            : typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 0xffffffff;
        if (!valid) throw new Error(`Invalid AOT identity field ${key}`);
    }
    return record;
}

function fileName(identity: unknown): string {
    return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 16) + ".bsaot";
}

const source = version(pack.version);
const target = version(JSON.parse(await readFile(targetVersionPath, "utf8")));
if (source.host !== reviewedSourceHost || basename(packPath) !== fileName(source)) {
    throw new Error("Source does not match the reviewed host and pack key");
}
if (source.host === target.host) throw new Error("The host is already current");
for (const key of fields) {
    if (key !== "host" && source[key] !== target[key]) {
        throw new Error(`AOT identity differs in ${key}; capture a matching pack`);
    }
}

const output = join(outputDir, fileName(target));
const encoded = encodeAotPack(target, pack.units);
await writeFile(output, compressed ? gzipSync(encoded) : encoded, { flag: "wx", mode: 0o600 });
console.log(`${output} (${pack.units.length} units)`);
