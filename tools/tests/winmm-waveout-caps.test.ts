import { expect, test } from "bun:test";
import { WinMM } from "../../src/worker/modules/winmm";

for (const [suffix, size] of [["A", 52], ["W", 84]] as const) {
    test(`waveOutGetDevCaps${suffix} describes the asynchronous ring-buffer device`, () => {
        const module = new WinMM();
        module.initialize({} as never);
        const mem = new Uint8Array(256);
        const ptr = 32;
        mem.fill(0xa5);
        const result = module.exports[`waveOutGetDevCaps${suffix}`]({} as never, mem, [0xffffffff, ptr, size]);
        expect(result).toBe(0);
        const support = new DataView(mem.buffer).getUint32(ptr + size - 4, true);
        expect(support & 0x10 /* WAVECAPS_SYNC */).toBe(0);
        expect(support).toBe(0x24); // VOLUME | SAMPLEACCURATE (no pitch / rate / per-channel gain).
        expect(mem[ptr + size]).toBe(0xa5);
    });
}
