import type { PersistedRegistryState } from '../runtime/filesystem/registry-persistence';
import { decodeValue, encodeValue, type EncodedValue, type SaveValue } from './value-codec';
import { validateRamManifest, type RamManifest } from './ram';

export const CONTAINER_MAGIC = 0x56535342;
export const CONTAINER_VERSION = 1;

export interface ParticipantSchema {
    version: number;
    schemaHash: string;
}

export interface CompatibilityKey {
    buildSha: string;
    cpuBackend?: 'wwt-i386';
    contentHash: string;
    configHash: string;
    bootLayout: string;
    participants: Record<string, ParticipantSchema>;
}

export interface SavestateHeader {
    key: CompatibilityKey;
    overlay: string;
    createdAt: number;
    gameId: string;
    ram: RamManifest;
    registry?: PersistedRegistryState['keys'];
}

export interface Savestate {
    header: SavestateHeader;
    sections: Map<string, SaveValue>;
}

export class SavestateFormatError extends Error {}

class Writer {
    private parts: Uint8Array[] = [];
    private size = 0;
    u32(n: number): void { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); this.bytes(b); }
    bytes(b: Uint8Array): void { this.parts.push(b); this.size += b.byteLength; }
    blob(b: Uint8Array): void { this.u32(b.byteLength); this.bytes(b); }
    text(s: string): void { this.blob(new TextEncoder().encode(s)); }
    finish(): Uint8Array {
        const out = new Uint8Array(this.size);
        let off = 0;
        for (const p of this.parts) { out.set(p, off); off += p.byteLength; }
        return out;
    }
}

class Reader {
    private off = 0;
    private readonly view: DataView;
    constructor(private readonly buf: Uint8Array) { this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
    u32(): number {
        if (this.off + 4 > this.buf.byteLength) throw new SavestateFormatError('savestate: truncated');
        const n = this.view.getUint32(this.off, true);
        this.off += 4;
        return n;
    }
    blob(): Uint8Array {
        const len = this.u32();
        if (this.off + len > this.buf.byteLength) throw new SavestateFormatError('savestate: truncated');
        const b = this.buf.subarray(this.off, this.off + len);
        this.off += len;
        return b;
    }
    text(): string { return new TextDecoder('utf-8', { fatal: true }).decode(this.blob()); }
    get done(): boolean { return this.off === this.buf.byteLength; }
}

function writeEncoded(w: Writer, { json, blobs }: EncodedValue): void {
    w.text(json);
    w.u32(blobs.length);
    for (const b of blobs) w.blob(b);
}

function readValue(r: Reader): SaveValue {
    const json = r.text();
    const count = r.u32();
    const blobs: Uint8Array[] = [];
    for (let i = 0; i < count; i++) blobs.push(r.blob());
    return decodeValue({ json, blobs });
}

export function encodeSavestate(state: Savestate): Uint8Array {
    const sections = new Map<string, EncodedValue>();
    for (const [name, value] of state.sections) sections.set(name, encodeValue(value));
    return encodeSavestateSections(state.header, sections);
}

/**
 * Writes a container from sections that are already encoded. A capture encodes each section
 * while the guest is halted, because a section value may still share arrays and records with
 * the running state; the container itself is put together after the guest has resumed.
 */
export function encodeSavestateSections(header: SavestateHeader, sections: ReadonlyMap<string, EncodedValue>): Uint8Array {
    const w = new Writer();
    w.u32(CONTAINER_MAGIC);
    w.u32(CONTAINER_VERSION);
    writeEncoded(w, encodeValue(header as unknown as SaveValue));
    w.u32(sections.size);
    for (const [name, value] of sections) {
        w.text(name);
        writeEncoded(w, value);
    }
    return w.finish();
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);

function checkString(v: unknown, what: string): void {
    if (typeof v !== 'string') throw new SavestateFormatError(`savestate: ${what} is not a string`);
}

export function validateHeader(value: unknown): SavestateHeader {
    if (!isRecord(value)) throw new SavestateFormatError('savestate: header is not an object');
    const key = value.key;
    if (!isRecord(key)) throw new SavestateFormatError('savestate: compatibility key is not an object');
    for (const field of ['buildSha', 'contentHash', 'configHash', 'bootLayout'] as const) checkString(key[field], field);
    if (key.cpuBackend !== undefined && key.cpuBackend !== 'wwt-i386') throw new SavestateFormatError('savestate: unknown CPU backend');
    if (!isRecord(key.participants)) throw new SavestateFormatError('savestate: participants is not an object');
    for (const [name, p] of Object.entries(key.participants)) {
        if (!isRecord(p) || typeof p.version !== 'number' || !Number.isInteger(p.version) || typeof p.schemaHash !== 'string') {
            throw new SavestateFormatError(`savestate: participant ${name} has a bad schema entry`);
        }
    }
    checkString(value.overlay, 'overlay');
    checkString(value.gameId, 'gameId');
    if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) throw new SavestateFormatError('savestate: createdAt is not a number');
    if (value.registry !== undefined) {
        if (!isRecord(value.registry)) throw new SavestateFormatError('savestate: invalid registry');
        for (const values of Object.values(value.registry)) {
            if (!isRecord(values)) throw new SavestateFormatError('savestate: invalid registry key');
            for (const entry of Object.values(values)) {
                if (!isRecord(entry) || typeof entry.name !== 'string') throw new SavestateFormatError('savestate: invalid registry value');
                const valid = entry.type === 'REG_DWORD' ? typeof entry.data === 'number' && Number.isInteger(entry.data)
                    : (entry.type === 'REG_SZ' || entry.type === 'REG_BINARY' || entry.type === 'REG_MULTI_SZ') && typeof entry.data === 'string';
                if (!valid) throw new SavestateFormatError('savestate: invalid registry data');
            }
        }
    }
    try { validateRamManifest(value.ram); } catch (e) { throw new SavestateFormatError(`savestate: ${(e as Error).message}`); }
    return value as unknown as SavestateHeader;
}

export function decodeSavestate(bytes: Uint8Array): Savestate {
    try {
        const r = new Reader(bytes);
        if (r.u32() !== CONTAINER_MAGIC) throw new SavestateFormatError('savestate: not a savestate');
        const version = r.u32();
        if (version !== CONTAINER_VERSION) throw new SavestateFormatError(`savestate: container version ${version}`);
        const header = validateHeader(readValue(r));
        const sections = new Map<string, SaveValue>();
        const count = r.u32();
        for (let i = 0; i < count; i++) {
            const name = r.text();
            if (sections.has(name)) throw new SavestateFormatError(`savestate: section ${name} twice`);
            sections.set(name, readValue(r));
        }
        if (!r.done) throw new SavestateFormatError('savestate: trailing bytes');
        return { header, sections };
    } catch (e) {
        if (e instanceof SavestateFormatError) throw e;
        throw new SavestateFormatError(`savestate: unreadable (${(e as Error).message})`);
    }
}

export type BindingPolicy = 'build' | 'schema';

export function bindingPolicy(): BindingPolicy {
    const g = globalThis as { __savestateSchemaBinding?: boolean; __savestateBuildBinding?: boolean };
    return g.__savestateBuildBinding === true || g.__savestateSchemaBinding === false ? 'build' : 'schema';
}

export type MigrationCheck = (name: string, from: number, to: number, savedHash: string) => boolean;

let migrationCheck: MigrationCheck = () => false;

export function setMigrationCheck(check: MigrationCheck): void {
    migrationCheck = check;
}

export function incompatibilities(
    saved: CompatibilityKey, current: CompatibilityKey, policy: BindingPolicy = bindingPolicy(), canMigrate: MigrationCheck = migrationCheck,
): string[] {
    const out: string[] = [];
    const fields = policy === 'schema' ? ['contentHash', 'configHash', 'bootLayout'] as const : ['buildSha', 'contentHash', 'configHash', 'bootLayout'] as const;
    for (const field of fields) {
        if (saved[field] !== current[field]) out.push(`${field} differs`);
    }
    if (current.participants.cpu && !Object.prototype.hasOwnProperty.call(saved.participants, 'cpu')) {
        out.push('CPU state is missing from the snapshot');
    }
    for (const [name, then] of Object.entries(saved.participants)) {
        const now = Object.prototype.hasOwnProperty.call(current.participants, name) ? current.participants[name] : undefined;
        if (now === undefined) out.push(`participant ${name} is unknown to this build`);
        else if (now.version !== then.version) {
            if (!(policy === 'schema' && then.version < now.version && canMigrate(name, then.version, now.version, then.schemaHash))) {
                out.push(`participant ${name} is v${now.version}, snapshot has v${then.version}`);
            }
        }
        else if (now.schemaHash !== then.schemaHash) out.push(`participant ${name} has a different schema`);
    }
    if (policy === 'build') {
        for (const name of Object.keys(current.participants)) {
            if (!Object.prototype.hasOwnProperty.call(saved.participants, name)) out.push(`participant ${name} is missing from the snapshot`);
        }
    }
    return out;
}
