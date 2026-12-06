export const AOT_HINT_FILE = "pages.v1.json";
export const AOT_HINT_MAX_PAGES = 4096;
export const AOT_HINT_MAX_BYTES = 4 * 1024 * 1024;
export const AOT_HINT_PAGE_SIZE = 4096;

const MAX_PAGE = 0xfffff;
const SHA256 = /^[a-f0-9]{64}$/;

type DecodeContext = "flat32-supervisor" | "flat32-user";

export type AotPageHint = {
    sha: string;
    decode: DecodeContext;
    entries: number[];
} & ({ kind: "pe"; imageHash: string; rva: number } | { kind: "phys"; physPage: number });

export interface AotPageHints {
    version: 1;
    pages: AotPageHint[];
}

function integerIn(value: unknown, max: number): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function isSha256(value: unknown): value is string {
    return typeof value === "string" && SHA256.test(value);
}

function readPage(value: unknown): AotPageHint | null {
    if (!value || typeof value !== "object") return null;
    const page = value as AotPageHint;
    if (!isSha256(page.sha) || (page.decode !== "flat32-supervisor" && page.decode !== "flat32-user")
        || !Array.isArray(page.entries) || page.entries.length === 0 || page.entries.length > AOT_HINT_PAGE_SIZE
        || !page.entries.every(entry => integerIn(entry, AOT_HINT_PAGE_SIZE - 1))) return null;
    const fields = { sha: page.sha, decode: page.decode, entries: [...new Set(page.entries)] };
    if (page.kind === "phys" && integerIn(page.physPage, MAX_PAGE)) {
        return { ...fields, kind: "phys", physPage: page.physPage };
    }
    if (page.kind === "pe" && isSha256(page.imageHash) && integerIn(page.rva, MAX_PAGE * AOT_HINT_PAGE_SIZE)
        && page.rva % AOT_HINT_PAGE_SIZE === 0) {
        return { ...fields, kind: "pe", imageHash: page.imageHash, rva: page.rva };
    }
    return null;
}

/** Legacy BSAOT1/recorder rows have (offset, WASM state) pairs. Only the offset
 * and the guest decode mode carry over to a new code generator. */
export function aotHintFromRecordedPage(value: unknown): AotPageHint | null {
    if (!value || typeof value !== "object") return null;
    const p = value as { physPage?: unknown; stateFlags?: unknown; sha?: unknown; entries?: unknown; hintImage?: object };
    if (!Array.isArray(p.entries) || p.entries.length > AOT_HINT_PAGE_SIZE) return null;
    const decode = p.stateFlags === 11 ? "flat32-supervisor" : p.stateFlags === 15 ? "flat32-user" : null;
    const entries = p.entries.map(pair => Array.isArray(pair) ? pair[0] : undefined);
    return readPage({
        sha: p.sha, decode, entries,
        ...(p.hintImage ? { ...p.hintImage, kind: "pe" } : { kind: "phys", physPage: p.physPage }),
    });
}

export function readAotPageHints(value: unknown): AotPageHints | null {
    const document = value as Partial<AotPageHints> | null;
    if (document?.version !== 1 || !Array.isArray(document.pages) || document.pages.length > AOT_HINT_MAX_PAGES) return null;
    const pages: AotPageHint[] = [];
    for (const value of document.pages) {
        const page = readPage(value);
        if (page) pages.push(page);
    }
    return { version: 1, pages };
}
