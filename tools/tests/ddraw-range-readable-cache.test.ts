import { expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { DDrawWebGPUExecutor } from "../../src/worker/backends/webgpu/ddraw/ddraw-backend-executor";

test("draw range validation is memoized per address and dropped when the region map changes", () => {
    const system = System.getInstance() as any;
    const saved = system.process;
    let checks = 0;
    const space = { regionGeneration: 1, validateRange: (address: number, size: number) => { checks++; return address >= 0x1000 && address + size <= 0x9000; } };
    system.process = { addressSpace: space };
    try {
        const executor = Object.create(DDrawWebGPUExecutor.prototype) as any;
        executor.bytes = { isGuestMemory: true };
        executor.readableSpace = null;
        executor.readableGeneration = -1;
        executor.readableExtent = new Map();
        const memory = new Uint8Array(0x10000);
        const readable = (address: number, size: number) => executor.rangeReadable(memory, address, size);
        expect(readable(0x2000, 0x100)).toBe(true);
        expect(readable(0x2000, 0x80)).toBe(true);
        expect(readable(0x2000, 0x100)).toBe(true);
        expect(checks).toBe(1);
        expect(readable(0x2000, 0x200)).toBe(true);
        expect(checks).toBe(2);
        expect(readable(0x8f00, 0x200)).toBe(false);
        expect(readable(0x8f00, 0x200)).toBe(false);
        expect(checks).toBe(4);
        space.regionGeneration = 2;
        expect(readable(0x2000, 0x80)).toBe(true);
        expect(checks).toBe(5);
        expect(executor.rangeReadable(memory, 0xff00, 0x200, true)).toBe(false);
        expect(executor.rangeReadable(memory, 0x8f00, 0x100, true)).toBe(true);
    } finally {
        system.process = saved;
    }
});
