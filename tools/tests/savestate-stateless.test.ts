import { describe, expect, test } from "bun:test";
import { mprModule } from "../../src/worker/api/mpr.api";
import { STATELESS_MODULES } from "../../src/worker/savestate/stateless-modules";
import { registerCoreParticipants } from "../../src/worker/savestate/core-participants";
import { newObjectGraph } from "../../src/worker/savestate/object-codecs";
import { HLE_SYSTEM_DLL_NAMES } from "../../src/worker/core/hle-system-catalog";

const HOST_FIELDS = new Set(["name", "exports", "process"]);

const MODULES: Record<string, () => Promise<object>> = {
    shlwapi: async () => new (await import("../../src/worker/modules/shlwapi")).Shlwapi(),
    shfolder: async () => new (await import("../../src/worker/modules/shfolder")).Shfolder(),
    psapi: async () => new (await import("../../src/worker/modules/psapi")).Psapi(),
    powrprof: async () => new (await import("../../src/worker/modules/powrprof")).Powrprof(),
    uxtheme: async () => new (await import("../../src/worker/modules/uxtheme")).Uxtheme(),
    dwmapi: async () => new (await import("../../src/worker/modules/dwmapi")).Dwmapi(),
    shcore: async () => new (await import("../../src/worker/modules/shcore")).Shcore(),
    msimg32: async () => new (await import("../../src/worker/modules/msimg32")).Msimg32(),
    wintrust: async () => new (await import("../../src/worker/modules/wintrust")).Wintrust(),
    wininet: async () => new (await import("../../src/worker/modules/wininet")).Wininet(),
    iphlpapi: async () => new (await import("../../src/worker/modules/iphlpapi")).Iphlpapi(),
    crypt32: async () => new (await import("../../src/worker/modules/crypt32")).Crypt32(),
    bcrypt: async () => new (await import("../../src/worker/modules/bcrypt")).BCrypt(),
    rpcrt4: async () => new (await import("../../src/worker/modules/rpcrt4")).Rpcrt4(),
    winspool: async () => new (await import("../../src/worker/modules/winspool")).Winspool(),
    hid: async () => new (await import("../../src/worker/modules/hid")).Hid(),
    riched32: async () => new (await import("../../src/worker/modules/riched32")).Riched32(),
    msftedit: async () => new (await import("../../src/worker/modules/riched32")).Msftedit(),
    oledlg: async () => new (await import("../../src/worker/modules/oledlg")).Oledlg(),
    shell32: async () => new (await import("../../src/worker/modules/shell32")).Shell32(),
    advapi32: async () => new (await import("../../src/worker/modules/advapi32")).Advapi32(),
    w32skrnl: async () => new (await import("../../src/worker/modules/w32skrnl")).W32skrnl(),
    msvcp140: async () => new (await import("../../src/worker/modules/msvcp140")).Msvcp140(),
    d3dim700: async () => new (await import("../../src/worker/modules/d3dim700")).D3dim700(),
    wing32: async () => new (await import("../../src/worker/modules/wing32")).Wing32(),
};

const DESCRIPTORS = {
    dnsapi: async () => (await import("../../src/worker/api/dnsapi.api")).dnsapiModule,
    oleacc: async () => (await import("../../src/worker/api/oleacc.api")).oleaccModule,
    winhttp: async () => (await import("../../src/worker/api/winhttp.api")).winhttpModule,
    uiautomationcore: async () => (await import("../../src/worker/api/uiautomationcore.api")).uiautomationcoreModule,
};

describe("stateless modules", () => {
    test("every declared module has a coverage check here", () => {
        expect(HLE_SYSTEM_DLL_NAMES.has("dpnhpast")).toBe(true);
        expect([...Object.keys(MODULES), ...Object.keys(DESCRIPTORS), "mpr", "dpnhpast"].sort())
            .toEqual(Object.keys(STATELESS_MODULES).sort());
    });

    test("declared module instances only hold the expected host references", async () => {
        for (const [name, make] of Object.entries(MODULES)) {
            const instance = await make();
            const extra = Object.keys(instance).filter(k => !HOST_FIELDS.has(k));
            if (name === "bcrypt") {
                expect(extra).toEqual(["random"]);
                expect(Reflect.get(instance, "random")).toBeInstanceOf(Uint8Array);
                continue;
            }
            if (name === "msvcp140") {
                expect(extra).toEqual(["msvcrt"]);
                continue;
            }
            if (name === "iphlpapi") {
                const { lanNetwork } = await import("../../src/worker/net/lan-network");
                expect(extra).toEqual(["network"]);
                expect(Reflect.get(instance, "network")).toBe(lanNetwork);
                continue;
            }
            expect({ name, extra }).toEqual({ name, extra: [] });
        }
    });

    test("descriptor-only DLLs own no module state", async () => {
        for (const [name, load] of Object.entries(DESCRIPTORS)) {
            const descriptor = await load();
            expect(descriptor.name).toBe(name);
            expect(Object.keys(descriptor).filter(key => key !== "description").sort()).toEqual(["functions", "name"]);
        }
    });

    test("an open handle of a handle-backed module is refused by name", () => {
        registerCoreParticipants();
        const graph = newObjectGraph();
        expect(() => graph.ref({ kind: "crypt_prov" }, "kernel 0x1008")).toThrow(/no savestate codec for Object \(crypt_prov\)/);
    });
});
