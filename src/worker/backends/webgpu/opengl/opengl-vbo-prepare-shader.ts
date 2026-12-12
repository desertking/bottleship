export const glVboPrepareShader = `
struct Draw {
    position: vec4<u32>,
    color: vec4<u32>,
    tex0: vec4<u32>,
    tex1: vec4<u32>,
    range: vec4<u32>,
    currentColor: vec4<f32>,
    planes: array<vec4<f32>, 8>,
    currentNormal: vec4<f32>,
    currentTexCoord: array<vec4<f32>, 2>,
}

@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read> clipPositions: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> draws: array<Draw>;
@group(0) @binding(3) var<storage, read> groups: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read_write> vertices: array<f32>;
@group(0) @binding(5) var<storage, read_write> directions: array<vec2<f32>>;

fn readPosition(arraySource: vec4<u32>, vertex: u32) -> vec4<f32> {
    let address = arraySource.x + vertex * arraySource.y;
    var position = vec4<f32>(vec3<f32>(bitcast<f32>(source[address]),
        bitcast<f32>(source[address + 1u]), bitcast<f32>(source[address + 2u])), 1.0);
    if arraySource.z == 4u { position.w = bitcast<f32>(source[address + 3u]); }
    return position;
}

fn readColor(arraySource: vec4<u32>, vertex: u32, current: vec4<f32>) -> vec4<f32> {
    if arraySource.z == 0u { return current; }
    return unpack4x8unorm(source[arraySource.x + vertex * arraySource.y]);
}

fn readTexCoord(arraySource: vec4<u32>, vertex: u32, current: vec4<f32>) -> vec4<f32> {
    if arraySource.z == 0u { return current; }
    var coordinate = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    if arraySource.z > 0u {
        let address = arraySource.x + vertex * arraySource.y;
        coordinate.x = bitcast<f32>(source[address]);
        coordinate.y = bitcast<f32>(source[address + 1u]);
        if arraySource.z >= 3u { coordinate.z = bitcast<f32>(source[address + 2u]); }
        if arraySource.z == 4u { coordinate.w = bitcast<f32>(source[address + 3u]); }
    }
    return coordinate;
}

fn texGen(coordinate: vec4<f32>, position: vec4<f32>, draw: u32, unit: u32, bits: u32) -> vec4<f32> {
    var result = coordinate;
    let base = unit * 4u;
    if (bits & 4u) != 0u { result.x = dot(draws[draw].planes[base], position); }
    if (bits & 8u) != 0u { result.y = dot(draws[draw].planes[base + 1u], position); }
    if (bits & 16u) != 0u { result.z = dot(draws[draw].planes[base + 2u], position); }
    if (bits & 32u) != 0u { result.w = dot(draws[draw].planes[base + 3u], position); }
    return result;
}

fn direction(coordinate: vec4<f32>, bits: u32) -> f32 {
    if (bits & 2u) != 0u { return coordinate.z; }
    if (bits & 64u) != 0u { return coordinate.w; }
    return 0.0;
}

@compute @workgroup_size(64)
fn prepare(@builtin(workgroup_id) workgroup: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
    let group = groups[workgroup.x];
    let draw = group.x;
    let local = group.y + lane;
    let range = draws[draw].range;
    if local >= range.y { return; }
    let outputVertex = range.x + local;
    let base = outputVertex * 18u;
    let position = readPosition(draws[draw].position, local);
    let color = readColor(draws[draw].color, local, draws[draw].currentColor);
    let t0 = texGen(readTexCoord(draws[draw].tex0, local, draws[draw].currentTexCoord[0]), position, draw, 0u, range.z);
    let t1 = texGen(readTexCoord(draws[draw].tex1, local, draws[draw].currentTexCoord[1]), position, draw, 1u, range.w);
    let clip = clipPositions[draws[draw].position.w + local];
    vertices[base] = clip.x;
    vertices[base + 1u] = clip.y;
    vertices[base + 2u] = clip.z;
    vertices[base + 3u] = clip.w;
    vertices[base + 4u] = color.r;
    vertices[base + 5u] = color.g;
    vertices[base + 6u] = color.b;
    vertices[base + 7u] = color.a;
    let normal = draws[draw].currentNormal;
    vertices[base + 8u] = normal.x;
    vertices[base + 9u] = normal.y;
    vertices[base + 10u] = normal.z;
    vertices[base + 11u] = t0.x;
    vertices[base + 12u] = t0.y;
    vertices[base + 13u] = t1.x;
    vertices[base + 14u] = t1.y;
    vertices[base + 15u] = 0.0;
    vertices[base + 16u] = 0.0;
    vertices[base + 17u] = 0.0;
    directions[outputVertex] = vec2<f32>(direction(t0, range.z), direction(t1, range.w));
}
`;
