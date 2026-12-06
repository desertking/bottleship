import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { devices } from "../../src/worker/modules/d3d9/shared-state";
import { D3dx9 } from "../../src/worker/modules/d3dx9";
import { savestateParticipants } from "../../src/worker/savestate/participant";
import { ThunkGenerator } from "../../src/worker/core/thunking/thunk-generator";
import { createEffectExports, resetEffectState, type EffectSavestate, type SavedEffects } from "../../src/worker/modules/d3dx9/effects";
import { handleForParameter } from "../../src/worker/modules/d3dx9/effect-state";
import type { SaveValue } from "../../src/worker/savestate/value-codec";
import { capture, freshWorker, makeRig, restoreInto, scopeRigToFile, snapshotRam, throughCodec } from "./helpers/d3d9-savestate-rig";
import { VS_TOKENS } from "./helpers/d3d9-savestate-scene";
import { preserveGlobals } from "./helpers/scoped-globals";

scopeRigToFile();
preserveGlobals("__noComTrap", "__noImageIatBinding");

test("file effect COM identity and compiled effect values survive D3D9 and D3DX restore", async () => {
    (globalThis as { __noComTrap?: boolean }).__noComTrap = true;
    const rig = await makeRig();
    const makeEffects = () => {
        const process = System.getInstance().process!;
        process.thunkGenerator = new ThunkGenerator();
        process.thunkGenerator.setBaseAddress(0x200000);
        let state!: EffectSavestate;
        const methods = createEffectExports(process, hooks => { state = hooks; });
        const call = (name: string, ...args: number[]) =>
            methods[name]!({ esp: 0x2000 } as never, rig.mem, args);
        return { call, state };
    };
    try {
        const before = makeEffects();
        // Old snapshots contain a file path and a pass-through effect. Seed that state
        // independently of the current file-loading path.
        expect(before.call("D3DXCreateEffect", rig.devicePtr, 0, 0, 0, 0, 0, 0, 0x2100, 0)).toBe(0);
        const ptr = rig.u32(0x2100);
        const vtable = rig.u32(ptr);
        expect(vtable).toBeGreaterThan(0);
        expect(before.call("ID3DXEffect_AddRef", ptr)).toBe(2);

        // One compiled float parameter, with an authored default of 1.0.
        const compiled = new Uint32Array([
            0xfeff0901, 32,
            3, 0, 0, 0, 0, 1, 1,
            0x3f800000,
            1, 0, 0, 0,
            0, 28, 0, 0,
            0, 0,
        ]);
        rig.mem.set(new Uint8Array(compiled.buffer), 0x3000);
        expect(before.call("D3DXCreateEffect", rig.devicePtr, 0x3000, compiled.byteLength, 0, 0, 0, 0, 0x2108, 0)).toBe(0);
        const compiledPtr = rig.u32(0x2108);
        const param = handleForParameter(0);
        expect(before.call("ID3DXEffect_SetFloat", compiledPtr, param, 0x40200000)).toBe(0);
        rig.mem.fill(0, 0x3000, 0x3000 + compiled.byteLength);

        const d3d9 = await capture(rig);
        const legacyEffects = before.state.capture();
        legacyEffects.effects[0]!.source.path = "Files\\world.fx";
        const effects = throughCodec(legacyEffects as unknown as SaveValue) as unknown as SavedEffects;
        const ram = snapshotRam(rig);
        resetEffectState();
        freshWorker(rig, ram);
        const after = makeEffects();
        await restoreInto(rig, d3d9.saved, d3d9.graph);
        after.state.restore(effects);

        expect(rig.u32(ptr)).toBe(vtable);
        expect(after.call("ID3DXEffect_Begin", ptr, 0x2104, 0)).toBe(0);
        expect(rig.u32(0x2104)).toBe(1);
        expect(after.call("ID3DXEffect_Release", ptr)).toBe(1);
        expect(after.call("ID3DXEffect_Release", ptr)).toBe(0);
        expect(after.call("ID3DXEffect_GetFloat", compiledPtr, param, 0x210c)).toBe(0);
        expect(rig.u32(0x210c)).toBe(0x40200000);
        expect(after.call("ID3DXEffect_Release", compiledPtr)).toBe(0);
        expect(after.state.capture().effects).toEqual([]);
    } finally {
        resetEffectState();
        rig.off();
    }
});

test("D3DXCreateEffectFromFileExW reads a compiled effect and closes its guest file", async () => {
    (globalThis as { __noComTrap?: boolean }).__noComTrap = true;
    (globalThis as { __noImageIatBinding?: boolean }).__noImageIatBinding = true;
    const rig = await makeRig();
    const system = System.getInstance();
    const process = system.process!;
    const stack = 0x2000, path = 0x3000, output = 0x3100;
    const bytes = new Uint8Array(new Uint32Array([
        0xfeff0901, 32, 3, 0, 0, 0, 0, 1, 1, 0x3f800000,
        1, 0, 0, 0, 0, 28, 0, 0, 0, 0,
    ]).buffer);
    const api: Record<string, number> = {
        "kernel32:CreateFileW": 0x1100, "kernel32:GetFileSize": 0x1110,
        "kernel32:ReadFile": 0x1120, "kernel32:CloseHandle": 0x1130,
    };
    type GuestInvocation = { fn: number; args: number[]; complete: (result: number) => number | null };
    const calls: GuestInvocation[] = [];
    process.thunkGenerator = new ThunkGenerator();
    process.thunkGenerator.setBaseAddress(0x200000);
    Object.assign(process, {
        addressSpace: { validateRange: (ptr: number, len: number) => ptr > 0 && ptr + len <= rig.mem.length },
        dispatcher: {
            thunkGenerator: { getExportAddress: (name: string) => api[name] },
            applyPendingRegistrations() {},
            callbackManager: {
                invokeCallback(fn: number, args: number[], ...rest: unknown[]) {
                    const options = rest.at(-1) as { directThunkReturn: GuestInvocation };
                    calls.push({ fn, args, complete: options.directThunkReturn.complete });
                    return { callbackId: calls.length };
                },
            },
        },
    });
    try {
        const view = new DataView(rig.mem.buffer);
        view.setUint32(stack, 0x1000, true);
        for (const [i, char] of [..."world.fx"].entries()) view.setUint16(path + i * 2, char.charCodeAt(0), true);
        view.setUint32(output + 4, 0xdeadbeef, true);
        const methods = createEffectExports(process);
        const call = (name: string, ...args: number[]) =>
            methods[name]!({ esp: stack } as never, rig.mem, args);
        expect(call("D3DXCreateEffectFromFileExW", rig.devicePtr, path, 0, 0, 0, 0, 0, output, output + 4))
            .toMatchObject({ suspendedForCallback: true, stackCleanup: 36 });
        expect(calls[0]).toMatchObject({ fn: api["kernel32:CreateFileW"], args: [path, 0x80000000, 1, 0, 3, 0x80, 0] });
        expect(calls[0]!.complete(0x44)).toBeNull();
        expect(calls[1]).toMatchObject({ fn: api["kernel32:GetFileSize"], args: [0x44, 0] });
        expect(calls[1]!.complete(bytes.length)).toBeNull();
        const read = calls[2]!;
        expect(read.fn).toBe(api["kernel32:ReadFile"]!);
        rig.mem.set(bytes, read.args[1]!);
        view.setUint32(read.args[3]!, bytes.length, true);
        expect(read.complete(1)).toBeNull();
        expect(calls[3]).toMatchObject({ fn: api["kernel32:CloseHandle"], args: [0x44] });
        expect(calls[3]!.complete(1)).toBe(0);
        const effect = rig.u32(output);
        expect(rig.u32(output + 4)).toBe(0);
        expect(call("ID3DXEffect_GetFloat", effect, handleForParameter(0), output + 8)).toBe(0);
        expect(rig.u32(output + 8)).toBe(0x3f800000);
        expect(call("ID3DXEffect_Release", effect)).toBe(0);

        view.setUint32(output, 0xdeadbeef, true);
        view.setUint32(output + 4, 0xdeadbeef, true);
        expect(call("D3DXCreateEffectFromFileExW", rig.devicePtr, path, 0, 0, 0, 0, 0, output, output + 4))
            .toMatchObject({ suspendedForCallback: true, stackCleanup: 36 });
        expect(calls[4]!.complete(0xffffffff)).toBe(0x88760b59);
        expect(rig.u32(output)).toBe(0);
        expect(rig.u32(output + 4)).toBe(0);
    } finally {
        resetEffectState();
        rig.off();
    }
});

test("shader assembly buffers and constant table handles survive D3DX restore", async () => {
    (globalThis as { __noComTrap?: boolean }).__noComTrap = true;
    const rig = await makeRig();
    const makeD3dx = () => {
        const process = System.getInstance().process!;
        process.thunkGenerator = new ThunkGenerator();
        process.thunkGenerator.setBaseAddress(0x200000);
        const d3dx = new D3dx9();
        d3dx.initialize(process);
        const off = d3dx.registerSavestate();
        const participant = savestateParticipants.all().find(item => item.id === "d3dx9")!;
        const call = (name: string, ...args: number[]) =>
            d3dx.exports[name]!({ esp: 0x2000 } as never, rig.mem, args);
        return { call, d3dx, off, participant };
    };
    let instance = makeD3dx();
    try {
        const source = new TextEncoder().encode("vs_1_1\nmov oPos, v0");
        rig.mem.set(source, 0x2000);
        expect(instance.call("D3DXAssembleShader", 0x2000, source.length, 0, 0, 0, 0x2100, 0)).toBe(0);
        const ptr = rig.u32(0x2100);
        const payload = instance.call("ID3DXBuffer_GetBufferPointer", ptr) as number;
        const size = instance.call("ID3DXBuffer_GetBufferSize", ptr) as number;
        const bytes = rig.mem.slice(payload, payload + size);
        expect(size).toBeGreaterThan(0);
        expect(instance.call("ID3DXBuffer_AddRef", ptr)).toBe(2);

        // A compiler call that publishes no constant table keeps the buffer saveable.
        expect(instance.call("D3DXCompileShader", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)).toBe(0x8876086c);
        const fixture = JSON.parse(readFileSync(new URL("./fixtures/ctab-sample.vs_3_0.json", import.meta.url), "utf-8"));
        const shader = new Uint32Array(fixture.bytecode.split(",").map(Number));
        rig.mem.set(new Uint8Array(shader.buffer), 0x3000);
        expect(instance.call("D3DXGetShaderConstantTable", 0x3000, 0x2110)).toBe(0);
        const table = rig.u32(0x2110);
        const handle = instance.call("ID3DXConstantTable_GetConstant", table, 0, 0) as number;
        const tableBuffer = instance.call("ID3DXConstantTable_GetBufferPointer", table);
        expect(handle).toBeGreaterThan(0);
        expect(instance.call("ID3DXConstantTable_GetConstantDesc", table, handle, 0x2200, 0)).toBe(0);
        const descriptor = rig.mem.slice(0x2200, 0x2230);
        expect(instance.call("ID3DXConstantTable_AddRef", table)).toBe(2);

        const d3d9 = await capture(rig);
        const d3dx = throughCodec(await instance.participant.capture({} as never));
        const ram = snapshotRam(rig);
        instance.off();
        instance.d3dx.reset();
        freshWorker(rig, ram);
        instance = makeD3dx();
        await restoreInto(rig, d3d9.saved, d3d9.graph);
        await instance.participant.restore(d3dx, {} as never);

        expect(instance.call("ID3DXConstantTable_GetConstant", table, 0, 0)).toBe(handle);
        expect(instance.call("ID3DXConstantTable_GetBufferPointer", table)).toBe(tableBuffer);
        expect(instance.call("ID3DXConstantTable_GetConstantDesc", table, handle, 0x2300, 0)).toBe(0);
        expect(rig.mem.slice(0x2300, 0x2330)).toEqual(descriptor);
        expect(instance.call("ID3DXConstantTable_Release", table)).toBe(1);
        expect(instance.call("ID3DXConstantTable_Release", table)).toBe(0);
        expect(instance.call("ID3DXConstantTable_GetBufferPointer", table)).toBe(0);

        expect(instance.call("ID3DXBuffer_GetBufferPointer", ptr)).toBe(payload);
        expect(instance.call("ID3DXBuffer_GetBufferSize", ptr)).toBe(size);
        expect(rig.mem.slice(payload, payload + size)).toEqual(bytes);
        expect(instance.call("ID3DXBuffer_Release", ptr)).toBe(1);
        expect(instance.call("ID3DXBuffer_Release", ptr)).toBe(0);
        expect(instance.call("ID3DXBuffer_GetBufferPointer", ptr)).toBe(0);
    } finally {
        instance.off();
        instance.d3dx.reset();
        rig.off();
    }
});

test("the D3DX restore participant submits effect shaders to the D3D9 twin before returning", async () => {
    const rig = await makeRig({ split: true });
    const module = new D3dx9();
    const off = module.registerSavestate();
    try {
        const participant = savestateParticipants.all().find(item => item.id === "d3dx9")!;
        const saved = await participant.capture({} as never);
        const device = devices.get(rig.devicePtr)!;
        const twin = device.renderTwin!;
        const shader = new Uint32Array(VS_TOKENS);
        Object.assign(module, { effects: { restore: () => {
            const created = device.createVertexShaderFromTokens(shader);
            expect(created.hr).toBe(0);
            device.setVertexShader(created.handle);
        } } });

        await participant.restore(saved, {} as never);
        expect(twin.getActiveVsShader()).not.toBeNull();
    } finally {
        off();
        rig.off();
    }
});
