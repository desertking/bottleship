import {
    closeSync, createReadStream, existsSync, fstatSync, fsyncSync, ftruncateSync,
    mkdirSync, openAsBlob, openSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync,
} from "node:fs";
import { basename, join } from "node:path";

function entry(parent, name) {
    if (!name || name === "." || name === ".." || basename(name) !== name || name.includes("\\")) {
        throw new DOMException("Invalid OPFS name", "TypeMismatchError");
    }
    return join(parent, name);
}

function adaptMissing(error) {
    if (error.code === "ENOENT") throw new DOMException("Missing OPFS entry", "NotFoundError");
    throw error;
}

class DiskFile {
    kind = "file";
    constructor(path) { this.path = path; this.name = basename(path); }
    async getFile() {
        const blob = await openAsBlob(this.path);
        Object.defineProperty(blob, "name", { value: this.name });
        return blob;
    }
    async move(name) {
        const target = entry(join(this.path, ".."), name);
        renameSync(this.path, target);
        this.path = target;
        this.name = name;
    }
    async createSyncAccessHandle() {
        const fd = openSync(this.path, "r+");
        return {
            getSize: () => fstatSync(fd).size,
            read: (buffer, { at = 0 } = {}) => readSync(fd, buffer, 0, buffer.byteLength, at),
            write: (buffer, { at = 0 } = {}) => writeSync(fd, buffer, 0, buffer.byteLength, at),
            truncate: size => ftruncateSync(fd, size),
            flush: () => fsyncSync(fd),
            close: () => closeSync(fd),
        };
    }
    async createWritable({ keepExistingData = false } = {}) {
        const handle = await this.createSyncAccessHandle();
        if (!keepExistingData) handle.truncate(0);
        let pos = 0;
        return {
            write: async value => {
                if (value?.type === "seek") { pos = value.position; return; }
                if (value?.type === "truncate") { handle.truncate(value.size); return; }
                if (value?.type === "write") { pos = value.position; value = value.data; }
                const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                    : value instanceof ArrayBuffer ? new Uint8Array(value)
                    : value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new TextEncoder().encode(value);
                for (let offset = 0; offset < bytes.length;) {
                    const written = handle.write(bytes.subarray(offset), { at: pos });
                    if (written <= 0) throw new Error("Short OPFS write");
                    offset += written;
                    pos += written;
                }
            },
            seek: async offset => { pos = offset; },
            truncate: async size => handle.truncate(size),
            close: async () => handle.close(),
            abort: async () => handle.close(),
        };
    }
}

export class DiskDirectory {
    kind = "directory";
    constructor(path) { this.path = path; this.name = basename(path); }
    async getDirectoryHandle(name, { create = false } = {}) {
        const path = entry(this.path, name);
        try {
            if (create) mkdirSync(path, { recursive: true });
            if (!statSync(path).isDirectory()) throw new DOMException(name, "TypeMismatchError");
            return new DiskDirectory(path);
        } catch (e) { adaptMissing(e); }
    }
    async getFileHandle(name, { create = false } = {}) {
        const path = entry(this.path, name);
        try {
            if (create && !existsSync(path)) closeSync(openSync(path, "a"));
            if (!statSync(path).isFile()) throw new DOMException(name, "TypeMismatchError");
            return new DiskFile(path);
        } catch (e) { adaptMissing(e); }
    }
    async removeEntry(name, { recursive = false } = {}) {
        const path = entry(this.path, name);
        try { rmSync(path, { recursive }); } catch (e) { adaptMissing(e); }
    }
    async *entries() {
        for (const item of readdirSync(this.path, { withFileTypes: true })) {
            const path = entry(this.path, item.name);
            yield [item.name, item.isDirectory() ? new DiskDirectory(path) : new DiskFile(path)];
        }
    }
    async *values() { for await (const [, value] of this.entries()) yield value; }
    async *keys() { for await (const [key] of this.entries()) yield key; }
    [Symbol.asyncIterator]() { return this.entries(); }
}

export function diskResponse(path, init) {
    if (!existsSync(path) || !statSync(path).isFile()) return new Response(null, { status: 404 });
    const { size, mtimeMs } = statSync(path);
    const headers = new Headers({
        "Accept-Ranges": "bytes", "Content-Length": String(size), ETag: `"${size}-${mtimeMs}"`,
        "Content-Type": path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream",
    });
    if (init?.method === "HEAD") return new Response(null, { headers });
    const range = new Headers(init?.headers).get("range");
    if (!range) return new Response(size ? createReadStream(path) : null, { headers });
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = match ? Number(match[1]) : size;
    const end = match?.[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end || end >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    headers.set("Content-Length", String(end - start + 1));
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    return new Response(createReadStream(path, { start, end }), { status: 206, headers });
}
