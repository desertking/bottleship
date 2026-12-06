import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler, WwtTranslationStackOverflow } from "../../src/worker/wwt/translator";

const pc = 0x20000;
const input = 0x30000;
const output = 0x31000;
const stack = 0x54000;

for (const file of ["wwt_abi11.wasm", "wwt_wasm.wasm"]) {
    test(`${file}: x87 applies live PC and RC, including across translated entries`, async () => {
        const bytes = await Bun.file(new URL(`../../public/wwt-provider/${file}`, import.meta.url)).arrayBuffer();
        const compiler = await WwtCompiler.fromBytes(bytes);
        const machine = new BottleShipMachine(compiler, 4 << 20);
        await machine.init();
        try {
            const cpu = machine.newCpu();
            const memory = new Uint8Array(machine.memory.buffer);
            const view = new DataView(memory.buffer);
            const abi = machine.abi.cpu;
            const reg = (index: number, value: number) => view.setUint32(cpu + abi.GPR + index * 4, value, true);
            const run = (entry: number, cw: number) => {
                reg(0, input);
                reg(2, output);
                reg(4, stack);
                view.setUint32(cpu + abi.PREEMPT_AT, 0x70000000, true);
                view.setUint16(input, cw, true);
                view.setUint32(stack, machine.stopAddress, true);
                expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
            };

            // fldcw [eax]; fld qword [eax+8]; fadd qword [eax+16]; ret
            memory.set([0xd9, 0x28, 0xdd, 0x40, 8, 0xdc, 0x40, 16, 0xc3], pc);
            // fsub qword [eax+8]; fstp qword [edx]; ret
            memory.set([0xdc, 0x60, 8, 0xdd, 0x1a, 0xc3], pc + 32);
            view.setFloat64(input + 8, 1, true);
            view.setFloat64(input + 16, 2 ** -55, true);
            for (const [cw, delta] of [[0x037f, 2 ** -55], [0x027f, 0], [0x0a7f, 2 ** -52], [0x087f, 2 ** -23]]) {
                run(pc, cw);
                run(pc + 32, cw);
                expect(view.getFloat64(output, true)).toBe(delta);
            }

            // fldcw [eax]; fld tbyte [eax+8]; fistp qword [edx]; ret
            memory.set([0xd9, 0x28, 0xdb, 0x68, 8, 0xdf, 0x3a, 0xc3], pc + 64);
            view.setBigUint64(input + 8, 0xffff_ffff_ffff_ffffn, true);
            view.setUint16(input + 16, 0x3ffe, true);
            for (const [cw, integer] of [[0x037f, 1n], [0x077f, 0n], [0x0b7f, 1n], [0x0f7f, 0n]] as const) {
                run(pc + 64, cw);
                expect(view.getBigInt64(output, true)).toBe(integer);
            }

            // A failed translation discards the compiler instance. Existing
            // guest modules must use the new arithmetic exports without relinking.
            const functions = Reflect.get(compiler, "x87Functions") as WebAssembly.Table;
            const originalEval = functions.get(0);
            expect(() => Reflect.get(compiler, "invokeTranslation").call(compiler, () => {
                throw new RangeError("Maximum call stack size exceeded");
            })).toThrow(WwtTranslationStackOverflow);
            expect(functions.get(0)).not.toBe(originalEval);
            run(pc + 64, 0x037f);
            expect(view.getBigInt64(output, true)).toBe(1n);
        } finally {
            machine.dispose();
        }
    });
}
