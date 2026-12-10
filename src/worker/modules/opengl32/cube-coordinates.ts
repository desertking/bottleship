import { VERT_FLOATS, type OpenGLContext, type GLVertexArena } from "./context";

/** Capture only the missing R components; S/T retain the unchanged 18-float layout. */
export function captureCubeDirection(ctx: OpenGLContext, vertex: number): void {
    if (!ctx.textureUnits.some(unit => unit.enabledCube)) return;
    setImmediateCubeDirection(ctx, vertex, ctx.currentTexCoord[0][2], ctx.currentTexCoord[1][2]);
}

export function setImmediateCubeDirection(ctx: OpenGLContext, vertex: number, r0: number, r1: number): void {
    let data = ctx.immediateCubeDirections;
    const needed = (vertex + 1) * 2;
    if (!data || data.length < needed) {
        const next = new Float32Array(Math.max(needed, data ? data.length * 2 : 256));
        if (data) next.set(data);
        ctx.immediateCubeDirections = data = next;
    }
    data[vertex * 2] = r0;
    data[vertex * 2 + 1] = r1;
}

/** Same primitive ordering as assembleFlatVerts; this pass exists only for cubes. */
export function appendCubeDirections(arena: GLVertexArena, source: Float32Array, count: number,
    mode: number, floatOffset: number, indexedQuads = false): void {
    const indices: number[] = [];
    if (indexedQuads) for (let i = 0; i < count; i++) indices.push(i);
    else if (mode === 4) for (let i = 0; i + 2 < count; i += 3) indices.push(i, i + 1, i + 2);
    else if (mode === 5) for (let i = 0; i + 2 < count; i++) indices.push(i + (i & 1), i + 1 - (i & 1), i + 2);
    else if (mode === 6 || mode === 9) for (let i = 1; i + 1 < count; i++) indices.push(0, i, i + 1);
    else if (mode === 7) for (let i = 0; i + 3 < count; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
    else if (mode === 8) for (let i = 0; i + 3 < count; i += 2) indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    else for (let i = 0; i < count; i++) indices.push(i);
    const offset = floatOffset / VERT_FLOATS * 2, needed = offset + indices.length * 2;
    let data = arena.cubeDirections;
    if (!data || data.length < needed) {
        const next = new Float32Array(Math.max(needed, data ? data.length * 2 : 256));
        if (data) next.set(data);
        arena.cubeDirections = data = next;
    }
    for (let i = 0; i < indices.length; i++) {
        data[offset + i * 2] = source[indices[i] * 2];
        data[offset + i * 2 + 1] = source[indices[i] * 2 + 1];
    }
}
