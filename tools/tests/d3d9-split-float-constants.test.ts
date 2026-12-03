import { expect, test } from "bun:test";
import { D3D9Device } from "../../src/worker/backends/webgpu/d3d9/d3d9-device";
import {
    attachD3D9Split, d3d9SplitFlush, d3d9SplitStats, resetD3D9SplitStreamForTests,
} from "../../src/worker/modules/d3d9/split";
import { SPLIT_MAX_TYPED_BYTES } from "../../src/worker/render/split/codec";
import { fakeSplitDispatcher } from "./helpers/d3d9-savestate-rig";

test("the render twin receives float constants without the guest memory argument", () => {
    const makeDevice = (role: "front" | "render"): D3D9Device => Object.assign(
        Object.create(D3D9Device.prototype),
        { role, suppressStateBlockRecording: true, vsConstants: new Float32Array(64), swvpVsConstants: new Float32Array(64), psConstants: new Float32Array(64) },
    );
    const front = makeDevice("front");
    const twin = makeDevice("render");
    const { dispatcher } = fakeSplitDispatcher();
    const guestMemory = new Uint8Array(SPLIT_MAX_TYPED_BYTES + 1);
    const vertex = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1]);
    const pixel = new Float32Array([0.25, 0.5, 0.75, 1]);
    resetD3D9SplitStreamForTests();
    try {
        attachD3D9Split(front, twin, dispatcher as Parameters<typeof attachD3D9Split>[2], null);
        front.setVertexShaderConstantFFromArray(4, vertex, guestMemory);
        front.setPixelShaderConstantFFromArray(2, pixel, guestMemory);
        d3d9SplitFlush();
        expect(twin.readShaderConstantF(true, 4, 2)).toEqual([...vertex]);
        expect(twin.readShaderConstantF(false, 2, 1)).toEqual([...pixel]);
        expect(d3d9SplitStats()?.encodeErrors).toEqual({});
    } finally {
        resetD3D9SplitStreamForTests();
    }
});
