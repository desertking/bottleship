const VALUE_TYPES: Record<number, "i32" | "i64" | "f32" | "f64"> = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64" };

interface ImportEntry {
    module: string;
    name: string;
    kind: number;
    min?: number;
    max?: number;
    shared?: boolean;
    valueType?: number;
    mutable?: boolean;
}

function readImports(bytes: Uint8Array): ImportEntry[] {
    let at = 8;
    const leb = (): number => {
        let result = 0, shift = 0, byte: number;
        do {
            byte = bytes[at++];
            result |= (byte & 0x7f) << shift;
            shift += 7;
        } while (byte & 0x80);
        return result >>> 0;
    };
    const text = (): string => {
        const length = leb();
        const value = new TextDecoder().decode(bytes.subarray(at, at + length));
        at += length;
        return value;
    };
    const entries: ImportEntry[] = [];
    while (at < bytes.length) {
        const id = bytes[at++];
        const size = leb();
        const end = at + size;
        if (id === 2) {
            const count = leb();
            for (let i = 0; i < count; i++) {
                const entry: ImportEntry = { module: text(), name: text(), kind: bytes[at++] };
                if (entry.kind === 0) {
                    leb();
                } else if (entry.kind === 1) {
                    at++;
                    const flags = bytes[at++];
                    entry.min = leb();
                    if (flags & 1) entry.max = leb();
                } else if (entry.kind === 2) {
                    const flags = bytes[at++];
                    entry.shared = (flags & 2) !== 0;
                    entry.min = leb();
                    if (flags & 1) entry.max = leb();
                } else if (entry.kind === 3) {
                    entry.valueType = bytes[at++];
                    entry.mutable = bytes[at++] === 1;
                } else {
                    return [];
                }
                entries.push(entry);
            }
            return entries;
        }
        at = end;
    }
    return entries;
}

// @transient(scratch memory of the pool worker that warms compiled modules)
let scratchMemory: WebAssembly.Memory | undefined;
// @transient(sharing mode of the scratch memory)
let scratchShared = false;

export function warmModule(module: WebAssembly.Module, bytes: Uint8Array): number {
    const env: Record<string, Record<string, WebAssembly.ImportValue>> = {};
    let table: WebAssembly.Table | undefined;
    for (const entry of readImports(bytes)) {
        let value: WebAssembly.ImportValue;
        if (entry.kind === 0) {
            value = entry.name === "preempt" ? () => 1 : () => 0;
        } else if (entry.kind === 1) {
            value = table = new WebAssembly.Table({ element: "anyfunc", initial: (entry.min ?? 0) + 1024 });
        } else if (entry.kind === 2) {
            if (!scratchMemory || scratchShared !== !!entry.shared) {
                scratchShared = !!entry.shared;
                scratchMemory = new WebAssembly.Memory({ initial: Math.max(1, entry.min ?? 1), maximum: entry.max ?? 65536, shared: scratchShared });
            }
            value = scratchMemory;
        } else {
            const type = VALUE_TYPES[entry.valueType ?? 0x7f] ?? "i32";
            value = new WebAssembly.Global({ value: type, mutable: !!entry.mutable }, type === "i64" ? 0n : 0);
        }
        (env[entry.module] ??= {})[entry.name] = value;
    }
    let instance: WebAssembly.Instance;
    try {
        instance = new WebAssembly.Instance(module, env);
    } catch {
        return 0;
    }
    const functions: Function[] = Object.values(instance.exports).filter((value): value is Function => typeof value === "function");
    if (table) {
        for (let i = 0; i < table.length; i++) {
            const fn = table.get(i);
            if (fn) functions.push(fn);
        }
    }
    let called = 0;
    for (const fn of functions) {
        try {
            fn(0);
        } catch {}
        called++;
    }
    return called;
}
