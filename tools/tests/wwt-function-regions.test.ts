import { expect, test } from "bun:test";
import { WWT_FUNCTION_REGIONS_ABI11_SHA256 } from "../../src/worker/wwt/cpu-provider";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const ram = 4 << 20;
const target = 0x20ffa;
const nextPage = 0x21000;
const caller = 0x24000;
const alternate = 0x30000;
const stack = 0x54080;

async function execute(regions: boolean, mode: "loop" | "indirect" | "fault" | "exception" | "preempt" | "invalidate") {
    const name = regions ? "wwt_abi11_function_regions.wasm" : "wwt_abi11.wasm";
    const bytes = await Bun.file(new URL("../../public/wwt-provider/" + name, import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    if (regions) expect(compiler.sourceDigest).toBe(WWT_FUNCTION_REGIONS_ABI11_SHA256);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const cpu = machine.newCpu();
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const { GPR, FK, FR, PREEMPT_AT } = machine.abi.cpu;
        const registers = new Uint32Array(memory.buffer, cpu + GPR, 8);
        const state = () => ({
            registers: [...registers],
            flags: machine.eflags(cpu),
            stack: [...memory.slice(stack - 12, stack + 4)],
        });
        machine.codeEnd = pc => pc < caller ? nextPage + 0x100 :
            pc < alternate ? caller + 16 : alternate + 16;
        machine.canExecute = pc => (pc >= (target & -4096) && pc < nextPage + 0x100) ||
            (pc >= caller && pc < caller + 16) || (pc >= alternate && pc < alternate + 16);
        machine.canWriteCode = () => false;

        // CALL backwards, then consume EAX and the callee's flags.
        memory.set([0xe8, 0, 0, 0, 0, 0x83, 0xd0, 0x07, 0xc3], caller);
        view.setInt32(caller + 1, target - (caller + 5), true);
        const side = mode === "fault" ? [0x8b, 0x07] : mode === "exception" ? [0x0f, 0x0b] : [0xff, 0xe6];
        // TEST EDX,EDX; JZ loop; side exit; ADD EAX,ECX; DEC ECX; JNZ loop; RET.
        memory.set([0x85, 0xd2, 0x74, 0x02, ...side, 0x01, 0xc8, 0x49, 0x75, 0xfb, 0xc3], target);
        memory.set([0x8d, 0x40, 0x23, 0xc3], alternate); // LEA EAX,[EAX+35]; RET
        const enterSide = mode === "indirect" || mode === "fault" || mode === "exception";
        const prepare = () => {
            registers.set([5, 6, Number(enterSide), 7, stack, 9, alternate, 0]);
            view.setUint32(cpu + FK, 0, true);
            view.setUint32(cpu + FR, 0x8d7, true);
            view.setUint32(cpu + PREEMPT_AT, mode === "preempt" ? 9 : 11, true);
            view.setUint32(machine.tickAddr, 10, true);
            view.setUint32(stack, machine.stopAddress, true);
        };
        let resume = 0;
        let paused: ReturnType<typeof state> | undefined;
        machine.onPreempt = (_cpu, pc) => {
            resume = pc;
            paused = state();
            return true;
        };
        const faults: unknown[] = [];
        machine.onFault = (_cpu, code, pc, info) => {
            if (code === machine.abi.fault.SMC_CHECK) return undefined;
            faults.push({ code, pc, info, ...state() });
            return machine.stopAddress;
        };
        prepare();
        let end = machine.run(cpu, caller);
        // An open CFG without promoted stack words keeps its ordinary entry.
        expect(machine.translationStats.functionRegions).toBe(0);
        if (mode === "preempt") {
            expect(end).toBe(machine.yieldAddress);
            expect(resume).toBe(nextPage);
            expect(paused?.registers.slice(0, 2)).toEqual([11, 5]);
            view.setUint32(cpu + PREEMPT_AT, 11, true);
            end = machine.run(cpu, resume);
        }
        expect(end).toBe(machine.stopAddress);
        expect(faults).toHaveLength(Number(mode === "fault" || mode === "exception"));
        const first = state();
        if (mode === "invalidate") {
            expect(first.registers[0]).toBe(33);
            const previous = machine.lookup(target);
            memory[nextPage + 1] = 0xd0; // ADD EAX,EDX instead of ADD EAX,ECX
            expect(machine.invalidateTranslationPages(nextPage >>> 12, (nextPage >>> 12) + 1)).toBe(true);
            expect(machine.lookup(target)).toBe(0);
            prepare();
            expect(machine.run(cpu, caller)).toBe(machine.stopAddress);
            expect(machine.lookup(target)).not.toBe(previous);
            expect(machine.translationStats.functionRegions).toBe(0);
            expect(registers[0]).toBe(12);
        }
        return { first, final: state(), resume, paused, faults };
    } finally {
        machine.dispose();
    }
}

for (const mode of ["loop", "indirect", "fault", "exception", "preempt", "invalidate"] as const) {
    test(`demand function region preserves x86 state on ${mode}`, async () => {
        expect(await execute(true, mode)).toEqual(await execute(false, mode));
    });
}

test("admitted units chain with private state and exit with the actual RET", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    // Exercise the underlying cross-module ABI independently of the
    // production profitability policy, which rejects these open regions.
    const translate = compiler.translate.bind(compiler);
    compiler.translate = (...args) => {
        args[11] = false;
        return translate(...args);
    };
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const outer = 0x11000, inner = 0x16000, entry = 0x1b000;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const call = (from: number, to: number) => {
            memory[from] = 0xe8;
            view.setInt32(from + 1, to - from - 5, true);
        };
        machine.codeEnd = pc => (pc & -4096) + 32;
        machine.canExecute = pc => pc >= 0x10000 && pc < 0x1c000 && (pc & 4095) < 32;
        machine.canWriteCode = () => false;
        call(entry, outer);
        memory[entry + 5] = 0xc3;
        memory[outer] = 0xf9; // STC
        call(outer + 1, inner);
        memory.set([0x83, 0xd0, 7, 0xc3], outer + 6); // ADC EAX,7; RET
        memory.set([0x40, 0x49, 0x75, 0xfc, 0xc3], inner); // INC EAX; DEC ECX; JNZ; RET

        const cpu = machine.newCpu();
        const { GPR, FK, FR, PREEMPT_AT } = machine.abi.cpu;
        const regs = new Uint32Array(memory.buffer, cpu + GPR, 8);
        const prepare = () => {
            regs.set([3, 5, 0, 0, stack, 0, 0, 0]);
            view.setUint32(cpu + FK, 0, true);
            view.setUint32(cpu + FR, 2, true);
            view.setUint32(cpu + PREEMPT_AT, -1, true);
            view.setUint32(stack, machine.stopAddress, true);
        };
        prepare();
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        expect(regs[0]).toBe(16);
        expect(machine.translationStats.functionRegions).toBe(2);

        // Call the private entry with a CPU structure that still contains
        // different GPRs. The private callee must consume and return locals.
        const unitTable = (machine as unknown as { functionUnits: WebAssembly.Table }).functionUnits;
        const invoke = (budget = 64) => {
            const unit = unitTable.get(machine.lookup(outer)) as (...args: number[]) => number[];
            return unit(cpu, 10, 4, 0, 0, stack, 0, 0, 0, 0, 2, 0, 0, 0, machine.stopAddress, budget, 0);
        };
        prepare();
        const matched = invoke();
        expect(matched.slice(0, 5)).toEqual([machine.stopAddress | 0, 0, 22, 0, 0]);
        expect(regs[0]).toBe(3);

        prepare();
        expect(invoke(2).slice(0, 2)).toEqual([inner, 1]);
        expect([...regs].slice(0, 2)).toEqual([10, 4]);
        prepare();
        expect(invoke(3).slice(0, 2)).toEqual([inner, 1]);
        expect([...regs].slice(0, 2)).toEqual([11, 3]);

        // Revoke the active caller while its callee is in a loop safepoint.
        // After the callee matches, the old caller must not run its ADC.
        prepare();
        view.setUint32(machine.tickAddr, 10, true);
        view.setUint32(cpu + PREEMPT_AT, 9, true);
        const revokedSlot = machine.lookup(outer);
        machine.onPreempt = () => {
            memory[outer + 8] = 11;
            machine.invalidateTranslationPages(outer >>> 12, (outer >>> 12) + 1);
            view.setUint32(cpu + PREEMPT_AT, -1, true);
            return false;
        };
        expect(invoke().slice(0, 2)).toEqual([outer + 6, 1]);
        expect(regs[0]).toBe(14);
        expect(unitTable.get(revokedSlot)).toBeNull();
        prepare();
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        expect(regs[0]).toBe(20);

        const old = machine.lookup(inner);
        memory.set([0xc7, 0x04, 0x24, 0, 0, 0, 0, 0xc3], inner); // Overwrite [ESP]; RET
        view.setUint32(inner + 3, entry + 5, true);
        expect(machine.invalidateTranslationPages(inner >>> 12, (inner >>> 12) + 1)).toBe(true);
        expect(unitTable.get(old)).toBeNull();
        prepare();
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress); // first miss publishes the new callee
        expect(regs[0]).toBe(3);
        prepare();
        const exited = invoke();
        expect(exited.slice(0, 2)).toEqual([entry + 5, 1]);
        expect(regs[0]).toBe(10);
        expect(regs[4]).toBe(stack);
    } finally {
        machine.dispose();
    }
});

test("the function provider emits identical ordinary demand modules without indirect sites", async () => {
    const translate = async (name: string) => {
        const input = await Bun.file(new URL("../../public/wwt-provider/" + name, import.meta.url)).arrayBuffer();
        const compiler = await WwtCompiler.fromBytes(input, true);
        const code = Uint8Array.of(0x31, 0xc0, 0xc3);
        return compiler.translate(code, 0x20000, [], ram);
    };
    expect(await translate("wwt_abi11_function_regions.wasm")).toEqual(await translate("wwt_abi11.wasm"));
});

test("nested inline calls preserve RET targets and share source dependencies", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const outer = 0x11000, wrapper = 0x12000, inner = 0x13000, entry = 0x15000;
        const redirect = 0x16000;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const call = (from: number, to: number) => {
            memory[from] = 0xe8;
            view.setInt32(from + 1, to - from - 5, true);
            memory[from + 5] = 0xc3;
        };
        call(entry, outer);
        call(outer, wrapper);
        call(wrapper, inner);
        memory.set([0x83, 0xc0, 7, 0xc3], inner); // ADD EAX,7; RET
        machine.codeEnd = pc => pc < entry ? 0x14000 : (pc & -4096) + 16;
        machine.canExecute = pc => (pc >= outer && pc < 0x14000) ||
            (pc >= entry && pc < entry + 16) || (pc >= redirect && pc < redirect + 16);
        machine.canWriteCode = () => false;
        const cpu = machine.newCpu();
        const regs = new Uint32Array(memory.buffer, cpu + machine.abi.cpu.GPR, 8);
        const run = () => {
            regs[0] = 3;
            regs[4] = stack;
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
            return regs[0];
        };
        expect(run()).toBe(10);
        expect(machine.translationStats.functionRegions).toBe(1);
        expect(machine.lookup(wrapper)).toBe(0);
        expect(machine.lookup(inner)).toBe(0);
        const owner = machine.lookup(outer);

        memory[inner + 2] = 11;
        expect(machine.invalidateTranslationPages(inner >>> 12, (inner >>> 12) + 1)).toBe(true);
        expect(machine.lookup(outer)).toBe(0);
        expect(run()).toBe(14);
        expect(machine.lookup(outer)).not.toBe(owner);

        // Replace the inner return word. The redirect discards the wrapper's
        // pending return and continues from the outer caller.
        memory.set([0xc7, 0x04, 0x24, 0, 0, 0, 0, 0xc3], inner + 3);
        view.setUint32(inner + 6, redirect, true);
        memory.set([0x83, 0xc4, 4, 0x83, 0xc0, 40, 0xc3], redirect);
        expect(machine.invalidateTranslationPages(inner >>> 12, (inner >>> 12) + 1)).toBe(true);
        expect(run()).toBe(54);

        memory[inner + 3] = 0xc3;
        expect(machine.invalidateTranslationPages(inner >>> 12, (inner >>> 12) + 1)).toBe(true);
        expect(run()).toBe(14);

        let observed = 0;
        machine.setProbeEntry(inner, () => { observed++; return 0; }, () => {});
        expect(machine.lookup(outer)).toBe(0);
        // Clear admission as a fresh code generation would. The new
        // unit must keep the probe PC as an external boundary.
        machine.invalidateTranslationPages(outer >>> 12, (outer >>> 12) + 1);
        expect(run()).toBe(14);
        expect(observed).toBe(1);
    } finally {
        machine.dispose();
    }
});

test("guarded public stack entry keeps its ABI across a rejected window", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const leaf = 0x21000, entry = 0x25000;
        const memory = machine.guestBytes;
        const view = new DataView(memory.buffer);
        memory.set([0xe8, 0, 0, 0, 0, 0xc3], entry);
        view.setInt32(entry + 1, leaf - entry - 5, true);
        // PUSH ECX; PUSH EDX; POP EAX; POP EBX; RET.
        memory.set([0x51, 0x52, 0x58, 0x5b, 0xc3], leaf);
        machine.codeEnd = pc => (pc & -4096) + 32;
        machine.canExecute = pc => (pc & 4095) < 32 && ((pc & -4096) === leaf || (pc & -4096) === entry);
        machine.canWriteCode = pc => pc >= 0x54000 && pc < 0x55000;
        const cpu = machine.newCpu();
        const regs = new Uint32Array(memory.buffer, cpu + machine.abi.cpu.GPR, 8);
        const run = (esp: number) => {
            regs.set([3, 5, 7, 0, esp, 0, 0, 0]);
            view.setUint32(esp, machine.stopAddress, true);
            expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
            expect([...regs].slice(0, 5)).toEqual([7, 5, 7, 5, esp + 4]);
            expect(view.getUint32(esp - 8, true)).toBe(5);
            expect(view.getUint32(esp - 12, true)).toBe(7);
        };
        run(0x53080);
        expect(machine.translationStats.functionRegions).toBe(1);

        // A live translated byte inside the prospective frame forces the
        // regular checked stores and invalidates its code owner.
        const stackCode = 0x54074;
        memory[stackCode] = 0xc3;
        machine.loadModuleSync(compiler.translate(memory.subarray(stackCode, stackCode + 1),
            stackCode, [], ram, false, 0), "stack-page-code");
        expect(machine.lookup(stackCode)).not.toBe(0);
        run(0x54080);
        expect(machine.lookup(stackCode)).toBe(0);
        expect(machine.translationStats.functionRegions).toBe(1);
    } finally {
        machine.dispose();
    }
});

test("revoking a published loop target during a bundled call resumes the current generation", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const outer = 0x11000, inner = 0x12000, entry = 0x15000, seed = 0x16000;
        const memory = new Uint8Array(machine.memory.buffer);
        const view = new DataView(memory.buffer);
        const call = (from: number, to: number) => {
            memory[from] = 0xe8;
            view.setInt32(from + 1, to - from - 5, true);
            memory[from + 5] = 0xc3;
        };
        call(seed, inner);
        call(entry, outer);
        call(outer, inner);
        memory.set([0x83, 0xc0, 3, 0xc3], outer + 5);
        memory.set([0x40, 0x49, 0x75, 0xfc, 0xc3], inner);
        machine.codeEnd = pc => pc < entry ? 0x13000 : (pc & -4096) + 32;
        machine.canExecute = pc => (pc >= outer && pc < 0x13000) ||
            (pc >= entry && pc < entry + 32) || (pc >= seed && pc < seed + 32);
        machine.canWriteCode = () => false;
        const cpu = machine.newCpu();
        const regs = new Uint32Array(memory.buffer, cpu + machine.abi.cpu.GPR, 8);
        const run = (pc: number) => {
            regs.set([3, 4, 17, 18, stack, 20, 21, 22]);
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            expect([...regs].slice(2)).toEqual([17, 18, stack + 4, 20, 21, 22]);
            return regs[0];
        };
        const deadline = cpu + machine.abi.cpu.PREEMPT_AT;
        view.setUint32(deadline, -1, true);
        expect(run(seed)).toBe(7);
        const published = machine.lookup(inner);
        expect(published).toBeGreaterThan(1);
        expect(run(entry)).toBe(10);
        expect(machine.lookup(inner)).toBe(published);
        expect(machine.lookup(outer)).toBeGreaterThan(1);
        let callbacks = 0;
        machine.onPreempt = () => {
            callbacks++;
            memory[outer + 7] = 9;
            machine.invalidateTranslationPages(outer >>> 12, (outer >>> 12) + 1);
            view.setUint32(deadline, -1, true);
            return false;
        };
        view.setUint32(machine.tickAddr, 10, true);
        view.setUint32(deadline, 9, true);
        expect(run(entry)).toBe(16);
        expect(callbacks).toBe(1);
    } finally {
        machine.dispose();
    }
});

test("an inlined PUSH/POP block rechecks both stack pages on every entry", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url));
    const compiler = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const leaf = 0x21000;
        const entry = leaf + 0x40;
        const memory = machine.guestBytes;
        const view = new DataView(memory.buffer);
        // Save and restore four registers, then add EDX into EAX.
        const group = [0x50, 0x52, 0x51, 0x50, 0x58, 0x59, 0x5a, 0x58, 0x01, 0xd0];
        memory.set([...group, ...group, ...group, ...group, ...group, 0xc3], leaf);
        // CALL leaf; DEC ESI; JNZ entry; RET.
        memory.set([0xe8, 0, 0, 0, 0, 0x4e, 0x75, 0xf8, 0xc3], entry);
        view.setInt32(entry + 1, leaf - (entry + 5), true);
        machine.canExecute = pc => pc >= leaf && pc < entry + 9;
        machine.codeEnd = () => entry + 9;
        machine.canWriteCode = pc => pc >= 0x51000 && pc < 0x54000;
        machine.loadModuleSync(compiler.translate(memory.slice(leaf, entry + 9), entry, [], ram,
            false, 1, false, false, [], false, undefined, false, leaf), "inlined-stack");
        const cpu = machine.newCpu();
        const regs = new Uint32Array(memory.buffer, cpu + machine.abi.cpu.GPR, 8);
        view.setUint32(cpu + machine.abi.cpu.PREEMPT_AT, -1, true);
        // The PUSH in CALL writes esp-4. Use leaf PUSH addresses below it.
        for (const [esp, translatedByte] of [[0x52080, 0], [0x52080, 0x52074],
            [0x53010, 0x52ffc], [0x53010, 0x53004]]) {
            if (translatedByte) {
                memory[translatedByte] = 0xc3;
                machine.loadModuleSync(compiler.translate(memory.slice(translatedByte, translatedByte + 1),
                    translatedByte, [], ram, false, 0), "stack-page-code");
                expect(machine.lookup(translatedByte)).not.toBe(0);
            }
            regs.set([3, 5, 7, 9, esp, 13, 2, 17]);
            view.setUint32(esp, machine.stopAddress, true);
            expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
            expect([...regs]).toEqual([73, 5, 7, 9, esp + 4, 13, 0, 17]);
            expect([4, 8, 12, 16, 20].map(n => view.getUint32(esp - n, true)))
                .toEqual([entry + 5, 66, 7, 5, 66]);
            if (translatedByte) expect(machine.lookup(translatedByte)).toBe(0);
        }
    } finally {
        machine.dispose();
    }
});

test("the private table adapter preserves untouched words on normal and early exits", async () => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const machine = new BottleShipMachine(compiler, ram, 0x40000, 0);
    try {
        await machine.init();
        const entry = 0x21000;
        const code = Uint8Array.of(0x89, 0xc8, 0xc3); // MOV EAX, ECX; RET
        machine.guestBytes.set(code, entry);
        const wasm = compiler.translate(code, entry, [], ram, false, 1, false, false, [], true, entry);
        const module = new WebAssembly.Module(wasm);
        const host = machine as unknown as {
            installCompiledModule(m: WebAssembly.Module, name: string, allowed: (pc: number) => boolean,
                image: undefined, staged: boolean, entry: number, unit: boolean): {instance: WebAssembly.Instance};
        };
        const {instance} = host.installCompiledModule(module, "compact-leaf", pc => pc === entry,
            undefined, false, entry, true);
        const invoke = instance.exports.function_unit as (...args: number[]) => number[];
        const cpu = machine.newCpu();
        const view = new DataView(machine.memory.buffer);
        const abi = machine.abi.cpu;
        const offsets = [...Array.from({ length: 8 }, (_, i) => abi.GPR + i * 4),
            abi.FK, abi.FR, abi.FA, abi.FB, abi.FC];
        const input = [11, 12, 13, 14, stack, 16, 17, 18, 0, 0x203, 21, 22, 23];
        const ret = entry + 0x100;
        for (const [expected, budget] of [[ret, 32], [ret + 4, 32], [ret, 1]]) {
            for (const offset of offsets) view.setUint32(cpu + offset, 0xbad, true);
            view.setUint32(stack, ret, true);
            const out = invoke(cpu, ...input, expected, budget, 0);
            const words = [...input];
            if (budget > 1) { words[0] = words[1]; words[4] += 4; }
            expect(out[0]).toBe(budget > 1 ? ret : entry);
            if (expected === ret && budget > 1) {
                expect(out.slice(1, -1)).toEqual([0, ...words]);
            } else {
                expect(out.slice(1)).toEqual([1, ...Array(14).fill(0)]);
                expect(offsets.map(offset => view.getUint32(cpu + offset, true))).toEqual(words);
            }
        }
    } finally { machine.dispose(); }
});
