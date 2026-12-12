/** Third fixed-function stage for the private three-unit probe. */
export function thirdTextureShaderCode(base: string): string {
    return base
        .replace("envColor1: vec4f,", `envColor1: vec4f,
    texEnv2: u32,
    comb2Rgb: u32,
    comb2Alpha: u32,
    texFormat2: u32,
    envColor2: vec4f,`)
        .replace("@location(5) secondary: vec3f,", "@location(5) secondary: vec3f,\n    @location(7) stq2: vec3f,")
        .replace("@location(4) secondary: vec3f,", "@location(4) secondary: vec3f,\n    @location(6) stq2: vec3f,")
        .replace("// ---- ARB/EXT_texture_env_combine ----", `
@group(0) @binding(5) var samp2: sampler;
@group(0) @binding(6) var tex2: texture_2d<f32>;
// ---- ARB/EXT_texture_env_combine ----`)
        .replace("out.fogCoord = input.fogDist;", "out.fogCoord = input.fogDist;\n    out.stq2 = input.stq2;")
        .replace("    // Separate specular", `    let t2 = textureSample(tex2, samp2, input.stq2.xy / input.stq2.z);
    color = applyTexEnv(uniforms.texEnv2, color, t2, primary,
                        uniforms.comb2Rgb, uniforms.comb2Alpha, uniforms.envColor2, uniforms.texFormat2);

    // Separate specular`);
}
