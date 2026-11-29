const ASSET_BASE = import.meta.env?.BASE_URL ?? '/';

export interface V2Exports {
    v2_init(base: number, bss: number, dat: number, patchmap: number, sr: number, pc: number, seed: number): void;
    v2_render(base: number, bss: number, dat: number, buf: number, len: number, buf2: number, add: number): void;
    v2_midi(base: number, bss: number, dat: number, ptr: number, seed: number): number;
    v2_setglobals(base: number, bss: number, dat: number, ptr: number, pc: number): void;
}

export interface RonanHost {
    tick(): void;
    process(buf: number, len: number): void;
    noteOn(): void;
    noteOff(): void;
    setCtl(ctl: number, val: number): void;
    init(): void;
    setSr(sr: number): void;
}

export interface V2Accel {
    memory: WebAssembly.Memory;
    api: V2Exports;
}

export const v2Counters = { renders: 0, samples: 0, midi: 0, inits: 0, globals: 0, ronanCalls: 0, ronanFailures: 0, noAccel: 0, patchLost: 0, ms: 0 };

// @transient(Wasm instance tied to the active process memory)
let current: V2Accel | null = null;
// @transient(in-flight Wasm loading keyed by the active process memory)
let loading: WebAssembly.Memory | null = null;
// @transient(asset loading diagnostic)
let failure: string | null = null;
// @transient(callback binding derived from addresses in the current image)
let ronan: RonanHost | null = null;

export function setRonanHost(host: RonanHost | null): void {
    ronan = host;
}

export function instantiateV2(bytes: BufferSource, memory: WebAssembly.Memory): V2Accel {
    const call = <K extends keyof RonanHost>(k: K) => (...a: number[]) => {
        v2Counters.ronanCalls++;
        const h = ronan;
        if (!h) { v2Counters.ronanFailures++; return; }
        (h[k] as (...x: number[]) => void)(...a);
    };
    const env = {
        memory,
        pow: Math.pow, log: Math.log, sin: Math.sin, cos: Math.cos, atan2: Math.atan2,
        ronan_tick: call('tick'), ronan_process: call('process'), ronan_noteon: call('noteOn'),
        ronan_noteoff: call('noteOff'), ronan_setctl: call('setCtl'), ronan_init: call('init'), ronan_setsr: call('setSr'),
    };
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env });
    const api = instance.exports as unknown as V2Exports;
    if (typeof api.v2_render !== 'function' || typeof api.v2_midi !== 'function') throw new Error('v2synth: unexpected WASM ABI');
    return { memory, api };
}

export function v2AccelFor(mem: Uint8Array): V2Accel | null {
    return current !== null && current.memory.buffer === mem.buffer ? current : null;
}

export function v2AccelReady(memory: WebAssembly.Memory | null | undefined): boolean {
    return current !== null && current.memory === memory;
}

export function v2AccelState(): { ready: boolean; failure: string | null } {
    return { ready: current !== null, failure };
}

export function loadV2Accel(memory: WebAssembly.Memory | null | undefined, request: typeof fetch = fetch): void {
    if (!memory || typeof WebAssembly === 'undefined') return;
    if (current?.memory === memory || loading === memory) return;
    current = null;
    loading = memory;
    (async () => {
        const asset = memory.buffer instanceof SharedArrayBuffer ? 'v2synth-shared.wasm' : 'v2synth.wasm';
        const response = await request(ASSET_BASE + asset);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const accel = instantiateV2(await response.arrayBuffer(), memory);
        if (loading === memory) { current = accel; failure = null; }
    })().catch((error) => { failure = String(error); }).finally(() => { if (loading === memory) loading = null; });
}

export function resetV2Accel(): void {
    current = null;
    loading = null;
    ronan = null;
    for (const k of Object.keys(v2Counters) as Array<keyof typeof v2Counters>) v2Counters[k] = 0;
}
