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
    div: [0xde, 0xf9],
    divSticky: [0xde, 0xf9],
    sqrt: [0xd9, 0xfa],
    sqrtSticky: [0xd9, 0xfa],
    compare: [0xda, 0xe9],
    compareFlags: [0xdf, 0xe9],
    storeFloat: [0xd9, 0x1a],
    storeDouble: [0xdd, 0x1a],
    storeInt: [0xdf, 0x3a],
} as const;

type Operation = keyof typeof operations;

async function makeMachine(file: string) {
    const bytes = await Bun.file(new URL(`../../public/wwt-provider/${file}`, import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes);
    const machine = new BottleShipMachine(compiler, 4 << 20);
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
            0xdd, 0x40, 8, // fld qword [eax+8]
            ...(binary ? [0xdd, 0x40, 16] : []), // fld qword [eax+16]
            ...bytes,
            ...(["add", "sub", "mul", "div", "divSticky", "sqrt", "sqrtSticky"].includes(op) ? [0xdb, 0x3a] : []), // fstp tbyte [edx]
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
        for (const cw of [0x007f, 0x027f, 0x037f, 0x067f, 0x0a7f, 0x0e7f]) {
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
            for (const op of ["add", "sub", "mul", "compare", "compareFlags", "storeFloat", "storeDouble", "storeInt"] as const) {
                for (const cw of [0x007f, 0x027f]) {
                    expect(fast.run(op, cw, 1.25, 2.5)).toBe(exact.run(op, cw, 1.25, 2.5));
                }
            }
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
