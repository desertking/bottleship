import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { WwtCpu } from "../../src/worker/wwt/cpu";
import { installWwtHypercall } from "../../src/worker/wwt/hypercall";

const ENTRY = 0x20000, STACK = 0x18000, DATA = 0x16000, LIMIT = 4 << 20;
const provider = process.env.BS_TF_PROVIDER ?? new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url);
const TF = 0x100;
async function execute(code: number[], setup?: (v: DataView, cpu: number, a: Record<string, number>, m: BottleShipMachine) => void, tf = true) {
    const compiler = await WwtCompiler.fromBytes(await Bun.file(provider).arrayBuffer(), true);
    const m = new BottleShipMachine(compiler, LIMIT, 0x40000, 0);
    await m.init();
    try {
        const cpu = m.newCpu(), mem = new Uint8Array(m.memory.buffer), v = new DataView(mem.buffer), a = m.abi.cpu;
        mem.set(code, ENTRY); m.codeEnd = () => ENTRY + code.length;
        v.setUint32(cpu + a.GPR + 16, STACK, true);
        v.setUint32(cpu + a.PREEMPT_AT, 0xffffffff, true);
        v.setUint32(cpu + a.EFLAGS_SYS, tf ? 0x302 : 0x202, true);
        setup?.(v, cpu, a, m);
        let fault: any;
        m.onFault = (_cpu, code, eip, info) => {
            fault = { code, eip, info, gpr: [...new Uint32Array(mem.buffer, cpu + a.GPR, 8)], flags: m.eflags(cpu),
                top: v.getUint32(v.getUint32(cpu + a.GPR + 16, true), true), data: v.getUint32(DATA, true) };
            return m.stopAddress;
        };
        expect(m.run(cpu, ENTRY)).toBe(m.stopAddress);
        return fault;
    } finally { m.dispose(); }
}
const u32 = (n: number) => [n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255];

test("TF traps after one instruction, preserving next EIP and arithmetic flags", async () => {
    const f = await execute([0x40, 0x43, 0xcc]);
    expect([f.code, f.eip, f.gpr[0], f.gpr[3], f.flags & TF, f.info]).toEqual([0x80000004, ENTRY + 1, 1, 0, TF, 0x4000]);
});
test("without TF both instructions retire before INT3", async () => {
    const f = await execute([0x40, 0x43, 0xcc], undefined, false);
    expect([f.code, f.eip, f.gpr[0], f.gpr[3]]).toEqual([0x80000003, ENTRY + 2, 1, 1]);
});
test("POPF enabling TF traps after the following instruction", async () => {
    const f = await execute([0x9d, 0x40, 0x43, 0xcc], v => v.setUint32(STACK, 0x302, true), false);
    expect([f.code, f.eip, f.gpr[0], f.gpr[3]]).toEqual([0x80000004, ENTRY + 2, 1, 0]);
});
test("POPF clearing an already active TF still produces its pending trap", async () => {
    const f = await execute([0x9d, 0x40, 0xcc], v => v.setUint32(STACK, 0x202, true));
    expect([f.code, f.eip, f.gpr[0], f.flags & TF, f.info]).toEqual([0x80000004, ENTRY + 1, 0, 0, 0x4000]);
});
test("TF traps at a taken direct branch target before executing it", async () => {
    const f = await execute([0xeb, 0x01, 0x43, 0x40, 0xcc]);
    expect([f.code, f.eip, f.gpr[0], f.gpr[3]]).toEqual([0x80000004, ENTRY + 3, 0, 0]);
});
test("a self jump still retires one instruction", async () => {
    const f = await execute([0xeb, 0xfe]);
    expect([f.code, f.eip]).toEqual([0x80000004, ENTRY]);
});
test("CALL pushes its return address and traps before its callee", async () => {
    const f = await execute([0xe8, ...u32(1), 0x43, 0x40, 0xcc]);
    expect([f.code, f.eip, f.gpr[4], f.top, f.gpr[0]]).toEqual([0x80000004, ENTRY + 6, STACK - 4, ENTRY + 5, 0]);
});
test("indirect CALL reads its target before changing ESP", async () => {
    const f = await execute([0xff, 0x14, 0x24, 0xcc], v => v.setUint32(STACK, ENTRY + 3, true));
    expect([f.code, f.eip, f.gpr[4], f.top]).toEqual([0x80000004, ENTRY + 3, STACK - 4, ENTRY + 3]);
});
test("RET traps at the popped address with the restored stack", async () => {
    const f = await execute([0xc3, 0x40, 0xcc], v => v.setUint32(STACK, ENTRY + 1, true));
    expect([f.code, f.eip, f.gpr[4], f.gpr[0]]).toEqual([0x80000004, ENTRY + 1, STACK + 4, 0]);
});
test("division fault takes priority over TF and reports the faulting EIP", async () => {
    const f = await execute([0xf7, 0xf1, 0xcc]); // div ecx with ecx=0
    expect([f.code, f.eip]).toEqual([0xc0000094, ENTRY]);
});
test("access fault takes priority over TF", async () => {
    const f = await execute([0x8b, 0x00, 0xcc]);
    expect([f.code, f.eip, f.info]).toEqual([0xc0000005, ENTRY, 0]);
});
test("REP MOVSB single-steps one iteration with its restart EIP", async () => {
    const f = await execute([0xf3, 0xa4, 0xcc], (v, cpu, a) => {
        v.setUint32(cpu + a.GPR + 4, 3, true);
        v.setUint32(cpu + a.GPR + 24, DATA, true);
        v.setUint32(cpu + a.GPR + 28, DATA + 16, true);
        v.setUint32(DATA, 0x44332211, true);
    });
    expect([f.code, f.eip, f.gpr[1], f.gpr[6], f.gpr[7]]).toEqual([0x80000004, ENTRY, 2, DATA + 1, DATA + 17]);
});
test("zero-count REP advances without accessing its invalid pointers", async () => {
    const f = await execute([0xf3, 0xa4, 0xcc]);
    expect([f.code, f.eip, f.gpr[1]]).toEqual([0x80000004, ENTRY + 2, 0]);
});
test("MOV SS delays the debug trap until the following instruction", async () => {
    const f = await execute([0x8e, 0xd0, 0x41, 0x43, 0xcc], (v, cpu, a) => {
        v.setUint32(cpu + a.GPR, 0x2b, true); // mov ss,ax
    });
    expect([f.code, f.eip, f.gpr[1], f.gpr[3]]).toEqual([0x80000004, ENTRY + 3, 1, 0]);
});
test("POP SS delays the debug trap and advances the stack", async () => {
    const f = await execute([0x17, 0x41, 0x43, 0xcc], v => v.setUint32(STACK, 0x2b, true));
    expect([f.code, f.eip, f.gpr[1], f.gpr[3], f.gpr[4]]).toEqual([0x80000004, ENTRY + 2, 1, 0, STACK + 4]);
});
test("TF enabled inside a bundled read-only callee leaves the entire translated call chain", async () => {
    const callee = ENTRY + 0x100;
    const f = await execute([0xe8, ...u32(callee - ENTRY - 5), 0x43, 0xcc], (_v, _cpu, _a, m) => {
        const code = Uint8Array.of(0x68, ...u32(0x302), 0x9d, 0x40, 0x41, 0xc3);
        new Uint8Array(m.memory.buffer).set(code, callee);
        m.codeEnd = () => callee + code.length;
        m.canWriteCode = () => false;
        m.canExecute = pc => pc >= ENTRY && pc < callee + code.length;
        m.loadModuleSync(m.compiler.translate(code, callee, [], LIMIT, false, 1), "known-callee");
    }, false);
    expect([f.code, f.eip, f.gpr[0], f.gpr[1], f.gpr[3]]).toEqual([0x80000004, callee + 7, 1, 0, 0]);
});

for (const integer of [false, true]) test(`TF observes the HLE RET before the caller continues (${integer ? "integer" : "full"} bridge)`, async () => {
    const compiler = await WwtCompiler.fromBytes(await Bun.file(provider).arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, LIMIT, 0x40000, 0);
    await machine.init();
    try {
        const state = machine.nativeAlloc(4096, 4096);
        const load = (name: string) => Bun.file(new URL("../../public/" + name, import.meta.url)).arrayBuffer();
        const hypercall = await installWwtHypercall(machine, LIMIT, state,
            { hypercall: await load("wwt-hypercall.wasm"), d3d9Arena: await load("wwt-d3d9-arena.wasm") });
        const core = new WwtCpu(machine, LIMIT, hypercall, state);
        const v = new DataView(machine.memory.buffer), continuation = ENTRY + 0x100;
        v.setUint32(hypercall.pageAddress + 8, Number(integer), true);
        v.setUint32(hypercall.pageAddress + 0x24, 42, true);
        v.setUint8(hypercall.pageAddress + 0x101, 5); // Function 1 -> native GetLastError.
        core.io.register_write(0xb077, null, undefined, undefined, () => {
            if (integer) throw new Error("integer bridge unexpectedly fell back");
            core.reg32[0] = 42;
        });
        core.mem8.set([0xef, 0xc3], ENTRY); // HLE boundary; ordinary RET.
        core.mem8.set([0xbb, ...u32(0x76543210), 0xcc], continuation);
        v.setUint32(STACK, continuation, true);
        core.instruction_pointer[0] = ENTRY;
        core.reg32[0] = 1; core.reg32[2] = 0xb077; core.reg32[4] = STACK;
        core.flags[0] = 0x302;
        const dispatch = machine.onFault!;
        let captured: number[] | undefined;
        machine.onFault = (cpu, code, eip, info) => {
            if (code !== machine.abi.fault.SINGLE_STEP) return dispatch(cpu, code, eip, info);
            captured = [eip, v.getUint32(cpu + machine.abi.cpu.GPR, true),
                v.getUint32(cpu + machine.abi.cpu.GPR + 12, true), v.getUint32(cpu + machine.abi.cpu.GPR + 16, true)];
            return machine.stopAddress;
        };
        core.main_loop();
        expect(captured).toEqual([continuation, 42, 0, STACK + 4]);
    } finally { machine.dispose(); }
});

test("ICEBP reports a debug trap without inventing a TF single-step cause", async () => {
    const f = await execute([0xf1, 0xcc], undefined, false);
    expect([f.code, f.eip, f.info]).toEqual([0x80000004, ENTRY + 1, 0]);
});
