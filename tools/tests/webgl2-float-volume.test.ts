import { expect, test } from "bun:test";
import { createTranslator } from "../../src/worker/backends/webgl2/shaders";
import { half, packTexels, readbackTexels, sampler, Texture } from "../../src/worker/backends/webgl2/resources";
import { recordPass, type Pipeline } from "../../src/worker/backends/webgl2/render";

const constants: Record<string, number> = {
    RGBA8: 1, RGBA: 2, UNSIGNED_BYTE: 3, SRGB8_ALPHA8: 4, RGBA16F: 5, HALF_FLOAT: 6, RGBA32F: 7, FLOAT: 8, R32F: 9, RED: 10, R8: 11,
    R16UI: 12, RED_INTEGER: 13, UNSIGNED_SHORT: 14, R32UI: 15, UNSIGNED_INT: 16, RG8: 17, RG: 18, DEPTH_COMPONENT16: 19,
    DEPTH_COMPONENT: 20, DEPTH_COMPONENT24: 21, DEPTH_COMPONENT32F: 22, DEPTH24_STENCIL8: 23, DEPTH_STENCIL: 24, UNSIGNED_INT_24_8: 25,
    RGBA_INTEGER: 26, TEXTURE_3D: 27, TEXTURE_2D: 28, TEXTURE_CUBE_MAP: 29, TEXTURE_2D_ARRAY: 30, LINEAR: 31, NEAREST: 32,
    LINEAR_MIPMAP_LINEAR: 33, NEAREST_MIPMAP_LINEAR: 34, LINEAR_MIPMAP_NEAREST: 35, NEAREST_MIPMAP_NEAREST: 36,
};

function fakeGL(extensions: string[]) {
    const calls: string[] = [];
    let next = 1;
    const gl = new Proxy({} as WebGL2RenderingContext, {
        get: (_, key: string) => {
            if (key in constants) return constants[key];
            if (key === "getExtension") return (name: string) => extensions.includes(name) ? {} : null;
            if (key.startsWith("create")) return () => ({ id: next++ });
            return (...args: unknown[]) => { calls.push(key + ":" + args.length); };
        },
    });
    return { gl, calls };
}

test("volume samplers translate to sampler3D", async () => {
    const binary = await Bun.file(new URL("../../public/webgl2-shaders.wasm", import.meta.url)).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(binary, {});
    const translate = createTranslator(instance);
    const info = translate(`
        @group(0) @binding(0) var volume: texture_3d<f32>;
        @group(0) @binding(1) var filtering: sampler;
        @fragment fn shade(@location(0) uvw: vec3f) -> @location(0) vec4f {
            return textureSample(volume, filtering, uvw) + textureSampleLevel(volume, filtering, uvw, 1.0);
        }`, "shade", false);
    expect(info.code).toContain("uniform highp sampler3D");
    expect(info.textures[0].slice(1)).toEqual([[0, 0], [0, 1]]);
});

test("float colour reads pack into the WebGPU layout of the target format", () => {
    const { gl } = fakeGL([]);
    const r32 = new Texture(gl, { size: [2, 1], format: "r32float", usage: 17 });
    const read = readbackTexels(gl, r32, 2);
    expect([read.format, read.type, read.texels.constructor]).toEqual([gl.RGBA, gl.FLOAT, Float32Array]);
    read.texels.set([0.25, 9, 9, 1, -3.5, 9, 9, 1]);
    const out = new DataView(packTexels(gl, r32, read.texels, 2, 1, 256).buffer);
    expect([out.getFloat32(0, true), out.getFloat32(4, true), out.byteLength]).toEqual([0.25, -3.5, 8]);
    const rgba16 = new Texture(gl, { size: [1, 2], format: "rgba16float", usage: 17 });
    const packed = new DataView(packTexels(gl, rgba16, [1, -2.5, 0.5, 0, 65504, 0, 0, 1], 1, 2, 16).buffer);
    expect([0, 2, 4, 6, 16, 22].map(at => packed.getUint16(at, true))).toEqual([0x3c00, 0xc100, 0x3800, 0, 0x7bff, 0x3c00]);
    const r8 = new Texture(gl, { size: [2, 1], format: "r8unorm", usage: 17 });
    expect([...packTexels(gl, r8, [7, 1, 2, 3, 200, 4, 5, 6], 2, 1)]).toEqual([7, 200]);
    const r32u = new Texture(gl, { size: [1, 1], format: "r32uint", usage: 17 });
    expect(readbackTexels(gl, r32u, 1).format).toBe(gl.RGBA_INTEGER);
    expect(half(0.1)).toBe(0x2e66);
    expect(half(70000)).toBe(0x7c00);
});

test("a 32-bit float texture under a linear sampler fails the open scope without OES_texture_float_linear", () => {
    for (const [extensions, expected] of [[[], 1], [["OES_texture_float_linear"], 0]] as const) {
        const { gl } = fakeGL([...extensions]);
        const texture = new Texture(gl, { size: [4, 4], format: "r32float", usage: 4 });
        expect(texture.unfilterable).toBe(expected === 1);
        const failures: string[] = [];
        for (const filter of ["linear", "nearest"] as const) {
            const view = texture.createView();
            const s = sampler(gl, { minFilter: filter, magFilter: filter });
            const pipeline = {
                linked: { program: {}, blocks: [], images: [{ key: [0, 0], sampler: [0, 1], location: {} }] },
                configureColor: () => {}, vertex: { buffers: [] },
            } as unknown as Pipeline;
            const commands: (() => void)[] = [];
            const target = { texture: { width: 4, height: 4, face: () => 0, format: "rgba8unorm" }, mipLevel: 0 };
            const pass = recordPass(gl, () => { throw Error(); }, { colorAttachments: [{ view: target, loadOp: "load" }] } as never, commands, () => {},
                message => failures.push(filter + ": " + message));
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, { layout: {}, entries: [{ binding: 0, resource: view }, { binding: 1, resource: s }] } as never);
            pass.draw(3);
            pass.end();
            for (const command of commands) command();
        }
        expect(failures).toEqual(expected ? ["linear: WebGL2 cannot filter r32float linearly"] : []);
    }
});
