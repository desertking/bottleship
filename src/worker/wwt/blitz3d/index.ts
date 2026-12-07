import kernelUrl from "./kernel.wasm?url";
import { blitz3dDebugger, blitz3dEntries, blitz3dRanges, blitz3dSha256 } from "./signature";
import type { BottleShipMachine } from "../machine";

type Range = { start: number; end: number };
type Run = (cpu: number, limit: number, map: number, entry: number, debuggerAddress: number) => number;

async function sha256Hex(parts: Uint8Array[]): Promise<string> {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        joined.set(part, offset);
        offset += part.length;
    }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function blitz3dPages(): Set<number> {
    const pages = new Set<number>();
    for (const [start, end] of blitz3dRanges) {
        for (let page = start >>> 12; page <= (end - 1) >>> 12; page++) pages.add(page);
    }
    return pages;
}

export async function bindBlitz3d(machine: BottleShipMachine, ranges: readonly Range[]) {
    const { cpu } = machine.abi;
    if (machine.abi.version !== 11 || !machine.compiler.relaxedX87 || machine.guestOffset || machine.hasGuestMmio ||
        machine.abi.null_limit !== 0x10000 || cpu.GPR !== 0 || cpu.FK !== 36 || cpu.EFLAGS_SYS !== 60 ||
        cpu.FPU_TOP !== 84 || cpu.FPU_CW !== 88 || cpu.FPU_SW !== 90 || cpu.FPU_TAG !== 92 || cpu.FPU_ST !== 96) return;
    if (!blitz3dRanges.every(([start, end]) => ranges.some(range => range.start <= start && end <= range.end))) return;
    const bytes = new Uint8Array(machine.memory.buffer, 0, machine.guestLimit);
    const read = () => blitz3dRanges.map(([start, end]) => bytes.slice(start, end));
    if (await sha256Hex(read()) !== blitz3dSha256) return;
    const pages = blitz3dPages();
    const eligible = () => [...pages].every(page => machine.canWriteCode?.(page << 12) === false &&
        machine.canExecute?.(page << 12) !== false);
    if (!eligible()) return;
    const response = await fetch(kernelUrl);
    if (!response.ok) throw new Error(`Blitz3D Wasm: HTTP ${response.status}`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), { env: { memory: machine.memory } });
    if (!eligible() || await sha256Hex(read()) !== blitz3dSha256) return;
    const run = instance.exports.run as Run;
    const reason = instance.exports.reason as (() => number) | undefined;
    const stats = { active: true, hits: 0, fallbacks: 0, terrainHits: 0, meshHits: 0, reasons: {} as Record<number, number> };
    const entries = blitz3dEntries.map(pc => ({
        pc,
        run(cpuPointer: number) {
            if (!stats.active || machine.hasGuestMmio) return 0;
            const next = run(cpuPointer, machine.guestLimit, machine.storeMap, pc, blitz3dDebugger) >>> 0;
            if (next) {
                stats.hits++;
                if (pc === 0x1008d1b0) stats.terrainHits++;
                else stats.meshHits++;
            } else {
                stats.fallbacks++;
                const code = reason?.() ?? 0;
                stats.reasons[code] = (stats.reasons[code] ?? 0) + 1;
            }
            return next;
        },
    }));
    return { pc: blitz3dEntries[0], pages, stats, entries };
}
