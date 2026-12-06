import { describe, expect, it } from 'bun:test';
import { decodeWave } from '../../src/worker/core/audio/directmusic/wave';

function gsmWave(blocks: number, rate: number): Uint8Array {
    const bytes = blocks * 65;
    const b = new Uint8Array(60 + bytes);
    const v = new DataView(b.buffer);
    b.set([82, 73, 70, 70]); v.setUint32(4, 52 + bytes, true); b.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
    v.setUint32(16, 20, true); v.setUint16(20, 0x31, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
    v.setUint32(28, Math.round(rate * 65 / 320), true); v.setUint16(32, 65, true); v.setUint16(34, 0, true);
    v.setUint16(36, 2, true); v.setUint16(38, 320, true);
    b.set([100, 97, 116, 97], 40); v.setUint32(44, bytes, true);
    let x = 0x12345678;
    for (let i = 48; i < b.length; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; b[i] = x >>> 24; }
    return b.subarray(0, 48 + bytes);
}

describe('deferred GSM 6.10 decode', () => {
    it('decodes the head at once and the rest in steps, bit-identical to the full decode', () => {
        const bytes = gsmWave(3000, 8000);
        const full = decodeWave(bytes)!;
        const steps: Array<(n: number) => boolean> = [];
        const lazy = decodeWave(bytes, (s) => steps.push(s), 2)!;
        expect(lazy.frames).toBe(full.frames);
        expect(steps.length).toBe(1);
        const head = Math.ceil(8000 * 2 / 320) * 320;
        expect(Array.from(lazy.left.subarray(0, head))).toEqual(Array.from(full.left.subarray(0, head)));
        expect(lazy.left.subarray(head).some((s) => s !== 0)).toBe(false);
        let rounds = 0;
        while (!steps[0]!(64)) rounds++;
        expect(rounds).toBeGreaterThan(10);
        expect(Array.from(lazy.left)).toEqual(Array.from(full.left));
    });

    it('does not defer short waves', () => {
        const bytes = gsmWave(20, 8000);
        const steps: unknown[] = [];
        const lazy = decodeWave(bytes, (s) => steps.push(s), 2)!;
        expect(steps.length).toBe(0);
        expect(Array.from(lazy.left)).toEqual(Array.from(decodeWave(bytes)!.left));
    });
});
