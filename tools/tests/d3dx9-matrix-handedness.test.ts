import { beforeEach, expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { FastPathImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";
import { createMathExports } from "../../src/worker/modules/d3dx9/math";

let mem: Uint8Array;
let view: DataView;
const math = createMathExports();
const OUT = 0x100, EYE = 0x200, AT = 0x210, UP = 0x220;
const bits = (x: number) => { const v = new DataView(new ArrayBuffer(4)); v.setFloat32(0, x, true); return v.getUint32(0, true); };
const vec = (addr: number, x: number, y: number, z: number) => { view.setFloat32(addr, x, true); view.setFloat32(addr + 4, y, true); view.setFloat32(addr + 8, z, true); };
const matrix = () => Array.from({ length: 16 }, (_, i) => Math.round(view.getFloat32(OUT + i * 4, true) * 1e6) / 1e6 + 0);

beforeEach(() => {
    mem = new Uint8Array(0x1000);
    view = new DataView(mem.buffer);
    Mem.bind(() => mem, (a, s) => a >= 0 && a + s <= mem.length);
});

test("LookAtLH looks down +z from a camera behind the origin", () => {
    vec(EYE, 0, 0, -5); vec(AT, 0, 0, 0); vec(UP, 0, 1, 0);
    expect(math["D3DXMatrixLookAtLH"]!({} as never, mem, [OUT, EYE, AT, UP])).toBe(OUT);
    expect(matrix()).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]);
});

test("LookAtRH looks down -z from a camera in front of the origin", () => {
    vec(EYE, 0, 0, 5); vec(AT, 0, 0, 0); vec(UP, 0, 1, 0);
    expect(math["D3DXMatrixLookAtRH"]!({} as never, mem, [OUT, EYE, AT, UP])).toBe(OUT);
    expect(matrix()).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1]);
});

test("Ortho maps depth to [0,1] with the handedness sign", () => {
    math["D3DXMatrixOrthoLH"]!({} as never, mem, [OUT, bits(4), bits(2), bits(1), bits(3)]);
    expect(matrix()).toEqual([0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.5, 0, 0, 0, -0.5, 1]);
    math["D3DXMatrixOrthoRH"]!({} as never, mem, [OUT, bits(4), bits(2), bits(1), bits(3)]);
    expect(matrix()).toEqual([0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.5, 0, 0, 0, -0.5, 1]);
    math["D3DXMatrixOrthoOffCenterLH"]!({} as never, mem, [OUT, bits(0), bits(640), bits(480), bits(0), bits(0), bits(1)]);
    expect(matrix()).toEqual([0.003125, 0, 0, 0, 0, -0.004167, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1]);
});

test("MatrixInverse inverts a translate-scale and reports the determinant", () => {
    const M = 0x300, DET = 0x380;
    const src = [2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1, 0, 3, -2, 5, 1];
    src.forEach((v, i) => view.setFloat32(M + i * 4, v, true));
    expect(math["D3DXMatrixInverse"]!({} as never, mem, [OUT, DET, M])).toBe(OUT);
    expect(matrix()).toEqual([0.5, 0, 0, 0, 0, 0.25, 0, 0, 0, 0, 1, 0, -1.5, 0.5, -5, 1]);
    expect(view.getFloat32(DET, true)).toBe(8);
    for (let i = 0; i < 16; i++) view.setFloat32(M + i * 4, 0, true);
    expect(math["D3DXMatrixInverse"]!({} as never, mem, [OUT, 0, M])).toBe(0);
});

test("MatrixTranspose supports overwriting its input", () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
    input.forEach((value, i) => view.setFloat32(OUT + i * 4, value, true));

    expect(math["D3DXMatrixTranspose"]!({} as never, mem, [OUT, OUT])).toBe(OUT);
    expect(matrix()).toEqual([1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15, 4, 8, 12, 16]);
});

test("MatrixMultiplyTranspose transposes the ordered product and permits output aliasing", () => {
    const translation = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, -2, 5, 1];
    const scale = [2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1];
    const right = 0x300;
    translation.forEach((value, i) => view.setFloat32(OUT + i * 4, value, true));
    scale.forEach((value, i) => view.setFloat32(right + i * 4, value, true));

    expect(math["D3DXMatrixMultiplyTranspose"]!({} as never, mem, [OUT, OUT, right])).toBe(OUT);
    expect(matrix()).toEqual([2, 0, 0, 6, 0, 4, 0, -8, 0, 0, 3, 15, 0, 0, 0, 1]);
});

test("X and Z rotation use the D3DX row-vector signs", () => {
    expect(math["D3DXMatrixRotationX"]!({} as never, mem, [OUT, bits(Math.PI / 2)])).toBe(OUT);
    expect(matrix()).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
    expect(math["D3DXMatrixRotationZ"]!({} as never, mem, [OUT, bits(Math.PI / 2)])).toBe(OUT);
    expect(matrix()).toEqual([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

test("matrix scaling writes the signed scales into a complete affine matrix", () => {
    expect(math["D3DXMatrixScaling"]!({} as never, mem, [OUT, bits(-2), bits(0.5), bits(0)])).toBe(OUT);
    expect(matrix()).toEqual([-2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
});

test("plane normalization in place divides the distance by the normal length", () => {
    vec(OUT, 3, 0, 4); view.setFloat32(OUT + 12, 10, true);
    expect(math["D3DXPlaneNormalize"]!({} as never, mem, [OUT, OUT])).toBe(OUT);
    expect(matrix().slice(0, 4)).toEqual([0.6, 0, 0.8, 2]);
    vec(OUT, 0, 0, 0); view.setFloat32(OUT + 12, 10, true);
    expect(math["D3DXPlaneNormalize"]!({} as never, mem, [OUT, OUT])).toBe(OUT);
    expect(matrix().slice(0, 4)).toEqual([0, 0, 0, 0]);
});

test("quaternion rotation and normal transformation agree with D3DX row vectors", () => {
    vec(EYE, 0, Math.SQRT1_2, 0); view.setFloat32(EYE + 12, Math.SQRT1_2, true);
    expect(math["D3DXMatrixRotationQuaternion"]!({} as never, mem, [OUT, EYE])).toBe(OUT);
    expect(matrix()).toEqual([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
    vec(AT, 1, 0, 0);
    vec(OUT + 48, 12, 4, 8);
    expect(math["D3DXVec3TransformNormal"]!({} as never, mem, [AT, AT, OUT])).toBe(AT);
    const normal = [0, 4, 8].map(off => Math.round(view.getFloat32(AT + off, true)) + 0);
    expect(normal).toEqual([0, 0, -1]);
});

test("FVF vertex size includes a blended position and per-stage coordinate sizes", () => {
    const size = (fvf: number) => math["D3DXGetFVFVertexSize"]!({} as never, mem, [fvf]);
    expect(size(0)).toBe(0);
    expect(size(0x10)).toBe(12);
    expect(size(0x000e | 0x1000 | 0x10 | 0x40 | 0x200 | 0x10000 | 0xc0000)).toBe(64);
    expect(size(0x4002)).toBe(16);
});

test("the matrix fast path supports output aliasing and declines writes across the return address", () => {
    const stack = 0x800;
    const right = 0x300;
    const translation = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, -2, 5, 1];
    const scale = [2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1];
    const handlers = new Map<string, FastPathImplementation>();
    createMathExports({
        registerFastPath(dll, name, handler) {
            expect(dll).toBe("d3dx9");
            handlers.set(name, handler);
        },
    });
    const fastMultiply = handlers.get("D3DXMatrixMultiply")!;
    const words = new Uint32Array(mem.buffer);
    translation.forEach((value, i) => view.setFloat32(OUT + i * 4, value, true));
    scale.forEach((value, i) => view.setFloat32(right + i * 4, value, true));
    [0x10000, OUT, OUT, right].forEach((value, i) => view.setUint32(stack + i * 4, value, true));

    expect(fastMultiply(stack, view, mem, words, null)).toBe(OUT);
    expect(matrix()).toEqual([2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 3, 0, 6, -8, 15, 1]);

    view.setUint32(stack + 4, stack - 32, true);
    expect(fastMultiply(stack, view, mem, words, null)).toBeNull();
    expect(view.getUint32(stack, true)).toBe(0x10000);
});

test("MatrixMultiply retains scalar rounding and signed zero with overlapping matrices", () => {
    let seed = 2318;
    const next = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return Math.fround((seed / 2147483648 - 1) * 2 ** (seed % 120 - 60));
    };
    for (let n = 0; n < 1024; n++) {
        const a = Float32Array.from({ length: 16 }, () => n ? next() : -0);
        const b = Float32Array.from({ length: 16 }, () => n ? next() : 1);
        const expected = new Float32Array(16);
        for (let i = 0; i < 16; i++) {
            let sum = 0;
            for (let k = 0; k < 4; k++) sum += a[(i & 12) + k] * b[4 * k + (i & 3)];
            expected[i] = sum;
        }
        const output = [OUT, EYE, EYE + 4, EYE + 64][n % 4];
        mem.set(new Uint8Array(a.buffer), EYE);
        mem.set(new Uint8Array(b.buffer), EYE + 64);
        expect(math["D3DXMatrixMultiply"]!({} as never, mem, [output, EYE, EYE + 64])).toBe(output);
        expect(mem.slice(output, output + 64)).toEqual(new Uint8Array(expected.buffer));
    }
});
