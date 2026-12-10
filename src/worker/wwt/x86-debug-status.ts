/** IA-32 DR6 status only; Windows may filter what it exposes in a user CONTEXT. */
export const X86_DR6_SINGLE_STEP = 0x4000;

/** Reserved bits for BottleShip's pre-RTM IA-32 CPU; retain B0-B3/BD/BS/BT. */
export function x86Dr6(value: number): number {
    return ((value & 0xe00f) | 0xffff0ff0) >>> 0;
}
