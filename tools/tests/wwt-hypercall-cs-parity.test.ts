import { beforeAll, expect, test } from "bun:test";
import { cpuViewsForBuffer } from "../../src/worker/core/cpu/cpu-views";
import type { WwtMachine } from "../../src/worker/wwt/cpu-provider";
import { installWwtHypercall, type WwtHypercall } from "../../src/worker/wwt/hypercall";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import { exports as syncExports } from "../../src/worker/modules/kernel32/sync";

const hypercall = Bun.file(new URL("../../public/wwt-hypercall.wasm", import.meta.url));
const d3d9Arena = Bun.file(new URL("../../public/wwt-d3d9-arena.wasm", import.meta.url));
const guestSize = 0x40000;
const stack = 0x14000;
const cpuStateBase = 0x4f000;
const CS = 0x13000;
const THREAD = 0x44, OTHER = 0x45, DEAD = 0x46;
const OPS = [
    { name: "EnterCriticalSection", handler: 11 },
    { name: "LeaveCriticalSection", handler: 12 },
    { name: "TryEnterCriticalSection", handler: 89 },
] as const;

let view: DataView;
let cpu: ReturnType<typeof cpuViewsForBuffer>;
let portable: WwtHypercall;
let page: number;

beforeAll(async () => {
    const memory = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true });
    view = new DataView(memory.buffer);
    cpu = cpuViewsForBuffer(memory.buffer, cpuStateBase);
    cpu.memorySize[0] = guestSize;
    let next = 0x50000;
    const machine = {
        memory, guestLimit: guestSize, storeMap: guestSize,
        abi: { cpu: { GPR: 32, RETIRED_INSNS: 128, SIZE: 512 } },
        nativeAlloc(size: number, align: number) {
            const address = Math.ceil(next / align) * align;
            next = address + size;
            return address;
        },
    } as WwtMachine;
    portable = await installWwtHypercall(machine, guestSize, cpuStateBase, {
        hypercall: await hypercall.arrayBuffer(), d3d9Arena: await d3d9Arena.arrayBuffer(),
    });
    page = portable.pageAddress;
    view.setUint32(page + 8, 1, true);
    view.setUint32(page + 0x34, THREAD, true);
});

type State = [lock: number, recursion: number, owner: number];

function runWasm(handler: number, state: State): { accepted: boolean; state: State; eax: number } {
    const functionId = 40 + handler;
    new Uint8Array(view.buffer)[page + 0x100 + functionId] = handler;
    view.setUint32(CS, 0, true);
    view.setInt32(CS + 4, state[0], true);
    view.setInt32(CS + 8, state[1], true);
    view.setUint32(CS + 12, state[2], true);
    view.setUint32(CS + 16, 0, true);
    view.setUint32(stack + 4, CS, true);
    cpu.reg32[4] = stack;
    cpu.reg32[0] = functionId;
    const accepted = portable.dispatch(functionId);
    return { accepted, eax: cpu.reg32[0] >>> 0, state: [view.getInt32(CS + 4, true), view.getInt32(CS + 8, true), view.getUint32(CS + 12, true)] };
}

function runJs(name: string, state: State): { state: State; eax: number; fatal: number; blocked: boolean } {
    const mem = new Uint8Array(0x20000);
    const dv = new DataView(mem.buffer);
    Mem.bind(() => mem, (address, size) => address >= 0 && address + size <= mem.length);
    dv.setInt32(CS + 4, state[0], true);
    dv.setInt32(CS + 8, state[1], true);
    dv.setUint32(CS + 12, state[2], true);
    let fatal = 0, blocked = false;
    const system = System.getInstance() as any;
    const saved = { process: system.process, resourceProvider: system.resourceProvider };
    system.scheduler ??= {};
    const sched = system.scheduler;
    const savedSched = { ...sched };
    Object.assign(sched, {
        config: {},
        getCurrentThreadId: () => THREAD,
        getThreadStateById: (id: number) => (id === THREAD || id === OTHER ? {} : null),
        isThreadAlive: (id: number) => id === THREAD || id === OTHER,
        getCriticalSectionOwner: () => null,
        registerCriticalSectionOwner: () => {},
        clearCriticalSectionOwner: () => true,
        hasWaitersForHandle: () => false,
        noteCriticalSectionPoll: () => {},
        reportFatalGuard: () => { fatal++; },
        enterCriticalSectionWithContext: () => { blocked = true; },
    });
    system.process = { v86: { cpu: {} } };
    system.resourceProvider = { isValidHandle: () => false };
    try {
        const r = syncExports[name]!({ esp: 0x100, ecx: 0, edx: 0, ebx: 0, ebp: 0, esi: 0, edi: 0, eflags: 0 } as never, mem, [CS] as never) as { value: number };
        return { eax: r.value >>> 0, fatal, blocked, state: [dv.getInt32(CS + 4, true), dv.getInt32(CS + 8, true), dv.getUint32(CS + 12, true)] };
    } finally {
        Object.assign(system, saved);
        for (const key of Object.keys(sched)) if (!(key in savedSched)) delete sched[key];
        Object.assign(sched, savedSched);
    }
}

test("Wasm critical-section handlers agree with the JS implementation whenever they accept", () => {
    let compared = 0;
    for (const op of OPS) {
        for (const owner of [0, THREAD, OTHER, DEAD]) {
            for (const recursion of [-2, -1, 0, 1, 2, 5]) {
                for (const lock of [-2, -1, 0, 1, 3]) {
                    const initial: State = [lock, recursion, owner];
                    const wasm = runWasm(op.handler, initial);
                    if (!wasm.accepted) {
                        expect({ op: op.name, initial, state: wasm.state }).toEqual({ op: op.name, initial, state: initial });
                        continue;
                    }
                    const js = runJs(op.name, initial);
                    const label = { op: op.name, initial };
                    expect({ ...label, fatal: js.fatal, blocked: js.blocked }).toEqual({ ...label, fatal: 0, blocked: false });
                    expect({ ...label, state: wasm.state }).toEqual({ ...label, state: js.state });
                    if (op.name === "TryEnterCriticalSection") expect({ ...label, eax: wasm.eax }).toEqual({ ...label, eax: js.eax });
                    compared++;
                }
            }
        }
    }
    expect(compared).toBeGreaterThan(40);
});
