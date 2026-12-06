import { describe, expect, test } from "bun:test";
import { D3D9Device } from "../../src/worker/backends/webgpu/d3d9/d3d9-device";
import { D3D9StateTracker } from "../../src/worker/backends/webgpu/d3d9/d3d9-state-tracker";
import { StreamBindingTable } from "../../src/worker/backends/webgpu/shared/vertex-streams";
import { writeQueryPollTrampoline, writeShadowGetterTrampoline } from "../../src/worker/modules/d3d9/capture-trampolines";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const SENTINEL = 0x80000000;
type Kind = "rs" | "ss" | "tss";
const SETTER: Record<Kind, string> = {
    rs: "IDirect3DDevice9_SetRenderState",
    ss: "IDirect3DDevice9_SetSamplerState",
    tss: "IDirect3DDevice9_SetTextureStageState",
};

function scene() {
    const shadows = new Map<string, Uint32Array>();
    for (const name of Object.values(SETTER)) shadows.set(name, new Uint32Array(256).fill(SENTINEL));
    let recording = false;
    const dev: any = Object.create(D3D9Device.prototype);
    dev.role = "front";
    dev.stateTracker = new D3D9StateTracker(new StreamBindingTable());
    dev.textureStageStates = new Map();
    dev.samplerStates = new Map();
    dev.samplerSpecCache = [];
    dev.samplerStateGeneration = 0;
    dev.samplerSpecCacheGeneration = 0;
    dev.stageSamplersValid = 0;
    dev.pipelineStateGeneration = 0;
    dev.suppressStateBlockRecording = false;
    dev.stateBlockRecorder = { isRecording: () => recording };
    dev.recordStateBlock = () => {};
    dev.projectedSetCount = 0;
    dev.projectedFlagsSeen = 0;
    dev.hasPendingWork = () => false;
    dev.shadowSyncDispatcher = {
        writeShadowSlot: (_d: string, fn: string, slot: number, value: number) => {
            const table = shadows.get(fn);
            if (table && slot >= 0 && slot < 256) table[slot] = value >>> 0;
        },
        resetShadow: (_d: string, fn: string) => { shadows.get(fn)?.fill(SENTINEL); },
    };
    const slotOf = (kind: Kind, a: number, b: number) =>
        kind === "rs" ? (a < 256 ? a : -1)
        : kind === "ss" ? (a < 16 && b < 16 ? (a << 4) | b : -1)
        : (a < 8 && b < 32 ? (a << 5) | b : -1);
    const apply = (kind: Kind, a: number, b: number, v: number) => {
        if (kind === "rs") dev.setRenderState(a, v);
        else if (kind === "ss") dev.setSamplerState(a, b, v);
        else dev.setTextureStageState(a, b, v);
    };
    const read = (kind: Kind, a: number, b: number) =>
        (kind === "rs" ? dev.getRenderState(a) : kind === "ss" ? dev.getSamplerState(a, b) : dev.getTextureStageState(a, b)) >>> 0;
    return {
        guestSet(kind: Kind, a: number, b: number, v: number) {
            const slot = slotOf(kind, a, b);
            const table = shadows.get(SETTER[kind])!;
            if (!recording && slot >= 0) {
                if (table[slot] === v >>> 0) return;
                table[slot] = v >>> 0;
            }
            apply(kind, a, b, v);
        },
        directSet: apply,
        begin() { recording = true; },
        end() { recording = false; },
        reset() { dev.resetSetterShadows(); },
        check() {
            for (const kind of ["rs", "ss", "tss"] as Kind[]) {
                const table = shadows.get(SETTER[kind])!;
                for (let slot = 0; slot < 256; slot++) {
                    if (table[slot] === SENTINEL) continue;
                    const [a, b] = kind === "rs" ? [slot, 0] : kind === "ss" ? [slot >> 4, slot & 15] : [slot >> 5, slot & 31];
                    expect({ kind, slot, value: table[slot] }).toEqual({ kind, slot, value: read(kind, a, b) });
                }
            }
        },
    };
}

describe("D3D9 setter shadows answer getters exactly", () => {
    test("random guest sets, bypassing writes, recording and resets keep every shadow slot equal to the device", () => {
        const s = scene();
        let seed = 0x1234567;
        const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };
        const kinds: Kind[] = ["rs", "ss", "tss"];
        for (let step = 0; step < 20000; step++) {
            const kind = kinds[rnd(3)];
            const a = kind === "rs" ? [7, 8, 19, 20, 22, 27, 137, 255][rnd(8)] : rnd(kind === "ss" ? 17 : 9);
            const b = kind === "rs" ? 0 : rnd(kind === "ss" ? 14 : 33);
            const v = [0, 1, 2, 3, 0x3f800000, 0xffffffff, 0x80000000][rnd(7)];
            const op = rnd(100);
            if (op < 70) s.guestSet(kind, a, b, v);
            else if (op < 85) s.directSet(kind, a, b, v);
            else if (op < 92) { s.begin(); s.guestSet(kind, a, b, v); s.directSet(kind, a, b, v ^ 1); s.end(); }
            else if (op < 94) s.reset();
            else s.guestSet(kind, a, b, v);
            if (step % 50 === 0) s.check();
        }
        s.check();
    });
});

async function machine() {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const m = new BottleShipMachine(await WwtCompiler.fromBytes(bytes, true), 4 << 20);
    await m.init();
    return m;
}

describe("guest shadow getter trampoline", () => {
    test("answers from the shadow and traps for other owners, sentinels, keys out of range and null outputs", async () => {
        const m = await machine();
        const cpu = m.newCpu();
        const mem = new Uint8Array(m.memory.buffer);
        const view = new DataView(m.memory.buffer);
        const A = m.abi.cpu;
        let next = 0x40000;
        const allocator = { alloc: (size: number) => { const at = next; next += (size + 15) & ~15; return at; } } as any;
        const owner = allocator.alloc(4);
        const shadow = allocator.alloc(256 * 4);
        for (let i = 0; i < 256; i++) view.setUint32(shadow + i * 4, SENTINEL, true);
        const h = writeShadowGetterTrampoline(allocator, () => mem, owner, shadow, SENTINEL,
            { argCount: 4, outArgIndex: 3, keyParts: [{ argIndex: 1, shift: 5, max: 8 }, { argIndex: 2, shift: 0, max: 32 }] });
        const stack = 0x60000, out = 0x61000, device = 0x7000;
        view.setUint32(owner, device, true);
        view.setUint32(shadow + ((3 << 5) | 7) * 4, 0xdeadbeef, true);
        const call = (thisPtr: number, stage: number, type: number, pOut: number) => {
            view.setUint32(stack, m.stopAddress, true);
            [thisPtr, stage, type, pOut].forEach((v, i) => view.setUint32(stack + 4 + i * 4, v, true));
            view.setUint32(out, 0x11111111, true);
            view.setUint32(cpu + A.GPR, 0x1234, true);
            view.setUint32(cpu + A.GPR + 16, stack, true);
            view.setUint32(cpu + A.PREEMPT_AT, 0x70000000, true);
            let trapped = false;
            m.onFault = () => { trapped = true; return m.stopAddress; };
            m.run(cpu, h.trampAddr);
            return { trapped, eax: view.getUint32(cpu + A.GPR, true), esp: view.getUint32(cpu + A.GPR + 16, true), out: view.getUint32(out, true) };
        };
        expect(call(device, 3, 7, out)).toEqual({ trapped: false, eax: 0, esp: stack + 4 + 16, out: 0xdeadbeef });
        expect(call(device + 4, 3, 7, out).trapped).toBe(true);
        expect(call(device, 3, 8, out).trapped).toBe(true);
        expect(call(device, 8, 7, out).trapped).toBe(true);
        expect(call(device, 3, 32, out).trapped).toBe(true);
        expect(call(device, 3, 7, 0).trapped).toBe(true);
        const trap = call(device, 3, 8, out);
        expect([trap.eax, trap.out]).toEqual([0x1234, 0x11111111]);
    });
});

describe("lazy shadow getters keep start images compatible", () => {
    test("install patches setter and getter stubs at run time and a restore puts the plain stubs back", async () => {
        const { ThunkDispatcher } = await import("../../src/worker/core/thunking/thunk-dispatcher");
        const mem = new Uint8Array(0x40000);
        const names = [
            ["IDirect3DDevice9_SetRenderState", 3], ["IDirect3DDevice9_SetTextureStageState", 4],
            ["IDirect3DDevice9_GetRenderState", 3], ["IDirect3DDevice9_GetTextureStageState", 4],
        ] as const;
        const stubs = names.map(([functionName, argCount], i) => ({
            dllName: "d3d9", functionName, functionId: 70 + i, address: 0x1000 + i * 0x10, argCount, stackCleanupBytes: argCount * 4,
        }));
        for (const s of stubs) mem.set([0xB8, s.functionId, 0, 0, 0, 0xBA, 0x77, 0xB0, 0, 0, 0xEF, 0xC2, s.argCount * 4, 0], s.address);
        const generator = {
            findStubsByName: (dll: string, fn: string) => stubs.filter((s) => s.dllName === dll && s.functionName.toLowerCase() === fn.toLowerCase()),
            getAllStubs: () => stubs,
            getStubById: (id: number) => stubs.find((s) => s.functionId === id),
        };
        const d = new ThunkDispatcher({ add_listener: () => {} } as any, generator as any) as any;
        d.cachedMem8 = mem;
        d.cachedDataView = new DataView(mem.buffer);
        d.cachedMem32 = new Uint32Array(mem.buffer);
        d.memLength = mem.length;
        d.writeBufControlAddr = 0x3000;
        d.writeBufDataBase = 0x4000;
        d.writeBufCapacity = 0x8000;
        for (let i = 0; i < 32; i++) d.writeBufTrampolineAddrs[i] = 0x2000 + i * 0x40;
        let next = 0x20000;
        d.thunkMemoryManager = {
            stubAllocator: { alloc: (size: number) => { const at = next; next += (size + 15) & ~15; return at; } },
            allocShadowOwnerGlobal: () => { const at = next; next += 16; return at; },
        };
        d.getMemory = () => mem;
        const rel = (i: number) => new DataView(mem.buffer).getInt32(stubs[i].address + 6, true) + stubs[i].address + 10;
        d.registerShadowedWriteBufferFunction("d3d9", names[0][0], 3, () => {}, 0x3,
            { argCount: 3, valueArgIndex: 2, slotCount: 256, keyParts: [{ argIndex: 1, shift: 0, max: 256 }] });
        d.registerWriteBufferFunction("d3d9", names[1][0], 4, () => {}, true, 0x7);
        const plainTss = rel(1);
        expect(plainTss).toBe(0x2000 + 3 * 2 * 0x40);
        const epoch = d.lazyEpoch;
        const tssSpec = { argCount: 4, valueArgIndex: 3, slotCount: 256, keyParts: [{ argIndex: 1, shift: 5, max: 8 }, { argIndex: 2, shift: 0, max: 32 }] };
        expect(d.installLazyShadowSetter("d3d9", names[1][0], tssSpec)).toBe(true);
        expect(rel(1)).not.toBe(plainTss);
        expect(d.registerShadowGetter("d3d9", names[2][0], names[0][0], { argCount: 3, outArgIndex: 2, keyParts: [{ argIndex: 1, shift: 0, max: 256 }] })).toBe(true);
        expect(d.registerShadowGetter("d3d9", names[3][0], names[1][0], { argCount: 4, outArgIndex: 3, keyParts: tssSpec.keyParts })).toBe(true);
        expect([mem[stubs[2].address + 5], mem[stubs[3].address + 5]]).toEqual([0xE9, 0xE9]);
        d.revertLazyPatches();
        expect(d.lazyEpoch).toBe(epoch + 1);
        expect(rel(1)).toBe(plainTss);
        for (const i of [2, 3]) expect([...mem.subarray(stubs[i].address + 5, stubs[i].address + 10)]).toEqual([0xBA, 0x77, 0xB0, 0, 0]);
        d.writeShadowSlot("d3d9", names[1][0], 1, 5);
        expect(d.dumpShadowValues("d3d9", names[1][0])).toBeNull();
        expect(d.dumpShadowValues("d3d9", names[0][0])).not.toBeNull();
    });
});

describe("guest query poll trampoline", () => {
    test("answers S_FALSE only for a remembered, still unsubmitted query and traps otherwise", async () => {
        const m = await machine();
        const cpu = m.newCpu();
        const mem = new Uint8Array(m.memory.buffer);
        const view = new DataView(m.memory.buffer);
        const A = m.abi.cpu;
        let next = 0x40000;
        const allocator = { alloc: (size: number) => { const at = next; next += (size + 15) & ~15; return at; } } as any;
        const h = writeQueryPollTrampoline(allocator, () => mem);
        const stack = 0x60000, query = 0x7130, data = 0x61000;
        const entry = h.tableBase + 16 + (((query >>> 4) & 255) << 4);
        const arm = (issue: number, budget: number) => {
            view.setUint32(entry, query, true);
            view.setUint32(entry + 4, issue, true);
            view.setUint32(entry + 8, budget, true);
        };
        const call = (q: number, pData: number, size: number, flags: number) => {
            view.setUint32(stack, m.stopAddress, true);
            [q, pData, size, flags].forEach((v, i) => view.setUint32(stack + 4 + i * 4, v, true));
            view.setUint32(cpu + A.GPR, 0x1234, true);
            view.setUint32(cpu + A.GPR + 16, stack, true);
            view.setUint32(cpu + A.PREEMPT_AT, 0x70000000, true);
            let trapped = false;
            m.onFault = () => { trapped = true; return m.stopAddress; };
            m.run(cpu, h.trampAddr);
            return { trapped, eax: view.getUint32(cpu + A.GPR, true), esp: view.getUint32(cpu + A.GPR + 16, true) };
        };
        view.setUint32(h.tableBase, 4, true);
        arm(5, 2);
        expect(call(query, data, 4, 0)).toEqual({ trapped: false, eax: 1, esp: stack + 4 + 16 });
        expect(call(query, 0, 0, 0).trapped).toBe(false);
        expect(view.getUint32(entry + 8, true)).toBe(0);
        expect(call(query, data, 4, 0)).toEqual({ trapped: true, eax: 0x1234, esp: stack });
        arm(5, 8);
        expect(call(query, data, 4, 1).trapped).toBe(true);
        view.setUint32(entry + 12, 1, true);
        expect(call(query, data, 4, 1)).toEqual({ trapped: false, eax: 1, esp: stack + 4 + 16 });
        view.setUint32(entry + 12, 0, true);
        expect(call(query, 0, 4, 0).trapped).toBe(true);
        expect(call(query + 0x1000, data, 4, 0).trapped).toBe(true);
        view.setUint32(h.tableBase, 5, true);
        expect(call(query, data, 4, 0).trapped).toBe(true);
        expect(view.getUint32(entry + 8, true)).toBe(7);
    });
});
