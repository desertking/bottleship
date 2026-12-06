import prefixUrl from "./prefix.wasm?url";
import { callDisplacement, callerHex, centreHalfOffset, centreHex, leafHex, loopOffset, splitHex, splitLoopOffset,
    subdivideHex, subdivideMasks, validateHex, valueHalfOffset, valueHex, valuesHalfOffset, valuesHex } from "./signature";
import type { BottleShipMachine } from "../machine";

type Range = { start: number; end: number };
type Prefix = (cpu: number, limit: number, storeMap: number, loopHeader: number) => number;
type Subdivide = (cpu: number, limit: number, storeMap: number, entry: number,
    validate: number, values: number, half: number) => number;
type Split = (cpu: number, limit: number, storeMap: number, loopHeader: number,
    centre: number, value: number, half: number, entry: number) => number;
const toBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16));
const caller = toBytes(callerHex);
const leaf = toBytes(leafHex);
const splitBytes = toBytes(splitHex);
const centreBytes = toBytes(centreHex);
const valueBytes = toBytes(valueHex);

const subdivideBytes = toBytes(subdivideHex);
const valuesBytes = toBytes(valuesHex);
const validateBytes = toBytes(validateHex);

/** First match of `expected` in the ranges, ignoring the 4-byte fields at `skip`. */
function findMasked(bytes: Uint8Array, ranges: readonly Range[], expected: Uint8Array, skip: number | readonly number[] = []) {
    const masks = typeof skip === "number" ? [skip] : skip;
    const masked = (i: number) => masks.some(field => field <= i && i < field + 4);
    for (const { start, end } of ranges) {
        for (let pc = bytes.indexOf(expected[0], start); pc >= 0 && pc + expected.length <= end;
            pc = bytes.indexOf(expected[0], pc + 1)) {
            if (expected.every((byte, i) => masked(i) || bytes[pc + i] === byte)) return pc;
        }
    }
    return undefined;
}

function pagesOf(spans: readonly [number, number][]) {
    const pages = new Set<number>();
    for (const [address, length] of spans) {
        for (let page = address >>> 12; page <= (address + length - 1) >>> 12; page++) pages.add(page);
    }
    return pages;
}

export function findOpcodeSubdivide(bytes: Uint8Array, ranges: readonly Range[]) {
    const subdivide = findMasked(bytes, ranges, subdivideBytes, subdivideMasks);
    const values = findMasked(bytes, ranges, valuesBytes, valuesHalfOffset);
    const validate = findMasked(bytes, ranges, validateBytes);
    if (subdivide === undefined || values === undefined || validate === undefined) return undefined;
    const half = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(values + valuesHalfOffset, true);
    const pages = pagesOf([[subdivide, subdivideBytes.length], [values, valuesBytes.length], [validate, validateBytes.length]]);
    return { pc: subdivide, values, validate, half, pages };
}

export function findOpcodeSplit(bytes: Uint8Array, ranges: readonly Range[]) {
    const split = findMasked(bytes, ranges, splitBytes);
    const centre = findMasked(bytes, ranges, centreBytes, centreHalfOffset);
    const value = findMasked(bytes, ranges, valueBytes, valueHalfOffset);
    if (split === undefined || centre === undefined || value === undefined) return undefined;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const half = data.getUint32(centre + centreHalfOffset, true);
    if (data.getUint32(value + valueHalfOffset, true) !== half || half + 4 > bytes.length) return undefined;
    const pages = new Set<number>();
    for (const [address, length] of [[split, splitBytes.length], [centre, centreBytes.length], [value, valueBytes.length]]) {
        for (let page = address >>> 12; page <= (address + length - 1) >>> 12; page++) pages.add(page);
    }
    return { pc: split, loop: split + splitLoopOffset, centre, value, half, pages };
}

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
    const splitKernel = instance.exports.split as Split;
    const subdivideKernel = instance.exports.subdivide as Subdivide;
    const stats = { active: true, hits: 0, fallbacks: 0, splitHits: 0, splitFallbacks: 0, subdivideHits: 0, subdivideFallbacks: 0 };
    const pages = new Set(match.pages);
    const entries: { pc: number; run: (cpu: number) => number }[] = [{
        pc: match.pc,
        run(cpuPointer: number) {
            if (!stats.active || machine.hasGuestMmio) return 0;
            const next = prefix(cpuPointer, machine.guestLimit, machine.storeMap, match.loop);
            if (next) stats.hits++;
            else stats.fallbacks++;
            return next;
        },
    }];
    const split = findOpcodeSplit(bytes, ranges);
    if (split && [...split.pages].every(page => machine.canWriteCode?.(page << 12) === false)) {
        for (const page of split.pages) pages.add(page);
        entries.push({
            pc: split.pc,
            run(cpuPointer: number) {
                if (!stats.active || machine.hasGuestMmio) return 0;
                const next = splitKernel(cpuPointer, machine.guestLimit, machine.storeMap, split.loop,
                    split.centre, split.value, split.half, split.pc);
                if (next) stats.splitHits++;
                else stats.splitFallbacks++;
                return next;
            },
        });
    }
    const subdivide = findOpcodeSubdivide(bytes, ranges);
    if (subdivide && [...subdivide.pages].every(page => machine.canWriteCode?.(page << 12) === false)) {
        for (const page of subdivide.pages) pages.add(page);
        entries.push({
            pc: subdivide.pc,
            run(cpuPointer: number) {
                if (!stats.active || machine.hasGuestMmio) return 0;
                const next = subdivideKernel(cpuPointer, machine.guestLimit, machine.storeMap, subdivide.pc,
                    subdivide.validate, subdivide.values, subdivide.half);
                if (next) stats.subdivideHits++;
                else stats.subdivideFallbacks++;
                return next;
            },
        });
    }
    return { pc: match.pc, pages, stats, entries };
}

export type OpcodeAabbBinding = NonNullable<Awaited<ReturnType<typeof bindOpcodeAabb>>>;
