import { expect, test } from "bun:test";
import { AddressSpace } from "../../src/worker/core/memory/address-space";
import { MemoryManager } from "../../src/worker/core/process";

test("system object pool grows into released heap space when the frontiers meet", () => {
    const megabyte = 0x100000;
    const base = megabyte;
    const ram = new Uint8Array(5 * megabyte);
    const space = new AddressSpace(() => ram);
    space.registerRegion({ base, size: 4 * megabyte, kind: "HEAP", perms: "rw", owner: "Layout" });
    const memory = new MemoryManager(space);
    memory.refreshLayoutBuckets();

    const firstObject = memory.allocSystemBlock(0x120);
    const released = memory.alloc(0x10000, "HEAP", "rw", 0x10000);
    const liveBase = memory.alloc(3 * megabyte - 0x10000, "HEAP", "rw", 0x10000);
    ram[liveBase] = 0x42;
    memory.free(released);
    for (let used = 0x120; used + 0x120 <= megabyte; used += 0x120) {
        expect(memory.allocSystemBlock(0x120)).toBe(firstObject + used);
    }

    const newObject = memory.allocSystemBlock(0x120);
    expect(newObject).toBe(released);
    expect(memory.allocSystemBlock(0x120)).toBe(newObject + 0x120);
    expect(ram[liveBase]).toBe(0x42);
    memory.freeSystemBlock(newObject, 0x120);
    expect(memory.allocSystemBlock(0x120)).toBe(newObject);
});
