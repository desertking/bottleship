/**
 * States that are taken while a linked-in OPCODE builds a tree continue in a session with or without the
 * native kernel (hle-lib/libs/opcode). It needs the original function:
 *   OPCODE_TEXT=text.bin OPCODE_TEXT_BASE=0x401000 bun test tools/tests/opcode-savestate.test.ts
 */
import { expect, test } from "bun:test";
import "../../src/worker/core/hle-lib/lib-hle-manager";
import { HANDLER_OPCODE_TREE } from "../../src/worker/core/cpu/inner-loop-handler-ids";
import { assembleFilter } from "../../src/worker/core/hle-lib/libs/opcode/descriptor";
import { findTreeBuilder } from "../../src/worker/core/hle-lib/libs/opcode/detect";
import { WwtCpu } from "../../src/worker/wwt/cpu";
import { installWwtHypercall } from "../../src/worker/wwt/hypercall";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const asset = (path: string) => Bun.file(new URL(`../../public/${path}`, import.meta.url)).arrayBuffer();
const image = process.env.OPCODE_TEXT;
const IMAGE_BASE = Number(process.env.OPCODE_TEXT_BASE ?? 0x401000);
const RAM = 32 << 20, DATA = 24 << 20, STACK = DATA - 0x1000, CODE = 0x20000, ID = 20;
const STUB = CODE, FILTER = CODE + 0x100, TRAMPOLINE = CODE + 0x200, CALL = CODE + 0x300, DONE = CODE + 0x400;
const TABLE = DATA, BUILDER = DATA + 0x300, ROOT = DATA + 0x1000, LIST = DATA + 0x100000, BOXES = DATA + 0x200000, END = DATA + 0x300000;

async function session(patched: boolean) {
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(await asset("wwt-provider/wwt_abi11.wasm")), RAM);
    await machine.init();
    const state = machine.nativeAlloc(4096, 4096);
    const hypercall = await installWwtHypercall(machine, RAM, state, {
        hypercall: await asset("wwt-hypercall.wasm"), d3d9Arena: await asset("wwt-d3d9-arena.wasm"),
    });
    const cpu = new WwtCpu(machine, RAM, hypercall, state), mem = cpu.mem8 as Uint8Array, view = new DataView(mem.buffer, mem.byteOffset);
    const host = new Uint8Array(machine.memory.buffer);
    host[hypercall.pageAddress + 8] = 1;
    // Only the session with the patch has a handler for the stub.
    host[hypercall.pageAddress + 0x100 + ID] = patched ? HANDLER_OPCODE_TREE : 0;
    mem.set(new Uint8Array(await Bun.file(image!).arrayBuffer()).subarray(0, STACK - 0x100000 - IMAGE_BASE), IMAGE_BASE);
    const { entry, sites } = findTreeBuilder(mem.subarray(IMAGE_BASE, STACK - 0x100000), IMAGE_BASE)!;
    const count = { done: false, answered: 0, declined: 0 };
    if (patched) {
        mem.set([0xb8, ID, 0, 0, 0, 0xba, 0x77, 0xb0, 0, 0, 0xef, 0xc3], STUB);
        mem.set(mem.slice(entry, entry + 6), TRAMPOLINE);
        mem[TRAMPOLINE + 6] = 0xe9;
        view.setInt32(TRAMPOLINE + 7, entry + 6 - (TRAMPOLINE + 11), true);
        mem.set(assembleFilter(FILTER, STUB, TRAMPOLINE, sites), FILTER);
        mem[entry] = 0xe9;
        view.setInt32(entry + 1, FILTER - (entry + 5), true);
    }
    // Slices of so many instructions, to stop at the same places on every host.
    (cpu as unknown as { cycleBudget: Uint32Array }).cycleBudget[0] = 100_003;
    mem.set([0xba, 0x34, 0x12, 0, 0, 0xef], DONE);
    mem.set([0xdb, 0xe3, 0xd9, 0x6c, 0x24, 0x08, 0xff, 0xe0], CALL);
    cpu.io.register_write(0xb077, null, undefined, undefined, () => { count.declined++; cpu.reg32[0] = 0; });
    cpu.io.register_write(0x1234, null, undefined, undefined, () => { count.done = true; cpu.requestYield(); });
    cpu.enterProtectedMode({ eip: DONE, esp: STACK, gdtBase: 0, idtBase: 0 });
    return {
        machine, cpu, mem, count,
        start(boxes: Float32Array<ArrayBuffer>, control: number) {
            const put = (at: number, value: number) => view.setUint32(at, value, true), n = boxes.length / 6;
            mem.fill(0, DATA, END);
            view.setFloat32(sites[1]!, 0.5, true);
            put(sites[0]!, 1000);
            sites.slice(2).forEach((method, i) => put(TABLE + 4 + 4 * i, method));
            [TABLE, 1, 34, 0, 0xffffffff, 0, 0, ROOT].forEach((value, i) => put(BUILDER + 4 * i, value));
            put(BUILDER + 64, 1); put(BUILDER + 72, BOXES); put(ROOT + 32, LIST); put(ROOT + 36, n);
            for (let i = 0; i < n; i++) put(LIST + 4 * i, i);
            mem.set(new Uint8Array(boxes.buffer), BOXES);
            const esp = STACK - 64;
            [DONE, BUILDER, control].forEach((value, i) => put(esp + 4 * i, value));
            Object.assign(count, { done: false, declined: 0 });
            cpu.reg32.set([entry, ROOT, 0, 0x0b0b0b0b, esp, 0x51515151, 0x0e0e0e0e, 0x71717171]);
            cpu.instruction_pointer[0] = CALL;
        },
        slices(n: number) { for (let i = 0; i < n && !count.done; i++) cpu.main_loop(); },
        save: () => ({ mem: mem.slice(), registers: cpu.saveRegisters(null) }),
        load(from: { mem: Uint8Array; registers: unknown }) {
            mem.set(from.mem);
            cpu.restoreRegisters(from.registers);
            Object.assign(count, { done: false, declined: 0 });
        },
        nodes: () => view.getUint32(BUILDER + 64, true),
        result: () => [Bun.hash(mem.subarray(DATA, END)).toString(16), view.getUint32(sites[0]!, true), cpu.reg32[4], cpu.reg32[3]].join(),
    };
}

test.skipIf(!image)("a tree begun in one session is finished in the other", async () => {
    let seed = 7;
    const random = () => (seed = Math.imul(seed, 48271) & 0x7fffffff) / 0x80000000;
    // More boxes than the kernel takes, so the original splits the root and the kernel gets the parts.
    const boxes = Float32Array.from(Array.from({ length: 12000 }, () => {
        const low = [random() * 90, random() * 90, random() * 90];
        return [...low, ...low.map(v => v + random())];
    }).flat());
    const all = await Promise.all([session(true), session(false)]);
    const [native, plain] = all;
    try {
        // With 64 bits of precision the kernel declines each part, too: all of it goes through the filter.
        for (const control of [0x027f, 0x037f]) {
            const whole = all.map(s => { s.start(boxes, control); s.slices(1e5); return s.result(); });
            expect(whole[0]).toBe(whole[1]!);
            for (const [from, to, name] of [[native, plain, "native to plain"], [plain, native, "plain to native"]] as const) {
                const stops = new Set<number>();
                for (let slice = 1; ; slice += slice < 12 ? 1 : 29) {
                    from.start(boxes, control);
                    from.slices(slice);
                    if (from.count.done) break;
                    stops.add(from.nodes());
                    to.load(from.save());
                    to.slices(1e5);
                    expect([name, slice, to.count.done, to.result()]).toEqual([name, slice, true, whole[0]!]);
                    // And the session it was taken in goes on as if nothing had happened.
                    from.slices(1e5);
                    expect([name, slice, from.result()]).toEqual([name, slice, whole[0]!]);
                }
                // The kernel builds what is below the root in one instruction.
                const quick = from === native && control === 0x027f;
                expect([name, control, stops.size > (quick ? 0 : 10)]).toEqual([name, control, true]);
            }
        }
    } finally {
        all.forEach(s => s.machine.dispose());
    }
}, 60000);
