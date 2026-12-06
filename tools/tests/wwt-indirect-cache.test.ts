import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const ram = 4 << 20;
const indirectCall = 0x20000;
const indirectJump = 0x21000;
const target = 0x30000;
const otherTarget = 0x31000;
const stack = 0x54000;

test("the indirect target cache follows new targets and invalidated slots", async () => {
    async function run(file: string, cached: boolean) {
        const bytes = await Bun.file(new URL(`../../public/wwt-provider/${file}`, import.meta.url)).arrayBuffer();
        const compiler = await WwtCompiler.fromBytes(bytes, true);
        expect(compiler.supportsIndirectCache).toBe(cached);
        const machine = new BottleShipMachine(compiler, ram);
        try {
            await machine.init();
            machine.codeEnd = pc => (pc & -4096) + 32;
            const cpu = machine.newCpu();
            const memory = new Uint8Array(machine.memory.buffer);
            const view = new DataView(memory.buffer);
            const { GPR, PREEMPT_AT } = machine.abi.cpu;
            memory.set([0xff, 0xd2, 0xc3], indirectCall); // CALL EDX; RET
            memory.set([0xff, 0xe2], indirectJump);       // JMP EDX
            memory.set([0xb8, 42, 0, 0, 0, 0xc3], target);
            memory.set([0xb8, 69, 0, 0, 0, 0xc3], otherTarget);
            const execute = (pc: number, address: number, expected: number) => {
                new Uint32Array(memory.buffer, cpu + GPR, 8).set([0, 5, address, 7, stack, 11, 13, 17]);
                view.setUint32(cpu + PREEMPT_AT, 0x70000000, true);
                view.setUint32(stack, machine.stopAddress, true);
                expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
                expect(view.getUint32(cpu + GPR, true)).toBe(expected);
                return {
                    registers: [...new Uint32Array(memory.buffer, cpu + GPR, 8)],
                    flags: machine.eflags(cpu),
                    stack: [...memory.slice(stack - 16, stack + 4)],
                };
            };
            const before = [indirectCall, indirectJump].flatMap(pc => [
                execute(pc, target, 42), execute(pc, target, 42),
                execute(pc, otherTarget, 69), execute(pc, target, 42),
            ]);
            const oldTarget = machine.lookup(target);
            const oldCall = machine.lookup(indirectCall);
            const oldJump = machine.lookup(indirectJump);
            memory[target + 1] = 81;
            expect(machine.invalidateTranslationPages(target >>> 12, (target >>> 12) + 1)).toBe(true);
            expect(machine.lookup(target)).toBe(0);
            expect(machine.lookup(indirectCall)).toBe(oldCall);
            expect(machine.lookup(indirectJump)).toBe(oldJump);
            const after = [execute(indirectCall, target, 81), execute(indirectJump, target, 81),
                execute(indirectCall, otherTarget, 69), execute(indirectJump, otherTarget, 69)];
            expect(machine.lookup(target)).not.toBe(oldTarget);
            return { before, after };
        } finally {
            machine.dispose();
        }
    }

    expect(await run("wwt_abi11_ic.wasm", true)).toEqual(await run("wwt_abi11.wasm", false));
});
