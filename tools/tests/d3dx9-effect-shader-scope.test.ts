import { expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { devices } from "../../src/worker/modules/d3d9/shared-state";
import { createEffectExports } from "../../src/worker/modules/d3dx9/effects";
import { STATE_PIXEL_SHADER, STATE_VERTEX_SHADER } from "../../src/worker/modules/d3dx9/effect-parser";
import { EFFECT_STATE_TABLE } from "../../src/worker/modules/d3dx9/effect-state-table";
import { EffectAssignmentKind, registerEffectInstance, releaseEffectInstance } from "../../src/worker/modules/d3dx9/effect-state";
import { makeRig, scopeRigToFile } from "./helpers/d3d9-savestate-rig";
import { PS_TOKENS, VS_TOKENS } from "./helpers/d3d9-savestate-scene";

scopeRigToFile();

const LIGHTING = 137;
const effectLighting = EFFECT_STATE_TABLE.findIndex(state => state.name === "D3DRS_LIGHTING");

test.each([0, 1, 2, 4, 6])("Effect End restores the render state and shader bindings selected by Begin flags %d", async (flags) => {
    const rig = await makeRig();
    const ptr = 0x3000;
    try {
        const device = devices.get(rig.devicePtr)!;
        const tokens = new Uint32Array(VS_TOKENS);
        const initial = device.createVertexShaderFromTokens(tokens);
        const changed = device.createVertexShaderFromTokens(tokens);
        const psTokens = new Uint32Array(PS_TOKENS);
        const initialPixel = device.createPixelShaderFromTokens(psTokens);
        const changedPixel = device.createPixelShaderFromTokens(psTokens);
        expect(initialPixel.hr).toBe(0);
        expect(changedPixel.hr).toBe(0);
        expect(initial.hr).toBe(0);
        expect(changed.hr).toBe(0);
        device.setVertexShader(initial.handle);
        device.setPixelShader(initialPixel.handle);
        device.setRenderState(LIGHTING, 1);
        registerEffectInstance(ptr, {
            model: {
                creator: "", parameters: [], objects: [],
                techniques: [{ name: "test", annotations: [], passes: [{
                    name: "p", annotations: [], assignments: [
                        { state: STATE_VERTEX_SHADER, index: 0, kind: EffectAssignmentKind.Constant, objectIndex: 0 },
                        { state: STATE_PIXEL_SHADER, index: 0, kind: EffectAssignmentKind.Constant, objectIndex: 0 },
                        { state: effectLighting, index: 0, kind: EffectAssignmentKind.Constant, constant: 0, objectIndex: -1 },
                    ],
                }] }],
            },
            annotations: [], devicePtr: rig.devicePtr, currentTechnique: 0, activePass: -1,
        });
        const exports = createEffectExports(System.getInstance().process!);
        expect(exports.ID3DXEffect_Begin!({} as never, rig.mem, [ptr, 0, flags])).toBe(0);
        device.setVertexShader(changed.handle);
        device.setPixelShader(changedPixel.handle);
        device.setRenderState(LIGHTING, 0);
        expect(exports.ID3DXEffect_End!({} as never, rig.mem, [ptr])).toBe(0);
        const restoreShaders = !(flags & 5);
        expect(device.getVertexShader()).toBe(restoreShaders ? initial.handle : changed.handle);
        expect(device.getPixelShader()).toBe(restoreShaders ? initialPixel.handle : changedPixel.handle);
        expect(device.getRenderState(LIGHTING)).toBe(flags & 1 ? 0 : 1);
    } finally {
        releaseEffectInstance(ptr);
        rig.off();
    }
});
