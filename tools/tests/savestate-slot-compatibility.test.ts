import { expect, test } from "bun:test";
import { encodeSavestate } from "../../src/worker/savestate/container";
import { listSlots, noteBootIdentity } from "../../src/worker/savestate/host";
import { OpfsDir } from "../../src/worker/savestate/slots";
import { savestateParticipants } from "../../src/worker/savestate/participant";
import { installFakeOpfs } from "./fixtures/fake-opfs";

test("a slot from a supported legacy boot layout is offered for loading", async () => {
    const flags = globalThis as { __savestates?: boolean; __savestateBuildBinding?: boolean; __savestateSchemaBinding?: boolean };
    const previous = {
        __savestates: flags.__savestates,
        __savestateBuildBinding: flags.__savestateBuildBinding,
        __savestateSchemaBinding: flags.__savestateSchemaBinding,
    };
    const navigatorBefore = globalThis.navigator;
    flags.__savestates = true;
    flags.__savestateBuildBinding = false;
    flags.__savestateSchemaBinding = true;
    installFakeOpfs();
    const registered = (savestateParticipants as unknown as { list: unknown[] }).list;
    const registeredBefore = registered.splice(0, registered.length);
    try {
        const input = { gameId: "app:slot-compat", manifest: {}, entries: [], config: {} };
        const modules = ["kernel32", "kernelbase"];
        const legacy = await noteBootIdentity({ ...input, layout: { thunks: [[10, "kernel32:OpenFileMappingA"], [11, "kernel32:MapViewOfFile"], [12, "kernelbase:MapViewOfFile"]], modules } });
        const current = await noteBootIdentity({
            ...input,
            layout: { thunks: [
                [10, "kernel32:OpenFileMappingA"], [11, "kernel32:OpenFileMappingW"], [12, "kernel32:MapViewOfFile"],
                [13, "kernelbase:OpenFileMappingW"], [14, "kernelbase:MapViewOfFile"],
            ], modules },
        });
        expect(current.legacyLayouts).toContain(legacy.bootLayout);
        const slots = await OpfsDir.open(["bottleship", "savestates", "app-slot-compat", "slots"]);
        for (const [name, bootLayout] of [["older", legacy.bootLayout], ["unrelated", "different"]] as const) {
            await slots.write(`${name}.bss`, encodeSavestate({
                header: {
                    key: { ...legacy, bootLayout, buildSha: "older", participants: {} },
                    gameId: input.gameId, overlay: "", createdAt: 1,
                    ram: { chunkSize: 65536, length: 65536, chunks: [] },
                },
                sections: new Map(),
            }));
        }
        const results = await listSlots();
        expect(results.slots).toMatchObject([
            { slot: "older", compatible: true, reasons: [] },
            { slot: "unrelated", compatible: false, reasons: ["bootLayout differs"] },
        ]);
        flags.__savestateBuildBinding = true;
        const strict = await listSlots();
        expect(strict.slots[0]).toMatchObject({
            slot: "older", compatible: false, reasons: ["buildSha differs", "bootLayout differs"],
        });
    } finally {
        registered.splice(0, registered.length, ...registeredBefore);
        Object.assign(flags, previous);
        Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: navigatorBefore });
    }
});
