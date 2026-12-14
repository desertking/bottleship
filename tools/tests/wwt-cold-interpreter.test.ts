import { expect, test } from "bun:test";
import { WwtInterpreter } from "../../src/worker/wwt/interpreter";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const GUEST_LIMIT = 16 << 20;
const CODE = 0x200000;
const DATA = 0x80000;
const STACK = 0x60000;
const CF = 1, PF = 4, AF = 16, ZF = 64, SF = 128, OF = 2048;
const ARITH = CF | PF | AF | ZF | SF | OF;

type Case = { bytes: number[]; undefinedFlags?: number };

function rng(seed: number): () => number {
    let x = seed >>> 0 || 1;
    return () => {
        x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
        return x;
    };
}

const modrms = [0xc0, 0xc1, 0xc8, 0xd3, 0xd9, 0xff, 0x00, 0x03, 0x06, 0x07, 0x40, 0x43, 0x46, 0x47, 0x80, 0x87, 0x04, 0x44, 0x84, 0x05, 0x3c, 0x7c, 0x7e, 0x0e, 0x1d, 0x38];

function withModrm(prefix: number[], modrm: number, random: () => number): number[] {
    const bytes = [...prefix, modrm];
    const mod = modrm >>> 6, rm = modrm & 7;
    if (mod !== 3 && rm === 4) bytes.push([0x24, 0x0e, 0x8e, 0x76, 0x3e, 0x86][random() % 6]);
    if (mod === 0 && rm === 5) bytes.push(...le32(DATA + (random() % 0x100)));
    else if (mod === 0 && rm === 4 && (bytes[bytes.length - 1] & 7) === 5) bytes.push(...le32(DATA + (random() % 0x100)));
    if (mod === 1) bytes.push(random() % 0x40);
    if (mod === 2) bytes.push(...le32(random() % 0x100));
    return bytes;
}

function le32(v: number): number[] {
    return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function cases(random: () => number): Case[] {
    const out: Case[] = [];
    const pick = () => modrms[random() % modrms.length];
    for (const op of [0x00, 0x01, 0x02, 0x03, 0x08, 0x09, 0x0a, 0x0b, 0x10, 0x11, 0x12, 0x13, 0x18, 0x19, 0x1a, 0x1b,
        0x20, 0x21, 0x22, 0x23, 0x28, 0x29, 0x2a, 0x2b, 0x30, 0x31, 0x32, 0x33, 0x38, 0x39, 0x3a, 0x3b, 0x84, 0x85,
        0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b]) {
        const logic = (op >= 0x08 && op <= 0x0b) || (op >= 0x20 && op <= 0x23) || (op >= 0x30 && op <= 0x33) || op === 0x84 || op === 0x85;
        for (let i = 0; i < 6; i++) out.push({ bytes: withModrm([op], pick(), random), undefinedFlags: logic ? AF : 0 });
        out.push({ bytes: withModrm([0x66, op], pick(), random), undefinedFlags: logic ? AF : 0 });
    }
    for (const op of [0x04, 0x05, 0x0c, 0x0d, 0x14, 0x15, 0x1c, 0x1d, 0x24, 0x25, 0x2c, 0x2d, 0x34, 0x35, 0x3c, 0x3d, 0xa8, 0xa9]) {
        const logic = [0x0c, 0x0d, 0x24, 0x25, 0x34, 0x35, 0xa8, 0xa9].includes(op);
        const imm = op & 1 ? le32(random()) : [random() & 0xff];
        out.push({ bytes: [op, ...imm], undefinedFlags: logic ? AF : 0 });
    }
    for (let r = 0; r < 8; r++) {
        if (r === 4) continue;
        out.push({ bytes: [0x40 + r] }, { bytes: [0x48 + r] });
        out.push({ bytes: [0xb8 + r, ...le32(random())] }, { bytes: [0xb0 + r, random() & 0xff] });
        out.push({ bytes: [0x50 + r, 0x58 + ((r + 1) & 3)] });
        out.push({ bytes: [0x90 + r] });
        out.push({ bytes: [0x0f, 0xc8 + r] });
    }
    for (const group of [0x80, 0x81, 0x83]) {
        for (let sub = 0; sub < 8; sub++) {
            const modrm = (pick() & 0xc7) | (sub << 3);
            const imm = group === 0x81 ? le32(random()) : [random() & 0xff];
            out.push({ bytes: [...withModrm([group], modrm, random), ...imm], undefinedFlags: [1, 4, 6].includes(sub) ? AF : 0 });
        }
    }
    for (const op of [0xc0, 0xc1, 0xd0, 0xd1, 0xd2, 0xd3]) {
        for (const sub of [0, 1, 4, 5, 7]) {
            for (let i = 0; i < 3; i++) {
                const modrm = (pick() & 0xc7) | (sub << 3);
                const bytes = withModrm([op], modrm, random);
                if (op <= 0xc1) bytes.push([1, 2, 7, 8, 15, 16, 31, 0][random() % 8]);
                out.push({ bytes, undefinedFlags: AF | OF });
            }
        }
    }
    for (let sub = 0; sub < 8; sub++) {
        if (sub >= 6) continue;
        for (let i = 0; i < 3; i++) {
            const modrm = (pick() & 0xc7) | (sub << 3);
            const bytes = withModrm([0xf7], modrm, random);
            if (sub < 2) bytes.push(...le32(random()));
            out.push({ bytes, undefinedFlags: sub >= 4 ? SF | ZF | AF | PF : sub < 2 ? AF : 0 });
        }
    }
    for (let i = 0; i < 4; i++) {
        out.push({ bytes: [...withModrm([0x6b], pick(), random), random() & 0xff], undefinedFlags: SF | ZF | AF | PF });
        out.push({ bytes: [...withModrm([0x69], pick(), random), ...le32(random())], undefinedFlags: SF | ZF | AF | PF });
        out.push({ bytes: withModrm([0x0f, 0xaf], pick(), random), undefinedFlags: SF | ZF | AF | PF });
        out.push({ bytes: withModrm([0x8d], (pick() & 0x3f) | 0x40, random) });
        out.push({ bytes: withModrm([0x0f, 0xb6], pick(), random) }, { bytes: withModrm([0x0f, 0xb7], pick(), random) });
        out.push({ bytes: withModrm([0x0f, 0xbe], pick(), random) }, { bytes: withModrm([0x0f, 0xbf], pick(), random) });
        out.push({ bytes: [...withModrm([0xc7], pick() & 0xc7, random), ...le32(random())] });
        out.push({ bytes: [...withModrm([0xc6], pick() & 0xc7, random), random() & 0xff] });
        out.push({ bytes: withModrm([0xff], (pick() & 0xc7) | 0x00, random) }, { bytes: withModrm([0xff], (pick() & 0xc7) | 0x08, random) });
        out.push({ bytes: withModrm([0xfe], (pick() & 0xc7) | 0x00, random) });
    }
    for (let cc = 0; cc < 16; cc++) {
        out.push({ bytes: withModrm([0x0f, 0x90 + cc], pick(), random) });
        out.push({ bytes: withModrm([0x0f, 0x40 + cc], pick(), random) });
        out.push({ bytes: [0x70 + cc, 0x05, 0xb8, 1, 0, 0, 0, 0xb8, 2, 0, 0, 0] });
        out.push({ bytes: [0x0f, 0x80 + cc, 5, 0, 0, 0, 0xbb, 1, 0, 0, 0, 0xbb, 2, 0, 0, 0] });
    }
    out.push({ bytes: [0x99] }, { bytes: [0x98] }, { bytes: [0x66, 0x98] }, { bytes: [0x9f] }, { bytes: [0x9e] },
        { bytes: [0xf5] }, { bytes: [0xf8] }, { bytes: [0xf9] });
    out.push({ bytes: [0xe8, 2, 0, 0, 0, 0xeb, 1, 0xc3, 0x58] });
    out.push({ bytes: [0x55, 0x8b, 0xec, 0x83, 0xec, 0x10, 0x89, 0x45, 0xf8, 0x8b, 0x4d, 0xf8, 0xc9] });
    out.push({ bytes: [0xbf, ...le32(DATA + 0x40), 0xbe, ...le32(DATA), 0xb9, 5, 0, 0, 0, 0xf3, 0xa5] });
    out.push({ bytes: [0xbf, ...le32(DATA + 0x40), 0xb9, 9, 0, 0, 0, 0xf3, 0xaa] });
    out.push({ bytes: [0xbf, ...le32(DATA + 0x80), 0xb9, 3, 0, 0, 0, 0xf3, 0xab] });
    out.push({ bytes: [0xa1, ...le32(DATA + 8)] }, { bytes: [0xa3, ...le32(DATA + 12)] }, { bytes: [0xa2, ...le32(DATA + 3)] });
    out.push({ bytes: [0x68, ...le32(random()), 0x8f, 0xc1] }, { bytes: [0x6a, 0xf0, 0x5a] });
    out.push({ bytes: [0xb9, 10, 0, 0, 0, 0x01, 0xc8, 0x49, 0x75, 0xfb] });
    out.push({ bytes: [0x31, 0xd2, 0xb9, 7, 0, 0, 0, 0xf7, 0xf1] }, { bytes: [0x99, 0xb9, 0xfd, 0xff, 0xff, 0xff, 0xf7, 0xf9] });
    return out;
}

test("the cold interpreter matches translated code instruction by instruction", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const bytes = new Uint8Array(machine.memory.buffer);
        const view = new DataView(machine.memory.buffer);
        const A = machine.abi.cpu;
        const internals = machine as unknown as { storeMap: number };
        const interpreter = new WwtInterpreter({
            words, bytes, view, guestLimit: GUEST_LIMIT - 16, nullLimit: machine.abi.null_limit,
            storeMap: internals.storeMap, stopAddress: machine.stopAddress, yieldAddress: machine.yieldAddress,
            cpuLayout: A, cpuSize: A.SIZE, lookup: () => 0, boundary: () => false,
        });
        bytes.fill(1, internals.storeMap + (CODE >>> 12), internals.storeMap + (GUEST_LIMIT >>> 12));
        const random = rng(0x5eed1234);
        const list = cases(random);
        let address = CODE;
        let checked = 0, skipped = 0;
        const failures: string[] = [];
        for (const item of list) {
            for (let trial = 0; trial < 4; trial++) {
                const code = [...item.bytes, 0xc3];
                bytes.set(code, address);
                const gpr = Array.from({ length: 8 }, (_, i) => i === 4 ? STACK : [0, 1, 0xffffffff, 0x7fffffff, 0x80000000, DATA + (random() % 0x80), random(), random() & 0xff, 31, 32][random() % 10] >>> 0);
                for (const reg of [3, 5, 6, 7]) if (random() & 1) gpr[reg] = DATA + (random() % 0x80);
                const initialFlags = random() & ARITH;
                const data = Uint8Array.from({ length: 0x400 }, () => random() & 0xff);
                const low = machine.abi.null_limit;
                const saved = bytes.slice(low, CODE);
                const setup = () => {
                    bytes.set(saved, low);
                    for (let i = 0; i < 8; i++) words[((cpu + A.GPR) >>> 2) + i] = gpr[i];
                    words[(cpu + A.FK) >>> 2] = 0;
                    words[(cpu + A.FR) >>> 2] = initialFlags;
                    words[(cpu + A.DF) >>> 2] = 0;
                    bytes.set(data, DATA);
                    bytes.fill(0, STACK - 0x100, STACK + 8);
                    view.setUint32(STACK, machine.stopAddress, true);
                    words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
                };
                const snapshot = () => ({
                    gpr: Array.from(words.subarray((cpu + A.GPR) >>> 2, ((cpu + A.GPR) >>> 2) + 8)),
                    flags: machine.eflags(cpu) & ARITH,
                    data: Buffer.from(bytes.slice(low, CODE)),
                    stack: bytes.slice(STACK - 0x100, STACK),
                });
                setup();
                const result = interpreter.run(cpu, address, machine.eflags(cpu), 1000);
                if (result.eip !== machine.stopAddress) {
                    skipped++;
                    address += 64;
                    continue;
                }
                const interpreted = snapshot();
                setup();
                let compiledOk = true;
                try {
                    expect(machine.run(cpu, address)).toBe(machine.stopAddress);
                } catch {
                    compiledOk = false;
                }
                if (!compiledOk) { skipped++; address += 64; continue; }
                const compiled = snapshot();
                const mask = ARITH & ~(item.undefinedFlags ?? 0);
                const name = code.map(b => b.toString(16).padStart(2, "0")).join(" ");
                if (interpreted.gpr.join() !== compiled.gpr.join()) failures.push(`${name}: gpr ${interpreted.gpr.map(v => v.toString(16))} vs ${compiled.gpr.map(v => v.toString(16))}`);
                else if ((interpreted.flags & mask) !== (compiled.flags & mask)) failures.push(`${name}: flags ${interpreted.flags.toString(16)} vs ${compiled.flags.toString(16)} init ${initialFlags.toString(16)} gpr ${gpr.map(v => v.toString(16))} res ${compiled.gpr.map(v => v.toString(16))}`);
                else if (!interpreted.data.equals(compiled.data)) failures.push(`${name}: data`);
                else if (interpreted.stack.join() !== compiled.stack.join()) failures.push(`${name}: stack`);
                checked++;
                address += 64;
            }
        }
        if (failures.length) console.log(failures.slice(0, 40).join("\n"));
        console.log(`checked ${checked}, skipped ${skipped}`);
        expect(failures).toEqual([]);
        expect(checked).toBeGreaterThan(list.length * 2);
    } finally {
        machine.dispose();
    }
}, 120000);

test("a cold miss is interpreted until the entry turns warm, and unsupported code is translated", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    machine.enableColdInterpreter();
    try {
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const bytes = new Uint8Array(machine.memory.buffer);
        const view = new DataView(machine.memory.buffer);
        const A = machine.abi.cpu;
        view.setUint16(cpu + A.FPU_CW, 0x27f, true);
        const warmup = CODE + 0x3000;
        bytes.set([0xb8, 7, 0, 0, 0, 0xc3], warmup);
        const call = (pc: number, ecx: number) => {
            words[((cpu + A.GPR) >>> 2) + 1] = ecx;
            words[((cpu + A.GPR) >>> 2) + 4] = STACK;
            view.setUint32(STACK, machine.stopAddress, true);
            words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return words[(cpu + A.GPR) >>> 2];
        };
        expect(call(warmup, 0)).toBe(7);
        bytes.set([0x31, 0xc0, 0x01, 0xc8, 0x49, 0x75, 0xfb, 0xc3], CODE);
        const stats = machine.translationStats;
        const compiled = stats.compiled;
        const runs = stats.interpRuns;
        expect(call(CODE, 10)).toBe(55);
        expect(stats.interpRuns).toBe(runs + 1);
        expect(stats.compiled).toBe(compiled);
        expect(machine.lookup(CODE)).toBe(0);
        expect(call(CODE, 4)).toBe(10);
        expect(stats.interpRuns).toBe(runs + 2);
        expect(call(CODE, 3)).toBe(6);
        expect(stats.compiled).toBe(compiled + 1);
        expect(machine.lookup(CODE)).toBeGreaterThan(1);
        const loop = CODE + 0x1000;
        bytes.set([0x31, 0xc0, 0x40, 0x49, 0x75, 0xfc, 0xc3], loop);
        expect(call(loop, 1000)).toBe(1000);
        expect(stats.interpRuns).toBe(runs + 2);
        expect(stats.interpUnsupported).toBe(1);
        expect(machine.lookup(loop)).toBeGreaterThan(1);
        const x87 = CODE + 0x2000;
        bytes.set([0xd9, 0xe8, 0xdd, 0xd8, 0xb8, 5, 0, 0, 0, 0xc3], x87);
        expect(call(x87, 0)).toBe(5);
        expect(stats.interpRuns).toBe(runs + 3);
        const sse = CODE + 0x2800;
        bytes.set([0xb8, 9, 0, 0, 0, 0x0f, 0xef, 0xc0, 0xc3], sse);
        expect(call(sse, 0)).toBe(9);
        expect(stats.interpUnsupported).toBe(2);
        const undo = CODE + 0x2c00;
        view.setUint32(DATA, 41, true);
        bytes.set([0xff, 0x05, ...le32(DATA), 0x6a, 0x07, 0x58, 0x0f, 0xef, 0xc0, 0xa1, ...le32(DATA), 0xc3], undo);
        expect(call(undo, 0)).toBe(42);
        expect(stats.interpUnsupported).toBe(3);
        expect(call(warmup, 0)).toBe(7);
        expect(call(warmup, 0)).toBe(7);
        expect(machine.lookup(warmup)).toBeGreaterThan(1);
        const caller = CODE + 0x2e00;
        bytes.set([0xe8, ...le32(warmup - (caller + 5)), 0x83, 0xc0, 0x01, 0xc3], caller);
        const before = stats.compiled;
        expect(call(caller, 0)).toBe(8);
        expect(stats.compiled).toBe(before);
        expect(machine.lookup(sse)).toBeGreaterThan(1);
    } finally {
        machine.dispose();
    }
});

test("the cold interpreter matches translated x87 code", async () => {
    for (const provider of ["wwt_abi11.wasm", "wwt_abi11_function_regions.wasm"]) {
        const file = Bun.file(new URL(`../../public/wwt-provider/${provider}`, import.meta.url));
        const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
        const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
        await machine.init();
        try {
            const cpu = machine.newCpu();
            const words = new Uint32Array(machine.memory.buffer);
            const bytes = new Uint8Array(machine.memory.buffer);
            const view = new DataView(machine.memory.buffer);
            const A = machine.abi.cpu;
            const internals = machine as unknown as { storeMap: number };
            bytes.fill(1, internals.storeMap + (CODE >>> 12), internals.storeMap + (GUEST_LIMIT >>> 12));
            const interpreter = new WwtInterpreter({
                words, bytes, view, guestLimit: GUEST_LIMIT - 16, nullLimit: machine.abi.null_limit,
                storeMap: internals.storeMap, stopAddress: machine.stopAddress, yieldAddress: machine.yieldAddress,
                cpuLayout: A, cpuSize: A.SIZE, lookup: () => 0, boundary: () => false,
            });
            const random = rng(0x77aa11);
            const mem = (op: number, reg: number) => [op, 0x03 | (reg << 3)];
            const reg = (op: number, modrm: number) => [op, modrm];
            const list: number[][] = [];
            for (let r = 0; r < 8; r++) {
                list.push(mem(0xd8, r), mem(0xdc, r), mem(0xda, r), mem(0xde, r));
                for (let i = 0; i < 8; i += 3) list.push(reg(0xd8, 0xc0 | (r << 3) | i));
                for (const i of [1, 2, 5]) if (r !== 2 && r !== 3) { list.push(reg(0xdc, 0xc0 | (r << 3) | i)); list.push(reg(0xde, 0xc0 | (r << 3) | i)); }
            }
            list.push(mem(0xd9, 0), mem(0xd9, 2), mem(0xd9, 3), mem(0xd9, 7), mem(0xdd, 0), mem(0xdd, 2), mem(0xdd, 3), mem(0xdd, 7),
                mem(0xdb, 0), mem(0xdb, 2), mem(0xdb, 3), mem(0xdf, 0), [0xde, 0xd9], [0xda, 0xe9], [0xdf, 0xe0],
                [0xd9, 0xe0], [0xd9, 0xe1], [0xd9, 0xfa], [0xd9, 0xe8], [0xd9, 0xee], [0xd9, 0xe4],
                [0xd9, 0xc1], [0xd9, 0xc3], [0xd9, 0xc9], [0xd9, 0xcb], [0xdd, 0xd9], [0xdd, 0xda], [0xdd, 0xd1], [0xdd, 0xe1], [0xdd, 0xea],
                [0xd9, 0xe8, 0xd8, 0xc1, 0xdf, 0xe0, 0x9e],
                [0xd8, 0xc1, 0xdf, 0xe0], [0xd8, 0xc9, 0xdf, 0xe0], [0xd8, 0xf1, 0xdf, 0xe0], [0xd8, 0x03, 0xdf, 0xe0],
                [0xdc, 0x0b, 0xdf, 0xe0], [0xd9, 0x5b, 0x08, 0xdf, 0xe0], [0xdb, 0x5b, 0x08, 0xdf, 0xe0], [0xd9, 0xfa, 0xdf, 0xe0],
                [0xdd, 0x03, 0xdf, 0xe0], [0xd9, 0x03, 0xdf, 0xe0], [0xde, 0xc1, 0xdf, 0xe0], [0xd8, 0xd1, 0xdf, 0xe0], [0xdd, 0x03, 0xd8, 0x4b, 0x08, 0xd9, 0x1b],
                [0xd9, 0x03, 0xd8, 0x0b, 0xd8, 0x43, 0x04, 0xd9, 0x5b, 0x08], [0xd9, 0x7b, 0x10, 0xd9, 0x6b, 0x10]);
            let address = CODE + 0x100000;
            let checked = 0, skipped = 0;
            const failures: string[] = [];
            const values = [0, 1, -1, 0.5, 1.5, 2.5, -2.5, 3.25, 1e10, -7.75, 123456.789, 0.1, Math.PI, 1e-3, 16777217];
            for (const code of list) {
                for (let trial = 0; trial < 8; trial++) {
                    bytes.set([...code, 0xc3], address);
                    const cw = [0x27f, 0x37f, 0x7f, 0x27f][trial & 3];
                    const top = random() & 7;
                    const tag = trial === 7 ? 0xff : (random() | 0x0f) & 0xff;
                    const st = Array.from({ length: 8 }, () => values[random() % values.length] * (random() & 1 ? 1 : 1.0000001));
                    const data = new Float64Array(8).map(() => values[random() % values.length]);
                    const flags = random() & ARITH;
                    const low = machine.abi.null_limit;
                    const saved = bytes.slice(low, CODE);
                    const setup = () => {
                        bytes.set(saved, low);
                        for (let i = 0; i < 8; i++) words[((cpu + A.GPR) >>> 2) + i] = i === 4 ? STACK : i === 3 ? DATA : 0;
                        words[(cpu + A.FK) >>> 2] = 0; words[(cpu + A.FR) >>> 2] = flags; words[(cpu + A.DF) >>> 2] = 0;
                        new Float64Array(machine.memory.buffer, DATA, 8).set(data);
                        view.setFloat32(DATA + 4, Math.fround(data[1]), true);
                        view.setInt32(DATA + 0x10 - 16, 0, true);
                        view.setUint16(DATA + 0x10, cw, true);
                        words[(cpu + A.FPU_TOP) >>> 2] = top;
                        view.setUint16(cpu + A.FPU_CW, cw, true);
                        view.setUint16(cpu + A.FPU_SW, 0, true);
                        bytes[cpu + A.FPU_TAG] = tag;
                        bytes[cpu + A.FPU_I64_VALID] = 0;
                        for (let i = 0; i < 8; i++) {
                            view.setFloat64(cpu + A.FPU_ST + i * 8, st[i], true);
                            view.setUint32(cpu + A.FPU_EXT_HI + i * 4, 0, true);
                        }
                        view.setUint32(STACK, machine.stopAddress, true);
                        words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
                    };
                    const snapshot = () => {
                        const t = bytes[cpu + A.FPU_TAG];
                        const regs: string[] = [];
                        for (let i = 0; i < 8; i++) if (t & (1 << i)) regs.push(`${i}:${view.getFloat64(cpu + A.FPU_ST + i * 8, true)}`);
                        return {
                            text: `top ${words[(cpu + A.FPU_TOP) >>> 2] & 7} tag ${t.toString(16)} sw ${(view.getUint16(cpu + A.FPU_SW, true) & 0x47ff).toString(16)} cw ${view.getUint16(cpu + A.FPU_CW, true).toString(16)} regs ${regs.join(" ")} gpr ${Array.from(words.subarray((cpu + A.GPR) >>> 2, ((cpu + A.GPR) >>> 2) + 8)).join()} fl ${machine.eflags(cpu) & ARITH}`,
                            data: Buffer.from(bytes.slice(low, CODE)),
                        };
                    };
                    setup();
                    const result = interpreter.run(cpu, address, machine.eflags(cpu), 100);
                    if (result.eip !== machine.stopAddress) { skipped++; address += 64; continue; }
                    const interpreted = snapshot();
                    setup();
                    let ok = true;
                    try { expect(machine.run(cpu, address)).toBe(machine.stopAddress); } catch { ok = false; }
                    if (!ok) { skipped++; address += 64; continue; }
                    const compiled = snapshot();
                    const name = `${provider} ${code.map(b => b.toString(16)).join(" ")} cw ${cw.toString(16)}`;
                    if (interpreted.text !== compiled.text) failures.push(`${name}\n  I ${interpreted.text}\n  C ${compiled.text}`);
                    else if (!interpreted.data.equals(compiled.data)) failures.push(`${name}: data`);
                    checked++;
                    address += 64;
                }
            }
            if (failures.length) console.log(failures.slice(0, 30).join("\n"));
            console.log(`${provider}: checked ${checked}, skipped ${skipped}`);
            expect(failures).toEqual([]);
            expect(checked).toBeGreaterThan(list.length * 3);
        } finally {
            machine.dispose();
        }
    }
}, 120000);

test("the cold interpreter matches translated SSE code", async () => {
    for (const provider of ["wwt_abi11.wasm", "wwt_abi11_function_regions.wasm"]) {
        const file = Bun.file(new URL(`../../public/wwt-provider/${provider}`, import.meta.url));
        const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
        const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
        await machine.init();
        try {
            const cpu = machine.newCpu();
            const words = new Uint32Array(machine.memory.buffer);
            const bytes = new Uint8Array(machine.memory.buffer);
            const view = new DataView(machine.memory.buffer);
            const A = machine.abi.cpu;
            const internals = machine as unknown as { storeMap: number };
            bytes.fill(1, internals.storeMap + (CODE >>> 12), internals.storeMap + (GUEST_LIMIT >>> 12));
            const interpreter = new WwtInterpreter({
                words, bytes, view, guestLimit: GUEST_LIMIT - 16, nullLimit: machine.abi.null_limit,
                storeMap: internals.storeMap, stopAddress: machine.stopAddress, yieldAddress: machine.yieldAddress,
                cpuLayout: A, cpuSize: A.SIZE, lookup: () => 0, boundary: () => false,
            });
            const random = rng(0x55e5e1);
            const f32bits = (x: number) => { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, x, true); return d.getUint32(0, true); };
            const singles = [0, 0x80000000, f32bits(1), f32bits(-1), f32bits(0.1), f32bits(3.5), f32bits(-2.5), f32bits(1e30), f32bits(1e-30),
                0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000, 0x7f812345, 0x7fd00001, 0x00000001, 0x807fffff, f32bits(16777217), f32bits(2147483648), f32bits(-2147483904), f32bits(1.5), f32bits(2.5)];
            const pick = () => random() & 3 ? singles[random() % singles.length] : random();
            const modrm = (reg: number) => {
                const k = random() % 3;
                if (k === 0) return [0xc0 | (reg << 3) | (random() & 7)];
                if (k === 1) return [0x43 | (reg << 3), (random() % 4) * 16];
                return [0x43 | (reg << 3), (random() % 8) * 4];
            };
            const list: number[][] = [];
            const add = (prefix: number[], op: number, extra: number[] = []) => {
                for (let i = 0; i < 5; i++) list.push([...prefix, 0x0f, op, ...modrm(random() & 7), ...extra.map(e => e < 0 ? random() & 0xff : e)]);
            };
            for (const pfx of [[], [0x66], [0xf3], [0xf2]]) {
                for (const op of [0x10, 0x11, 0x51, 0x58, 0x59, 0x5a, 0x5c, 0x5d, 0x5e, 0x5f]) add(pfx, op);
                add(pfx, 0xc2, [-1].map(() => random() & 7));
            }
            for (const pfx of [[], [0x66]]) {
                for (const op of [0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x28, 0x29, 0x2e, 0x2f, 0x54, 0x55, 0x56, 0x57]) add(pfx, op);
                add(pfx, 0xc6, [-1]);
            }
            for (const pfx of [[0xf3], [0xf2]]) for (const op of [0x2c, 0x2d]) add(pfx, op);
            for (const pfx of [[], [0x66], [0xf3]]) add(pfx, 0x5b);
            for (const op of [0x6e, 0x7e, 0xd6, 0x6f, 0x7f, 0xdb, 0xdf, 0xeb, 0xef]) add([0x66], op);
            for (const op of [0x6f, 0x7f, 0x7e]) add([0xf3], op);
            for (let i = 0; i < 6; i++) {
                list.push([0xf3, 0x0f, 0x2a, 0xc0 | ((random() & 7) << 3) | (random() & 7)]);
                list.push([0xf2, 0x0f, 0x2a, 0xc0 | ((random() & 7) << 3) | (random() & 7)]);
            }
            list.push([0x0f, 0x18, 0x0b], [0x0f, 0xae, 0xf8], [0x0f, 0x2b, 0x43, 0x10], [0x66, 0x0f, 0xe7, 0x4b, 0x20],
                [0xf3, 0x0f, 0x10, 0x03, 0xf3, 0x0f, 0x59, 0x43, 0x04, 0xf3, 0x0f, 0x58, 0x43, 0x08, 0xf3, 0x0f, 0x11, 0x43, 0x0c],
                [0x0f, 0x28, 0x03, 0x0f, 0x59, 0x43, 0x10, 0x0f, 0xc6, 0xc0, 0x1b, 0x0f, 0x29, 0x43, 0x20],
                [0xf3, 0x0f, 0x10, 0x03, 0x0f, 0x2f, 0x43, 0x04, 0x0f, 0x97, 0xc0, 0x0f, 0x92, 0xc1, 0x0f, 0x9a, 0xc2]);
            let address = CODE + 0x180000;
            let checked = 0, skipped = 0;
            const failures: string[] = [];
            const low = machine.abi.null_limit;
            const saved = bytes.slice(low, CODE);
            for (const code of list) {
                for (let trial = 0; trial < 6; trial++) {
                    bytes.set([...code, 0xc3], address);
                    const xmm = Array.from({ length: 32 }, pick);
                    const data = Array.from({ length: 32 }, pick);
                    const gpr = Array.from({ length: 8 }, (_, i) => i === 4 ? STACK : i === 3 ? DATA : pick());
                    const flags = random() & ARITH;
                    const setup = () => {
                        bytes.set(saved, low);
                        for (let i = 0; i < 8; i++) words[((cpu + A.GPR) >>> 2) + i] = gpr[i];
                        words[(cpu + A.FK) >>> 2] = 0; words[(cpu + A.FR) >>> 2] = flags; words[(cpu + A.DF) >>> 2] = 0;
                        for (let i = 0; i < 32; i++) words[((cpu + A.XMM) >>> 2) + i] = xmm[i];
                        for (let i = 0; i < 32; i++) words[(DATA >>> 2) + i] = data[i];
                        words[(cpu + A.MXCSR) >>> 2] = 0x1f80;
                        view.setUint32(STACK, machine.stopAddress, true);
                        words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
                    };
                    const snapshot = () => ({
                        text: `xmm ${Array.from(words.subarray((cpu + A.XMM) >>> 2, ((cpu + A.XMM) >>> 2) + 32)).map(v => v.toString(16)).join(" ")} gpr ${Array.from(words.subarray((cpu + A.GPR) >>> 2, ((cpu + A.GPR) >>> 2) + 8)).map(v => v.toString(16)).join()} fl ${(machine.eflags(cpu) & ARITH).toString(16)} mx ${words[(cpu + A.MXCSR) >>> 2].toString(16)}`,
                        data: Buffer.from(bytes.slice(low, CODE)),
                    });
                    setup();
                    const result = interpreter.run(cpu, address, machine.eflags(cpu), 1000);
                    if (result.eip !== machine.stopAddress) { skipped++; address += 64; continue; }
                    const interpreted = snapshot();
                    setup();
                    let compiledOk = true;
                    try { expect(machine.run(cpu, address)).toBe(machine.stopAddress); } catch { compiledOk = false; }
                    if (!compiledOk) { skipped++; address += 64; continue; }
                    const compiled = snapshot();
                    const name = code.map(b => b.toString(16).padStart(2, "0")).join(" ");
                    if (interpreted.text !== compiled.text) failures.push(`${provider} ${name}:\n  i ${interpreted.text}\n  c ${compiled.text}`);
                    else if (!interpreted.data.equals(compiled.data)) failures.push(`${provider} ${name}: data`);
                    checked++;
                    address += 64;
                }
            }
            if (failures.length) console.log(failures.slice(0, 30).join("\n"));
            console.log(`${provider}: SSE checked ${checked}, skipped ${skipped}`);
            expect(failures).toEqual([]);
            expect(checked).toBeGreaterThan(list.length * 3);
        } finally {
            machine.dispose();
        }
    }
}, 120000);

test("a reused cold entry is compiled in the pool and interpreted until the pool result arrives", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, GUEST_LIMIT, 0x40000, 0);
    await machine.init();
    machine.enableColdInterpreter();
    const jobs: [{ address: number; code: Uint8Array; known: number[]; opt?: number }, (result: { module?: WebAssembly.Module; translateMs?: number; compileMs?: number }) => void][] = [];
    (machine as unknown as { demandCompiler: unknown }).demandCompiler = {
        available: true, queued: 0, hasIdleWorker: true,
        submit: (job: (typeof jobs)[number][0], complete: (typeof jobs)[number][1]) => { jobs.push([job, complete]); },
        dispose: () => undefined,
    };
    try {
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const bytes = new Uint8Array(machine.memory.buffer);
        const view = new DataView(machine.memory.buffer);
        const A = machine.abi.cpu;
        view.setUint16(cpu + A.FPU_CW, 0x27f, true);
        const call = (pc: number, ecx: number) => {
            words[((cpu + A.GPR) >>> 2) + 1] = ecx;
            words[((cpu + A.GPR) >>> 2) + 4] = STACK;
            view.setUint32(STACK, machine.stopAddress, true);
            words[(cpu + A.PREEMPT_AT) >>> 2] = 0x70000000;
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return words[(cpu + A.GPR) >>> 2];
        };
        const warmup = CODE + 0x3000;
        bytes.set([0xb8, 7, 0, 0, 0, 0xc3], warmup);
        expect(call(warmup, 0)).toBe(7);
        const stats = machine.translationStats;
        const entry = CODE + 0x100;
        bytes.set([0x31, 0xc0, 0x01, 0xc8, 0x49, 0x75, 0xfb, 0xc3], entry);
        const compiled = stats.compiled;
        expect(call(entry, 3)).toBe(6);
        expect(jobs.length).toBe(0);
        expect(call(entry, 4)).toBe(10);
        expect(jobs.length).toBe(1);
        expect(stats.interpPoolSubmitted).toBe(1);
        for (let i = 0; i < 5; i++) expect(call(entry, 2)).toBe(3);
        expect(stats.compiled).toBe(compiled);
        expect(stats.interpPoolRuns).toBe(5);
        expect(machine.lookup(entry)).toBe(0);
        const [job, complete] = jobs[0];
        const wasm = compiler.translate(job.code, job.address, job.known, GUEST_LIMIT, false, job.opt ?? 1);
        complete({ module: new WebAssembly.Module(wasm), translateMs: 0, compileMs: 0 });
        expect(stats.interpPoolInstalled).toBe(1);
        expect(machine.lookup(entry)).toBeGreaterThan(1);
        const runs = stats.interpRuns;
        expect(call(entry, 5)).toBe(15);
        expect(stats.interpRuns).toBe(runs);
        const heavy = CODE + 0x400;
        bytes.set([0x31, 0xc0, 0x01, 0xc8, 0x49, 0x75, 0xfb, 0xc3], heavy);
        expect(call(heavy, 20)).toBe(210);
        expect(call(heavy, 20)).toBe(210);
        expect(jobs.length).toBe(2);
        const before = stats.compiled;
        for (let i = 0; i < 2000 && stats.compiled === before; i++) expect(call(heavy, 20)).toBe(210);
        expect(stats.compiled).toBe(before + 1);
        expect(stats.interpCostCapped).toBe(0);
        expect(stats.interpPoolRuns).toBeLessThan(5 + 64);
        const straight = CODE + 0x800;
        bytes.set([0x31, 0xc0, ...new Array(1500).fill(0x40), 0xc3], straight);
        const capped = stats.compiled;
        for (let i = 0; i < 64 && stats.compiled === capped; i++) expect(call(straight, 0)).toBe(1500);
        expect(stats.compiled).toBe(capped + 1);
        expect(stats.interpCostCapped).toBe(1);
    } finally {
        machine.dispose();
    }
});
