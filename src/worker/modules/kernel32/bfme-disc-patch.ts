import { System } from '../../core/system';
import { writeGuestCode } from '../../core/memory/guest-code';
import { Logger, LogCategory } from '../../core/logger';

const SIG_RVA = 0x6b83b3;
const SIGNATURE = [0xff, 0x90, 0x38, 0x01, 0x00, 0x00, 0x84, 0xc0, 0x75, 0x7a];
const PATCH_RVA = 0x6b83b9;
const PATCH_BYTES = Uint8Array.of(0x0c, 0x01);

let patchedForBase = -1;

export function applyBfmeDiscPatchIfPresent(): void {
    const process = System.getInstance().process;
    if (!process) return;
    const exe = process.moduleRegistry?.getExecutableModule?.();
    if (!exe || exe.name !== 'game.dat') return;
    const base = exe.baseAddress >>> 0;
    if (base === patchedForBase) return;
    const mem = process.getCurrentMemory?.();
    if (!mem) return;
    const sigAt = (base + SIG_RVA) >>> 0;
    if (sigAt + SIGNATURE.length > mem.length) return;
    for (let i = 0; i < SIGNATURE.length; i++) {
        if (mem[sigAt + i] !== SIGNATURE[i]) return;
    }
    const patchAt = (base + PATCH_RVA) >>> 0;
    if (!writeGuestCode(mem, PATCH_BYTES, patchAt)) return;
    patchedForBase = base;
    Logger.log(LogCategory.KERNEL32,
        `BFME disc-check bypass applied at 0x${patchAt.toString(16)} (game.dat test al,al -> or al,1)`);
}
