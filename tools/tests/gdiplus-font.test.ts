import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { GdiPlus } from "../../src/worker/modules/gdiplus";
import { readWideFromGuest } from "../../src/worker/modules/codepage-utils";

test("a GDI+ font keeps its family after the caller releases the original family handle", () => {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const view = new DataView(mem.buffer);
    const gdiplus = new GdiPlus();
    gdiplus.initialize({} as never);
    const call = (name: string, ...args: number[]) => gdiplus.exports[name]({} as never, mem, args);
    const familyOut = 0x3000;
    const fontOut = 0x3004;
    const heightOut = 0x3008;
    const familyName = 0x3100;
    const bits = (value: number) => {
        view.setFloat32(heightOut, value, true);
        return view.getUint32(heightOut, true);
    };

    expect(call("GdipGetGenericFontFamilySansSerif", familyOut)).toBe(0);
    const family = view.getUint32(familyOut, true);
    expect(call("GdipCreateFont", family, bits(12), 0, 3, fontOut)).toBe(0);
    const font = view.getUint32(fontOut, true);
    expect(call("GdipDeleteFontFamily", family)).toBe(0);
    expect(call("GdipGetFamilyName", family, familyName, 0)).toBe(2);
    expect(call("GdipGetFamily", font, familyOut)).toBe(0);
    expect(call("GdipGetFamilyName", view.getUint32(familyOut, true), familyName, 0)).toBe(0);
    expect(readWideFromGuest(mem, familyName)).toBe("Microsoft Sans Serif");
    expect(call("GdipGetFontHeightGivenDPI", font, bits(96), heightOut)).toBe(0);
    expect(view.getFloat32(heightOut, true)).toBeCloseTo(16 * 2355 / 2048);
    expect(call("GdipDeleteFont", font)).toBe(0);
    expect(call("GdipDeleteFont", font)).toBe(2);
});
