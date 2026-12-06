import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { EmulatorConfig } from "../../src/worker/core/emulator-config-manager";
import { createSystemExports } from "../../src/worker/modules/user32/system";

test("ANSI/OEM buffer conversion handles in-place data including embedded NUL", () => {
    const mem = new Uint8Array(64);
    const ptr = 16;
    Mem.bind(() => mem, (addr, size) => addr >= 0 && addr + size <= mem.length);
    const config = EmulatorConfig.getInstance();
    const previousAnsi = config.ansiCodePage;
    const previousOem = config.oemCodePage;
    config.ansiCodePage = 1252;
    config.oemCodePage = 437;
    const { OemToCharBuffA, CharToOemBuffA } = createSystemExports();
    try {
        mem.set([0x82, 0, 0x5a, 0xff], ptr);
        expect(OemToCharBuffA!({} as never, mem, [ptr, ptr, 3])).toBe(1);
        expect([...mem.subarray(ptr, ptr + 4)]).toEqual([0xe9, 0, 0x5a, 0xff]);
        expect(CharToOemBuffA!({} as never, mem, [ptr, ptr, 3])).toBe(1);
        expect([...mem.subarray(ptr, ptr + 4)]).toEqual([0x82, 0, 0x5a, 0xff]);
        expect(OemToCharBuffA!({} as never, mem, [ptr, 63, 3])).toBe(0);
    } finally {
        config.ansiCodePage = previousAnsi;
        config.oemCodePage = previousOem;
    }
});
