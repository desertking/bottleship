type Bytes = Uint8Array<ArrayBuffer>;

interface Section {
    id: number;
    start: number;
    payload: number;
    end: number;
}

const WASM_HEADER = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const EFLAGS_TYPE = Uint8Array.of(0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f);
// Two Wasm strings followed by the function-import kind.
const EFLAGS_IMPORT = Uint8Array.of(3, 101, 110, 118, 6, 101, 102, 108, 97, 103, 115, 0);
// @transient(decodes complete Wasm section names without retaining guest data)
const decoder = new TextDecoder();

function readU32(bytes: Bytes, offset: number, end: number): [number, number] {
    let value = 0;
    for (let shift = 0; shift <= 28 && offset < end; shift += 7) {
        const byte = bytes[offset++];
        if (shift === 28 && byte > 15) break;
        value |= (byte & 127) << shift;
        if (!(byte & 128)) return [value >>> 0, offset];
    }
    throw new RangeError("Invalid Wasm u32");
}

function u32(value: number): Bytes {
    const bytes = [];
    do {
        const part = value & 127;
        value >>>= 7;
        bytes.push(part | (value ? 128 : 0));
    } while (value);
    return Uint8Array.from(bytes);
}

function equal(left: Bytes, right: Bytes): boolean {
    if (left.byteLength !== right.byteLength) return false;
    const a = new DataView(left.buffer, left.byteOffset, left.byteLength);
    const b = new DataView(right.buffer, right.byteOffset, right.byteLength);
    let offset = 0;
    for (; offset + 4 <= left.length; offset += 4) {
        if (a.getUint32(offset) !== b.getUint32(offset)) return false;
    }
    for (; offset < left.length; offset++) if (left[offset] !== right[offset]) return false;
    return true;
}

function readSections(bytes: Bytes): Section[] {
    if (!equal(bytes.subarray(0, 8), WASM_HEADER)) throw new RangeError("Invalid Wasm header");
    const sections: Section[] = [];
    for (let start = 8; start < bytes.length;) {
        const id = bytes[start];
        const [length, payload] = readU32(bytes, start + 1, bytes.length);
        const end = payload + length;
        if (end > bytes.length) throw new RangeError("Invalid Wasm section length");
        sections.push({ id, start, payload, end });
        start = end;
    }
    return sections;
}

function exportedEflags(bytes: Bytes, section: Section): number | undefined {
    const [count, start] = readU32(bytes, section.payload, section.end);
    let offset = start;
    for (let i = 0; i < count; i++) {
        const [length, name] = readU32(bytes, offset, section.end);
        const kind = name + length;
        const [index, next] = readU32(bytes, kind + 1, section.end);
        if (bytes[kind] === 0 && length === 6 && decoder.decode(bytes.subarray(name, kind)) === "eflags") return index;
        offset = next;
    }
}

function isEflagsType(bytes: Bytes, section: Section, index: number): boolean {
    const [count, start] = readU32(bytes, section.payload, section.end);
    if (index >= count) return false;
    let offset = start;
    for (let i = 0; i < index; i++) {
        // ABI 11 emits ordinary function types with single-byte value types.
        if (bytes[offset++] !== 0x60) return false;
        for (let vectors = 0; vectors < 2; vectors++) {
            const [length, at] = readU32(bytes, offset, section.end);
            offset = at + length;
            if (offset > section.end) return false;
            for (let param = at; param < offset; param++) {
                if (bytes[param] < 0x7b || bytes[param] > 0x7f) return false;
            }
        }
    }
    return offset + EFLAGS_TYPE.length <= section.end &&
        equal(bytes.subarray(offset, offset + EFLAGS_TYPE.length), EFLAGS_TYPE);
}

function readLayout(bytes: Bytes) {
    const sections = readSections(bytes);
    const types = sections.find(section => section.id === 1);
    const imports = sections.find(section => section.id === 2);
    const funcs = sections.find(section => section.id === 3);
    const exports = sections.find(section => section.id === 7);
    const code = sections.find(section => section.id === 10);
    if (!types || !imports || !funcs || !exports || !code) return;
    const index = exportedEflags(bytes, exports);
    const [functionCount, firstType] = readU32(bytes, funcs.payload, funcs.end);
    const [type, nextType] = readU32(bytes, firstType, funcs.end);
    const [bodyCount, sizeAt] = readU32(bytes, code.payload, code.end);
    if (index === undefined || index >= 127 || functionCount < 3 || functionCount !== bodyCount ||
        !isEflagsType(bytes, types, type)) return;
    const [size, body] = readU32(bytes, sizeAt, code.end);
    const bodyEnd = body + size;
    const [conditionSize, condition] = readU32(bytes, bodyEnd, code.end);
    const conditionEnd = condition + conditionSize;
    if (conditionEnd >= code.end) return;
    return {
        sections, imports, funcs, code, index, functionCount, type, nextType, bodyEnd, conditionEnd,
        importEntries: bytes.subarray(imports.payload, imports.end),
        eflags: bytes.subarray(body, bodyEnd),
        evalCond: bytes.subarray(condition, conditionEnd),
    };
}

/** Uses the existing ABI 11 helper when translated code has no visible call to it. */
export class WwtSharedEflags {
    readonly stats = { linkedModules: 0, savedBytes: 0, linkMs: 0 };

    private constructor(private readonly exemplar: NonNullable<ReturnType<typeof readLayout>>,
        readonly eflags: CallableFunction, private readonly trapsName: string | undefined) {}

    static create(bytes: Bytes, eflags: CallableFunction, trapsName?: string): WwtSharedEflags | undefined {
        const exemplar = readLayout(bytes);
        return exemplar && new WwtSharedEflags(exemplar, eflags, trapsName);
    }

    link(bytes: Bytes): Bytes {
        const start = performance.now();
        try {
            const linked = this.rewrite(bytes);
            if (!linked) return bytes;
            this.stats.linkedModules++;
            this.stats.savedBytes += bytes.length - linked.length;
            return linked;
        } catch (error) {
            if (!(error instanceof RangeError)) throw error;
            return bytes;
        } finally {
            this.stats.linkMs += performance.now() - start;
        }
    }

    private rewrite(bytes: Bytes): Bytes | undefined {
        const layout = readLayout(bytes);
        if (!layout || layout.index !== this.exemplar.index || !equal(layout.importEntries, this.exemplar.importEntries) ||
            !equal(layout.eflags, this.exemplar.eflags) ||
            !equal(layout.evalCond, this.exemplar.evalCond)) return;
        const { code, index, imports, funcs, functionCount } = layout;
        // The compiler emits canonical function indices. Scanning raw bytes can
        // reject an unused helper if the same bytes occur in another immediate.
        for (const opcode of [0x10, 0x12, 0xd2]) { // call, return_call, ref.func
            for (let at = bytes.indexOf(opcode, layout.conditionEnd); at >= 0 && at < code.end - 1;
                at = bytes.indexOf(opcode, at + 1)) {
                if (bytes[at + 1] === index || bytes[at + 1] === index + 1) return;
            }
        }

        const chunks: Bytes[] = [bytes.subarray(0, 8)];
        let length = 8;
        let codeShift: number | undefined;
        const trapOffsets: number[] = [];
        const append = (...parts: Bytes[]) => {
            chunks.push(...parts);
            for (const part of parts) length += part.length;
        };
        const vector = (id: number, count: number, ...parts: Bytes[]) => {
            const entries = u32(count);
            const size = parts.reduce((total, part) => total + part.length, entries.length);
            append(Uint8Array.of(id), u32(size), entries, ...parts);
        };
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (const section of layout.sections) {
            if (section === imports) {
                const [count, start] = readU32(bytes, section.payload, section.end);
                // Appending an import and removing the first local function
                // leaves every function index, including table entries, intact.
                vector(2, count + 1, bytes.subarray(start, section.end), EFLAGS_IMPORT, u32(layout.type));
            } else if (section === funcs) {
                vector(3, functionCount - 1, bytes.subarray(layout.nextType, section.end));
            } else if (section === code) {
                const remaining = bytes.subarray(layout.bodyEnd, section.end);
                vector(10, functionCount - 1, remaining);
                codeShift = length - remaining.length - layout.bodyEnd;
            } else {
                if (section.id === 0 && this.trapsName) {
                    const [size, name] = readU32(bytes, section.payload, section.end);
                    const payload = name + size;
                    if (payload > section.end) return;
                    if (size === this.trapsName.length && decoder.decode(bytes.subarray(name, payload)) === this.trapsName) {
                        if (section.end - payload < 4) return;
                        const count = view.getUint32(payload, true);
                        if (section.end - payload !== 4 + count * 16) return;
                        trapOffsets.push(length + payload - section.start);
                        for (let at = payload + 4; at < section.end; at += 16) {
                            const offset = view.getUint32(at, true);
                            if (offset < layout.bodyEnd || offset >= code.end) return;
                        }
                    }
                }
                append(bytes.subarray(section.start, section.end));
            }
        }
        if (codeShift === undefined || length >= bytes.length) return;
        const out = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.length;
        }
        const output = new DataView(out.buffer);
        for (const start of trapOffsets) {
            const count = output.getUint32(start, true);
            for (let i = 0; i < count; i++) {
                const at = start + 4 + i * 16;
                output.setUint32(at, output.getUint32(at, true) + codeShift, true);
            }
        }
        return out;
    }
}
