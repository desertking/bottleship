import { describe, expect, spyOn, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { hypercallDataManager } from "../../src/worker/core/cpu/hypercall-data";
import { preemptionManager } from "../../src/worker/core/cpu/preemption-manager";
import { createMessageExports, registerFastPathMessageFunctions } from "../../src/worker/modules/user32/message";
import { isSentinelWndProc } from "../../src/worker/modules/user32/dialog";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { msvfw32Module } from "../../src/worker/api/msvfw32.api";

const system = System.getInstance();
const memory = new Uint8Array(0x20000);
const view = new DataView(memory.buffer);
const esp = 0x1000, out = 0x2000;
Mem.bind(() => memory);
const exports = createMessageExports();
const fastPaths = new Map<string, Function>();
registerFastPathMessageFunctions({ registerFastPath: (_module: string, name: string, impl: Function) => { fastPaths.set(name, impl); } } as any);

describe("PeekMessage removal flags on both tiers", () => {
    for (const flags of [0, 1, 2, 3, 0x10000, 0x10001]) {
        for (const fast of [false, true]) {
            test(`${fast ? "fast" : "slow"}, flags ${flags}`, () => {
                let pending = true;
                const manager = system.windowManager;
                const originalPeek = manager.peekMessage;
                const originalPoll = system.inputManager.poll;
                const msg = { hwnd: 0, message: 0x0400, wParam: 7, lParam: 9, time: 0 };
                manager.peekMessage = (remove: boolean) => {
                    if (!pending) return null;
                    if (remove) pending = false;
                    return msg;
                };
                system.inputManager.poll = () => {};
                try {
                    const args = [out, 0, 0, 0, flags];
                    for (let i = 0; i < args.length; i++) view.setUint32(esp + 4 + i * 4, args[i], true);
                    const result = fast
                        ? fastPaths.get("PeekMessageW")!(esp, view, memory)
                        : exports.PeekMessageW({ esp } as any, memory, args);
                    expect(result).toBe(1);
                    expect(view.getUint32(out + 4, true)).toBe(0x0400);
                    expect(pending).toBe((flags & 1) === 0);
                } finally {
                    manager.peekMessage = originalPeek;
                    system.inputManager.poll = originalPoll;
                }
            });
        }
    }
});

test("system WndProc sentinels compare as unsigned addresses", () => {
    expect(isSentinelWndProc(0xffff0000)).toBe(true);
    expect(isSentinelWndProc(0xffffffff)).toBe(true);
    expect(isSentinelWndProc(0xfffeffff)).toBe(false);
    expect(isSentinelWndProc(0x00401000)).toBe(false);
});

test("ICDecompress uses the VFWAPIV cdecl ABI", () => {
    expect(msvfw32Module.functions.find(f => f.name === "ICDecompress")?.callingConvention).toBe("cdecl");
});

test("empty PeekMessage yields only after a sustained native clock and message poll", () => {
    const clock = { clock: 100, ticks: 1000, peeks: 1000, calls: 3000, insns: 10000 };
    const sample = spyOn(hypercallDataManager, "sampleWallClockMessagePoll").mockReturnValue(clock);
    const yieldPoll = spyOn(system.scheduler, "yieldForPollSpin").mockReturnValue(true);
    const exit = spyOn(preemptionManager, "requestImmediateExit").mockImplementation(() => {});
    const input = spyOn(system.inputManager, "poll").mockImplementation(() => {});
    const messages = spyOn(system.windowManager, "hasMessages").mockReturnValue(false);
    const queued = spyOn(system.windowManager, "peekMessage").mockReturnValue(null);
    const quit = spyOn(system.scheduler, "getQuitState").mockReturnValue(undefined);
    const peek = fastPaths.get("PeekMessageA")!;
    try {
        view.setUint32(esp, 0x402114, true);
        [out, 0, 0, 0, 1].forEach((arg, i) => view.setUint32(esp + 4 + i * 4, arg, true));
        expect(peek(esp, view, memory)).toBe(0);
        expect(yieldPoll).not.toHaveBeenCalled();
        const burst = { clock: 100, ticks: 1257, peeks: 1256, calls: 3513, insns: 16000 };
        sample.mockReturnValue(burst);
        expect(peek(esp, view, memory)).toBe(0);
        expect(yieldPoll).toHaveBeenCalledWith(true, 2);
        expect(exit).toHaveBeenCalledTimes(1);
        // The next burst has a later clock reading.
        sample.mockReturnValue({ clock: 101, ticks: 1514, peeks: 1512, calls: 4026, insns: 22000 });
        expect(peek(esp, view, memory)).toBe(0);
        expect(yieldPoll).toHaveBeenCalledTimes(1);
    } finally {
        quit.mockRestore();
        queued.mockRestore();
        messages.mockRestore();
        input.mockRestore();
        exit.mockRestore();
        yieldPoll.mockRestore();
        sample.mockRestore();
    }
});
