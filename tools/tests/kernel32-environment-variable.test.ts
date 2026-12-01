import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { exports as processExports } from "../../src/worker/modules/kernel32/process/process";
import { encodeUTF16LE } from "../../src/worker/modules/kernel32/file-io-strings";

test("GetEnvironmentVariableW distinguishes missing, empty, and undersized results", () => {
    const system = System.getInstance();
    const previousProcess = system.process;
    const previousScheduler = system.scheduler;
    let lastError = 0;
    system.process = { environment: new Map([["MixedCase", "Wert"], ["EMPTY", ""]]) } as typeof system.process;
    system.scheduler = { setLastError: (value: number) => { lastError = value; } } as typeof system.scheduler;

    const bytes = new Uint8Array(0x10800);
    const input = 0x10100;
    const output = 0x10300;
    const ctx = {} as X86Context;
    const lookup = (name: string, capacity: number) => {
        bytes.set(encodeUTF16LE(name), input);
        return processExports.GetEnvironmentVariableW(ctx, bytes, [input, output, capacity]);
    };
    Mem.bind(() => bytes);
    try {
        expect(lookup("missing", 32)).toBe(0);
        expect(lastError).toBe(203);
        expect(lookup("mixedcase", 4)).toBe(5);
        expect(lookup("mixedcase", 5)).toBe(4);
        expect(bytes.slice(output, output + 10)).toEqual(encodeUTF16LE("Wert"));
        expect(lookup("empty", 1)).toBe(0);
        expect(lastError).toBe(0);
        expect(Mem.readUint16(output)).toBe(0);
    } finally {
        system.process = previousProcess;
        system.scheduler = previousScheduler;
        Mem.bind(() => new Uint8Array(0));
    }
});
