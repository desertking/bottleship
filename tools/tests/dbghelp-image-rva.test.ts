import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { createDbgHelpExports } from "../../src/worker/modules/dbghelp";

test("ImageRvaToVa resolves file offsets and rejects unbacked section bytes", () => {
    const memory = new Uint8Array(0x10800);
    const base = 0x10000;
    const nt = base + 0x80;
    const section = nt + 24 + 0xe0;
    const lastSection = base + 0x700;
    const view = new DataView(memory.buffer);
    view.setUint16(base, 0x5a4d, true);
    view.setUint32(base + 0x3c, nt - base, true);
    view.setUint32(nt, 0x4550, true);
    view.setUint16(nt + 6, 1, true);
    view.setUint16(nt + 20, 0xe0, true);
    view.setUint16(nt + 24, 0x10b, true);
    view.setUint32(section + 8, 0x300, true);
    view.setUint32(section + 12, 0x2000, true);
    view.setUint32(section + 16, 0x200, true);
    view.setUint32(section + 20, 0x400, true);

    Mem.bind(() => memory);
    try {
        const imageRvaToVa = createDbgHelpExports()["ImageRvaToVa"];
        const ctx = {} as X86Context;
        expect(imageRvaToVa(ctx, memory, [nt, base, 0x2010, lastSection])).toBe(base + 0x410);
        expect(view.getUint32(lastSection, true)).toBe(section);
        expect(imageRvaToVa(ctx, memory, [nt, base, 0x2200, 0])).toBe(0);
    } finally {
        Mem.bind(() => new Uint8Array(0));
    }
});
