import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { exports as sync } from "../../src/worker/modules/kernel32/sync";

test("InitializeCriticalSectionEx provisions guest debug info and DeleteCriticalSection releases it", () => {
    const bytes = new Uint8Array(0x10800).fill(0xcc);
    const section = 0x10100;
    const debug = 0x10300;
    const allocations = new Map<number, number>();
    const system = System.getInstance();
    const previousProcess = system.process;
    system.process = {
        memory: {
            alloc: (size: number) => { allocations.set(debug, size); return debug; },
            getSize: (address: number) => allocations.get(address),
            free: (address: number) => { allocations.delete(address); },
        },
    } as typeof system.process;

    Mem.bind(() => bytes);
    try {
        const ctx = {} as X86Context;
        expect(sync.InitializeCriticalSectionEx(ctx, bytes, [section, 25, 0x10000000]))
            .toEqual({ value: 1, stackCleanup: 12 });
        expect(Mem.readUint32(section)).toBe(debug);
        expect(Mem.readUint32(section + 4)).toBe(0xffffffff);
        expect(Mem.readUint32(section + 20)).toBe(25);
        expect(Mem.readUint32(debug + 4)).toBe(section);
        expect(Mem.readUint32(debug + 8)).toBe(debug + 8);
        expect(Mem.readUint32(debug + 24)).toBe(0);
        sync.DeleteCriticalSection(ctx, bytes, [section]);
        expect(allocations.size).toBe(0);
        expect(Mem.readUint32(section)).toBe(0);
    } finally {
        system.process = previousProcess;
        Mem.bind(() => new Uint8Array(0));
    }
});
