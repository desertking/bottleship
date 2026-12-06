import { expect, test } from "bun:test";
import { D3D9Device } from "../../src/worker/backends/webgpu/d3d9/d3d9-device";

test("sampling a depth-stencil target uses a cached depth-only view", () => {
    const attachment = { aspect: "all" };
    const sampled = { aspect: "depth-only" };
    const created: GPUTextureViewDescriptor[] = [];
    const gpuTexture = {
        format: "depth24plus-stencil8",
        createView(descriptor: GPUTextureViewDescriptor) {
            created.push(descriptor);
            return sampled;
        },
    };
    const device = Object.assign(Object.create(D3D9Device.prototype), {
        stateTracker: { getTexture: () => 1 },
        textures: {
            getFormat: () => 75,
            isCubeMap: () => false,
            getGpuTexture: () => gpuTexture,
            getView: () => attachment,
        },
        ensureTexture: () => {},
        isTextureConflictingWithActiveRt: () => false,
        isVolumeIndex: () => false,
        samplerSpecForStage: () => ({ srgbTexture: false }),
        depthSamplingViews: new WeakMap(),
    });
    expect(device.resolveFragmentStageView(0, null, 0, 0)).toBeNull();
    expect(device.resolveFragmentStageView(0, {}, 0, 0)).toBe(sampled);
    expect(device.resolveFragmentStageView(0, {}, 0, 0)).toBe(sampled);
    expect(created).toEqual([{ aspect: "depth-only" }]);
    expect(device.textures.getView(1)).toBe(attachment);
});
