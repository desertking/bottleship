import { cpuViews, cpuViewsForBuffer } from "../worker/core/cpu/cpu-views";
import { F80_SIZE, FPU_ST_OFFSET } from "../worker/core/fpu-helper";
import { toPlainGuestMemory } from "../worker/core/memory/guest-memory";
import type { V86Cpu } from "../worker/savestate/participants/cpu";
import type { WwtCpu } from "../worker/wwt/cpu";

export interface V86HandoffSource extends Pick<V86Cpu, "stack_size_32" | "in_hlt" | "store_current_tsc" | "current_tsc"> {
    wasm_memory: WebAssembly.Memory;
    mem8: Uint8Array;
    get_eflags(): number;
    wm: { exports: { get_relaxed_fpu(): number } };
}

/**
 * Move an unpaged 32-bit guest between stopped engines. The caller owns the
 * execution boundary, device state and clock policy. This experiment uses a
 * fresh WWT CPU and copies RAM once, including pages the v86 JIT wrote directly.
 */
export function handoffV86ToWwt(source: V86HandoffSource, target: WwtCpu): void {
    const from = cpuViews(source);
    const flags = source.get_eflags();
    if (!from.protectedMode[0] || !from.is32[0] || !source.stack_size_32[0] ||
        from.cpl[0] !== 0 || from.prefixes[0] !== 0 || (from.cr[0] & 0x80000000) ||
        (flags & 0x20000) || source.in_hlt[0] ||
        [0, 1, 2, 3].some(i => from.segmentOffsets[i] !== 0 || from.segmentLimits[i] !== 0xffffffff ||
            from.segmentIsNull[i])) {
        throw new Error("WWT handoff requires a stopped, unpaged flat 32-bit guest");
    }
    const ram = toPlainGuestMemory(source.mem8);
    if (ram.length !== target.mem8.length) throw new Error("CPU handoff RAM sizes differ");

    const state = target.saveRegisters(null);
    const to = cpuViewsForBuffer(state.registers.buffer);
    to.reg32.set(from.reg32);
    to.instructionPointer.set(from.instructionPointer);
    to.previousIp.set(from.previousIp);
    to.instructionCounter.set(from.instructionCounter);
    to.flags[0] = flags;
    to.flagsChanged[0] = 0;
    to.segmentOffsets.set(from.segmentOffsets);
    to.segmentIsNull.set(from.segmentIsNull);
    to.segmentLimits.set(from.segmentLimits);
    to.sreg.set(from.sreg);
    to.cr.set(from.cr);
    to.protectedMode.set(from.protectedMode);
    to.is32.set(from.is32);
    to.mxcsr.set(from.mxcsr);
    to.fpuSimdDirty[0] = 1;

    // The WWT compatibility state uses the v86 offsets for architectural fields.
    const liveRegisters = new Uint8Array(source.wasm_memory.buffer);
    const saved = state.registers;
    saved.set(liveRegisters.subarray(564, 580), 564); // IDTR and GDTR
    saved.set(liveRegisters.subarray(684, 716), 684); // debug registers
    saved.set(liveRegisters.subarray(808, 812), 808); // 32-bit stack
    saved[816] = liveRegisters[816]; // x87 empty mask
    saved.set(liveRegisters.subarray(832, 960), 832); // XMM
    saved[1032] = liveRegisters[1032]; // x87 TOP
    saved.set(liveRegisters.subarray(1036, 1038), 1036); // x87 control
    saved.set(liveRegisters.subarray(1040, 1042), 1040); // x87 status
    const relaxed = source.wm.exports.get_relaxed_fpu() !== 0;
    const data = new DataView(saved.buffer);
    for (let i = 0; i < 8; i++) {
        const slot = FPU_ST_OFFSET + i * F80_SIZE;
        saved.set(liveRegisters.subarray(slot, slot + 10), slot);
        // WWT distinguishes genuine F80 from a relaxed binary64 with this marker.
        data.setUint16(slot + 10, !relaxed && data.getUint16(slot + 8, true) === 0x7ffe ? 1 : 0, true);
        const mmx = FPU_ST_OFFSET + 8 * F80_SIZE + i * 8;
        saved.set(liveRegisters.subarray(slot, slot + 8), mmx);
    }
    source.store_current_tsc();
    state.tsc.set(source.current_tsc);
    target.mem8.set(ram);
    target.restoreRegisters(state);
}
