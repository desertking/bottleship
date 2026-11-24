/** Build the portable layer beside existing keyed WASM packs. Run with Bun. */
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
    AOT_HINT_MAX_BYTES, AOT_HINT_MAX_PAGES, aotHintFromRecordedPage, readAotPageHints, type AotPageHint,
} from "../../src/worker/core/cpu/aot-hint-format";

function readInput(data: Buffer): unknown {
    const bytes = data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data;
    if (bytes.toString("ascii", 0, 8) !== "BSAOT1\0\0") return JSON.parse(bytes.toString("utf8"));
    if (bytes.length < 12) throw new Error("truncated BSAOT1 header");
    const end = 12 + bytes.readUInt32LE(8);
    if (end > bytes.length) throw new Error("truncated BSAOT1 index");
    const index = JSON.parse(bytes.toString("utf8", 12, end));
    let remaining = bytes.length - end;
    if (!index?.version || !Array.isArray(index.units)) throw new Error("invalid BSAOT1 index");
    for (const unit of index.units) {
        if (!Number.isInteger(unit?.bytes) || unit.bytes <= 0 || unit.bytes > remaining) throw new Error("invalid BSAOT1 payload length");
        remaining -= unit.bytes;
    }
    if (remaining !== 0) throw new Error("unexpected BSAOT1 payload bytes");
    return index;
}

function *recordedPages(input: any): Iterable<unknown> {
    if (Array.isArray(input?.units)) {
        for (const unit of input.units) {
            if (!Array.isArray(unit?.pages)) continue;
            const primary = unit.pages.find((page: any) => page?.physPage === unit.entryPage);
            if (primary) yield primary;
            for (const page of unit.pages) if (page !== primary) yield page;
        }
    } else if (input?.stem && input.pages && typeof input.pages === "object") {
        // fern/aotmeta aggregate. More frequently seen pages get the first slices.
        const rows = Object.entries(input.pages) as Array<[string, { s: string; f: number; e: number[]; n?: number }]>;
        rows.sort(([, a], [, b]) => (b?.n ?? 0) - (a?.n ?? 0));
        for (const [page, row] of rows) {
            if (!/^(0|[1-9][0-9]*)$/.test(page) || !Array.isArray(row?.e)) continue;
            yield { physPage: Number(page), sha: row.s, stateFlags: row.f, entries: row.e.map(offset => [offset]) };
        }
    } else if (Array.isArray(input?.pages) || Array.isArray(input)) {
        for (const page of Array.isArray(input) ? input : input.pages) {
            if (Number.isInteger(page?.p) && Array.isArray(page.e)) {
                yield { physPage: page.p, sha: page.s, stateFlags: page.f, entries: page.e.map((offset: number) => [offset]) };
            } else {
                yield page;
            }
        }
    } else if (input && typeof input === "object" && Object.values(input).every(Array.isArray)) {
        for (const pages of Object.values(input) as unknown[][]) yield* pages;
    } else {
        throw new Error("expected BSAOT1, a versioned hints document or AOT recorder page metadata");
    }
}

async function main([output, ...inputs]: string[]): Promise<void> {
    if (!output || !inputs.length) throw new Error("usage: bun tools/aot/page-hints.ts OUTPUT INPUT [INPUT ...]");
    const pages = new Map<string, AotPageHint>();
    for (const file of inputs) {
        const input = readInput(await readFile(file));
        const portable = readAotPageHints(input);
        let usable = 0;
        // Some recorder documents also have version: 1 and array-valued pages.
        const hints = portable?.pages.length ? portable.pages : (function* () {
            for (const row of recordedPages(input)) {
                const hint = aotHintFromRecordedPage(row);
                if (hint) yield hint;
            }
        })();
        for (const hint of hints) {
            usable++;
            const location = hint.kind === "phys" ? `phys:${hint.physPage}` : `pe:${hint.imageHash}:${hint.rva}`;
            const key = `${location}:${hint.decode}:${hint.sha}`;
            const existing = pages.get(key);
            if (existing) existing.entries = [...new Set([...existing.entries, ...hint.entries])];
            else pages.set(key, hint);
        }
        console.log(`${file}: ${usable} usable page rows`);
    }

    if (!pages.size) throw new Error("no usable page hints");
    if (pages.size > AOT_HINT_MAX_PAGES) throw new Error(`too many distinct page hints (${pages.size})`);
    const result = JSON.stringify({ version: 1, pages: [...pages.values()] }) + "\n";
    if (Buffer.byteLength(result) > AOT_HINT_MAX_BYTES) throw new Error("page hint document exceeds the player limit");
    await writeFile(output, result);
    console.log(`wrote ${pages.size} page hints to ${output}`);
}

await main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
