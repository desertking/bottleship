import { expect, test } from "bun:test";
import { crtDispatchFixture } from "./helpers/crt-dispatch-fixture";

const src = 0x12001;
const dest = 0x13001;

test("_swab swaps adjacent bytes into an unaligned destination, leaving the trailing byte intact", () => {
    const fixture = crtDispatchFixture("_swab");
    try {
        fixture.mem.set([1, 2, 3, 4, 5], src);
        fixture.mem.fill(9, dest - 1, dest + 6);
        fixture.call([src, dest, 5]);
        fixture.expectReturn(0);
        expect([...fixture.mem.subarray(dest - 1, dest + 6)]).toEqual([9, 2, 1, 4, 3, 9, 9]);
    } finally {
        fixture.restore();
    }
});

test("_swab supports identical input and output buffers", () => {
    const fixture = crtDispatchFixture("_swab");
    try {
        fixture.mem.set([1, 2, 3, 4], src);
        fixture.call([src, src, 4]);
        fixture.expectReturn(0);
        expect([...fixture.mem.subarray(src, src + 4)]).toEqual([2, 1, 4, 3]);
    } finally {
        fixture.restore();
    }
});

for (const args of [[src, dest, 0xffffffff], [0, dest, 0], [src, 0, 0]]) {
    test("_swab sets EINVAL for invalid arguments " + args.join(","), () => {
        const fixture = crtDispatchFixture("_swab");
        try {
            fixture.mem.set([9, 9], dest);
            fixture.call(args);
            fixture.expectReturn(0, 22);
            expect([...fixture.mem.subarray(dest, dest + 2)]).toEqual([9, 9]);
        } finally {
            fixture.restore();
        }
    });
}
