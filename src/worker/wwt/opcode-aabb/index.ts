import prefixUrl from "./prefix.wasm?url";
import { callDisplacement, callerHex, leafHex, loopOffset } from "./signature";
import type { BottleShipMachine } from "../machine";

type Range = { start: number; end: number };
type Prefix = (cpu: number, limit: number, storeMap: number, loopHeader: number) => number;
const toBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16));
const caller = toBytes(callerHex);
const leaf = toBytes(leafHex);

export function findOpcodeAabb(bytes: Uint8Array, ranges: readonly Range[]) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const matches = (pc: number, expected: Uint8Array, skip = -4) =>
        expected.every((byte, i) => (skip <= i && i < skip + 4) || bytes[pc + i] === byte);
    for (const { start, end } of ranges) {
        for (let pc = bytes.indexOf(caller[0], start); pc >= 0 && pc + caller.length <= end;
            pc = bytes.indexOf(caller[0], pc + 1)) {
            if (bytes[pc + 1] !== caller[1] || !matches(pc, caller, callDisplacement)) continue;
            const afterCall = pc + callDisplacement + 4;
            const target = afterCall + data.getInt32(pc + callDisplacement, true);
            if (!ranges.some(range => target >= range.start && target + leaf.length <= range.end)
                || !matches(target, leaf)) continue;
            const pages = new Set<number>();
            for (const [address, length] of [[pc, caller.length], [target, leaf.length]]) {
                for (let page = address >>> 12; page <= (address + length - 1) >>> 12; page++) pages.add(page);
            }
            return { pc, target, loop: pc + loopOffset, pages };
        }
    }
}

export async function bindOpcodeAabb(machine: BottleShipMachine, ranges: readonly Range[]) {
    const { cpu } = machine.abi;
    if (machine.abi.version !== 11 || !machine.compiler.relaxedX87 || !machine.wallClock ||
        machine.guestOffset || machine.hasGuestMmio || machine.abi.null_limit !== 0x10000 ||
        cpu.GPR !== 0 || cpu.EFLAGS_SYS !== 60 || cpu.FPU_TOP !== 84 || cpu.FPU_TAG !== 92) return;
    const bytes = new Uint8Array(machine.memory.buffer, 0, machine.guestLimit);
    const match = findOpcodeAabb(bytes, ranges);
    if (!match) return;
    const eligible = () => [...match.pages].every(page => {
        const pc = page << 12;
        return machine.canWriteCode?.(pc) === false && machine.canExecute?.(pc) === true;
    });
    if (!eligible()) return;
    const response = await fetch(prefixUrl);
    if (!response.ok) throw new Error(`OPCODE Wasm: HTTP ${response.status}`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(),
        { env: { memory: machine.memory } });
    const current = findOpcodeAabb(bytes, ranges);
    if (!eligible() || current?.pc !== match.pc || current.target !== match.target) return;
    const prefix = instance.exports.prefix as Prefix;
    const stats = { active: true, hits: 0, fallbacks: 0 };
    return {
        pc: match.pc,
        pages: match.pages,
        stats,
        run(cpuPointer: number) {
            if (!stats.active || machine.hasGuestMmio) return 0;
            const next = prefix(cpuPointer, machine.guestLimit, machine.storeMap, match.loop);
            if (next) stats.hits++;
            else stats.fallbacks++;
            return next;
        },
    };
}

export type OpcodeAabbBinding = NonNullable<Awaited<ReturnType<typeof bindOpcodeAabb>>>;
