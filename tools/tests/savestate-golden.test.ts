import { describe, expect, test } from "bun:test";
import { decodeSavestate, incompatibilities, type Savestate } from "../../src/worker/savestate/container";
import { PARTICIPANT_IDS } from "../../src/worker/savestate/participant-ids";
import { restoreObjectGraph } from "../../src/worker/savestate/object-codecs";
import { encodeValue } from "../../src/worker/savestate/value-codec";
import { registerGoldenParticipants } from "./helpers/savestate-golden-registry";
import legacySchema from "../../fixtures/savestate-golden/legacy-cpu.json";

const { registry, legacyCpu } = registerGoldenParticipants();
const current = registry.schemas();
const url = (name: string) => new URL(`../../fixtures/savestate-golden/${name}.bss`, import.meta.url);
const baseline = decodeSavestate(new Uint8Array(await Bun.file(url("wwt-baseline")).arrayBuffer()));
const extended = decodeSavestate(new Uint8Array(await Bun.file(url("graphics-and-quartz")).arrayBuffer()));
const group = decodeSavestate(new Uint8Array(await Bun.file(url("process-group")).arrayBuffer()));
const previous = decodeSavestate(new Uint8Array(await Bun.file(url("older-sections")).arrayBuffer()));
const directplay8 = decodeSavestate(new Uint8Array(await Bun.file(url("directplay8-crtdll")).arrayBuffer()));

const capture = {
    ref: () => { throw new Error("unexpected object reference in a standalone fixture"); },
    blob: () => { throw new Error("unexpected blob in a standalone fixture"); },
    patchRam: () => {}, overrideCpu: () => {}, cpuOverride: () => null,
};

function compatibility(saved: Savestate) {
    const key = saved.header.key;
    return incompatibilities(key, { ...key, participants: current }, "schema",
        (id, from, to, hash) => registry.canMigrate(id, from, to, hash));
}

describe("saved participant schemas", () => {
    test("every participant has a fixed reference section", () => {
        const ids = [...new Set(PARTICIPANT_IDS)].sort();
        expect(Object.keys(current).sort()).toEqual(ids);
        // These reference images predate d3dxof, bass, netapi32, tapi32, wtsapi32, OpenAL, ALUT and the GL attribute stacks. They must stay loadable without them.
        const later = ['d3dxof', 'bass', 'netapi32', 'tapi32', 'wtsapi32', 'opengl32-attrib', 'openal', 'alut', 'crtdll', 'dpnet'];
        const historicalIds = ids.filter(id => !later.includes(id));
        expect([...new Set([...baseline.sections.keys(), ...extended.sections.keys(), ...group.sections.keys()])].sort()).toEqual(historicalIds);
        expect([...new Set([...Object.keys(baseline.header.key.participants), ...Object.keys(extended.header.key.participants), ...Object.keys(group.header.key.participants)])].sort()).toEqual(historicalIds);
        expect(registry.all().find(p => p.id === 'd3dxof')!.capture(capture)).toEqual({tables:[],objects:[]});
        expect(registry.all().find(p => p.id === 'bass')!.capture(capture)).toEqual({
            nextId: 0xB0000, defaultFreq: 44100, globalPaused: false, streams: [], samples: [], channels: [],
        });
        expect(registry.all().find(p => p.id === 'tapi32')!.capture(capture)).toEqual({ lineApp: 0, nextCall: 0x30000 });
        expect(registry.all().find(p => p.id === 'wtsapi32')!.capture(capture)).toEqual({ allocations: [] });
        expect(registry.all().find(p => p.id === 'netapi32')!.capture(capture)).toEqual({ allocated: [] });
        expect(registry.all().find(p => p.id === 'opengl32-attrib')!.capture(capture)).toEqual({ server: [], client: [] });
        expect([...directplay8.sections.keys()].sort()).toEqual(['cpu', 'crtdll', 'dpnet']);
        expect(registry.all().find(p => p.id === 'dpnet')!.capture(capture)).toEqual({ addresses: [], peers: [], threadpoolViews: [], executor: null });
        expect(legacyCpu).toEqual(legacySchema);
    });

    for (const [label, saved] of [["baseline", baseline], ["previous versions", previous], ["graphics and Quartz", extended], ["process group", group], ["DirectPlay8 and CRTDLL", directplay8]] as const) {
        test(`${label}: all sections still match or have a migration`, () => {
            expect(compatibility(saved)).toEqual([]);
            expect([...saved.sections.keys()].sort()).toEqual(Object.keys(saved.header.key.participants).sort());
            for (const [id, value] of saved.sections) {
                const from = saved.header.key.participants[id].version, to = current[id].version;
                if (from < to) expect(encodeValue(registry.migrate(id, from, value)).json).not.toBe("");
            }
        });
    }

    for (const [id, saved] of [
        ["d3d8", baseline], ["d3d9", baseline], ["d3d9", extended], ["quartz", extended], ["avifil32", extended], ["ddraw", previous],
        ["dsound", previous], ["winmm", previous], ["winmm", extended], ["imagehlp", baseline],
        ["process-group", group], ["msvfw32", baseline], ["mss32", previous], ["msvcp90", extended], ["crtdll", directplay8],
    ] as const) {
        test(`${id} restores its saved state`, async () => {
            const participant = registry.all().find(p => p.id === id)!;
            const schema = saved.header.key.participants[id];
            const state = saved.sections.get(id)!;
            const migrated = schema.version < participant.version ? registry.migrate(id, schema.version, state) : state;
            await participant.restore(migrated, restoreObjectGraph([]));
            expect(encodeValue(participant.capture(capture))).toEqual(encodeValue(migrated));
        });
    }
});
