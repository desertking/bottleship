import { Logger, LogCategory } from '../../../logger';
import { Mem } from '../../../memory/mem-accessor';
import { System } from '../../../system';
import { getFpuControlWord, setFpuControlWord } from '../../../fpu-helper';
import type { HookedFunctionMatch, LibDescriptor, ResolverModuleView } from '../../types';
import { libHleManager } from '../../lib-hle-manager';
import { loadV2Accel, resetV2Accel, setRonanHost, v2AccelFor, v2AccelReady, v2AccelState, v2Counters } from './kernel';

const FN_INIT = 'synthInit';
const FN_RENDER = 'synthRender';
const FN_MIDI = 'synthProcessMIDI';
const FN_GLOBALS = 'synthSetGlobals';

const SYN_SIZE = 0x1e2cc8;
const BSS_TO_DATA = 0x82344;

function hexPattern(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
}

const SIG: Record<string, { hex: string; mask: string }> = {
    [FN_INIT]: {
        hex: '608b44242850e813d0ffff31c0b9c82c1e00bf484f8c00f3aa8b442428a3544f8c00e894e3ffff8b442424a3484f8c00b120bd5c6e8c00e81eefffff8dad2802',
        mask: 'xxxxxxx????xxxxxxxx????xxxxxxx????xxxxxxxxxx????xxx????xxxxxxxxx',
    },
    [FN_RENDER]: {
        hex: '609bd93d444f8c0066a1444f8c006625fff0660d3f0066a3044f8c009bdbe3d92d044f8c008b4c2428890d107caa008b7c2430893d207caa008b7c242c893d1c',
        mask: 'xxxx????xx????xxxxxxxxxx????xxxxx????xxxxxx????xxxxxx????xxxxxx?',
    },
    [FN_MIDI]: {
        hex: '609bd93d444f8c0066a1444f8c006625fff0660d3f0066a3044f8c009bdbe3d92d044f8c008b74242431c08a06a88074163cfd750ad92d444f8c0061c20400a3',
        mask: 'xxxx????xx????xxxxxxxxxx????xxxxx????xxxxxxxxxxxxxxxxxx????xxxxx',
    },
    [FN_GLOBALS]: {
        hex: '6031c031c98b7424248d3d9ceea700b116aca3044f8c00db05044f8c00d91f8d7f044975ec8d359ceea7008d2df4eea700e850f3ffff8d35aceea7008d2d64c9',
        mask: 'xxxxxxxxxxx????xxxx????xx????xxxxxxxxxx????xx????xxxxxxx????xx??',
    },
};

interface V2Site {
    bss: number;
    dat: number;
    data: number;
    ronanInit: number;
    ronanNoteOn: number;
    ronanNoteOff: number;
    ronanTick: number;
    ronanProcess: number;
    ronanSetCtl: number;
    ronanSetSr: number;
}

// @transient(addresses resolved from the active image and cleared when the game switches)
let site: V2Site | null = null;

// @transient(active V2 worker dispatch address, cleared on HLE reset)
let offloadedRenderEntry: number | undefined;
export function setV2OffloadedRenderEntry(entry?: number): void {
    offloadedRenderEntry = entry;
}

// The guest seeds new oscillators from RDTSC. Keep the active seeds in guest
// RAM and draw fresh entropy when the synthesizer initializes another voice.
const noiseSeed = (): number => (Math.random() * 0x100000000) >>> 0;

const flagOn = (): boolean => (globalThis as { __v2SynthHle?: boolean }).__v2SynthHle === true;

function v86Handle(): any {
    const v86 = (System.getInstance() as { process?: { v86?: { cpu?: unknown; v86?: { cpu?: unknown } } } }).process?.v86;
    return v86;
}

function cpuMemory(): WebAssembly.Memory | undefined {
    const v86 = v86Handle();
    const cpu = (v86?.cpu ?? v86?.v86?.cpu) as { wasm_memory?: WebAssembly.Memory } | undefined;
    return cpu?.wasm_memory;
}

export function prepareV2Synth(): void {
    if (!flagOn()) return;
    loadV2Accel(cpuMemory());
}

// @transient(wall-clock delay before scanning a restored image)
let loadSettledAt = 0;

export function v2SynthReady(staged: boolean, loaded: boolean): boolean {
    if (!flagOn() || !v2AccelReady(cpuMemory())) return false;
    if (staged && !loaded) { loadSettledAt = 0; return false; }
    if (loaded && loadSettledAt === 0) { loadSettledAt = performance.now(); return false; }
    return !loaded || performance.now() - loadSettledAt > 8000;
}

const rel32Target = (at: number): number | null => {
    const r = Mem.readUint32(at + 1);
    return r === null ? null : (at + 5 + (r | 0)) >>> 0;
};

function matchBytes(addr: number, hex: string, mask: string): boolean {
    const p = hexPattern(hex);
    for (let i = 0; i < p.length; i++) {
        if (mask[i] !== 'x') continue;
        if (Mem.readUint8(addr + i) !== p[i]) return false;
    }
    return true;
}

function resolveV2(view: ResolverModuleView): HookedFunctionMatch[] {
    if (!flagOn()) return [];
    const at = (id: string) => view.signatureHits.find(h => h.signatureId === id)?.address;
    const init = at(FN_INIT), render = at(FN_RENDER), midi = at(FN_MIDI), globals = at(FN_GLOBALS);
    if (init === undefined || render === undefined || midi === undefined || globals === undefined) return [];
    const refuse = (why: string): HookedFunctionMatch[] => {
        Logger.warn(LogCategory.SYSTEM, `[v2synth] ${view.module.name}: ${why} — refusing to hook`);
        return [];
    };
    if (Mem.readUint32(init + 14) !== SYN_SIZE) return refuse('SYN size differs');
    const data = Mem.readUint32(init + 19);
    if (data === null) return refuse('data address unreadable');
    if (Mem.readUint32(render + 4) !== data - 4 || Mem.readUint32(midi + 4) !== data - 4) return refuse('oldfpcw is not data-4');
    if (Mem.readUint32(render + 0x18) !== data - 0x44) return refuse('temp is not data-0x44');
    const calc = rel32Target(init + 34);
    if (calc === null || Mem.readUint8(calc) !== 0xa3 || Mem.readUint32(calc + 1) !== data - 0x44) return refuse('calcNewSampleRate not where expected');
    if (Mem.readUint8(calc + 0x1d) !== 0xd9 || Mem.readUint8(calc + 0x1e) !== 0x1d) return refuse('SRfcobasefrq store not found');
    const dat = Mem.readUint32(calc + 0x1f);
    const setSr = rel32Target(init + 6);
    const stub = (off: number, lead: string): number | null => {
        const a = init - off;
        if (!matchBytes(a, lead + '00000000' + '61c3', 'x'.repeat(lead.length / 2) + '????xx')) return null;
        return rel32Target(a + lead.length / 2 - 1);
    };
    const ronanInit = stub(0x2a, '60e8'), ronanNoteOn = stub(0x22, '60e8'), ronanNoteOff = stub(0x1a, '60e8');
    const ronanTick = stub(0x12, '60e8'), ronanProcess = stub(0x0a, '605156e8');
    let ronanSetCtl: number | null = null;
    for (let a = midi + 0x200; a < midi + 0x300; a++) {
        if (matchBytes(a, '605350e80000000061', 'xxxx????x')) { ronanSetCtl = rel32Target(a + 3); break; }
    }
    if (dat === null || setSr === null || ronanInit === null || ronanNoteOn === null || ronanNoteOff === null
        || ronanTick === null || ronanProcess === null || ronanSetCtl === null) return refuse('Ronan callbacks not resolved');
    site = { bss: data - BSS_TO_DATA, dat, data, ronanInit, ronanNoteOn, ronanNoteOff, ronanTick, ronanProcess, ronanSetCtl, ronanSetSr: setSr };
    Logger.log(LogCategory.SYSTEM,
        `[v2synth] ${view.module.name}: synth data 0x${data.toString(16)}, .bss 0x${site.bss.toString(16)}, ` +
        `SR constants 0x${dat.toString(16)}, Ronan tick 0x${ronanTick.toString(16)} process 0x${ronanProcess.toString(16)}`);
    return [
        { name: FN_INIT, address: init },
        ...(render === offloadedRenderEntry ? [] : [{ name: FN_RENDER, address: render }]),
        { name: FN_MIDI, address: midi },
        { name: FN_GLOBALS, address: globals },
    ];
}

function guestCall(target: number, args: number[]): void {
    const v86 = v86Handle();
    const saved = getFpuControlWord(v86);
    if (saved !== null) setFpuControlWord(v86, (saved & 0xf0ff) | 0x3f);
    const r = libHleManager.callGuestSync(target, args, 'stdcall');
    if (saved !== null) setFpuControlWord(v86, saved);
    if (!r.ok) {
        v2Counters.ronanFailures++;
        if (v2Counters.ronanFailures <= 4) Logger.warn(LogCategory.SYSTEM, `[v2synth] Ronan call 0x${target.toString(16)} failed: ${r.reason}`);
    }
}

function installRonan(s: V2Site): void {
    setRonanHost({
        tick: () => guestCall(s.ronanTick, []),
        process: (buf, len) => guestCall(s.ronanProcess, [buf, len]),
        noteOn: () => guestCall(s.ronanNoteOn, []),
        noteOff: () => guestCall(s.ronanNoteOff, []),
        setCtl: (c, v) => guestCall(s.ronanSetCtl, [c, v]),
        init: () => guestCall(s.ronanInit, []),
        setSr: (sr) => guestCall(s.ronanSetSr, [sr]),
    });
}

function liveCwIs24(): number {
    const cw = getFpuControlWord(v86Handle());
    return cw !== null && ((cw >> 8) & 3) === 0 ? 1 : 0;
}

function withAccel(fn: (base: number, s: V2Site, api: NonNullable<ReturnType<typeof v2AccelFor>>['api']) => void): number {
    const mem = Mem.getView();
    const accel = mem ? v2AccelFor(mem) : null;
    const s = site;
    if (!mem || !accel || !s) {
        v2Counters.noAccel++;
        if (v2Counters.noAccel <= 4) Logger.error(LogCategory.SYSTEM, '[v2synth] hook ran without the WASM module bound to guest memory — call skipped');
        return 0;
    }
    const t0 = performance.now();
    fn(mem.byteOffset, s, accel.api);
    v2Counters.ms += performance.now() - t0;
    return 0;
}

export const v2SynthDescriptor: LibDescriptor = {
    id: 'v2synth',
    displayName: 'farbrausch V2 synthesizer (kkrieger build, HLE)',
    minConfidence: 40,
    signatures: Object.fromEntries(Object.entries(SIG).map(([id, s]) => [id, {
        kind: 'bytes' as const, pattern: hexPattern(s.hex), mask: s.mask, section: '.text', weight: 10,
    }])),
    functions: {
        [FN_INIT]: { name: FN_INIT, entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' }, externallyResolved: true, callingConvention: 'stdcall', argCount: 2, required: false },
        [FN_RENDER]: { name: FN_RENDER, entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' }, externallyResolved: true, callingConvention: 'stdcall', argCount: 4, required: false },
        [FN_MIDI]: { name: FN_MIDI, entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' }, externallyResolved: true, callingConvention: 'stdcall', argCount: 1, required: false },
        [FN_GLOBALS]: { name: FN_GLOBALS, entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' }, externallyResolved: true, callingConvention: 'stdcall', argCount: 1, required: false },
    },
    handlers: {
        [FN_INIT]: (_ctx, _memory, args) => withAccel((base, s, api) => {
            v2Counters.inits++;
            api.v2_init(base, s.bss, s.dat, args[0] >>> 0, args[1] >>> 0, liveCwIs24(), noiseSeed());
        }),
        [FN_RENDER]: (_ctx, _memory, args) => withAccel((base, s, api) => {
            v2Counters.renders++;
            v2Counters.samples += args[1] >>> 0;
            api.v2_render(base, s.bss, s.dat, args[0] >>> 0, args[1] >>> 0, args[2] >>> 0, args[3] >>> 0);
        }),
        [FN_MIDI]: (_ctx, _memory, args) => withAccel((base, s, api) => {
            v2Counters.midi++;
            if (api.v2_midi(base, s.bss, s.dat, args[0] >>> 0, noiseSeed()) !== 0) {
                Logger.warn(LogCategory.SYSTEM, '[v2synth] MIDI stream did not advance (realtime message loop) — stopped');
            }
        }),
        [FN_GLOBALS]: (_ctx, _memory, args) => withAccel((base, s, api) => {
            v2Counters.globals++;
            api.v2_setglobals(base, s.bss, s.dat, args[0] >>> 0, liveCwIs24());
        }),
    },
    resolveAdditionalFunctions: resolveV2,
    onActivated(match) {
        if (site) installRonan(site);
        const entries = match.functionMatches.map(f => ({ name: f.name, address: f.address, id: libHleManager.patchFunctionId('v2synth', f.name, match.module.name) }));
        let checks = 0;
        const timer = setInterval(() => {
            checks++;
            for (const e of entries) {
                const jmp = Mem.readUint8(e.address);
                const rel = Mem.readUint32(e.address + 1);
                const stub = rel === null ? null : (e.address + 5 + (rel | 0)) >>> 0;
                const id = stub === null ? null : Mem.readUint32(stub + 1);
                if (jmp !== 0xe9 || id !== e.id) {
                    v2Counters.patchLost++;
                    if (v2Counters.patchLost <= 4) Logger.error(LogCategory.SYSTEM, `[v2synth] patch of ${e.name} no longer reaches its stub (entry 0x${(jmp ?? 0).toString(16)}, stub id ${id} != ${e.id})`);
                }
            }
            if (checks >= 12) clearInterval(timer);
        }, 5000);
        (globalThis as Record<string, unknown>).__v2SynthStats = () => ({ ...v2Counters, wasm: v2AccelState(), site });
    },
    onReset() {
        site = null;
        offloadedRenderEntry = undefined;
        loadSettledAt = 0;
        resetV2Accel();
    },
};

export const __test = { SIG, hexPattern, SYN_SIZE, BSS_TO_DATA };
