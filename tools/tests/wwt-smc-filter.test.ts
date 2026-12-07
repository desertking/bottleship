import { describe, expect, test } from "bun:test";
import { createSmcFaultFilter } from "../../src/worker/wwt/smc-filter";

const SMC = 7;
const MAP = 1 << 20;

function setup() {
    const memory = new WebAssembly.Memory({ initial: 32, maximum: 32, shared: true });
    const bytes = new Uint8Array(memory.buffer);
    const calls: number[][] = [];
    const filter = createSmcFaultFilter(memory, MAP, SMC, 1, (cpu, code, pc, info) => {
        calls.push([cpu, code, pc >>> 0, info >>> 0]);
        return 5;
    })!;
    expect(filter).toBeDefined();
    return { bytes, calls, filter };
}

describe("WWT SMC fault filter", () => {
    test("answers range checks on pages without code in Wasm", () => {
        const { bytes, calls, filter } = setup();
        bytes[MAP + 0x41] = 2;
        expect(filter.fault(1, SMC, 0x41010, 48)).toBe(0);
        expect(filter.fault(1, SMC, 0x41ff0, 48)).toBe(0);
        expect(calls.length).toBe(0);
    });

    test("forwards every write that may touch a code page", () => {
        const { bytes, calls, filter } = setup();
        bytes[MAP + 0x42] = 1;
        expect(filter.fault(1, SMC, 0x42000, 4)).toBe(5);
        expect(filter.fault(1, SMC, 0x41ffc, 8)).toBe(5);
        expect(filter.fault(1, SMC, 0x43002, 4)).toBe(5);
        expect(filter.fault(1, SMC, 0x43004, 4)).toBe(0);
        bytes[MAP + 0x42] = 5;
        expect(filter.fault(1, SMC, 0x42800, 1)).toBe(5);
        expect(calls.length).toBe(4);
    });

    test("forwards other faults, empty, wrapping and long ranges and the slow mode", () => {
        const { calls, filter } = setup();
        expect(filter.fault(1, SMC + 1, 0x41000, 4)).toBe(5);
        expect(filter.fault(1, SMC, 0x41000, 0)).toBe(5);
        expect(filter.fault(1, SMC, 0xfffffff0, 0x20)).toBe(5);
        expect(filter.fault(1, SMC, 0x41000, 17 << 12)).toBe(5);
        expect(filter.fault(1, SMC, 0x41000, 16 << 12)).toBe(0);
        expect(filter.fault(1, SMC, 2, 4)).toBe(0);
        filter.slow.value = 1;
        expect(filter.fault(1, SMC, 0x41000, 4)).toBe(5);
        expect(calls).toEqual([
            [1, SMC + 1, 0x41000, 4], [1, SMC, 0x41000, 0], [1, SMC, 0xfffffff0, 0x20],
            [1, SMC, 0x41000, 17 << 12], [1, SMC, 0x41000, 4],
        ]);
    });
});
