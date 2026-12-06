import { LIGHTING_HEADER_VECTORS, LIGHT_VECTORS, MATERIAL_VECTORS } from "../../../modules/opengl32/lighting";

export const lightingShaderCode = `
struct LitVertexIn {
    @location(0) pos: vec4f,
    @location(1) color: vec4f,
    @location(2) uv0: vec2f,
    @location(3) uv1: vec2f,
    @location(4) normal: vec3f,
    @location(5) lighting: vec3f,
};

@group(1) @binding(0) var<storage, read> lightingData: array<vec4f>;

fn lightMatrix(index: u32) -> mat4x4f {
    return mat4x4f(lightingData[index], lightingData[index + 1u],
                   lightingData[index + 2u], lightingData[index + 3u]);
}

fn lightUnit(v: vec3f) -> vec3f {
    let magnitude = length(v);
    if (magnitude == 0.0) { return vec3f(0.0); }
    return v / magnitude;
}

fn lightPower(base: f32, exponent: f32) -> f32 {
    if (exponent == 0.0) { return 1.0; }
    if (base == 0.0) { return 0.0; }
    return pow(base, exponent);
}

fn shadeLit(input: LitVertexIn, state: u32, color: vec4f) -> VertexOut {
    let options = lightingData[state + 12u];
    let materialOptions = lightingData[state + 13u];
    let back = input.lighting.y != 0.0;
    let track = u32(select(materialOptions.x, materialOptions.y, back));
    let lightCount = u32(options.w);
    let lights = state + ${LIGHTING_HEADER_VECTORS}u;
    let material = lights + lightCount * ${LIGHT_VECTORS}u +
        (2u * min(u32(input.lighting.x), u32(materialOptions.z)) + u32(back)) * ${MATERIAL_VECTORS}u;
    let ambient = select(lightingData[material].rgb, color.rgb, (track & 1u) != 0u);
    let diffuse = select(lightingData[material + 1u], color, (track & 2u) != 0u);
    let specular = select(lightingData[material + 2u].rgb, color.rgb, (track & 4u) != 0u);
    let emission = select(lightingData[material + 3u].rgb, color.rgb, (track & 8u) != 0u);
    let shininess = lightingData[material + 4u].x;

    let normalMatrix = mat3x3f(lightingData[state + 8u].xyz, lightingData[state + 9u].xyz,
                               lightingData[state + 10u].xyz);
    var normal = (normalMatrix * input.normal) * select(1.0, -1.0, back);
    if (options.x != 0.0) { normal = lightUnit(normal); }

    var eye = vec4f(0.0);
    if (materialOptions.w != 0.0 || uniforms.fogEnabled != 0u) {
        eye = lightMatrix(state + 4u) * input.pos;
    }
    var eyePosition = eye.xyz;
    if (eye.w != 0.0) { eyePosition /= eye.w; }
    var viewer = vec3f(0.0, 0.0, 1.0);
    if (options.y != 0.0) { viewer = lightUnit(-eyePosition); }

    var primary = emission + ambient * lightingData[state + 11u].rgb;
    var highlight = vec3f(0.0);
    for (var k = 0u; k < lightCount; k++) {
        let index = lights + k * ${LIGHT_VECTORS}u;
        let position = lightingData[index];
        let spot = lightingData[index + 4u];
        let attenuation = lightingData[index + 5u];
        var light = position.xyz;
        var weight = 1.0;
        if (position.w != 0.0) {
            let delta = light - eyePosition;
            let distance = length(delta);
            light = vec3f(0.0);
            if (distance != 0.0) { light = delta / distance; }
            let denominator = attenuation.x + attenuation.y * distance + attenuation.z * distance * distance;
            if (denominator > 0.0) { weight = 1.0 / denominator; }
        }
        if (spot.w >= -1.0) {
            let cosine = -dot(light, spot.xyz);
            if (cosine < spot.w) { continue; }
            weight *= lightPower(max(0.0, cosine), attenuation.w);
        }
        let facing = dot(normal, light);
        primary += weight * (ambient * lightingData[index + 1u].rgb +
                             diffuse.rgb * lightingData[index + 2u].rgb * max(0.0, facing));
        if (facing > 0.0 && any(specular != vec3f(0.0))) {
            let halfAngle = max(0.0, dot(normal, lightUnit(light + viewer)));
            let power = weight * lightPower(halfAngle, shininess);
            highlight += specular * lightingData[index + 3u].rgb * power;
        }
    }

    var out: VertexOut;
    out.position = remapClipZ(lightMatrix(state) * input.pos);
    out.uv0 = input.uv0;
    out.uv1 = input.uv1;
    out.fogCoord = abs(eye.z);
    if (options.z == 0.0) {
        primary += highlight;
        highlight = vec3f(0.0);
    }
    out.color = clamp(vec4f(primary, diffuse.a), vec4f(0.0), vec4f(1.0));
    out.secondary = clamp(highlight, vec3f(0.0), vec3f(1.0));
    return out;
}
@vertex
fn vs_lit(input: LitVertexIn) -> VertexOut {
    return shadeLit(input, u32(input.lighting.z), input.color);
}

@vertex
fn vs_list(@location(0) pos: vec4f, @location(2) uv0: vec2f, @location(3) uv1: vec2f,
           @location(4) normal: vec3f, @location(5) state: u32) -> VertexOut {
    let options = lightingData[state + 13u];
    if (options.z < 0.0) {
        var out: VertexOut;
        out.position = remapClipZ(lightMatrix(state) * pos);
        out.color = clamp(lightingData[state + 11u], vec4f(0.0), vec4f(1.0));
        out.uv0 = uv0;
        out.uv1 = uv1;
        out.secondary = vec3f(0.0);
        out.fogCoord = 0.0;
        if (uniforms.fogEnabled != 0u) {
            out.fogCoord = abs((lightMatrix(state + 4u) * pos).z);
        }
        return out;
    }
    let colorIndex = state + ${LIGHTING_HEADER_VECTORS}u +
        u32(lightingData[state + 12u].w) * ${LIGHT_VECTORS}u + 2u * ${MATERIAL_VECTORS}u;
    let color = lightingData[colorIndex];
    return shadeLit(LitVertexIn(pos, color, uv0, uv1, normal, vec3f(0.0)), state, color);
}
`;
