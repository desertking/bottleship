import { beforeEach, expect, test } from "bun:test";
import { ALUT, OpenAL, OPENAL_FIELDS, type OpenALState } from "../../src/worker/modules/openal/openal";
import { preserveGlobals } from "./helpers/scoped-globals";
import { savestateParticipants } from "../../src/worker/savestate/participant";
import { decodeValue, encodeValue, type SaveValue } from "../../src/worker/savestate/value-codec";

const AL_SOURCE_STATE = 0x1010, AL_BUFFERS_QUEUED = 0x1015, AL_BUFFER = 0x1009, AL_LOOPING = 0x1007, AL_GAIN = 0x100A;
const AL_PLAYING = 0x1012, AL_FORMAT_MONO16 = 0x1101;
const SCRATCH = 0x1000, PCM = 0x40000;

let mem: Uint8Array;
let dv: DataView;
let posted: Array<{ type: string; payload?: { id?: number } }>;

function fakeProcess(): unknown {
    let next = 0x80000;
    return { memory: { alloc: (n: number) => { const p = next; next += n + 16; return p; } }, getCurrentMemory: () => mem };
}

function module(): { al: OpenAL; call: (name: string, ...args: number[]) => number; gen: (name: string) => number } {
    const al = new OpenAL();
    al.initialize(fakeProcess() as never);
    const call = (name: string, ...args: number[]) => (al.exports[name] as (c: unknown, m: Uint8Array, a: number[]) => number)({}, mem, args);
    const gen = (name: string) => { call(name, 1, SCRATCH); return dv.getUint32(SCRATCH, true); };
    return { al, call, gen };
}

const throughCodec = (s: OpenALState) => decodeValue(encodeValue(s as unknown as SaveValue)) as unknown as OpenALState;

preserveGlobals("postMessage");
beforeEach(() => {
    posted = [];
    (globalThis as { postMessage?: unknown }).postMessage = (msg: { type: string; payload?: { id?: number } }) => { posted.push(msg); };
    mem = new Uint8Array(1 << 20);
    dv = new DataView(mem.buffer);
});

test("every instance field has a policy", () => {
    expect(Object.keys(new OpenAL()).sort()).toEqual(Object.keys(OPENAL_FIELDS).sort());
});

test("buffers, a looping voice and a queued stream survive capture, codec and restore; playing voices sound again", () => {
    const { al, call, gen } = module();
    call("alcMakeContextCurrent", call("alcCreateContext", call("alcOpenDevice", 0), 0));
    const loop = gen("alGenSources");
    const stream = gen("alGenSources");
    const a = gen("alGenBuffers"), b = gen("alGenBuffers");
    for (let i = 0; i < 4096; i += 2) dv.setInt16(PCM + i, 1000 + i, true);
    call("alBufferData", a, AL_FORMAT_MONO16, PCM, 4096, 22050);
    call("alBufferData", b, AL_FORMAT_MONO16, PCM, 2048, 22050);
    call("alSourcei", loop, AL_BUFFER, a);
    call("alSourcei", loop, AL_LOOPING, 1);
    call("alSourcef", loop, AL_GAIN, new Uint32Array(new Float32Array([0.5]).buffer)[0]!);
    call("alSourcePlay", loop);
    dv.setUint32(SCRATCH, a, true);
    dv.setUint32(SCRATCH + 4, b, true);
    call("alSourceQueueBuffers", stream, 2, SCRATCH);
    call("alSourcePlay", stream);

    const first = al.captureSavestate();
    expect(first.sources.map(s => [s.id, s.state, s.looping, s.queue])).toEqual([[loop, AL_PLAYING, true, []], [stream, AL_PLAYING, false, [a, b]]]);

    const { al: fresh, call: freshCall, gen: freshGen } = module();
    posted = [];
    fresh.restoreSavestate(throughCodec(first));
    expect(JSON.stringify(encodeValue(fresh.captureSavestate() as unknown as SaveValue))).toBe(JSON.stringify(encodeValue(first as unknown as SaveValue)));
    expect(posted.filter(m => m.type === "audio_register").length).toBe(2);
    freshCall("alGetSourcei", loop, AL_SOURCE_STATE, SCRATCH);
    expect(dv.getInt32(SCRATCH, true)).toBe(AL_PLAYING);
    freshCall("alGetSourcei", stream, AL_BUFFERS_QUEUED, SCRATCH);
    expect(dv.getInt32(SCRATCH, true)).toBe(2);
    expect(freshGen("alGenSources")).toBe(stream + 1);
});

test("both modules register as participants covering their DLLs", () => {
    const removeAl = new OpenAL().registerSavestate();
    const removeAlut = new ALUT().registerSavestate();
    try {
        const covered = savestateParticipants.coveredModules();
        expect(covered.has("wrap_oal") && covered.has("openal32") && covered.has("alut")).toBe(true);
    } finally {
        removeAl();
        removeAlut();
    }
});

test("buffer data is saved as 64 KiB blobs and a version 1 state with inline data still restores", () => {
    const { al, call, gen } = module();
    call("alcMakeContextCurrent", call("alcCreateContext", call("alcOpenDevice", 0), 0));
    const big = gen("alGenBuffers");
    for (let i = 0; i < 150000; i++) mem[PCM + i] = (i * 7) & 0xff;
    call("alBufferData", big, AL_FORMAT_MONO16, PCM, 150000, 44100);
    const remove = al.registerSavestate();
    const participant = () => savestateParticipants.all().find(p => p.id === "openal")!;
    const blobs = new Map<string, Uint8Array>();
    let saved: { buffers: Array<{ data: string[] }> };
    try {
        expect(participant().version).toBe(2);
        let n = 0;
        saved = participant().capture({
            ref: () => 0, patchRam: () => {}, overrideCpu: () => {}, cpuOverride: () => null,
            blob: (bytes) => { const name = `b${n++}`; blobs.set(name, bytes.slice()); return name; },
        }) as unknown as { buffers: Array<{ data: string[] }> };
    } finally { remove(); }
    expect(saved.buffers[0]!.data.length).toBe(3);
    expect([...blobs.values()].map(b => b.byteLength)).toEqual([65536, 65536, 150000 - 131072]);
    const original = al.captureSavestate().buffers[0]!.data;
    const restoredFrom = (state: unknown) => {
        const { al: fresh } = module();
        const undo = fresh.registerSavestate();
        try {
            participant().restore(state as SaveValue, { object: () => null, blob: (hash) => blobs.get(hash)! });
            return fresh.captureSavestate().buffers[0]!.data;
        } finally { undo(); }
    };
    expect(restoredFrom(saved)).toEqual(original);
    const undo = al.registerSavestate();
    let migrated: SaveValue;
    try { migrated = savestateParticipants.migrate("openal", 1, throughCodec(al.captureSavestate()) as unknown as SaveValue); } finally { undo(); }
    expect(restoredFrom(migrated)).toEqual(original);
});
