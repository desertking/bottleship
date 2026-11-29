import { isValidUserAddress } from '../../../memory/address-guard';
import { writeGuestCode } from '../../../memory/guest-code';
import { Mem } from '../../../memory/mem-accessor';
import { System } from '../../../system';
import { recordHleHit } from '../../lib-hle-manager';
import type { ThunkImplementation } from '../../../thunking/thunk-dispatcher';
import type { EntryFilterInfo, HookedFunction, LibDescriptor, ResolverModuleView } from '../../types';

const hex = (text: string) => Uint8Array.from(text.match(/../g)!, value => parseInt(value, 16));
const FIND = hex('558bec515356578945fc8b45fce8a260f5ff33c05568a0fd4a0064ff3064892083cfff8b35c8d458004e85f67c284633'
    + 'dba1c0d45800833c98007416a1c4d458008b04988b55fce8c45ff5ff75048bfbeb04434e75db33c05a595964891068a7'
    + 'fd4a008d45fce8955bf5ffc3e91f54f5ffebf08bc75f5e5b595dc3');
const COMPARE = hex('53565789c689d739d00f848f00000085f6746885ff746b8b46fc8b57fc29d0770201c252c1ea0274268b0e8b1f39d975'
    + '584a74158b4e048b5f0439d9754b83c60883c7084a75e2eb0683c60483c7045a83e20374228b0e8b1f38d975414a7417'
    + '38fd753a4a741081e30000ff0081e10000ff0039d9752701c0eb238b57fc29d0eb1c8b46fc29d0eb155a38d9751038fd'
    + '750cc1e910c1eb1038d9750238fd5f5e5bc3');
const OPERANDS = [14, 22, 37, 50, 61, 72, 95, 103, 109];
const ENTRY = 0x23;
const EPILOGUE = 0x56;
const DECLINE = -2;
const MAX_SCAN = 1 << 20;

const findMask = Array.from(FIND, (_, index) =>
    OPERANDS.some(offset => index >= offset && index < offset + 4) ? '?' : 'x').join('');

function resolve({ module }: ResolverModuleView) {
    const results: {name: string; address: number}[] = [];
    for (const section of module.sections ?? []) {
        if ((section.characteristics & 0x20000000) === 0) continue;
        const base = module.baseAddress + section.virtualAddress;
        const bytes = Mem.readBytes(base, section.virtualSize);
        if (!bytes) continue;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let at = bytes.indexOf(FIND[0]!); at !== -1 && at <= bytes.length - FIND.length;
            at = bytes.indexOf(FIND[0]!, at + 1)) {
            if (!FIND.every((byte, offset) => findMask[offset] === '?' || bytes[at + offset] === byte)) continue;
            if (view.getUint32(at + 22, true) !== base + at + 0x6c ||
                view.getUint32(at + 95, true) !== base + at + 0x73) continue;
            const compareAt = at + 0x4c + view.getInt32(at + 0x48, true);
            if (!COMPARE.every((byte, offset) => bytes[compareAt + offset] === byte)) continue;
            const name = names[results.length];
            if (name === undefined) return results;
            results.push({ name, address: base + at + ENTRY });
        }
    }
    return results;
}

/**
 * The matched runner keeps ownership of the SEH frame, reference counts and
 * return values. Only the scan between its prologue and cleanup is shortened.
 */
function emitFilter(info: EntryFilterInfo): number | null {
    const view = new DataView(info.mem.buffer, info.mem.byteOffset, info.mem.byteLength);
    const finder = info.targetAddress - ENTRY;
    const code = [0xff, 0x75, 0xfc]; // push dword [ebp-4], the retained query
    const imm = (value: number) => {
        code.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24);
    };
    for (const offset of [61, 50, 37]) {
        code.push(0x68);
        imm(view.getUint32(finder + offset, true));
    }
    const at = info.allocCode(code.length + 21);
    const branch = (opcode: number[], target: number) => {
        code.push(...opcode);
        imm(target - (at + code.length + 4));
    };
    branch([0xe8], info.stubAddress); // stdcall, 4 args
    code.push(0x83, 0xf8, 0xfe); // cmp eax,-2
    branch([0x0f, 0x84], info.trampolineAddress); // je original scan
    code.push(0x89, 0xc7); // mov edi,eax
    branch([0xe9], finder + EPILOGUE);
    return writeGuestCode(info.mem, Uint8Array.from(code), at) ? at : null;
}

export function lookupName(
    mem: Uint8Array, countAt: number, flagsAt: number, namesAt: number, query: number,
    readable: (address: number, size: number) => boolean,
): number {
    const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    const u32 = (at: number) => view.getUint32(at, true);
    if (!readable(countAt, 4)) return DECLINE;
    const count = u32(countAt) | 0;
    if (count === -0x80000000 || count > 0x10000) return DECLINE;
    if (count <= 0) return -1;
    if (!readable(flagsAt, 4) || !readable(namesAt, 4)) return DECLINE;
    const flags = u32(flagsAt), entries = u32(namesAt);
    const size = count * 4;
    if (!readable(flags, size) || !readable(entries, size)) return DECLINE;
    let queryLength: number | undefined;
    let remaining = MAX_SCAN;
    for (let index = 0; index < count; index++) {
        if (u32(flags + index * 4) === 0) continue;
        const candidate = u32(entries + index * 4);
        if (candidate === query) return index;
        if (queryLength === undefined) {
            if (query && !readable(query - 4, 4)) return DECLINE;
            queryLength = query ? u32(query - 4) : 0;
        }
        if (candidate && !readable(candidate - 4, 4)) return DECLINE;
        const length = candidate ? u32(candidate - 4) : 0;
        if (length > MAX_SCAN || queryLength > MAX_SCAN) return DECLINE;
        const compared = Math.min(length, queryLength);
        // The original comparison reads full dwords even for its byte tail.
        const span = (compared + 3) & ~3;
        if (span && (!readable(candidate, span) || !readable(query, span) || (remaining -= span) < 0)) {
            return DECLINE;
        }
        if (length !== queryLength) continue;
        let offset = 0;
        while (offset + 4 <= length && u32(candidate + offset) === u32(query + offset)) offset += 4;
        if (offset + 4 <= length) continue;
        while (offset < length && mem[candidate + offset] === mem[query + offset]) offset++;
        if (offset === length) return index;
    }
    return -1;
}

const handler = (name: string): ThunkImplementation => (_ctx, _mem, [count, flags, entries, query]) => {
    let mem: Uint8Array | null;
    try { mem = Mem.getView(); } catch { return DECLINE; }
    if (!mem) return DECLINE;
    const view = mem;
    const result = lookupName(view, count! >>> 0, flags! >>> 0, entries! >>> 0, query! >>> 0,
        (at, size) => isValidUserAddress(view, at, size, 'r'));
    if (result !== DECLINE) recordHleHit('gm8-name-lookup', name);
    return result;
};

const names = Array.from({ length: 9 }, (_, index) => 'FindName' + index);
const functions = Object.fromEntries(names.map(name => [name, {
    name, externallyResolved: true, required: false,
    entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' },
    callingConvention: 'stdcall', argCount: 4, prologueLen: 6, entryFilter: emitFilter,
} satisfies HookedFunction]));

export const gm8NameLookupDescriptor: LibDescriptor = {
    id: 'gm8-name-lookup',
    displayName: 'GM8 Delphi string table lookup',
    minConfidence: 1,
    enabled() {
        const app = System.getInstance().process?.v86;
        return !!(app?.cpu ?? app?.v86?.cpu)?.machine &&
            (globalThis as { __gm8NameLookupHle?: boolean }).__gm8NameLookupHle === true;
    },
    signatures: {
        text: { kind: 'bytes', section: '.text', pattern: FIND, mask: findMask, weight: 1 },
        code: { kind: 'bytes', section: 'CODE', pattern: FIND, mask: findMask, weight: 1 },
    },
    functions,
    handlers: Object.fromEntries(names.map(name => [name, handler(name)])),
    resolveAdditionalFunctions: resolve,
};
