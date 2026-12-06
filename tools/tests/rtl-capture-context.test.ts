import { expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { exports as kernel } from "../../src/worker/modules/kernel32/exception";

test("RtlCaptureContext captures the caller's x86 frame and segment selectors", () => {
    const system = System.getInstance();
    const originalProcess = system.process;
    const mem = new Uint8Array(0x10000).fill(0xa5);
    const view = new DataView(mem.buffer);
    const frame = 0x8100;
    const context = 0x4400;
    view.setUint32(frame, 0x8900, true);
    view.setUint32(frame + 4, 0x401020, true);
    system.process = {
        v86: { cpu: { sreg: Uint16Array.of(0x11, 0x23, 0x2b, 0x31, 0x3b, 0x43) } },
    } as typeof system.process;

    try {
        const result = kernel.RtlCaptureContext!({
            eax: 1, ecx: 2, edx: 3, ebx: 4, esp: 0x8000, ebp: frame,
            esi: 7, edi: 8, eip: 0x21000005, eflags: 0x246,
        }, mem, [context]);
        const dword = (offset: number) => view.getUint32(context + offset, true);
        const word = (offset: number) => view.getUint16(context + offset, true);
        expect(result).toEqual({ value: 0, stackCleanup: 4 });
        expect(dword(0)).toBe(0x10007);
        expect([0x9c, 0xa0, 0xa4, 0xa8, 0xac, 0xb0].map(dword)).toEqual([8, 7, 4, 3, 2, 1]);
        expect([dword(0xb4), dword(0xb8), dword(0xc0), dword(0xc4)]).toEqual([0x8900, 0x401020, 0x246, frame + 8]);
        expect([0x8c, 0x90, 0x94, 0x98, 0xbc, 0xc8].map(word)).toEqual([0x43, 0x3b, 0x11, 0x31, 0x23, 0x2b]);
        expect(dword(0x04)).toBe(0xa5a5a5a5); // Dr0 was outside CONTEXT_FULL.
    } finally {
        system.process = originalProcess;
    }
});
