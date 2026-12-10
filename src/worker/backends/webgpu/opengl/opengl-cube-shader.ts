/** Derive a cube variant while leaving the established 2D module/layout untouched. */
export function cubeShaderCode(base: string, mask: number): string {
    let code = base.replace("@location(5) secondary: vec3f,", "@location(5) secondary: vec3f,\n    @location(6) cubeR: vec2f,")
        .replace("@location(4) secondary: vec3f,", "@location(4) secondary: vec3f,\n    @location(5) cubeR: vec2f,")
        .replace("out.fogCoord = input.fogDist;", "out.fogCoord = input.fogDist;\n    out.cubeR = input.cubeR;");
    for (let unit = 0; unit < 2; unit++) {
        if (!(mask & (1 << unit))) {
            if (mask & (4 << unit)) code = code.replace(`textureSample(tex${unit}, samp${unit}, input.uv${unit})`,
                `textureSample(tex${unit}, samp${unit}, input.uv${unit} / input.cubeR.${unit ? "y" : "x"})`);
            continue;
        }
        code = code.replace(`var tex${unit}: texture_2d<f32>;`, `var tex${unit}: texture_cube<f32>;`)
            .replace(`textureSample(tex${unit}, samp${unit}, input.uv${unit})`,
                `textureSample(tex${unit}, samp${unit}, vec3f(input.uv${unit}, input.cubeR.${unit ? "y" : "x"}))`);
    }
    return code;
}
