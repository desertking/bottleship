import { isValidUserAddress } from '../../../memory/address-guard';
import { writeGuestCode } from '../../../memory/guest-code';
import { Mem } from '../../../memory/mem-accessor';
import { System } from '../../../system';
import { recordHleHit } from '../../lib-hle-manager';
import type { EntryFilterInfo, LibDescriptor, ResolverModuleView } from '../../types';

const hex = (text: string) => Uint8Array.from(text.match(/../g)!, value => parseInt(value, 16));
const UNSCALED_BODY = hex('558bec83c4885356578b75308d7d90a5a5a5a58bf28d7da0a5a5a5a5894dfc8bf8c645fb00837d34000f84b00400008b'
    + '45903b45a07d088b45a08945bceb068b45908945bc8b5dbc8b45983b45a87e088b45a88945b8eb068b45988945b88b75'
    + 'b88b45943b45a47d088b45a48945b4eb068b45948945b48b45b48945f08b459c3b45ac7e088b45ac8945b0eb068b459c'
    + '8945b08b45b08945ecdd4548d81ddca948009bdfe09e0f8503010000dd4518d81ddca948009bdfe09e0f85f0000000dd'
    + '4540d81ddca948009bdfe09e0f85dd000000dd4510d81ddca948009bdfe09e0f85ca000000dd4538d81de0a948009bdf'
    + 'e09e0f85b7000000dd4508d81de0a948009bdfe09e0f85a40000002bf30f8ccc030000468975c4895df48b75f08b45ec'
    + '2bc67c7a408945c08b5df42b5dfc035d548bc62b455803455085db7c5b3b5f047d5685c07c523b47087d4d8b570c8b14'
    + '9a803c020074418b5df42b5d2c035d248bc62b452803452085db7c2c8b55343b5a047d2485c07c208b55343b42087d18'
    + '8b55348b520c8b149a803c02007409c645fb01e94703000046ff4dc0758aff45f4ff4dc40f8570ffffffe930030000');
const CONSTANTS = [0x9e, 0xb1, 0xc4, 0xd7, 0xea, 0xfd];
const mask = Array.from(UNSCALED_BODY, (_, index) =>
    CONSTANTS.some(offset => index >= offset && index < offset + 4) ? '?' : 'x').join('');
const EPILOGUE = hex('0fb645fb5f5e5b8be55dc25400');
const LOOP = 0x117;
const FINISH = 0x4df;
const DECLINE = -1;

function resolve({ module, signatureHits }: ResolverModuleView) {
    for (const hit of signatureHits) {
        const end = Mem.readBytes(hit.address + FINISH, EPILOGUE.length);
        if (!end || !EPILOGUE.every((byte, offset) => end[offset] === byte)) continue;
        if (hit.address + FINISH + EPILOGUE.length > module.baseAddress + module.size) continue;
        return [{ name: 'UnscaledMaskOverlap', address: hit.address + LOOP }];
    }
    return [];
}

function emitFilter(info: EntryFilterInfo): number | null {
    const code = [0x53, 0x57, 0x55]; // push ebx (left), edi (mask1), ebp (frame)
    const at = info.allocCode(24);
    const branch = (opcode: number[], target: number) => {
        code.push(...opcode);
        const relative = target - (at + code.length + 4);
        code.push(relative & 255, (relative >>> 8) & 255, (relative >>> 16) & 255, relative >>> 24);
    };
    branch([0xe8], info.stubAddress);
    code.push(0x85, 0xc0); // test eax,eax
    branch([0x0f, 0x88], info.trampolineAddress); // js original loop
    code.push(0x88, 0x45, 0xfb); // mov [ebp-5],al
    branch([0xe9], info.targetAddress - LOOP + FINISH);
    return writeGuestCode(info.mem, Uint8Array.from(code), at) ? at : null;
}

/**
 * Scan GM8's byte masks by column. The real x87 comparisons above the scan
 * and the guest epilogue still run, including for the original scale paths.
 * Bounds outside the signed-coordinate/ordinary RAM envelope decline.
 */
export function unscaledOverlap(
    mem: Uint8Array, frame: number, first: number, left: number,
    readable: (address: number, size: number) => boolean,
): number {
    if (!readable(frame - 0x3c, 0x98)) return DECLINE;
    const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    const int = (offset: number) => view.getInt32(frame + offset, true);
    const float = (offset: number) => view.getFloat64(frame + offset, true);
    if ([0x48, 0x18, 0x40, 0x10].some(offset => float(offset) !== 1) ||
        float(0x38) !== 0 || float(0x08) !== 0) return DECLINE;
    const top = int(-0x10), bottom = int(-0x14), columns = int(-0x3c);
    const rows = bottom - top + 1;
    if (columns <= 0 || rows <= 0 || columns > 4096 || rows > 4096 ||
        columns * rows < 32 || columns * rows > (1 << 20)) return DECLINE;

    const maskAt = (address: number, x: number, y: number, ox: number, oy: number) => {
        if (!readable(address, 16)) return null;
        const width = view.getInt32(address + 4, true);
        const height = view.getInt32(address + 8, true);
        const data = view.getUint32(address + 12, true);
        // The runner's coordinate arithmetic wraps in signed 32 bits. Use the
        // original for ranges that could wrap inside either traversal.
        const translatedX = (((left - x) | 0) + ox) | 0;
        const translatedY = (((top - y) | 0) + oy) | 0;
        if (translatedX + columns - 1 > 0x7fffffff || translatedY + rows - 1 > 0x7fffffff ||
            width < 0 || height < 0 || width > 0x10000 || height > 0x10000) return null;
        return { x: translatedX, y: translatedY, width, height, data };
    };
    const a = maskAt(first, int(-4), int(0x58), int(0x54), int(0x50));
    const b = maskAt(int(0x34) >>> 0, int(0x2c), int(0x28), int(0x24), int(0x20));
    if (!a || !b) return DECLINE;
    const startY = Math.max(0, -a.y, -b.y);
    const endY = Math.min(rows, a.height - a.y, b.height - b.y);
    const length = endY - startY;
    if (length <= 0) return DECLINE;
    // Visit all columns that the guest could read. This preserves fallback
    // when mask A is readable at a coordinate for which mask B is out of range.
    const firstX = Math.max(0, -a.x);
    const endX = Math.min(columns, a.width - a.x);
    const aStartY = Math.max(0, -a.y);
    const aEndY = Math.min(rows, a.height - a.y);
    for (let x = firstX; x < endX; x++) {
        const aEntry = a.data + 4 * (a.x + x);
        if (!readable(aEntry, 4)) return DECLINE;
        const aColumn = view.getUint32(aEntry, true);
        if (!readable(aColumn + a.y + aStartY, aEndY - aStartY)) return DECLINE;
        if (b.x + x < 0 || b.x + x >= b.width) continue;
        const bEntry = b.data + 4 * (b.x + x);
        if (!readable(bEntry, 4)) return DECLINE;
        const pa = aColumn + a.y + startY;
        const pb = view.getUint32(bEntry, true) + b.y + startY;
        if (!readable(pb, length)) return DECLINE;
        for (let y = 0; y < length; y++) {
            if (mem[pa + y] !== 0 && mem[pb + y] !== 0) return 1;
        }
    }
    return 0;
}

export const gm8CollisionDescriptor: LibDescriptor = {
    id: 'gm8-collision',
    displayName: 'GM8 unscaled precision collision',
    minConfidence: 1,
    enabled() {
        const app = System.getInstance().process?.v86;
        return !!(app?.cpu ?? app?.v86?.cpu)?.machine &&
            (globalThis as { __gm8CollisionHle?: boolean }).__gm8CollisionHle === true;
    },
    signatures: {
        text: { kind: 'bytes', section: '.text', pattern: UNSCALED_BODY, mask, weight: 1 },
        code: { kind: 'bytes', section: 'CODE', pattern: UNSCALED_BODY, mask, weight: 1 },
    },
    functions: {
        UnscaledMaskOverlap: {
            name: 'UnscaledMaskOverlap', externallyResolved: true, required: false,
            entryProbe: { kind: 'prologue', pattern: new Uint8Array(0), mask: '' },
            callingConvention: 'stdcall', argCount: 3, prologueLen: 6, entryFilter: emitFilter,
        },
    },
    handlers: {
        UnscaledMaskOverlap(_ctx, _mem, [frame, first, left]) {
            let mem: Uint8Array | null;
            try { mem = Mem.getView(); } catch { return DECLINE; }
            if (!mem) return DECLINE;
            const view = mem;
            const result = unscaledOverlap(view, frame! >>> 0, first! >>> 0, left! | 0,
                (at, size) => isValidUserAddress(view, at, size, 'r'));
            if (result !== DECLINE) recordHleHit('gm8-collision', 'UnscaledMaskOverlap');
            return result;
        },
    },
    resolveAdditionalFunctions: resolve,
};
