import {
    createAudioRingBuffer, getCtrl, setCtrl, writeRingData, CTRL_BLOCK_BYTES, CTRL_FLAGS,
    CTRL_PLAY_CURSOR, CTRL_RESERVED as CTRL_RESET_POSITION, CTRL_STATE, CTRL_WRITE_CURSOR,
    FLAG_CIRCULAR, FLAG_STREAMING, STATE_PLAYING, STATE_STOPPED,
} from '../../audio/audio-ring-buffer';
import { allocateComObject, freeComObject } from '../core/com/com-memory';
import { installComVtable } from '../core/com/install-com-vtable';
import { readGuidFromMem, writeGuidToMem } from '../core/com/typelib/typelib-types';
import { isValidUserAddress } from '../core/memory/address-guard';
import { Marshaler } from '../core/memory/marshaler';
import { Mem } from '../core/memory/mem-accessor';
import type { Process } from '../core/process';
import { TimerKind } from '../core/scheduler/types';
import { System } from '../core/system';
import type { ThunkImplementation } from '../core/thunking/thunk-dispatcher';
import { TimeService } from '../runtime/time';
import { ensureAudioStatsSab } from './audio-stats-sab';

export const CLSID_MMDEVICE_ENUMERATOR = 'bcde0395-e52f-467c-8e3d-c4579291692e';
const UNKNOWN = '00000000-0000-0000-c000-000000000046';
const ENDPOINT_ID = '{0.0.0.00000000}.{D21C932D-30D3-4DFB-B780-7A29A45EFB7B}';
const ENDPOINT_NAME = 'Speakers (BottleShip)';
const FRIENDLY_NAME = 'a45c254e-df1c-4efd-8020-67d146a850e0';
const DEVICE_FORMAT = 'f19f064d-082c-4e27-bc73-6882a1bb8e4c';
const IEEE_FLOAT = '00000003-0000-0010-8000-00aa00389b71';
const PCM = '00000001-0000-0010-8000-00aa00389b71';

const POINTER = 0x80004003;
const NO_INTERFACE = 0x80004002;
const INVALID_ARG = 0x80070057;
const OUT_OF_MEMORY = 0x8007000e;
const NOT_FOUND = 0x80070490;

const NOT_INITIALIZED = 0x88890001;
const ALREADY_INITIALIZED = 0x88890002;
const NOT_STOPPED = 0x88890005;
const BUFFER_OPERATION_PENDING = 0x8889000b;
const EXCLUSIVE_MODE_NOT_ALLOWED = 0x8889000e;
const BUFFER_TOO_LARGE = 0x88890006;
const OUT_OF_ORDER = 0x88890007;
const UNSUPPORTED_FORMAT = 0x88890008;
const INVALID_SIZE = 0x88890009;
const EVENT_NOT_EXPECTED = 0x88890011;
const EVENT_NOT_SET = 0x88890014;
const EVENT_CALLBACK = 0x40000;
const SAMPLE_RATE = 48000;
const PERIOD_FRAMES = 480;

const IIDS = {
    enumerator: 'a95664d2-9614-4f35-a746-de8db63617e6',
    collection: '0bd7a1be-7a1a-44db-8397-cc5392387b5e',
    endpoint: 'd666063f-1587-4e43-81f1-b948e807363f',
    properties: '886d8eeb-8cf2-4446-8d02-cdba1dbdcf99',
    client: '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2',
    render: 'f294acfc-3146-4483-a7bf-addca7c260e2',
    clock: 'cd63314f-3fba-4a1b-812c-ef96358728e7',
    session: 'f4b1a599-7266-4319-a8ca-e70acb11e8cd',
} as const;

type Interface = keyof typeof IIDS;
interface ObjectState {
    addr: number;
    refs: number;
    kind: Interface;
    // Number of endpoints in a collection, or the shared client of a service.
    value: number;
    notifications?: number[];
}

interface StreamState {
    address: number;
    channels: number;
    rate: number;
    bits: number;
    frames: number;
    flags: number;
    staging: number;
    pending: number;
    write: number;
    read: number;
    played: number;
    event: number;
    timer: number;
    started: boolean;
    displayName: string;
    iconPath: string;
    grouping: string;
}

interface Stream extends StreamState {
    sab: SharedArrayBuffer;
}

export interface MMDeviceState {
    tables: [Interface, number][];
    objects: ObjectState[];
    streams: (StreamState & { data: Uint8Array })[];
}

const audioId = (address: number) => (address ^ 0x80000000) >>> 0;
const writeU64 = (ptr: number, value: number) => {
    Mem.writeUint32(ptr, value >>> 0);
    Mem.writeUint32(ptr + 4, Math.floor(value / 0x100000000));
};

function writeMixFormat(mem: Uint8Array, ptr: number): void {
    Mem.writeUint16(ptr, 0xfffe);
    Mem.writeUint16(ptr + 2, 2);
    Mem.writeUint32(ptr + 4, SAMPLE_RATE);
    Mem.writeUint32(ptr + 8, SAMPLE_RATE * 8);
    Mem.writeUint16(ptr + 12, 8);
    Mem.writeUint16(ptr + 14, 32);
    Mem.writeUint16(ptr + 16, 22);
    Mem.writeUint16(ptr + 18, 32);
    Mem.writeUint32(ptr + 20, 3);
    writeGuidToMem(mem, ptr + 24, IEEE_FLOAT);
}

function readFormat(mem: Uint8Array, ptr: number) {
    if (!isValidUserAddress(mem, ptr, 18, 'r')) return null;
    const tag = Mem.readUint16(ptr);
    const channels = Mem.readUint16(ptr + 2) ?? 0;
    const rate = Mem.readUint32(ptr + 4) ?? 0;
    const bits = Mem.readUint16(ptr + 14) ?? 0;
    const extensible = tag === 0xfffe && isValidUserAddress(mem, ptr, 40, 'r') && (Mem.readUint16(ptr + 16) ?? 0) >= 22
        ? readGuidFromMem(mem, ptr + 24) : null;
    const float = tag === 3 || extensible === IEEE_FLOAT;
    const pcm = tag === 1 || extensible === PCM;
    if (!(float && bits === 32 || pcm && (bits === 16 || bits === 8))) return null;
    if (channels < 1 || channels > 2 || rate < 8000 || rate > 192000) return null;
    if (Mem.readUint16(ptr + 12) !== channels * (bits / 8)) return null;
    return { channels, rate, bits };
}

/** A guest WASAPI shared-mode render endpoint, backed by the browser audio mixer. */
export class MMDevice {
    private readonly tables = new Map<Interface, number>();
    private readonly objects = new Map<number, ObjectState>();
    private readonly streams = new Map<number, Stream>();

    constructor(private readonly process: Process, private readonly taskAlloc: (bytes: number) => number) {
        this.scheduler.timerWheel.bind(TimerKind.AUDIO_RENDER, (address, _arg, timer) => {
            const stream = this.streams.get(address);
            if (!stream || stream.timer !== timer) return;
            if (stream.frames - this.padding(stream) >= this.period(stream)) this.scheduler.setEvent(stream.event);
        });
    }

    private get scheduler() {
        return System.getInstance().scheduler;
    }

    create(clsid: string, iid: string, out: number): number | null {
        if (clsid !== CLSID_MMDEVICE_ENUMERATOR) return null;
        Mem.writeUint32(out, 0);
        if (iid !== IIDS.enumerator && iid !== UNKNOWN) return NO_INTERFACE;
        return this.createObject('enumerator', out);
    }

    private createObject(kind: Interface, out: number, value = 0): number {
        if (!out || !Mem.writeUint32(out, 0)) return POINTER;
        const table = this.tables.get(kind) || this.install(kind);
        if (!table) return OUT_OF_MEMORY;
        const address = allocateComObject(this.process.memory, this.process.getCurrentMemory(), table);
        if (!address) return OUT_OF_MEMORY;
        this.objects.set(address, { addr: address, refs: 1, kind, value });
        if (kind === 'clock' || kind === 'render' || kind === 'session') this.addRef(value);
        Mem.writeUint32(out, address);
        return 0;
    }

    private addRef(address: number): number {
        const object = this.objects.get(address);
        return object ? ++object.refs : 0;
    }

    private release(address: number): number {
        const object = this.objects.get(address);
        if (!object) return 0;
        if (--object.refs > 0) return object.refs;
        this.objects.delete(address);
        if (object.kind === 'clock' || object.kind === 'render' || object.kind === 'session') this.release(object.value);
        const stream = this.streams.get(address);
        if (stream) {
            this.detach(stream);
            this.process.memory.free(stream.staging);
            this.streams.delete(address);
        }
        freeComObject(this.process.memory, address);
        return 0;
    }

    private install(kind: Interface, existingVtableAddr?: number): number {
        const definitions: [string, number, ThunkImplementation][] = [
            ['QueryInterface', 3, (_ctx, mem, [self, iid, out]) => {
                if (!out || !Mem.writeUint32(out, 0) || !isValidUserAddress(mem, iid, 16, 'r')) return POINTER;
                const id = readGuidFromMem(mem, iid);
                if (id !== UNKNOWN && id !== IIDS[kind]) return NO_INTERFACE;
                if (!this.addRef(self)) return POINTER;
                Mem.writeUint32(out, self);
                return 0;
            }],
            ['AddRef', 1, (_ctx, _mem, [self]) => this.addRef(self)],
            ['Release', 1, (_ctx, _mem, [self]) => this.release(self)],
            ...this.methods(kind),
        ];
        const info = installComVtable(this.process, {
            moduleName: 'ole32', logLabel: 'MMDevice.' + kind, existingVtableAddr,
            methods: definitions.map(([name, argCount]) => ({
                name: 'MMDevice_' + kind + '_' + name, argCount, stackCleanupBytes: argCount * 4,
            })),
            handlers: Object.fromEntries(definitions.map(([name, , call]) => ['MMDevice_' + kind + '_' + name, call])),
        });
        if (info) this.tables.set(kind, info.vtableAddr);
        return info?.vtableAddr ?? 0;
    }

    private methods(kind: Interface): [string, number, ThunkImplementation][] {
        const create = (iface: Interface, out: number, value?: number) => this.createObject(iface, out, value);
        switch (kind) {
            case 'enumerator': return [
                ['EnumAudioEndpoints', 4, (_c, _m, [, flow, mask, out]) => {
                    if (flow > 2 || (mask & ~15)) return INVALID_ARG;
                    return create('collection', out, Number(flow !== 1 && (mask & 1) !== 0));
                }],
                ['GetDefaultAudioEndpoint', 4, (_c, _m, [, flow, role, out]) => {
                    if (!out || !Mem.writeUint32(out, 0)) return POINTER;
                    if (flow > 1 || role > 2) return INVALID_ARG;
                    return flow === 0 ? create('endpoint', out) : NOT_FOUND;
                }],
                ['GetDevice', 3, (_c, _m, [, id, out]) => {
                    if (!out || !Mem.writeUint32(out, 0) || !id) return POINTER;
                    return Marshaler.readStringW(this.process.getCurrentMemory(), id).toUpperCase() === ENDPOINT_ID
                        ? create('endpoint', out) : NOT_FOUND;
                }],
                ['RegisterEndpointNotificationCallback', 2, (_c, _m, [self, callback]) => {
                    const object = this.objects.get(self);
                    if (!object || !callback) return POINTER;
                    const callbacks = object.notifications ??= [];
                    if (callbacks.includes(callback)) return INVALID_ARG;
                    callbacks.push(callback);
                    return 0;
                }],
                ['UnregisterEndpointNotificationCallback', 2, (_c, _m, [self, callback]) => {
                    if (!callback) return POINTER;
                    const callbacks = this.objects.get(self)?.notifications;
                    const index = callbacks?.indexOf(callback) ?? -1;
                    if (index < 0) return NOT_FOUND;
                    callbacks!.splice(index, 1);
                    return 0;
                }],
            ];
            case 'collection': return [
                ['GetCount', 2, (_c, _m, [self, out]) => Mem.writeUint32(out, this.objects.get(self)?.value ?? 0) ? 0 : POINTER],
                ['Item', 3, (_c, _m, [self, index, out]) => {
                    if (!out || !Mem.writeUint32(out, 0)) return POINTER;
                    return index < (this.objects.get(self)?.value ?? 0) ? create('endpoint', out) : INVALID_ARG;
                }],
            ];
            case 'endpoint': return [
                ['Activate', 5, (_c, mem, [, iid, , , out]) => {
                    if (!out || !Mem.writeUint32(out, 0) || !isValidUserAddress(mem, iid, 16, 'r')) return POINTER;
                    return readGuidFromMem(mem, iid) === IIDS.client ? create('client', out) : NO_INTERFACE;
                }],
                ['OpenPropertyStore', 3, (_c, _m, [, mode, out]) => {
                    if (!out || !Mem.writeUint32(out, 0)) return POINTER;
                    return mode === 0 ? create('properties', out) : 0x80070005;
                }],
                ['GetId', 2, (_c, _m, [, out]) => {
                    if (!out || !Mem.writeUint32(out, 0)) return POINTER;
                    const id = this.allocString(ENDPOINT_ID);
                    return id && Mem.writeUint32(out, id) ? 0 : OUT_OF_MEMORY;
                }],
                ['GetState', 2, (_c, _m, [, out]) => Mem.writeUint32(out, 1) ? 0 : POINTER],
            ];
            case 'properties': return [
                ['GetCount', 2, (_c, _m, [, out]) => Mem.writeUint32(out, 2) ? 0 : POINTER],
                ['GetAt', 3, (_c, mem, [, index, out]) => {
                    if (!isValidUserAddress(mem, out, 20, 'rw')) return POINTER;
                    if (index > 1) return INVALID_ARG;
                    writeGuidToMem(mem, out, index === 0 ? FRIENDLY_NAME : DEVICE_FORMAT);
                    Mem.writeUint32(out + 16, index === 0 ? 14 : 0);
                    return 0;
                }],
                ['GetValue', 3, (_c, mem, [, key, out]) => {
                    if (!isValidUserAddress(mem, key, 20, 'r') || !isValidUserAddress(mem, out, 16, 'rw')) return POINTER;
                    const id = readGuidFromMem(mem, key);
                    const pid = Mem.readUint32(key + 16);
                    mem.fill(0, out, out + 16);
                    if (id === FRIENDLY_NAME && pid === 14) {
                        const name = this.allocString(ENDPOINT_NAME);
                        if (!name) return OUT_OF_MEMORY;
                        Mem.writeUint16(out, 31); // VT_LPWSTR
                        Mem.writeUint32(out + 8, name);
                    } else if (id === DEVICE_FORMAT && pid === 0) {
                        const format = this.mixFormat();
                        if (!format) return OUT_OF_MEMORY;
                        Mem.writeUint16(out, 65); // VT_BLOB
                        Mem.writeUint32(out + 8, 40);
                        Mem.writeUint32(out + 12, format);
                    }
                    return 0;
                }],
                ['SetValue', 3, () => 0x80070005],
                ['Commit', 1, () => 0x80070005],
            ];
            case 'client': return this.clientMethods();
            case 'session': return this.sessionMethods();
            case 'render': return [
                ['GetBuffer', 3, (_c, _m, [self, frames, out]) => this.getBuffer(self, frames, out)],
                ['ReleaseBuffer', 3, (_c, _m, [self, frames, flags]) => this.releaseBuffer(self, frames, flags)],
            ];
            case 'clock': return [
                ['GetFrequency', 2, (_c, mem, [self, out]) => {
                    if (!isValidUserAddress(mem, out, 8, 'rw')) return POINTER;
                    writeU64(out, this.serviceStream(self)!.rate);
                    return 0;
                }],
                ['GetPosition', 3, (_c, mem, [self, out, qpc]) => {
                    if (!isValidUserAddress(mem, out, 8, 'rw') || (qpc && !isValidUserAddress(mem, qpc, 8, 'rw'))) return POINTER;
                    const stream = this.serviceStream(self)!;
                    this.padding(stream);
                    writeU64(out, stream.played);
                    if (qpc) writeU64(qpc, Math.floor(TimeService.getInstance().nowMs() * 10000));
                    return 0;
                }],
                ['GetCharacteristics', 2, (_c, _m, [, out]) => Mem.writeUint32(out, 1) ? 0 : POINTER],
            ];
        }
    }

    private clientMethods(): [string, number, ThunkImplementation][] {
        return [
            ['Initialize', 9, (_c, mem, [self, mode, flags, durationLow, durationHigh, , , format]) =>
                this.initializeClient(mem, self, mode, flags, durationLow + durationHigh * 0x100000000, format)],
            ['GetBufferSize', 2, (_c, _m, [self, out]) => this.streamValue(self, out, stream => stream.frames)],
            ['GetStreamLatency', 2, (_c, mem, [self, out]) => {
                const stream = this.streams.get(self);
                if (!stream) return NOT_INITIALIZED;
                if (!isValidUserAddress(mem, out, 8, 'rw')) return POINTER;
                writeU64(out, Math.floor(stream.frames * 10000000 / stream.rate));
                return 0;
            }],
            ['GetCurrentPadding', 2, (_c, _m, [self, out]) => this.streamValue(self, out, stream => this.padding(stream))],
            ['IsFormatSupported', 4, (_c, mem, [, mode, format, closest]) => {
                if (mode > 1) return INVALID_ARG;
                if (mode === 0 && !Mem.writeUint32(closest, 0)) return POINTER;
                if (mode === 1) return EXCLUSIVE_MODE_NOT_ALLOWED;
                if (!isValidUserAddress(mem, format, 18, 'r')) return POINTER;
                if (readFormat(mem, format)) return 0;
                const mix = this.mixFormat();
                if (!mix) return OUT_OF_MEMORY;
                Mem.writeUint32(closest, mix);
                return 1;
            }],
            ['GetMixFormat', 2, (_c, _m, [, out]) => {
                if (!out || !Mem.writeUint32(out, 0)) return POINTER;
                const mix = this.mixFormat();
                return mix && Mem.writeUint32(out, mix) ? 0 : OUT_OF_MEMORY;
            }],
            ['GetDevicePeriod', 3, (_c, mem, [, normal, minimum]) => {
                if (!normal && !minimum) return POINTER;
                if (normal && !isValidUserAddress(mem, normal, 8, 'rw') || minimum && !isValidUserAddress(mem, minimum, 8, 'rw')) return POINTER;
                if (normal) writeU64(normal, 100000);
                if (minimum) writeU64(minimum, 100000);
                return 0;
            }],
            ['Start', 1, (_c, _m, [self]) => this.start(self)],
            ['Stop', 1, (_c, _m, [self]) => this.stop(self)],
            ['Reset', 1, (_c, _m, [self]) => this.resetClient(self)],
            ['SetEventHandle', 2, (_c, _m, [self, event]) => {
                const stream = this.streams.get(self);
                if (!stream) return NOT_INITIALIZED;
                if (!(stream.flags & EVENT_CALLBACK)) return EVENT_NOT_EXPECTED;
                if (!event || stream.event) return INVALID_ARG;
                stream.event = event;
                return 0;
            }],
            ['GetService', 3, (_c, mem, [self, iid, out]) => {
                if (!out || !Mem.writeUint32(out, 0) || !isValidUserAddress(mem, iid, 16, 'r')) return POINTER;
                if (!this.streams.has(self)) return NOT_INITIALIZED;
                const id = readGuidFromMem(mem, iid);
                if (id === IIDS.render) return this.createObject('render', out, self);
                if (id === IIDS.clock) return this.createObject('clock', out, self);
                if (id === IIDS.session) return this.createObject('session', out, self);
                return NO_INTERFACE;
            }],
        ];
    }

    private sessionMethods(): [string, number, ThunkImplementation][] {
        const getString = (self: number, out: number, field: 'displayName' | 'iconPath') => {
            if (!out || !Mem.writeUint32(out, 0)) return POINTER;
            const address = this.allocString(this.serviceStream(self)![field]);
            return address && Mem.writeUint32(out, address) ? 0 : OUT_OF_MEMORY;
        };
        const setString = (mem: Uint8Array, self: number, value: number, field: 'displayName' | 'iconPath') => {
            if (!isValidUserAddress(mem, value, 2, 'r')) return POINTER;
            this.serviceStream(self)![field] = Marshaler.readStringW(mem, value);
            return 0;
        };
        return [
            ['GetState', 2, (_c, _m, [self, out]) => out && Mem.writeUint32(out, this.serviceStream(self)!.started ? 1 : 0) ? 0 : POINTER],
            ['GetDisplayName', 2, (_c, _m, [self, out]) => getString(self, out, 'displayName')],
            ['SetDisplayName', 3, (_c, mem, [self, value]) => setString(mem, self, value, 'displayName')],
            ['GetIconPath', 2, (_c, _m, [self, out]) => getString(self, out, 'iconPath')],
            ['SetIconPath', 3, (_c, mem, [self, value]) => setString(mem, self, value, 'iconPath')],
            ['GetGroupingParam', 2, (_c, mem, [self, out]) => {
                if (!isValidUserAddress(mem, out, 16, 'rw')) return POINTER;
                writeGuidToMem(mem, out, this.serviceStream(self)!.grouping);
                return 0;
            }],
            ['SetGroupingParam', 3, (_c, mem, [self, value]) => {
                if (!isValidUserAddress(mem, value, 16, 'r')) return POINTER;
                this.serviceStream(self)!.grouping = readGuidFromMem(mem, value);
                return 0;
            }],
            // This virtual endpoint does not deliver session notifications. Match Wine's
            // IAudioSessionControl, which accepts registration and removal without calling the sink.
            ['RegisterAudioSessionNotification', 2, () => 0],
            ['UnregisterAudioSessionNotification', 2, () => 0],
        ];
    }

    private allocString(text: string): number {
        const ptr = this.taskAlloc((text.length + 1) * 2);
        if (ptr) {
            for (let i = 0; i < text.length; i++) Mem.writeUint16(ptr + i * 2, text.charCodeAt(i));
            Mem.writeUint16(ptr + text.length * 2, 0);
        }
        return ptr;
    }

    private mixFormat(): number {
        const ptr = this.taskAlloc(40);
        if (ptr) writeMixFormat(this.process.getCurrentMemory(), ptr);
        return ptr;
    }

    private streamValue(address: number, out: number, value: (stream: Stream) => number): number {
        const stream = this.streams.get(address);
        if (!stream) return NOT_INITIALIZED;
        return Mem.writeUint32(out, value(stream)) ? 0 : POINTER;
    }

    private serviceStream(address: number): Stream | undefined {
        return this.streams.get(this.objects.get(address)?.value ?? 0);
    }

    private frameBytes(stream: StreamState): number {
        return stream.channels * (stream.bits / 8);
    }

    private period(stream: StreamState): number {
        return Math.ceil(PERIOD_FRAMES * stream.rate / SAMPLE_RATE);
    }

    private size(stream: StreamState): number {
        return (stream.frames + 1) * this.frameBytes(stream);
    }

    private attach(state: StreamState, data?: Uint8Array): Stream {
        const sab = createAudioRingBuffer(this.size(state), {
            channels: state.channels, sampleRate: state.rate, bitsPerSample: state.bits,
        }, true);
        setCtrl(sab, CTRL_FLAGS, FLAG_STREAMING | FLAG_CIRCULAR);
        if (data) writeRingData(sab, 0, data, data.length);
        setCtrl(sab, CTRL_PLAY_CURSOR, state.read);
        setCtrl(sab, CTRL_WRITE_CURSOR, state.write);
        setCtrl(sab, CTRL_RESET_POSITION, 1);
        setCtrl(sab, CTRL_STATE, state.started ? STATE_PLAYING : STATE_STOPPED);
        ensureAudioStatsSab();
        self.postMessage({ type: 'audio_register', payload: { id: audioId(state.address), sab } });
        const stream = { ...state, sab };
        this.streams.set(state.address, stream);
        return stream;
    }

    private detach(stream: Stream): void {
        if (stream.timer) this.scheduler.timerWheel.cancel(stream.timer);
        self.postMessage({ type: 'audio_unregister', payload: { id: audioId(stream.address) } });
    }

    private initializeClient(mem: Uint8Array, address: number, mode: number, flags: number, duration: number, format: number): number {
        if (this.streams.has(address)) return ALREADY_INITIALIZED;
        if (mode > 1 || duration > 20000000) return INVALID_ARG;
        if (mode !== 0) return EXCLUSIVE_MODE_NOT_ALLOWED;
        if (!isValidUserAddress(mem, format, 18, 'r')) return POINTER;
        const desc = readFormat(mem, format);
        if (!desc) return UNSUPPORTED_FORMAT;
        const frames = Math.ceil(Math.max(200000, duration) * desc.rate / 10000000);
        const staging = this.process.memory.alloc(frames * desc.channels * (desc.bits / 8));
        if (!staging) return OUT_OF_MEMORY;
        this.attach({
            address, ...desc, frames, flags, staging,
            pending: -1, write: 0, read: 0, played: 0, event: 0, timer: 0, started: false,
            displayName: '', iconPath: '', grouping: '00000000-0000-0000-0000-000000000000',
        });
        return 0;
    }

    private padding(stream: Stream): number {
        const size = this.size(stream);
        const cursor = getCtrl(stream.sab, CTRL_PLAY_CURSOR);
        stream.played += ((cursor - stream.read + size) % size) / this.frameBytes(stream);
        stream.read = cursor;
        return ((stream.write - cursor + size) % size) / this.frameBytes(stream);
    }

    private getBuffer(address: number, frames: number, out: number): number {
        const stream = this.serviceStream(address);
        if (!out || !Mem.writeUint32(out, 0)) return POINTER;
        if (!stream) return NOT_INITIALIZED;
        if (stream.pending >= 0) return OUT_OF_ORDER;
        if (!frames) return 0;
        if (frames > stream.frames - this.padding(stream)) return BUFFER_TOO_LARGE;
        stream.pending = frames;
        Mem.writeUint32(out, stream.staging);
        return 0;
    }

    private releaseBuffer(address: number, frames: number, flags: number): number {
        const stream = this.serviceStream(address);
        if (!stream) return NOT_INITIALIZED;
        if (!frames) {
            stream.pending = -1;
            return 0;
        }
        if (stream.pending < 0) return OUT_OF_ORDER;
        if (frames > stream.pending) return INVALID_SIZE;
        const bytes = frames * this.frameBytes(stream);
        const src = this.process.getCurrentMemory().subarray(stream.staging, stream.staging + bytes);
        if (flags & 2) src.fill(stream.bits === 8 ? 128 : 0);
        writeRingData(stream.sab, stream.write, src, bytes);
        stream.write = (stream.write + bytes) % this.size(stream);
        stream.pending = -1;
        setCtrl(stream.sab, CTRL_WRITE_CURSOR, stream.write);
        return 0;
    }

    private start(address: number): number {
        const stream = this.streams.get(address);
        if (!stream) return NOT_INITIALIZED;
        if (stream.started) return NOT_STOPPED;
        if ((stream.flags & EVENT_CALLBACK) && !stream.event) return EVENT_NOT_SET;
        stream.started = true;
        setCtrl(stream.sab, CTRL_STATE, STATE_PLAYING);
        if (stream.event) {
            stream.timer = this.scheduler.timerWheel.add(10, true, TimerKind.AUDIO_RENDER, address, TimeService.getInstance().nowMs());
            if (stream.frames - this.padding(stream) >= this.period(stream)) this.scheduler.setEvent(stream.event);
        }
        return 0;
    }

    private stop(address: number): number {
        const stream = this.streams.get(address);
        if (!stream) return NOT_INITIALIZED;
        if (!stream.started) return 1;
        stream.started = false;
        setCtrl(stream.sab, CTRL_STATE, STATE_STOPPED);
        if (stream.timer) this.scheduler.timerWheel.cancel(stream.timer);
        stream.timer = 0;
        return 0;
    }

    private resetClient(address: number): number {
        const stream = this.streams.get(address);
        if (!stream) return NOT_INITIALIZED;
        if (stream.started) return NOT_STOPPED;
        if (stream.pending >= 0) return BUFFER_OPERATION_PENDING;
        stream.played = stream.read = stream.write = 0;
        setCtrl(stream.sab, CTRL_PLAY_CURSOR, 0);
        setCtrl(stream.sab, CTRL_WRITE_CURSOR, 0);
        setCtrl(stream.sab, CTRL_RESET_POSITION, 1);
        return 0;
    }

    capture(): MMDeviceState | null {
        if (!this.tables.size) return null;
        return {
            tables: [...this.tables],
            objects: [...this.objects.values()].map(object => structuredClone(object)),
            streams: [...this.streams.values()].map(stream => {
                this.padding(stream);
                const { sab, ...state } = stream;
                return { ...state, data: new Uint8Array(sab, CTRL_BLOCK_BYTES).slice() };
            }),
        };
    }

    restore(state: MMDeviceState | null): void {
        this.reset();
        if (!state) return;
        for (const [kind, addr] of state.tables) {
            if (!this.install(kind, addr)) throw new Error('MMDevice: could not restore ' + kind + ' vtable');
        }
        for (const object of state.objects) this.objects.set(object.addr, structuredClone(object));
        for (const { data, ...stream } of state.streams) this.attach(stream, data);
    }

    reset(): void {
        for (const stream of this.streams.values()) this.detach(stream);
        this.streams.clear();
        this.objects.clear();
        this.tables.clear();
    }
}
