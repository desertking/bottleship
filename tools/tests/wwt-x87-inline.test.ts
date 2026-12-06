import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const code = 0x20000;
const input = 0x30000;
const output = 0x31000;
const stack = 0x54000;

const operations = {
    add: [0xde, 0xc1],
    sub: [0xde, 0xe9],
    mul: [0xde, 0xc9],
    addMem32: [0xd8, 0x40, 32],
    mulMem32: [0xd8, 0x48, 32],
    mulMem64: [0xdc, 0x48, 16],
    div: [0xde, 0xf9],
    divSticky: [0xde, 0xf9],
    sqrt: [0xd9, 0xfa],
    sqrtSticky: [0xd9, 0xfa],
    compare: [0xda, 0xe9],
    compareMem32: [0xd8, 0x58, 32],
    compareFlags: [0xdf, 0xe9],
    storeFloat: [0xd9, 0x1a],
    storeDouble: [0xdd, 0x1a],
    storeInt: [0xdf, 0x3a],
} as const;

type Operation = keyof typeof operations;

async function makeMachine(file: string, relaxedX87 = false, compactX87Compare = false) {
    const bytes = await Bun.file(new URL(`../../public/wwt-provider/${file}`, import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, false, false, relaxedX87, compactX87Compare);
    const machine = compiler.abi.version === 11
        ? new BottleShipMachine(compiler, 4 << 20, 0x40000, 0)
        : new BottleShipMachine(compiler, 4 << 20);
    await machine.init();
    const cpu = machine.newCpu();
    const mem = new Uint8Array(machine.memory.buffer);
    const view = new DataView(mem.buffer);
    const a = machine.abi.cpu;
    const entries = new Map<Operation, number>();
    for (const [op, bytes] of Object.entries(operations)) {
        const entry = code + 64 * entries.size;
        const binary = ["add", "sub", "mul", "div", "divSticky", "compare", "compareFlags"].includes(op);
        const insns = [
            0xdb, 0xe3, // fninit
            0xd9, 0x28, // fldcw [eax]
            // Set the sticky precision bit before exercising div or sqrt.
            ...(op.endsWith("Sticky") ? [0xd9, 0xe8, 0xdc, 0x40, 24, 0xdd, 0xd8] : []),
            ...(op === "mulMem32" ? [0xd9, 0x40, 36] : [0xdd, 0x40, 8]), // fld first operand
            ...(binary ? [0xdd, 0x40, 16] : []), // fld qword [eax+16]
            ...bytes,
            ...(["add", "sub", "mul", "addMem32", "mulMem32", "mulMem64", "div", "divSticky", "sqrt", "sqrtSticky"].includes(op) ? [0xdb, 0x3a] : []), // fstp tbyte [edx]
            ...(op === "compareFlags" ? [0x9c, 0x8f, 0x42, 12] : []), // pushfd; pop [edx+12]
            0xdd, 0x7a, 16, // fnstsw [edx+16]
            0xc3,
        ];
        mem.set(insns, entry);
        entries.set(op as Operation, entry);
    }
    machine.onFault = (_cpu, kind, eip) => { throw new Error(`Guest fault ${kind} at ${eip.toString(16)}`); };
    const reg = (index: number, value: number) => view.setUint32(cpu + a.GPR + index * 4, value, true);
    const run = (op: Operation, cw: number, first: number, second: number) => {
        reg(0, input);
        reg(2, output);
        reg(4, stack);
        view.setUint32(stack, machine.stopAddress, true);
        view.setUint32(cpu + a.PREEMPT_AT, 0x70000000, true);
        view.setUint16(input, cw, true);
        view.setFloat64(input + 8, first, true);
        view.setFloat64(input + 16, second, true);
        view.setFloat64(input + 24, 2 ** -100, true);
        view.setFloat32(input + 32, second, true);
        view.setFloat32(input + 36, first, true);
        mem.fill(0, output, output + 18);
        const next = machine.run(cpu, entries.get(op)!);
        if (next !== machine.stopAddress) throw new Error(`Unexpected end of ${op}: ${next.toString(16)}`);
        return Buffer.from(mem.slice(output, output + 18)).toString("hex");
    };
    return { compiler, machine, run };
}

test("inline x87 matches the extended path in results, flags and stack position", async () => {
    const fast = await makeMachine("wwt_abi11.wasm");
    const exact = await makeMachine("wwt_wasm.wasm");
    const values = [
        [1, 2 ** -55], [1.01, 1.02], [-1.01, 1.01], [-0, 0], [0, -1],
        [2 ** -1022, 1 - 2 ** -53], [2 ** -1022, 0.5], [2 ** -1022, 2 ** -1022],
        [Number.MAX_VALUE, 2], [Number.MIN_VALUE, 2], [Infinity, -Infinity], [NaN, Infinity],
        [2 ** -126 - 2 ** -150, 1], [2 ** -126, 0.5], [2 ** 127, 2],
        [2 ** 62 + 1024, 4], [2 ** 63, -4], [2.5, 1.5], [-2.5, 1.5],
        [Math.fround(1.01), Math.fround(1.02)], [1, 2 ** -30],
        // Exact sums on either side of a binary32 midpoint can round to
        // that very midpoint when first rounded to binary64.
        [1 + 2 ** -24, 2 ** -54], [1 + 3 * 2 ** -24, -(2 ** -54)],
    ];
    try {
        for (const cw of [0x007f, 0x017f, 0x027f, 0x037f, 0x067f, 0x077f, 0x0a7f, 0x0e7f]) {
            for (const [first, second] of values) {
                for (const op of Object.keys(operations) as Operation[]) {
                    expect(fast.run(op, cw, first, second), `${op}, ${cw.toString(16)}, ${first}, ${second}`)
                        .toBe(exact.run(op, cw, first, second));
                }
            }
        }

        // Translated modules have already been validated with the numeric
        // fallback bound. Breaking its link proves these cases execute inline.
        const functions = Reflect.get(fast.compiler, "x87Functions") as WebAssembly.Table;
        const evalX87 = functions.get(0);
        functions.set(0, null);
        try {
            for (const op of ["add", "sub", "mul", "addMem32", "mulMem32", "mulMem64", "compare", "compareFlags", "storeFloat", "storeDouble", "storeInt"] as const) {
                for (const cw of [0x007f, 0x027f]) {
                    expect(fast.run(op, cw, 1.25, 2.5)).toBe(exact.run(op, cw, 1.25, 2.5));
                }
            }
            for (const op of ["add", "sub", "mul", "addMem32", "mulMem32", "mulMem64"] as const) {
                expect(fast.run(op, 0x037f, 1.25, 2.5)).toBe(exact.run(op, 0x037f, 1.25, 2.5));
            }
            // An inexact PC=64 sum must reach the extended evaluator.
            expect(() => fast.run("add", 0x037f, 1, 2 ** -55)).toThrow(WebAssembly.RuntimeError);
            for (const op of ["add", "sub", "mul"] as const) {
                expect(fast.run(op, 0x007f, 1.01, 1.02)).toBe(exact.run(op, 0x007f, 1.01, 1.02));
            }
            const midpoints = [
                [1, 2 ** -24], [1 + 2 ** -24, 2 ** -54], [-1 - 2 ** -24, -(2 ** -54)],
                [1 + 3 * 2 ** -24, -(2 ** -54)], [-1 - 3 * 2 ** -24, 2 ** -54],
            ];
            for (const op of ["add", "sub"] as const) {
                for (const [a, b] of midpoints) {
                    expect(fast.run(op, 0x007f, a, b)).toBe(exact.run(op, 0x007f, a, b));
                }
            }
            for (const op of ["divSticky", "sqrtSticky"] as const) {
                for (const cw of [0x007f, 0x027f]) {
                    expect(fast.run(op, cw, 1.25, 2.5)).toBe(exact.run(op, cw, 1.25, 2.5));
                }
            }
        } finally {
            functions.set(0, evalX87);
        }
    } finally {
        fast.machine.dispose();
        exact.machine.dispose();
    }
});

test("relaxed x87 comparisons preserve conditions, invalid status and integer flags", async () => {
    const fast = await makeMachine("wwt_abi11.wasm", true);
    const cases = [
        [1, 2, 0x0100, 0x00],
        [2, 1, 0x0000, 0x01],
        [-0, 0, 0x4000, 0x40],
        [Infinity, Infinity, 0x4000, 0x40],
        [-Infinity, Infinity, 0x0100, 0x00],
        [NaN, 1, 0x4501, 0x45],
        [1, NaN, 0x4501, 0x45],
    ];
    try {
        for (const [a, b, status, flags] of cases) {
            const compare = (op: Operation) => Buffer.from(fast.run(op, 0x037f, a, b), "hex");
            expect(compare("compareMem32").readUInt16LE(16)).toBe(status);
            const quietStatus = status === 0x4501 ? 0x4500 : (flags << 8);
            expect(compare("compare").readUInt16LE(16)).toBe(quietStatus);
            expect(compare("compareFlags").readUInt32LE(12) & 0x45).toBe(flags);
        }
    } finally {
        fast.machine.dispose();
    }
});

test("FLD m32/m64 and FXCH preserve exact stack values and NaN mirrors", async () => {
    const raw32 = [0, 0x80000000, 1, 0x00400000, 0x3f812345, 0xff800000, 0x7f801234];
    const raw64 = [0n, 1n << 63n, 1n, 1n << 51n, 0x3ff123456789abcdn,
        0xfff0000000000000n, 0x7ff0000000001234n, 0xffffffffffffffffn];

    async function run(file: string) {
        const { machine } = await makeMachine(file);
        try {
            const cpu = machine.newCpu();
            const a = machine.abi.cpu;
            const view = new DataView(machine.memory.buffer);
            const mem = new Uint8Array(machine.memory.buffer);
            const entry = code + 0x1000;
            mem.set([
                0xdb, 0xe3, // fninit
                0xdd, 0x40, 8, // fld qword [eax+8]
                0xd9, 0x40, 24, // fld dword [eax+24]
                0xd9, 0xc9, // fxch st(1)
                0xdb, 0x3a, // fstp tbyte [edx]
                0xd9, 0xe0, // fchs
                0xc3,
            ], entry);
            const result = [];
            for (const wide of raw64) {
                for (const narrow of raw32) {
                    view.setUint32(cpu + a.GPR, input, true);
                    view.setUint32(cpu + a.GPR + 8, output, true);
                    view.setUint32(cpu + a.GPR + 16, stack, true);
                    view.setUint32(cpu + a.PREEMPT_AT, 0x70000000, true);
                    view.setUint32(stack, machine.stopAddress, true);
                    view.setBigUint64(input + 8, wide, true);
                    view.setUint32(input + 24, narrow, true);
                    expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
                    const top = view.getUint32(cpu + a.FPU_TOP, true);
                    expect(top).toBe(7);
                    result.push({
                        tbyte: Buffer.from(mem.slice(output, output + 10)).toString("hex"),
                        mirrors: [6, 7].map(slot => view.getBigUint64(cpu + a.FPU_ST + slot * 8, true)),
                        signExponent: view.getUint32(cpu + a.FPU_EXT_HI! + 4 * top, true),
                        significand: view.getBigUint64(cpu + a.FPU_EXT_LO! + 8 * top, true),
                    });
                }
            }
            return result;
        } finally {
            machine.dispose();
        }
    }
    expect(await run("wwt_abi11.wasm")).toEqual(await run("wwt_wasm.wasm"));
});

test("fast FPATAN preserves extended results and flags across rounding boundaries", async () => {
    const fast = await makeMachine("wwt_abi11.wasm");
    const exact = await makeMachine("wwt_wasm.wasm");
    const one = 0x8000000000000000n;
    const cases = [
        [one, 0x3fff, one, 0x3fff],
        [one, 0x3ff9, one, 0x3fff],
        [0x999999999999999an, 0x3ffe, one, 0x3fff],
        [0xaaaaaaaaaaaaaaabn, 0x3ffd, one, 0x3fff],
        [0n, 0, one, 0x3fff],
        [one, 0x7fff, one, 0x7fff],
        [0x8000000000000001n, 0x7fff, one, 0x3fff],
        [one, 1, one, 0x7ffe],
        // Ratios whose angles straddle the 5/8 encoding and the following
        // F80 midpoint by roughly 2^-97.
        [0xb62b42eec5d3ca91n, 0x403e, 0xfc7dee50b4ac0b53n, 0x403e],
        [0x8059260fb41cdd20n, 0x403b, 0xb1e50922fed03ed8n, 0x403b],
        [0x952c49b6aaee4440n, 0x403e, 0xcec22954a04735e1n, 0x403e],
        [0xe17e24e4a99f023an, 0x403d, 0x9c451ede34a98e80n, 0x403e],
    ] as const;
    const evaluate = (compiler: WwtCompiler) => {
        const table = Reflect.get(compiler, "x87Functions") as WebAssembly.Table;
        const atan = table.get(0) as (op: number, cw: number, a: bigint, se: number, b: bigint, be: number) => bigint;
        const status = table.get(1) as () => number;
        return (cw: number, a: bigint, se: number, b: bigint, be: number) => {
            const significand = atan(4, cw, a, se, b, be);
            return [significand, status()];
        };
    };
    try {
        const checkFast = evaluate(fast.compiler);
        const checkExact = evaluate(exact.compiler);
        for (const [y, yExp, x, xExp] of cases) {
            for (const signY of [0, 0x8000]) {
                for (const signX of [0, 0x8000]) {
                    for (const cw of [0x037f, 0x077f, 0x0b7f, 0x0f7f]) {
                        expect(checkFast(cw, y, yExp | signY, x, xExp | signX))
                            .toEqual(checkExact(cw, y, yExp | signY, x, xExp | signX));
                    }
                }
            }
        }
    } finally {
        fast.machine.dispose();
        exact.machine.dispose();
    }
});

test("WWT Delphi Trunc preserves the original CPU and stack results", async () => {
    const { machine } = await makeMachine("wwt_abi11.wasm");
    const a = machine.abi.cpu;
    const mem = new Uint8Array(machine.memory.buffer);
    const view = new DataView(mem.buffer);
    const original = code + 0x1000;
    const fast = original + 0x40;
    const setup = original + 0x80;
    const { assembleGuardedDelphiTrunc, DELPHI_TRUNC } = await import("../../src/worker/core/hle-lib/native-leaves");
    mem.set(DELPHI_TRUNC.body, original);
    mem.set(assembleGuardedDelphiTrunc(fast, original), fast);
    mem.set([0xdb, 0xe3, 0xd9, 0x28, 0xdb, 0x68, 8, 0xc3], setup); // fninit; fldcw; fld m80; ret
    machine.onFault = (_cpu, kind, eip) => { throw new Error(`Guest fault ${kind} at ${eip.toString(16)}`); };
    const cpu = machine.newCpu();
    const reg = (index: number) => cpu + a.GPR + index * 4;
    const run = (entry: number, cw: number, exponent: number, significand: bigint) => {
        view.setUint16(input, cw, true);
        view.setBigUint64(input + 8, significand, true);
        view.setUint16(input + 16, exponent, true);
        view.setUint32(reg(0), input, true);
        view.setUint32(reg(4), stack, true);
        view.setUint32(stack, machine.stopAddress, true);
        view.setUint32(cpu + a.PREEMPT_AT, 0x70000000, true);
        expect(machine.run(cpu, setup)).toBe(machine.stopAddress);
        view.setUint32(reg(4), stack, true);
        mem.fill(0xbb, stack - 12, stack);
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        return {
            gpr: [...new Uint32Array(mem.buffer, reg(0), 8)].slice(0, 5),
            flags: machine.eflags(cpu) & 0x8c5, // AF is undefined after OR.
            x87: [view.getUint16(cpu + a.FPU_CW, true), view.getUint16(cpu + a.FPU_SW, true),
                view.getUint8(cpu + a.FPU_TAG), view.getUint32(cpu + a.FPU_TOP, true)],
            scratch: Array.from(mem.subarray(stack - 12, stack)),
        };
    };
    try {
        for (const cw of [0x007f, 0x027f, 0x037f, 0x077f, 0x0b7f, 0x0f7f]) {
            for (const [exponent, significand] of [
                [0, 0n], [0x8000, 0n], [0, 1n], [0x3ffd, 0x8000_0000_0000_0000n],
                [0x3fff, 0xe000_0000_0000_0000n], [0xbfff, 0xe000_0000_0000_0000n],
                [0x403d, 0xffff_ffff_ffff_ffffn], [0x403e, 0x8000_0000_0000_0000n],
                [0xc03e, 0x8000_0000_0000_0000n], [0xffff, 0xc000_0000_0000_0000n],
            ] as const) {
                expect(run(fast, cw, exponent, significand)).toEqual(run(original, cw, exponent, significand));
            }
        }
        // Exact input with the invalid and precision exceptions unmasked.
        expect(run(fast, 0x035e, 0x3fff, 0x8000_0000_0000_0000n))
            .toEqual(run(original, 0x035e, 0x3fff, 0x8000_0000_0000_0000n));
    } finally {
        machine.freeCpu(cpu);
        machine.dispose();
    }
});

test("compact relaxed x87 comparisons preserve status, integer flags and stack state", async () => {
    const baseline = await makeMachine("wwt_abi11.wasm", true);
    const compact = await makeMachine("wwt_abi11_compact.wasm", true, true);
    const values = [-Infinity, -1, -0, 0, Number.MIN_VALUE, 1, Infinity, NaN];
    try {
        expect(compact.compiler.cacheId).not.toBe(baseline.compiler.cacheId);
        for (const op of ["compare", "compareMem32", "compareFlags"] as const) {
            for (const a of values) {
                for (const b of values) {
                    expect(compact.run(op, 0x037f, a, b)).toBe(baseline.run(op, 0x037f, a, b));
                }
            }
        }
        // FTST sets the sticky invalid bit for an unordered operand. A
        // subsequent FUCOM leaves it set and overwrites only the condition bits.
        const instructions = Uint8Array.of(
            0xd9, 0xe4, // ftst
            0xdd, 0xe1, // fucom st(1)
            0xdf, 0xe0, // fnstsw ax
            0xf6, 0xc4, 0x41, // test ah, 0x41
            0x9c, 0x5a, // pushfd; pop edx
            0xc3,
        );
        const run = (machine: BottleShipMachine, bits: bigint, status: number, top: number) => {
            const cpu = machine.newCpu();
            const mem = new Uint8Array(machine.memory.buffer);
            const view = new DataView(mem.buffer);
            const a = machine.abi.cpu;
            const entry = code + 0x4000;
            mem.set(instructions, entry);
            view.setUint32(cpu + a.GPR, 0x12345678, true);
            view.setUint32(cpu + a.GPR + 16, stack, true);
            view.setUint32(stack, machine.stopAddress, true);
            view.setUint32(cpu + a.PREEMPT_AT, 0x70000000, true);
            view.setUint16(cpu + a.FPU_SW, status, true);
            view.setUint8(cpu + a.FPU_TAG, (1 << top) | (1 << ((top + 1) & 7)));
            view.setUint32(cpu + a.FPU_TOP, top, true);
            view.setBigUint64(cpu + a.FPU_ST + top * 8, bits, true);
            view.setFloat64(cpu + a.FPU_ST + ((top + 1) & 7) * 8, 1, true);
            try {
                expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
                return {
                    gpr: [...new Uint32Array(mem.buffer, cpu + a.GPR, 8)],
                    sw: view.getUint16(cpu + a.FPU_SW, true),
                    top: view.getUint32(cpu + a.FPU_TOP, true),
                    tag: view.getUint8(cpu + a.FPU_TAG),
                    stack: [...mem.slice(cpu + a.FPU_ST, cpu + a.FPU_ST + 64)],
                };
            } finally {
                machine.freeCpu(cpu);
            }
        };
        for (const [bits, conditions, invalid] of [
            [0x7ff0000000000001n, 0x4500, 1], // signaling NaN
            [0xfff8000000000033n, 0x4500, 1], // quiet NaN
            [0x3ff0000000000000n, 0x4000, 0], // equal
            [0x7ff0000000000000n, 0, 0], // greater
            [0x8000000000000000n, 0x0100, 0], // less
        ] as const) {
            for (const status of [0, 0x4720, 0x0021]) {
                for (const top of [0, 7]) {
                    const result = run(compact.machine, bits, status, top);
                    expect(result).toEqual(run(baseline.machine, bits, status, top));
                    expect(result.sw).toBe((status & ~0x4700) | conditions | invalid);
                    expect(result.gpr[0]).toBe(0x12340000 | (top << 11) | result.sw);
                }
            }
        }
    } finally {
        compact.machine.dispose();
        baseline.machine.dispose();
    }
});
