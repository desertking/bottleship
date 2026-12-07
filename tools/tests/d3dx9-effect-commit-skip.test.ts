import { afterEach, expect, test } from "bun:test";
import { D3D9Device } from "../../src/worker/backends/webgpu/d3d9/d3d9-device";
import { createEffectExports } from "../../src/worker/modules/d3dx9/effects";
import {
    EffectParamClass, EffectParamType, handleForParameter, registerEffectInstance, resetEffectInstances,
    type EffectInstance, type EffectParameter,
} from "../../src/worker/modules/d3dx9/effect-state";
import { packParameter } from "../../src/worker/modules/d3dx9/effect-constants";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { FastPathImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";

const EFFECT = 0x1000, STACK = 0x3000, LIST = 0x4000, M0 = 0x5000, M1 = 0x5100, M2 = 0x5200;
const memory = new Uint8Array(0x10000);
const view = new DataView(memory.buffer);

afterEach(() => {
    resetEffectInstances();
    memory.fill(0);
    delete (globalThis as { __d3d9ConstantSkipOff?: boolean }).__d3d9ConstantSkipOff;
});

function setter(name: string): FastPathImplementation {
    let found: FastPathImplementation | null = null;
    createEffectExports({
        dispatcher: {
            registerFastPath(_dll: string, n: string, impl: FastPathImplementation) {
                if (n === `ID3DXEffect_${name}`) found = impl;
            },
        },
    } as any);
    return found!;
}

function call(impl: FastPathImplementation, ...args: number[]): number | null | undefined {
    Mem.bind(() => memory);
    view.setUint32(STACK, 0x401000, true);
    args.forEach((value, i) => view.setUint32(STACK + 4 + i * 4, value, true));
    return impl(STACK, view, memory, new Uint32Array(memory.buffer), null);
}

function bones(elements: number): EffectParameter {
    return {
        name: "Bones", semantic: "", type: EffectParamType.Float, paramClass: EffectParamClass.MatrixRows,
        rows: 4, columns: 4, elements, annotations: [], members: [], value: new Uint8Array(elements * 64),
        objectPtr: 0, objectIndex: -1,
    };
}

function writeMatrix(at: number, seed: number): void {
    for (let i = 0; i < 16; i++) view.setFloat32(at + i * 4, seed + i * 0.5, true);
}

test("SetMatrixPointerArray copies each pointed-to matrix and zeroes a null entry, call after call", () => {
    const param = bones(3);
    const inst: EffectInstance = {
        model: { creator: "", parameters: [param], techniques: [], objects: [] },
        annotations: [], devicePtr: 0, currentTechnique: 0, activePass: -1,
    };
    registerEffectInstance(EFFECT, inst);
    const set = setter("SetMatrixPointerArray");
    writeMatrix(M0, 1);
    writeMatrix(M1, 100);
    writeMatrix(M2, -7);
    view.setUint32(LIST, M0, true);
    view.setUint32(LIST + 4, 0, true);
    view.setUint32(LIST + 8, M2, true);
    expect(call(set, EFFECT, handleForParameter(0), LIST, 3)).toBe(0);
    const out = new Float32Array(param.value.buffer);
    expect(Array.from(out.subarray(0, 16))).toEqual(Array.from(new Float32Array(memory.buffer, M0, 16)));
    expect(Array.from(out.subarray(16, 32))).toEqual(new Array(16).fill(0));
    expect(Array.from(out.subarray(32, 48))).toEqual(Array.from(new Float32Array(memory.buffer, M2, 16)));

    view.setUint32(LIST, M1, true);
    view.setUint32(LIST + 4, M0, true);
    expect(call(set, EFFECT, handleForParameter(0), LIST, 2)).toBe(0);
    expect(Array.from(out.subarray(0, 16))).toEqual(Array.from(new Float32Array(memory.buffer, M1, 16)));
    expect(Array.from(out.subarray(16, 32))).toEqual(Array.from(new Float32Array(memory.buffer, M0, 16)));
    expect(Array.from(out.subarray(32, 48))).toEqual(Array.from(new Float32Array(memory.buffer, M2, 16)));
    expect(call(set, EFFECT, handleForParameter(0), LIST, 0)).toBe(0x8876086c);
});

function bankDevice(recording = false): any {
    const dev: any = Object.create(D3D9Device.prototype);
    dev.vsConstants = new Float32Array(256 * 4);
    dev.vsConstantBits = new Uint32Array(dev.vsConstants.buffer);
    dev.swvpVsConstants = new Float32Array(8192 * 4);
    dev.swvpVsConstantBits = new Uint32Array(dev.swvpVsConstants.buffer);
    dev.psConstants = new Float32Array(224 * 4 + 16);
    dev.psConstantBits = new Uint32Array(dev.psConstants.buffer);
    dev.suppressStateBlockRecording = false;
    dev.stateBlockRecorder = { isRecording: () => recording };
    return dev;
}

test("a constant upload is reported as already held only when every bit matches both vertex banks", () => {
    const dev = bankDevice();
    const data = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(dev.shaderConstantFHolds(true, 10, data)).toBe(false);
    dev.vsConstants.set(data, 40);
    expect(dev.shaderConstantFHolds(true, 10, data)).toBe(false);
    dev.swvpVsConstants.set(data, 40);
    expect(dev.shaderConstantFHolds(true, 10, data)).toBe(true);
    dev.vsConstants[41] = -0;
    dev.swvpVsConstants[41] = -0;
    expect(dev.shaderConstantFHolds(true, 10, new Float32Array([1, 0, 3, 4, 5, 6, 7, 8]))).toBe(false);
    expect(dev.shaderConstantFHolds(true, 255, data)).toBe(false);
    (globalThis as { __d3d9ConstantSkipOff?: boolean }).__d3d9ConstantSkipOff = true;
    expect(dev.shaderConstantFHolds(true, 10, new Float32Array([1, -0, 3, 4, 5, 6, 7, 8]))).toBe(false);
});

test("pixel constants are compared only inside the float bank, and never while a state block records", () => {
    const dev = bankDevice();
    const data = new Float32Array([0.5, 0.25, 0, 1]);
    dev.psConstants.set(data, 12);
    expect(dev.shaderConstantFHolds(false, 3, data)).toBe(true);
    expect(dev.shaderConstantFHolds(false, 223, new Float32Array(8))).toBe(false);
    const recorder = bankDevice(true);
    recorder.psConstants.set(data, 12);
    expect(recorder.shaderConstantFHolds(false, 3, data)).toBe(false);
});

test("packing into a kept buffer gives the same registers as a fresh pack", () => {
    const param: EffectParameter = {
        name: "Tint", semantic: "", type: EffectParamType.Float, paramClass: EffectParamClass.Vector,
        rows: 1, columns: 3, elements: 0, annotations: [], members: [], value: new Uint8Array(12),
        objectPtr: 0, objectIndex: -1,
    };
    new Float32Array(param.value.buffer).set([9, 8, 7]);
    const constant: any = {
        name: "Tint", registerSet: 2, registerIndex: 4, registerCount: 1,
        type: { class: 1, type: 3, rows: 1, columns: 3, elements: 0, members: [] },
    };
    const kept: Array<Float32Array | Int32Array | undefined> = [new Float32Array([5, 5, 5, 5])];
    const fresh = packParameter(param, constant)!;
    const reused = packParameter(param, constant, kept, 0)!;
    expect(Array.from(reused.floats!)).toEqual(Array.from(fresh.floats!));
    expect(reused.floats!.buffer).toBe(kept[0]!.buffer);
});
