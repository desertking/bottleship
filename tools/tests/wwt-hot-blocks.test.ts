import { expect, test } from "bun:test";
import { WwtHotBlocks } from "../../src/worker/wwt/hot-blocks";

function image(base: number): Uint8Array {
    const file = new Uint8Array(0x200);
    const view = new DataView(file.buffer);
    view.setUint32(60, 0x80, true);
    view.setUint32(0x80 + 52, base, true);
    return file;
}

test("a block compiled with the SIMD truncation flag is kept and reported with portable flags", () => {
    const hot = new WwtHotBlocks();
    hot.addImage(image(0x400000), "digest", 0x400000, 0x10000);
    const ram512 = 512 << 16;
    hot.note(0x401000, 32, ram512 | 0x20, 0, [0x401010]);
    hot.note(0x401000, 32, ram512 | 0x20, 0, [0x401010]);
    hot.note(0x402000, 16, ram512 | 0x20 | 0x10, 0, []);
    hot.note(0x403000, 16, ram512 | 0x40, 0, []);
    expect(hot.drain()).toEqual([
        ["digest", 0x1000, 32, 512, 0, [0x1010], 2],
        ["digest", 0x2000, 16, 512, 1, [], 1],
    ]);
});
