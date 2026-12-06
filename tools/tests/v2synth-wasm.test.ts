import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { instantiateV2, setRonanHost } from '../../src/worker/core/hle-lib/libs/v2synth/kernel';

const WASM = readFileSync(new URL('../../public/v2synth.wasm', import.meta.url));
const BSS = 0x100000;
const DAT = 0x40000;
const PATCH = 0x50000;
const MIDI = 0x60000;
const OUT = 0x70000;

function machine(shared = false) {
    const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared });
    const u8 = new Uint8Array(memory.buffer);
    const sound = new Uint8Array(86);
    sound[0] = 64;
    sound[1] = 64;
    sound.set([1, 0, 64, 64, 64, 127], 2);
    sound.set([1, 0, 76, 64, 32, 90], 8);
    sound.set([1, 90, 20], 20);
    sound.set([0, 64], 26);
    sound.set([0, 40, 100, 64, 60, 127], 32);
    sound[59] = 100;
    sound[84] = 4;
    sound[85] = 0;
    new DataView(memory.buffer).setUint32(PATCH, 4, true);
    u8.set(sound, PATCH + 4);
    const calls: string[] = [];
    setRonanHost({
        tick: () => calls.push('tick'), process: () => calls.push('process'), noteOn: () => calls.push('on'),
        noteOff: () => calls.push('off'), setCtl: () => calls.push('ctl'), init: () => calls.push('init'), setSr: () => calls.push('sr'),
    });
    const bytes = shared
        ? readFileSync(new URL('../../public/v2synth-shared.wasm', import.meta.url))
        : WASM;
    const { api } = instantiateV2(bytes, memory);
    api.v2_init(0, BSS, DAT, PATCH, 44100, 1, 1234);
    const globals = new Uint8Array(22);
    globals.set([20, 64, 0, 100, 64, 64, 30, 30, 0, 0, 0, 0, 127, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    u8.set(globals, MIDI);
    api.v2_setglobals(0, BSS, DAT, MIDI, 1);
    return { memory, u8, api, calls };
}

function play(chunks: number[], shared = false): string {
    const m = machine(shared);
    m.u8.set([0x90, 60, 100, 0x91, 67, 90, 0xfd], MIDI);
    expect(m.api.v2_midi(0, BSS, DAT, MIDI, 99)).toBe(0);
    const h = createHash('sha256');
    for (const n of chunks) {
        m.u8.fill(0, OUT, OUT + n * 8);
        m.api.v2_render(0, BSS, DAT, OUT, n, 0, 0);
        h.update(m.u8.subarray(OUT, OUT + n * 8));
    }
    return h.digest('hex');
}

describe('v2synth wasm', () => {
    test('has no data, globals or start section and imports only memory, math and Ronan', () => {
        const imports = WebAssembly.Module.imports(new WebAssembly.Module(WASM)).map(i => i.name).sort();
        expect(imports).toEqual(['atan2', 'cos', 'log', 'memory', 'pow', 'ronan_init', 'ronan_noteoff', 'ronan_noteon', 'ronan_process', 'ronan_setctl', 'ronan_setsr', 'ronan_tick', 'sin']);
    });

    test('init calls Ronan the way the guest does', () => {
        const m = machine();
        expect(m.calls.slice(0, 2)).toEqual(['sr', 'init']);
    });

    test('renders audible, finite output for a held chord', () => {
        const m = machine();
        m.u8.set([0x90, 60, 100, 0xfd], MIDI);
        m.api.v2_midi(0, BSS, DAT, MIDI, 7);
        m.api.v2_render(0, BSS, DAT, OUT, 4410, 0, 0);
        const f = new Float32Array(m.memory.buffer, OUT, 8820);
        let peak = 0;
        for (const x of f) { expect(Number.isFinite(x)).toBe(true); peak = Math.max(peak, Math.abs(x)); }
        expect(peak).toBeGreaterThan(0.01);
        expect(m.calls.filter(c => c === 'tick').length).toBeGreaterThan(30);
    });

    test('the output does not depend on how the host slices the render calls', () => {
        expect(play([4410, 4410])).toBe(play([128, 1000, 3000, 2205, 2487]));
    });

    test('shared and unshared builds produce the same PCM and call Ronan', () => {
        expect(play([4410], true)).toBe(play([4410]));
        expect(machine(true).calls).toEqual(['sr', 'init']);
    });

    test('a note on channel 16 reaches Ronan', () => {
        const m = machine();
        m.u8.set([0x9f, 60, 100, 0xbf, 4, 3, 0x8f, 60, 0, 0xfd], MIDI);
        m.api.v2_midi(0, BSS, DAT, MIDI, 1);
        expect(m.calls.slice(2)).toEqual(['on', 'ctl', 'off']);
    });
});
