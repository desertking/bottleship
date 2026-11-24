import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { GuestDataRoutes } from "../../src/worker/core/memory/guest-data-routes";
import { EmulatorConfig } from "../../src/worker/core/emulator-config-manager";
import { fpuPush, FPU_ST_OFFSET, F80_SIZE } from "../../src/worker/core/fpu-helper";
import { Msvcrt } from "../../src/worker/modules/msvcrt";

test("atof and strtod keep the previous x87 bits and end pointer", () => {
    const mem = new Uint8Array(new SharedArrayBuffer(0x40000)), view = new DataView(mem.buffer);
    const oldMem = Object.getOwnPropertyDescriptors(Mem);
    const config = EmulatorConfig.getInstance(), oldCodePage = config.ansiCodePage;
    const crt = new Msvcrt();
    Object.assign(crt, { registerDataExports() {} });
    let next = 0x1000, reads = 0, boundary = mem.length;
    const wasm = new WebAssembly.Memory({ initial: 1 });
    const v86 = { cpu: { wasm_memory: wasm } };
    const fpu = new Uint8Array(wasm.buffer);
    const accessible = (ptr: number, length: number) => {
        reads++;
        return ptr >= 0 && ptr + length <= boundary;
    };
    Mem.bind(() => mem, accessible);
    try {
        config.ansiCodePage = 1252;
        crt.initialize({
            resetGeneration: 0, environment: new Map(), v86,
            memory: { alloc: (size: number) => { const ptr = next; next += size; return ptr; } },
        } as never);
        const expected = (text: string, name: string, ptr: number) => {
            let start = 0;
            while (start < text.length && /\s/.test(text[start])) start++;
            const parsed = parseFloat(name === "atof" ? text.trim() : text.slice(start));
            const match = text.slice(start).match(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
            fpu[1032] = 0;
            fpuPush(v86, Number.isFinite(parsed) ? parsed : 0);
            const slot = FPU_ST_OFFSET + 7 * F80_SIZE;
            return { bits: fpu.slice(slot, slot + F80_SIZE), end: ptr + start + (match?.[0].length ?? 0), slot };
        };
        const check = (text: string, ptr: number) => {
            for (const name of ["atof", "strtod"]) {
                const { bits, end, slot } = expected(text, name, ptr);
                fpu[1032] = 0;
                reads = 0;
                expect(crt.exports[name]!({} as never, mem, [ptr, 0x30000])).toBe(0);
                if (name === "strtod") expect(view.getUint32(0x30000, true)).toBe(end);
                expect(fpu.slice(slot, slot + F80_SIZE)).toEqual(bits);
            }
        };
        const ptr = 0x10000;
        for (const text of ["", " \t ", "\xa0\t-0", "+.5e+3!"]) {
            mem.set(Uint8Array.from([...text].map(c => c.charCodeAt(0)).concat(0)), ptr);
            check(text, ptr);
            expect(reads).toBe(2);
        }
        for (const text of ["1e+", "1e-323", "-1e-999", "2.2250738585072014e-308", "1.7976931348623157e308",
            "1e999", "  Inf", "Infinity", "-Infinity", "NaN(1)", "  +x", "1,25", "1.25", "0x1p2",
            "1." + "2".repeat(254) + "e9"]) {
            mem.set(Uint8Array.from([...text].map(c => c.charCodeAt(0)).concat(0)), ptr);
            check(text.slice(0, 256), ptr);
        }

        boundary = 0x31000;
        mem.set(Uint8Array.of(49, 46, 53), boundary - 3);
        check("1.5", boundary - 3);

        boundary = mem.length;
        const shared = new SharedArrayBuffer(0x1000);
        new Uint8Array(shared).set(Uint8Array.of(45, 48, 0));
        const routes = new GuestDataRoutes(() => mem, accessible);
        const lease = routes.map(ptr, shared, 0, 0x1000);
        Mem.bind(() => mem, accessible, undefined, routes);
        try { check("-0", ptr); }
        finally { lease.release(); }
    } finally {
        config.ansiCodePage = oldCodePage;
        Object.defineProperties(Mem, oldMem);
    }
});
