/** IA-32 debug status for the non-RTM CPU exposed by BottleShip. */
export const X86_DR6_SINGLE_STEP = 0x4000;
const I386 = 0x10000;
const DEBUG_REGISTERS = 0x10;
const indices = [0, 1, 2, 3, 6, 7] as const;

// Intel SDM vol. 3B §19.2.3: retain B0-B3/BD/BS/BT; reserved bits read as
// on the pre-RTM IA-32 CPU. Windows may clear BS by editing the return context.
export function x86Dr6(value: number): number {
    return ((value & 0xe00f) | 0xffff0ff0) >>> 0;
}
function i386Context(flags: number): boolean {
    return (flags & 0x00ff0000) === I386;
}

/** A software raise copies current debug state; its exception code creates no cause. */
export function snapshotX86DebugContext(cpu: { dreg?: Int32Array }, view: DataView, base: number): void {
    const flags = view.getUint32(base, true);
    if (!i386Context(flags) || !cpu.dreg || cpu.dreg.length < 8) return;
    for (let i = 0; i < indices.length; i++) {
        const reg = indices[i];
        const value = cpu.dreg[reg];
        view.setUint32(base + 4 + i * 4,
            reg === 6 ? x86Dr6(value) : reg === 7 ? (value & ~0xdc00) | 0x400 : value, true);
    }
    view.setUint32(base, flags | DEBUG_REGISTERS, true);
}

/** Respect both the architecture and low group bits, never their shared high bit alone. */
export function restoreX86DebugContext(cpu: { dreg?: Int32Array }, view: DataView, base: number): void {
    const flags = view.getUint32(base, true);
    if (!i386Context(flags) || !(flags & DEBUG_REGISTERS) || !cpu.dreg || cpu.dreg.length < 8) return;
    for (let i = 0; i < indices.length; i++) {
        const reg = indices[i];
        const value = view.getUint32(base + 4 + i * 4, true);
        // DR7 reserved bits and Windows' OS-controlled global enable bits cannot
        // be enabled by a user CONTEXT (SetThreadContext documentation).
        cpu.dreg[reg] = reg === 6 ? x86Dr6(value) : reg === 7 ? (value & ~0xdcaa) | 0x400 : value;
    }
}
