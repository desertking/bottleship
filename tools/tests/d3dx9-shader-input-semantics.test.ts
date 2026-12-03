import { beforeEach, expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { assembleShader } from "../../src/worker/modules/d3dx9/shader-asm";
import { createShaderExports } from "../../src/worker/modules/d3dx9/shaders";

const memory = new Uint8Array(4096);
const view = new DataView(memory.buffer);
const shader = 0x300, output = 0x700, count = 0x780;
const reflect = createShaderExports({} as never).D3DXGetShaderInputSemantics!;

beforeEach(() => {
    memory.fill(0);
    Mem.bind(() => memory, (addr, size) => addr > 0 && addr + size <= memory.length);
});

function setShader(source: string): void {
    const tokens = assembleShader(source);
    memory.set(new Uint8Array(tokens.buffer), shader);
}

test("returns the declared VS 2.0 input usages in declaration order", () => {
    setShader("vs_2_0\ndcl_position v0\ndcl_texcoord1 v1\ndcl_normal v2\ndcl_tangent v3\ndcl_binormal v4\nmov oPos, v0\n");
    expect(reflect({} as never, memory, [shader, 0, count])).toBe(0);
    expect(view.getUint32(count, true)).toBe(5);
    expect(reflect({} as never, memory, [shader, output, 0])).toBe(0);
    expect(Array.from(new Uint32Array(memory.buffer, output, 10))).toEqual([
        0, 0, 5, 1, 3, 0, 6, 0, 7, 0,
    ]);
});

test("reads legacy pixel color and texture declarations", () => {
    setShader("ps_2_0\ndcl v0\ndcl t1.xy\nmov oC0, v0\n");
    expect(reflect({} as never, memory, [shader, output, count])).toBe(0);
    expect(view.getUint32(count, true)).toBe(2);
    expect(Array.from(new Uint32Array(memory.buffer, output, 4))).toEqual([10, 0, 5, 1]);
});

test("rejects a null pointer and an invalid shader header", () => {
    expect(reflect({} as never, memory, [0, output, count])).toBe(0x8876086c);
    expect(reflect({} as never, memory, [shader, output, count])).toBe(0x88760b59);
});
