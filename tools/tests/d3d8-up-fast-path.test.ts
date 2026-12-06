import { afterEach, expect, test } from "bun:test";
import { registerFastPathD3D8Functions } from "../../src/worker/modules/d3d8/fast-path";
import { devices } from "../../src/worker/modules/d3d8/shared-state";

const flags = globalThis as { __d3d8UpFastPath?: boolean };
afterEach(() => { delete flags.__d3d8UpFastPath; devices.delete(0x500); });

function register() {
    const paths = new Map<string, (esp: number, view: DataView, mem: Uint8Array) => number | null>();
    registerFastPathD3D8Functions({ registerFastPath: (_dll: string, name: string, fn: any) => paths.set(name, fn) } as any);
    return paths;
}

test("UP draw and GetTransform fast paths register only with the switch and match the thunk contract", () => {
    expect(register().has("IDirect3DDevice8_DrawPrimitiveUP")).toBe(false);
    flags.__d3d8UpFastPath = true;
    const paths = register();
    const calls: number[][] = [];
    const m = new Float32Array(16).map((_, i) => i + 0.5);
    devices.set(0x500, { drawPrimitiveUP: (...a: number[]) => { calls.push(a); return 0; }, getTransform: () => m } as any);
    const mem = new Uint8Array(0x2000), view = new DataView(mem.buffer);
    const esp = 0x100;
    [0x500, 5, 2, 0x400, 20].forEach((v, i) => view.setUint32(esp + 4 + i * 4, v, true));
    expect(paths.get("IDirect3DDevice8_DrawPrimitiveUP")!(esp, view, mem)).toBe(0);
    expect(calls).toEqual([[5, 2, 0x400, 20]]);
    [0x500, 256, 0x800].forEach((v, i) => view.setUint32(esp + 4 + i * 4, v, true));
    expect(paths.get("IDirect3DDevice8_GetTransform")!(esp, view, mem)).toBe(0);
    expect(Array.from(new Float32Array(mem.buffer, 0x800, 16))).toEqual(Array.from(m));
    view.setUint32(esp + 12, esp, true);
    expect(paths.get("IDirect3DDevice8_GetTransform")!(esp, view, mem)).toBeNull();
});
