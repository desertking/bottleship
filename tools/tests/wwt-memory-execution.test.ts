import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { WWT_MEMORY_ABI11_SHA256 } from "../../src/worker/wwt/cpu-provider";

const baseline = "wwt_abi11.wasm";
const optimized = "wwt_abi11_memory.wasm";
const ram = 4 << 20;
const entry = 0x20000;
const target = 0x32000;
const stack = 0x54000;

async function provider(file: string) {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/" + file, import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    if (file === optimized) expect(compiler.sourceDigest).toBe(WWT_MEMORY_ABI11_SHA256);
    return compiler;
}

async function runCases(file: string, opt: number) {
    const compiler = await provider(file);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        machine.canWriteCode = () => true;
        const cpu = machine.newCpu();
        const memory = machine.guestBytes;
        const view = new DataView(machine.memory.buffer);
        const a = machine.abi.cpu;
        const set = (offset: number, value: number) => view.setUint32(cpu + offset, value, true);
        const get = (offset: number) => view.getUint32(cpu + offset, true);
        const results: unknown[] = [];
        const code = [
            // Three dword stores based on EDI. The last straddles the page.
            [0x89, 0x47, 0xf8, 0x89, 0x47, 0xfc, 0x89, 0x07, 0xc3],
            [0x53, 0x56, 0x57, 0x55, 0x50, 0x59, 0x5d, 0x5f, 0x5e, 0x5b, 0xc3],
            [0xf3, 0xa5, 0xc3], // rep movsd
            [0xf3, 0xab, 0xc3], // rep stosd
            [0xf3, 0xaa, 0xc3], // rep stosb
            // Alternate between CMP and TEST, then read ZF and the full flags.
            // DEC/INC preserve CF before ADC observes it.
            [0x85, 0xc9, 0x74, 0x04, 0x39, 0xd8, 0xeb, 0x02, 0x85, 0xc0,
                0x0f, 0x94, 0xc2, 0x48, 0x40, 0x83, 0xd3, 0x00, 0x9c, 0x5e, 0xc3],
            [0x50, 0x53, 0x51, 0x83, 0xc4, 0x0c, 0xc3], // push eax, ebx, ecx; add esp, 12; ret
            [0xf3, 0x66, 0xab, 0xc3], // rep stosw
        ];
        for (const [i, bytes] of code.entries()) {
            const pc = entry + 0x100 * i;
            memory.set(bytes, pc);
            machine.loadModuleSync(compiler.translate(memory.subarray(pc, pc + bytes.length), pc, [], ram, false, opt), `case-${i}`);
        }
        memory.set([0xb8, 42, 0, 0, 0, 0xc3], target); // mov eax, 42; ret
        const invoke = (pc: number, regs: readonly number[], flags = 0) => {
            for (const [i, value] of regs.entries()) set(a.GPR + i * 4, value);
            set(a.FK, 0);
            set(a.FR, flags);
            set(a.DF, flags >>> 10 & 1);
            set(a.PREEMPT_AT, 0x70000000);
            view.setUint32(regs[4], machine.stopAddress, true);
            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
            return [...Array.from({ length: 8 }, (_, i) => get(a.GPR + i * 4)), machine.eflags(cpu)];
        };
        const targetRegs = [0, 0, 0, 0, stack];
        expect(invoke(target, targetRegs)[0]).toBe(42);
        expect(machine.lookup(target)).toBeGreaterThan(1);
        invoke(entry, [0x0045b800, 0, 0, 0, stack, 0, 0, target - 1]);
        expect(machine.lookup(target)).toBe(0);
        expect(invoke(target, targetRegs)[0]).toBe(69);
        results.push([...memory.slice(target - 12, target + 9)]);

        const stackRegs = [0x12ff34, 3, 4, 5, stack + 7, 7, 8, 9];
        results.push(invoke(entry + 0x100, stackRegs, 0x8d5));
        results.push([...memory.slice(stack - 16, stack + 12)]);

        const source = 0x64009;
        for (const [caseId, dest, count, eax, flags] of [
            [2, 0x65007, 32, 0, 0], // unaligned source and destination
            [2, source + 4, 32, 0, 0], // destructive overlap uses scalar order
            [2, source - 3, 32, 0, 0], // overlap safe in forward direction
            [2, source + 9, 16, 0, 0x400], // backwards overlap
            [2, 0, 0, 0, 0], // count zero must not touch the null page
            [3, 0x64ffb, 32, 0x7d7d7d7d, 1], // byte-equivalent STOSD, two pages
            [3, 0x64ffb, 9, 0x12345678, 1], // dword pattern crosses a page and has a scalar tail
            [3, 0x6400b, 3, 0x12345678, 1], // smaller than one vector
            [3, 0x64083, 32, 0x12345678, 0x401], // backward fill
            [3, 0x64001, 1024, 0x12345678, 1], // maximum vector-fill length
            [3, 0x64001, 1025, 0x12345678, 1], // scalar fallback
            [7, 0x64ffb, 17, 0x12345678, 1], // word pattern uses only the low 16 bits
            [7, 0, 0, 0x12345678, 1],
            [4, 0x64003, 32, 0x78, 1],
            [4, 0x64101, 0x1001, 0x78, 1], // more than two pages may be involved
        ] as const) {
            for (let i = 0; i < 8192; i++) memory[0x64000 + i] = 17 + i * 31;
            results.push(invoke(entry + caseId * 0x100, [eax, count, 0, 0, stack, 0, source, dest], flags));
            results.push([...memory.slice(0x63fc0, 0x66000)]);
        }
        // The small REP range starts before the translated page and writes into it.
        memory.set([0xb8, 17, 0, 0, 0, 0xc3], source);
        memory[source - 1] = 0;
        invoke(entry + 0x200, [0, 2, 0, 0, stack, 0, source - 1, target - 1]);
        expect(machine.lookup(target)).toBe(0);
        expect(invoke(target, targetRegs)[0]).toBe(17);

        // A PUSH chain on a translated page must take the individual
        // checks, retaining the original invalidation and resume behavior.
        const pushRegs = [0x11223344, 0x0013b8, 0, 0x0000c300, target + 12];
        results.push(invoke(entry + 0x600, pushRegs));
        expect(machine.lookup(target)).toBe(0);
        expect(invoke(target, targetRegs)[0]).toBe(19);
        results.push([...memory.slice(target, target + 16)]);

        // A nonuniform fill starts on the preceding page and invalidates
        // the translated entry page. Evaluate at least one full vector.
        invoke(entry + 0x300, [0x66906690, 8, 0, 0, stack, 0, 0, target - 3]);
        expect(machine.lookup(target)).toBe(0);
        results.push([...memory.slice(target - 4, target + 30)]);

        for (const eax of [0, 1, 0x7fffffff, 0x80000000, 0xffffffff]) {
            for (const ecx of [0, 1]) {
                results.push(invoke(entry + 0x500, [eax, ecx, 0x12345678, 1, stack, 0, 0, 0]));
            }
        }
        return results;
    } finally {
        machine.dispose();
    }
}

for (const opt of [0, 1]) {
    test(`memory execution preserves registers, EFLAGS and guest bytes at Opt ${opt}`, async () => {
        expect(await runCases(optimized, opt)).toEqual(await runCases(baseline, opt));
    });
}

async function repStosFault(file: string, opt: number) {
    const compiler = await provider(file);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        const a = machine.abi.cpu;
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        const code = Uint8Array.of(0xf3, 0xab, 0xc3); // REP STOSD; RET
        machine.guestBytes.set(code, entry);
        machine.loadModuleSync(compiler.translate(code, entry, [], ram, false, opt,
            false, false, [], true), "rep-stosd-fault");
        set(a.GPR, 0x12345678);
        set(a.GPR + 4, 9);
        set(a.GPR + 16, stack);
        set(a.GPR + 28, ram - 19);
        set(a.FR, 0x8d5);
        set(a.PREEMPT_AT, 0x70000000);
        const faults: number[][] = [];
        machine.onFault = (_cpu, code, pc, info) => {
            faults.push([code, pc, info]);
            return machine.stopAddress;
        };
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        expect(faults).toEqual([[machine.abi.fault.ACCESS_VIOLATION_WRITE, entry, ram - 15]]);
        expect(words[(cpu + a.GPR + 4) >>> 2]).toBe(8);
        expect(words[(cpu + a.GPR + 28) >>> 2]).toBe(ram - 15);
        expect(machine.eflags(cpu)).toBe(0x8d7);
        expect([...machine.guestBytes.slice(ram - 19, ram - 11)]).toEqual([0x78, 0x56, 0x34, 0x12, 0, 0, 0, 0]);
    } finally {
        machine.dispose();
    }
}

for (const opt of [0, 1]) {
    test(`REP STOSD retains exact fault progress at Opt ${opt}`, async () => {
        await repStosFault(baseline, opt);
        await repStosFault(optimized, opt);
    });
}

async function conditionResults(file: string) {
    const compiler = await provider(file);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const { GPR, FK, FR, FA, FB, FC, PREEMPT_AT } = machine.abi.cpu;
        const words = new Uint32Array(machine.memory.buffer);
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        const results: number[] = [];
        for (let cc = 0; cc < 16; cc++) {
            // Call an independently translated entry so the flag kind is
            // unknown to the compiler, including for Opt 1.
            const pc = entry + 16 * cc;
            const code = Uint8Array.of(0x0f, 0x90 + cc, 0xc0, 0xc3); // setcc al; ret
            machine.guestBytes.set(code, pc);
            machine.loadModuleSync(compiler.translate(code, pc, [], ram), `setcc-${cc}`);
            for (const [width, mask] of [0xff, 0xffff, 0xffffffff].entries()) {
                const sign = 2 ** (8 * 2 ** width - 1);
                for (const x of [0, 1, sign - 1, sign, mask]) {
                    for (const y of [0, 1, sign, mask]) {
                        const tuples = [
                            [0, x & 0x8d5, 0, 0, 0], // explicit
                            [1, (x + y) & mask, x, y, 0],
                            [2, (x + y + 1) & mask, x, y, 1],
                            [3, (x - y) & mask, x, y, 0],
                            [4, (x - y - 1) & mask, x, y, 1],
                            [5, (x ^ y) & mask, x, y, 0],
                            [6, (x + 1) & mask, x, 0, y & 1],
                            [7, (x - 1) & mask, x, 0, y & 1],
                            [8, (-x) & mask, x, 0, 0],
                            [9, (x << 1) & mask, x, 1, 0],
                            [10, x >>> 1, x, 1, 0],
                            [11, ((x >>> 1) | (x & sign)) & mask, x, 1, 0],
                            [12, Math.imul(x, y) & mask, x, Number(x * y > mask), 0],
                            [13, x & 0xd5, y & 1, 0, 0], // SAHF saved overflow
                        ];
                        for (const [kind, r, a, b, c] of tuples) {
                            set(FK, kind | width << 8);
                            set(FR, r);
                            set(FA, a);
                            set(FB, b);
                            set(FC, c);
                            set(GPR, 0x12345678);
                            set(GPR + 16, stack);
                            set(PREEMPT_AT, 0x70000000);
                            words[stack >>> 2] = machine.stopAddress;
                            if (machine.run(cpu, pc) !== machine.stopAddress) throw Error(`SETcc ${cc} did not return`);
                            results.push(words[(cpu + GPR) >>> 2]);
                        }
                    }
                }
            }
        }
        return results;
    } finally {
        machine.dispose();
    }
}

test("all i386 conditions consume the same lazy flag tuples at an independent entry", async () => {
    expect(await conditionResults(optimized)).toEqual(await conditionResults(baseline));
});

async function mergedConditionResults(file: string, opt: number) {
    const compiler = await provider(file);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        const {GPR, FK, FR, PREEMPT_AT} = machine.abi.cpu;
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        const results: number[] = [];
        for (const [width, prefix, cmp, testOp] of [
            [8, [], 0x38, 0x84],
            [16, [0x66], 0x39, 0x85],
            [32, [], 0x39, 0x85],
        ] as const) {
            for (let cc = 0; cc < 16; ++cc) {
                // TEST ECX selects CMP EAX, EDX or TEST EAX, EDX. Both
                // lazy-state definitions reach the same SETcc instruction.
                const pc = entry + 0x400 * width + 0x20 * cc;
                const code = Uint8Array.of(0x85, 0xc9, 0x74, 4 + prefix.length,
                    ...prefix, cmp, 0xd0, 0xeb, 2 + prefix.length,
                    ...prefix, testOp, 0xd0, 0x0f, 0x90 + cc, 0xc3, 0xc3);
                machine.guestBytes.set(code, pc);
                machine.loadModuleSync(compiler.translate(code, pc, [], ram, false, opt), `cmp-test-${width}-${cc}`);
                const sign = 2 ** (width - 1);
                for (const lhs of [0, 1, sign - 1, sign, 2 * sign - 1]) {
                    for (const rhs of [0, 1, sign, 2 * sign - 1]) {
                        for (const select of [0, 1]) {
                            set(GPR, lhs);
                            set(GPR + 4, select);
                            set(GPR + 8, rhs);
                            set(GPR + 12, 0x76543210);
                            set(GPR + 16, stack);
                            set(FK, 0);
                            set(FR, 3);
                            set(PREEMPT_AT, 0x70000000);
                            words[stack >>> 2] = machine.stopAddress;
                            expect(machine.run(cpu, pc)).toBe(machine.stopAddress);
                            results.push(words[(cpu + GPR + 12) >>> 2], machine.eflags(cpu));
                        }
                    }
                }
            }
        }
        return results;
    } finally {
        machine.dispose();
    }
}

for (const opt of [0, 1]) {
    test(`merged CMP/TEST preserves all conditions and full flags at Opt ${opt}`, async () => {
        expect(await mergedConditionResults(optimized, opt)).toEqual(await mergedConditionResults(baseline, opt));
    });
}

test("REP STOSD keeps the remaining count when the byte length would wrap", async () => {
    const compiler = await provider(optimized);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        const cpu = machine.newCpu();
        const { GPR, PREEMPT_AT } = machine.abi.cpu;
        const words = new Uint32Array(machine.memory.buffer);
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        const code = Uint8Array.of(0xf3, 0xab, 0xc3); // REP STOSD, RET
        machine.guestBytes.set(code, entry);
        const wasm = compiler.translate(code, entry, [], ram, false, 1, false, false, [], true);
        machine.loadModuleSync(wasm, "rep-large-count");
        const start = ram - 512;
        const count = 0x40000000;
        set(GPR, 0x5a5a5a5a);
        set(GPR + 4, count);
        set(GPR + 16, stack);
        set(GPR + 28, start);
        set(PREEMPT_AT, 0x70000000);
        words[stack >>> 2] = machine.stopAddress;
        let fault: number[] | undefined;
        machine.onFault = (_cpu, code, pc, info) => {
            fault = [code, pc, info];
            return machine.stopAddress;
        };
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        const written = count - words[(cpu + GPR + 4) >>> 2];
        expect(written).toBeGreaterThan(0);
        expect(written).toBeLessThanOrEqual(512 / 4);
        expect(fault).toEqual([machine.abi.fault.ACCESS_VIOLATION_WRITE, entry, start + written * 4]);
        expect([...machine.guestBytes.slice(start, start + written * 4)]).toEqual(Array(written * 4).fill(0x5a));
    } finally {
        machine.dispose();
    }
});

test("short REP checks include the untranslated pages watched by an active OPCODE binding", async () => {
    const compiler = await provider(optimized);
    const machine = new BottleShipMachine(compiler, ram);
    await machine.init();
    try {
        machine.canWriteCode = address => address !== target;
        const cpu = machine.newCpu();
        const code = Uint8Array.of(0xf3, 0xaa, 0xc3); // REP STOSB, RET
        machine.guestBytes.set(code, entry);
        machine.loadModuleSync(compiler.translate(code, entry, [], ram), "rep-opcode-page");
        const stats = { active: true, hits: 0, fallbacks: 0 };
        machine.setOpcodeAabb({ pc: target, pages: new Set([target >>> 12]), stats, entries: [{ pc: target, run: () => 0 }] });
        const { GPR, PREEMPT_AT, CODE_WRITABLE } = machine.abi.cpu;
        const words = new Uint32Array(machine.memory.buffer);
        const set = (offset: number, value: number) => { words[(cpu + offset) >>> 2] = value; };
        expect(machine.lookup(target)).toBe(0);
        expect(words[(cpu + CODE_WRITABLE) >>> 2]).toBe(1);
        set(GPR, 0xaa);
        set(GPR + 4, 2);
        set(GPR + 16, stack);
        set(GPR + 28, target - 1);
        set(PREEMPT_AT, 0x70000000);
        words[stack >>> 2] = machine.stopAddress;
        expect(machine.run(cpu, entry)).toBe(machine.stopAddress);
        expect([...machine.guestBytes.slice(target - 1, target + 1)]).toEqual([0xaa, 0xaa]);
        expect(stats.active).toBe(false);
    } finally {
        machine.dispose();
    }
});
