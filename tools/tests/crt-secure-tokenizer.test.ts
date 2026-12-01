import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { ThunkImplementation, X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { registerCrtVc8Exports, type CrtVc8Host } from "../../src/worker/modules/crt-vc8";

test("wcstok_s splits UTF-16 in place and keeps the cursor in the caller's context", () => {
    const memory = new Uint8Array(0x10800);
    const input = 0x10100;
    const delimiters = 0x10200;
    const context = 0x10300;
    const view = new DataView(memory.buffer);
    for (const [address, value] of [[input, ";Éditor;Release"], [delimiters, ";"]] as const) {
        for (let index = 0; index < value.length; index++) {
            view.setUint16(address + 2 * index, value.charCodeAt(index), true);
        }
    }

    Mem.bind(() => memory);
    try {
        const exports: Record<string, ThunkImplementation> = {};
        const readWString = (address: number, maxChars: number) => {
            let value = "";
            for (let index = 0; index < maxChars; index++) {
                const unit = view.getUint16(address + 2 * index, true);
                if (unit === 0) break;
                value += String.fromCharCode(unit);
            }
            return value;
        };
        registerCrtVc8Exports(exports, { readWString } as CrtVc8Host);

        const call = (address: number) => exports.wcstok_s({} as X86Context, memory, [address, delimiters, context]);
        expect(call(input)).toBe(input + 2);
        expect(readWString(input + 2, 20)).toBe("Éditor");
        expect(view.getUint32(context, true)).toBe(input + 16);
        expect(call(0)).toBe(input + 16);
        expect(call(0)).toBe(0);
    } finally {
        Mem.bind(() => new Uint8Array(0));
    }
});
