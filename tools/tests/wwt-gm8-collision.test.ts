import { expect, test } from "bun:test";
import { unscaledOverlap } from "../../src/worker/core/hle-lib/libs/gm8-collision/descriptor";
import { validatePrologueBytes } from "../../src/worker/core/hle-lib/lib-patcher";

test("unscaled GM8 collision follows the guest's column-major byte masks", () => {
    const mem = new Uint8Array(0x1000);
    const view = new DataView(mem.buffer);
    const frame = 0x200;
    const width = 12, height = 10;
    const bounded = (at: number, len: number) => at >= 0 && at + len <= mem.length;
    for (const offset of [0x48, 0x18, 0x40, 0x10]) view.setFloat64(frame + offset, 1, true);
    const reg = (at: number, value: number) => view.setInt32(frame + at, value, true);
    reg(-0x3c, 12); reg(-0x10, -2); reg(-0x14, 9); reg(0x34, 0x420);
    const address = (mask: number, x: number, y: number) => 0x800 + mask * 0x200 + x * height + y;
    for (let i = 0; i < 2; i++) {
        const desc = 0x400 + i * 0x20;
        const table = 0x500 + i * 0x40;
        view.setInt32(desc + 4, width, true);
        view.setInt32(desc + 8, height, true);
        view.setUint32(desc + 12, table, true);
        for (let x = 0; x < width; x++) view.setUint32(table + 4 * x, address(i, x, 0), true);
    }
    const bit = (mask: number, x: number, y: number) =>
        x >= 0 && x < width && y >= 0 && y < height && mem[address(mask, x, y)] !== 0;
    for (let seed = 0; seed < 40; seed++) {
        const xBias = seed % 7 - 3, yBias = seed % 9 - 4;
        reg(0x24, xBias); reg(0x20, yBias);
        mem.fill(0, 0x800);
        for (let i = 0; i < 7; i++) {
            mem[address(0, (seed * 11 + i * 7) % width, (i * 7 + seed) % height)] = 1;
            mem[address(1, (seed * 5 + i * 9) % width, (seed * 3 + i) % height)] = 128;
        }
        let hit = false;
        for (let x = -1; x < 11; x++) for (let y = -2; y <= 9; y++) {
            hit ||= bit(0, x, y) && bit(1, x + xBias, y + yBias);
        }
        expect(unscaledOverlap(mem, frame, 0x400, -1, bounded)).toBe(Number(hit));
    }
    expect(unscaledOverlap(mem, frame, 0x400, -1, (at, len) => bounded(at, len) && at < 0xa00)).toBe(-1);
    view.setFloat64(frame + 0x18, 0.5, true);
    expect(unscaledOverlap(mem, frame, 0x400, -1, bounded)).toBe(-1);
    expect(validatePrologueBytes(Uint8Array.of(0x89, 0x5d, 0xf4, 0x8b, 0x75, 0xf0))).toBeNull();
});
