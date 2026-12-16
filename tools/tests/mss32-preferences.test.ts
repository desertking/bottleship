import { describe, expect, test } from "bun:test";
import { createMSSContext, defaultMssPreferences } from "../../src/worker/modules/mss32/context";
import { createCoreExports } from "../../src/worker/modules/mss32/core";

describe("MSS32 preferences", () => {
    test("Miles 6.6 DirectSound fragment preferences have nonzero defaults", () => {
        const ctx = createMSSContext({} as never);
        const exports = createCoreExports(ctx);
        const get = (i: number) => exports["_AIL_get_preference@4"]!({} as never, new Uint8Array(0), [i]);
        expect(get(34)).toBe(8);
        expect(get(35)).toBe(96);
        expect(get(42)).toBe(8);
        expect(get(1)).toBe(64);
        exports["_AIL_set_preference@8"]!({} as never, new Uint8Array(0), [42, 4]);
        expect(get(42)).toBe(4);
    });

    test("defaults cover the whole Miles 6.6 preference table", () => {
        expect(defaultMssPreferences().length).toBeGreaterThanOrEqual(49);
    });
});
