import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { D3D9_DMAP_SAMPLER, D3D9_FFP_STAGE_COUNT, D3D9_VERTEX_TEXTURE_SAMPLER_BASE } from "../../src/worker/backends/webgpu/d3d9/d3d9-state-tracker";
import { registerD3D9ExInheritedFastPaths, registerFastPathD3D9Functions } from "../../src/worker/modules/d3d9/fast-path";
import { createStateExports } from "../../src/worker/modules/d3d9/state";
import { devices } from "../../src/worker/modules/d3d9/shared-state";
import { preserveMemBinding } from "./helpers/scoped-process-state";

preserveMemBinding();

test("D3D9 and D3D9Ex state getters match the full thunk", () => {
    const device = 0x2a;
    const esp = 0x40;
    const writable = 0x100;
    const readOnly = 0x180;
    const memory = new Uint8Array(0x1000);
    const view = new DataView(memory.buffer);
    Mem.bind(() => memory, (address, size, perms) =>
        address + size <= memory.length && !(perms.includes("w") && address === readOnly));
    devices.set(device, {
        getTextureStageState: (stage: number, type: number) => 0xdead0000 + stage * 256 + type,
        getRenderState: (state: number) => 0xbeef0000 + state,
        getSamplerState: (sampler: number, type: number) => 0xcafe0000 + sampler * 256 + type,
    } as never);
    try {
        const paths = new Map<string, (esp: number, view: DataView) => number>();
        const dispatcher = {
            registerFastPath(_dll: string, name: string, impl: (esp: number, view: DataView) => number) {
                paths.set(name, impl);
            },
        } as never;
        registerFastPathD3D9Functions(dispatcher);
        registerD3D9ExInheritedFastPaths(dispatcher);
        const exports = createStateExports();
        const calls = {
            GetTextureStageState: [
                [device, 1, 3, writable],
                [device, 7, 17, writable + 1],
                [0xbeef, 1, 3, writable],
                [device, D3D9_FFP_STAGE_COUNT, 3, writable],
                [device, 0xffffffff, 3, writable],
                [device, 1, 3, readOnly],
                [device, 1, 3, 0],
                [device, 1, 3, memory.length - 3],
            ],
            GetRenderState: [
                [device, 7, writable],
                [device, 0xffffffff, writable],
                [0xbeef, 7, writable],
                [device, 7, readOnly],
                [device, 7, 0],
                [device, 7, memory.length - 3],
            ],
            GetSamplerState: [
                [device, 2, 3, writable],
                [device, D3D9_DMAP_SAMPLER, 3, writable],
                [device, D3D9_VERTEX_TEXTURE_SAMPLER_BASE, 17, writable + 1],
                [device, 0xffffffff, 3, writable],
                [device, 2, 3, readOnly],
                [device, 2, 3, 0],
            ],
        };
        for (const [method, cases] of Object.entries(calls)) {
            const slow = exports["IDirect3DDevice9_" + method]!;
            for (const prefix of ["IDirect3DDevice9", "IDirect3DDevice9Ex"]) {
                const fast = paths.get(prefix + "_" + method);
                expect(fast).toBeDefined();
                for (const args of cases) {
                    args.forEach((value, i) => view.setUint32(esp + 4 + i * 4, value, true));
                    memory.fill(0x33, 0x100);
                    const expected = slow(null, memory, args);
                    const expectedBytes = memory.slice(0x100);
                    memory.fill(0x33, 0x100);
                    expect(fast!(esp, view)).toBe(expected);
                    expect(memory.subarray(0x100)).toEqual(expectedBytes);
                }
            }
        }
    } finally {
        devices.delete(device);
    }
});
