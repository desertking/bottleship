import { writeGuestCode } from '../../../memory/guest-code';
import { Mem } from '../../../memory/mem-accessor';
import { System } from '../../../system';
import { HANDLER_WWT_GM8_UNSCALED_COLLISION } from '../../../../wwt/hypercall';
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

export const gm8CollisionDescriptor: LibDescriptor = {
    id: 'gm8-collision',
    displayName: 'GM8 unscaled precision collision',
    minConfidence: 1,
    enabled() {
        const app = System.getInstance().process?.v86;
        return !!(app?.cpu ?? app?.v86?.cpu)?.supportsIntegerHandler?.(HANDLER_WWT_GM8_UNSCALED_COLLISION) &&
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
            hypercallHandlerId: HANDLER_WWT_GM8_UNSCALED_COLLISION,
        },
    },
    handlers: { UnscaledMaskOverlap: () => DECLINE },
    resolveAdditionalFunctions: resolve,
};
