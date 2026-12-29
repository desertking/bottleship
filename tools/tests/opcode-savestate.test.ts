/**
 * Savestates and the native kernel for a linked-in OPCODE (hle-lib/libs/opcode): a state continues in a
 * session with or without the kernel, wherever it was taken, and one from a session without it gets it.
 * It needs the original function:
 *   OPCODE_TEXT=text.bin OPCODE_TEXT_BASE=0x401000 bun test tools/tests/opcode-savestate.test.ts
 */
import { expect, spyOn, test } from "bun:test";
import { libHleManager } from "../../src/worker/core/hle-lib/lib-hle-manager";
import { hypercallDataManager } from "../../src/worker/core/cpu/hypercall-data";
import { findTreeBuilder } from "../../src/worker/core/hle-lib/libs/opcode/detect";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { LoadedPEModule } from "../../src/worker/core/module-registry";
import { ThunkGenerator } from "../../src/worker/core/thunking/thunk-generator";
import { WwtCpu } from "../../src/worker/wwt/cpu";
import { installWwtHypercall } from "../../src/worker/wwt/hypercall";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { preserveGlobals } from "./helpers/scoped-globals";

preserveGlobals("__savestates", "__opcodeHle");

const asset = (path: string) => Bun.file(new URL(`../../public/${path}`, import.meta.url)).arrayBuffer();
const image = process.env.OPCODE_TEXT;
const TEXT = Number(process.env.OPCODE_TEXT_BASE ?? 0x401000);
const RAM = 32 << 20, DATA = 24 << 20, STACK = DATA - 0x1000, TEXT_END = STACK - 0x100000, CODE = 0x20000, CALL = 0x10000, DONE = 0x10100;
const TABLE = DATA, BUILDER = DATA + 0x300, ROOT = DATA + 0x1000, LIST = DATA + 0x100000, BOXES = DATA + 0x200000, END = DATA + 0x300000;
const FAST = 0x027f, SLOW = 0x037f;
const flags = globalThis as { __savestates?: boolean; __opcodeHle?: boolean };

interface State { mem: Uint8Array; registers: unknown; stubs: ReturnType<ThunkGenerator["captureState"]>; handlers: Map<number, number> }

/** What the worker does from the load of the program to its entry point. */
async function session(kernel: boolean) {
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(await asset("wwt-provider/wwt_abi11.wasm")), RAM);
    await machine.init();
    const words = machine.nativeAlloc(4096, 4096);
    const hypercall = await installWwtHypercall(machine, RAM, words, {
        hypercall: await asset("wwt-hypercall.wasm"), d3d9Arena: await asset("wwt-d3d9-arena.wasm"),
    });
    const cpu = new WwtCpu(machine, RAM, hypercall, words), mem = cpu.mem8 as Uint8Array, view = new DataView(mem.buffer, mem.byteOffset);
    const host = new Uint8Array(machine.memory.buffer);
    host[hypercall.pageAddress + 8] = 1;
    // Slices of so many instructions, to stop at the same places on every host.
    (cpu as unknown as { cycleBudget: Uint32Array }).cycleBudget[0] = 100_003;
    const text = new Uint8Array(await Bun.file(image!).arrayBuffer()).subarray(0, TEXT_END - TEXT);
    mem.set(text, TEXT);
    const { entry, sites, code } = findTreeBuilder(mem.subarray(TEXT, TEXT_END), TEXT)!;
    mem.set([0xba, 0x34, 0x12, 0, 0, 0xef], DONE);
    mem.set([0xdb, 0xe3, 0xd9, 0x6c, 0x24, 0x08, 0xff, 0xe0], CALL);
    const count = { done: false, declined: 0 };
    cpu.io.register_write(0xb077, null, undefined, undefined, () => { count.declined++; cpu.reg32[0] = 0; });
    cpu.io.register_write(0x1234, null, undefined, undefined, () => { count.done = true; cpu.requestYield(); });
    cpu.enterProtectedMode({ eip: DONE, esp: STACK, gdtBase: 0, idtBase: 0 });

    const generator = new ThunkGenerator();
    generator.setBaseAddress(CODE);
    const handlers = new Map<number, number>();
    const setHandlers = (from: ReadonlyMap<number, number>) => {
        const now = [...from];
        host.fill(0, hypercall.pageAddress + 0x100, hypercall.pageAddress + 0x200);
        handlers.clear();
        for (const [id, handler] of now) handlers.set(id, handler), host[hypercall.pageAddress + 0x100 + id] = handler;
    };
    const module = {
        name: "game", path: "C:\\game.exe", baseAddress: TEXT - 0x1000, size: TEXT_END - TEXT + 0x1000, entryPoint: 0, exports: new Map(), ordinalExports: new Map(),
        sections: [{ name: ".text", virtualAddress: 0x1000, virtualSize: text.length, rawSize: text.length, rawPointer: 0x400, characteristics: 0x60000020 }],
    } as unknown as LoadedPEModule;
    /** The manager and the memory accessor belong to one worker. */
    const worker = (run: () => void) => {
        const spies = [
            spyOn(hypercallDataManager, "hasNativeHandler").mockReturnValue(kernel),
            spyOn(hypercallDataManager, "registerRawHandler").mockImplementation((id, handler) => setHandlers(new Map([...handlers, [id, handler]]))),
            spyOn(Mem, "readBytes").mockImplementation((at, size) => mem.slice(at, at + size)),
            spyOn(Mem, "readUint8").mockImplementation(at => mem[at]!),
        ];
        flags.__savestates = true;
        flags.__opcodeHle = kernel;
        libHleManager.initialize({ dispatcher: { register() {} } as never, thunkGenerator: generator, getCpu: () => cpu, getMemory: () => mem });
        try { run(); } finally { spies.forEach(spy => spy.mockRestore()); }
    };
    const threadIn = (start: number, end: number) => {
        const inside = (at: number) => at >= start && at < end;
        if (inside(cpu.instruction_pointer[0]!)) return 1;
        for (let at = cpu.reg32[4]!; at < STACK; at += 4) if (inside(view.getUint32(at, true))) return 1;
        return null;
    };
    let layout = "";
    const boot = (state?: State) => worker(() => {
        libHleManager.resetOnGameSwitch();
        setHandlers(new Map());
        generator.reset();
        mem.fill(0, CODE, TEXT);
        mem.fill(0, END);
        mem.set(text, TEXT);
        libHleManager.onModuleLoaded(module);
        layout = JSON.stringify(generator.getAllStubs());
        if (state) {
            mem.set(state.mem);
            generator.restoreState(structuredClone(state.stubs));
            setHandlers(state.handlers);
            cpu.restoreRegisters(state.registers);
        }
        libHleManager.onEntryPoint(!!state, [module], threadIn);
        Object.assign(count, { done: false, declined: 0 });
        cpu.invalidateCode(0, RAM);
    });
    boot();
    return {
        machine, count, boot, code,
        layout: () => layout,
        stubs: () => generator.getAllStubs().length,
        hooked: () => mem[entry] === 0xe9,
        text: () => Bun.hash(mem.subarray(TEXT, TEXT + text.length)).toString(16),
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
        finish() { this.slices(1e5); return this.result(); },
        save: (): State => ({ mem: mem.slice(), registers: cpu.saveRegisters(null), stubs: structuredClone(generator.captureState()), handlers: new Map(handlers) }),
        nodes: () => view.getUint32(BUILDER + 64, true),
        result: () => [count.done, Bun.hash(mem.subarray(DATA, END)).toString(16), view.getUint32(sites[0]!, true), cpu.reg32[4], cpu.reg32[3]].join(),
    };
}

let seed = 7;
const random = () => (seed = Math.imul(seed, 48271) & 0x7fffffff) / 0x80000000;
const scene = (count: number) => Float32Array.from(Array.from({ length: count }, () => {
    const low = [random() * 90, random() * 90, random() * 90];
    return [...low, ...low.map(v => v + random())];
}).flat());

test.skipIf(!image)("a state goes on in a session with or without the kernel", async () => {
    // More boxes than the kernel takes, so the original splits the root and the kernel gets the parts.
    const boxes = scene(12000);
    const [native, plain] = [await session(true), await session(false)];
    try {
        expect([native.hooked(), plain.hooked()]).toEqual([true, false]);
        // What a state has to agree with does not tell the sessions apart.
        expect(native.layout()).toBe(plain.layout());
        const { layout, text } = { layout: native.layout(), text: native.text() };
        // With 64 bits of precision the kernel declines each part, too: all of it goes through the filter.
        for (const control of [FAST, SLOW]) {
            const [whole, original] = [native, plain].map(s => { s.boot(); s.start(boxes, control); return s.finish(); });
            expect(whole).toBe(original!);
            for (const [from, to] of [[native, plain], [plain, native]] as const) {
                const stops = new Set<number>();
                for (let slice = 0; ; slice += slice < 6 ? 1 : 61) {
                    const what = [from === native ? "native to plain" : "plain to native", control, slice];
                    from.boot();
                    from.start(boxes, control);
                    from.slices(slice);
                    if (from.count.done) break;
                    stops.add(from.nodes());
                    const state = from.save();
                    to.boot(state);
                    expect([...what, to.layout()]).toEqual([...what, layout]);
                    // The hook goes with the state. One without it gets it, unless it was taken in the function.
                    const hooked = from === native || slice === 0;
                    expect([...what, to.hooked()]).toEqual([...what, hooked]);
                    if (to === native && hooked) expect(to.text()).toBe(text);
                    expect([...what, to.finish()]).toEqual([...what, whole]);
                    from.boot(state);
                    expect([...what, from.finish()]).toEqual([...what, whole]);
                }
                // The kernel builds what is below the root in one instruction.
                expect([control, stops.size > (from === native && control === FAST ? 0 : 5)]).toEqual([control, true]);
            }
        }
    } finally {
        [native, plain].forEach(s => s.machine.dispose());
    }
}, 120000);

test.skipIf(!image)("load, save and load again, with the kernel and without", async () => {
    const boxes = scene(500);
    const [native, plain] = [await session(true), await session(false)];
    try {
        plain.start(boxes, FAST);
        const old = plain.save(), expected = plain.finish();
        native.boot(old);
        const once = native.save();
        expect([native.hooked(), native.stubs(), once.handlers.size]).toEqual([true, 1, 1]);
        expect([native.finish(), native.count.declined]).toEqual([expected, 0]);
        for (const [step, s] of [plain, native, native, plain, native].entries()) {
            s.boot(once);
            const again = s.save();
            expect([step, s.hooked(), s.stubs(), again.handlers.size]).toEqual([step, true, 1, 1]);
            expect([step, s.finish(), s.count.declined]).toEqual([step, expected, 0]);
        }
        // A session whose Wasm has no such kernel.
        plain.boot({ ...once, handlers: new Map() });
        expect([plain.finish(), plain.count.declined > 0]).toEqual([expected, true]);
    } finally {
        [native, plain].forEach(s => s.machine.dispose());
    }
}, 60000);
