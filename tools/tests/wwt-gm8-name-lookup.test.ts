import { expect, test } from "bun:test";
import { lookupName } from "../../src/worker/core/hle-lib/libs/gm8-name-lookup/descriptor";
import { validatePrologueBytes } from "../../src/worker/core/hle-lib/lib-patcher";

test("GM8 lookup respects disabled aliases, Delphi string lengths and rounded reads", () => {
    const mem = new Uint8Array(0x300);
    const view = new DataView(mem.buffer);
    const set = (at: number, value: number) => view.setUint32(at, value, true);
    const name = (at: number, text: string) => {
        set(at - 4, text.length);
        mem.set(new TextEncoder().encode(text), at);
        return at;
    };
    set(4, 5); set(8, 0x40); set(12, 0x80);
    const values = [name(0x104, "speed"), name(0x124, "speedy"), name(0x144, "speed"), name(0x164, "dir"), 0];
    for (let i = 0; i < values.length; i++) {
        set(0x40 + 4 * i, Number(i !== 0));
        set(0x80 + 4 * i, values[i]!);
    }
    const bounded = (addr: number, size: number) => addr >= 0 && addr + size <= mem.length;
    const find = (query: number, readable = bounded) => lookupName(mem, 4, 8, 12, query, readable);
    expect(find(values[0]!)).toBe(2);
    expect(find(values[1]!)).toBe(1);
    expect(find(values[3]!)).toBe(3);
    expect(find(name(0x184, "missing"))).toBe(-1);
    expect(find(name(0x204, ""))).toBe(4);
    expect(find(0)).toBe(4);
    expect(find(values[0]!, (addr, size) => bounded(addr, size) && !(addr <= 0x129 && 0x129 < addr + size))).toBe(-2);
    set(4, 0x80000000);
    expect(find(0)).toBe(-2);
    expect(validatePrologueBytes(Uint8Array.of(0x8b, 0x35, 1, 2, 3, 4))).toBeNull();
});
