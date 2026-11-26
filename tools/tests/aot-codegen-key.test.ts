import { afterEach, describe, expect, test } from 'bun:test';
import { aotSameVersion, aotVersionKey, type AotVersion } from '../../src/worker/core/cpu/aot-cache';

const base: AotVersion = {
    abi: 7,
    engine: '9233ddef5856b5ca000000000000000000000000000000000000000000000000',
    host: 'a'.repeat(64),
    jitConfigAbi: 4,
    jitConfigSupportedMask: 4294704639,
    jitCodegenFingerprintLo: 2731393229,
    jitCodegenFingerprintHi: 98584810,
    ramSize: 1610612736,
    mem8Base: 69804032,
};
const otherWorker: AotVersion = { ...base, host: 'b'.repeat(64) };
const set = (on: boolean) => { (globalThis as { __aotCodegenKey?: boolean }).__aotCodegenKey = on; };

afterEach(() => { delete (globalThis as { __aotCodegenKey?: boolean }).__aotCodegenKey; });

describe('AOT key from codegen only (__aotCodegenKey, default on)', () => {
    test('the default is the codegen key', async () => {
        expect(await aotVersionKey(base)).toBe(await aotVersionKey(otherWorker));
    });

    test('switched off, a worker-only change still mints a new key', async () => {
        set(false);
        expect(await aotVersionKey(base)).not.toBe(await aotVersionKey(otherWorker));
        expect(aotSameVersion(base, otherWorker)).toBe(false);
    });

    test('with the switch two kernels that differ only outside codegen share the key and the pack', async () => {
        set(true);
        expect(await aotVersionKey(base)).toBe(await aotVersionKey(otherWorker));
        expect(aotSameVersion(base, otherWorker)).toBe(true);
    });

    test('with the switch a codegen switch, another engine, RAM size or heap base still change the key', async () => {
        set(true);
        const k = await aotVersionKey(base);
        for (const v of [
            { ...base, jitCodegenFingerprintLo: base.jitCodegenFingerprintLo ^ 1 },
            { ...base, jitCodegenFingerprintHi: base.jitCodegenFingerprintHi ^ 1 },
            { ...base, engine: 'c'.repeat(64) },
            { ...base, jitConfigSupportedMask: 0 },
            { ...base, ramSize: 805306368 },
            { ...base, mem8Base: base.mem8Base + 4096 },
            { ...base, abi: 8 },
        ]) {
            expect(await aotVersionKey(v)).not.toBe(k);
            expect(aotSameVersion(base, v)).toBe(false);
        }
    });

    test('a pack recorded before the switch (with a worker hash) matches a live identity with another worker hash', () => {
        set(true);
        expect(aotSameVersion({ ...base, host: '0'.repeat(64) }, otherWorker)).toBe(true);
    });
});
