type FaultFn = (cpu: number, code: number, pc: number, info: number) => number;

function leb(value: number): number[] {
    const out: number[] = [];
    let v = value >>> 0;
    do {
        let byte = v & 0x7f;
        v >>>= 7;
        if (v) byte |= 0x80;
        out.push(byte);
    } while (v);
    return out;
}

function sleb(value: number): number[] {
    const out: number[] = [];
    let v = value | 0;
    for (;;) {
        const byte = v & 0x7f;
        v >>= 7;
        if ((v === 0 && !(byte & 0x40)) || (v === -1 && (byte & 0x40))) {
            out.push(byte);
            return out;
        }
        out.push(byte | 0x80);
    }
}

function name(text: string): number[] {
    return [...leb(text.length), ...Array.from(text, c => c.charCodeAt(0))];
}

function section(id: number, body: number[]): number[] {
    return [id, ...leb(body.length), ...body];
}

const I32 = 0x7f;

function filterModule(smcCode: number, codeBit: number, maxPages: number): Uint8Array<ArrayBuffer> {
    const type = [0x01, 0x60, 0x04, I32, I32, I32, I32, 0x01, I32];
    const imports = [0x04,
        ...name("env"), ...name("memory"), 0x02, 0x03, 0x00, ...leb(65536),
        ...name("env"), ...name("fallback"), 0x00, 0x00,
        ...name("env"), ...name("map"), 0x03, I32, 0x00,
        ...name("env"), ...name("slow"), 0x03, I32, 0x01,
    ];
    const functions = [0x01, 0x00];
    const exports = [0x01, ...name("fault"), 0x00, 0x01];
    const get = (i: number) => [0x20, i];
    const set = (i: number) => [0x21, i];
    const tee = (i: number) => [0x22, i];
    const c = (v: number) => [0x41, ...sleb(v)];
    const body = [
        0x01, 0x02, I32,
        0x02, 0x40,
        ...get(1), ...c(smcCode), 0x47,
        0x23, 0x01, 0x72,
        ...get(3), 0x45, 0x72,
        0x0d, 0x00,
        ...get(2), ...get(3), 0x6a, ...tee(5), ...get(2), 0x49, 0x0d, 0x00,
        ...get(5), ...c(1), 0x6b, ...c(12), 0x76, ...set(5),
        ...get(2), ...c(4), 0x6b, ...c(0), ...get(2), ...c(4), 0x4f, 0x1b, ...c(12), 0x76, ...set(4),
        ...get(5), ...get(4), 0x6b, ...c(maxPages), 0x4b, 0x0d, 0x00,
        0x03, 0x40,
        0x23, 0x00, ...get(4), 0x6a, 0x2d, 0x00, 0x00, ...c(codeBit), 0x71, 0x0d, 0x01,
        ...get(4), ...c(1), 0x6a, ...tee(4), ...get(5), 0x4d, 0x0d, 0x00,
        0x0b,
        ...c(0), 0x0f,
        0x0b,
        ...get(0), ...get(1), ...get(2), ...get(3), 0x10, 0x00,
        0x0b,
    ];
    const code = [0x01, ...leb(body.length), ...body];
    return new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...section(1, type), ...section(2, imports), ...section(3, functions),
        ...section(7, exports), ...section(10, code),
    ]);
}

export interface SmcFaultFilter {
    fault: FaultFn;
    slow: WebAssembly.Global;
}

export function createSmcFaultFilter(memory: WebAssembly.Memory, storeMap: number, smcCode: number,
    codeBit: number, fallback: FaultFn): SmcFaultFilter | undefined {
    if (!(memory.buffer instanceof SharedArrayBuffer)) return undefined;
    try {
        const slow = new WebAssembly.Global({ value: "i32", mutable: true }, 0);
        const map = new WebAssembly.Global({ value: "i32", mutable: false }, storeMap | 0);
        const module = new WebAssembly.Module(filterModule(smcCode, codeBit, 16));
        const instance = new WebAssembly.Instance(module, { env: { memory, fallback, map, slow } });
        return { fault: instance.exports.fault as FaultFn, slow };
    } catch {
        return undefined;
    }
}
