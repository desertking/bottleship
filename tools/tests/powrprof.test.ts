import { expect, test } from "bun:test";
import { GUEST_NUMBER_OF_PROCESSORS } from "../../src/worker/core/guest-cpu-identity";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { Powrprof } from "../../src/worker/modules/powrprof";

test("CallNtPowerInformation returns a record for each virtual processor", () => {
    const bytes = new Uint8Array(0x11000);
    const output = 0x10400;
    const size = GUEST_NUMBER_OF_PROCESSORS * 24;
    const { CallNtPowerInformation } = new Powrprof().exports;
    const query = (length: number) => CallNtPowerInformation({} as X86Context, bytes, [11, 0, 0, output, length]);
    Mem.bind(() => bytes);
    bytes.fill(0xff, output, output + size + 4);
    try {
        expect(query(size - 1)).toBe(0xc0000023);
        expect(Mem.readUint32(output)).toBe(0xffffffff);
        expect(query(size + 4)).toBe(0);
        for (let cpu = 0; cpu < GUEST_NUMBER_OF_PROCESSORS; cpu++) {
            const at = output + 24 * cpu;
            expect(Array.from({ length: 6 }, (_, index) => Mem.readUint32(at + 4 * index)))
                .toEqual([cpu, 1000, 1000, 1000, 0, 0]);
        }
        expect(Mem.readUint32(output + size)).toBe(0xffffffff);
    } finally {
        Mem.bind(() => new Uint8Array(0));
    }
});
