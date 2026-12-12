import { VERT_FLOATS, textureStackForUnit, type OpenGLContext, type GLVertexArena, DF_PROJECTIVE0, DF_PROJECTIVE1 } from "./context";

/** The optional stream carries cube R or projective 2D Q, selected per draw. */
export function needsTextureSideband(ctx: OpenGLContext): boolean {
    return ctx.textureUnits.some((unit, i) => i < 2 && (unit.enabledCube || (unit.enabled2d &&
        (!!(unit.texGenMask & 8) || ctx.currentTexCoord[i][3] !== 1 ||
            (ctx.texCoordArrays[i].enabled && ctx.texCoordArrays[i].size === 4)))));
}

/** Capture only the missing R components; S/T retain the unchanged 18-float layout. */
export function captureCubeDirection(ctx: OpenGLContext, vertex: number): void {
    if (!needsTextureSideband(ctx)) return;
    setImmediateCubeDirection(ctx, vertex, ctx.currentTexCoord[0][2], ctx.currentTexCoord[1][2], ctx.currentTexCoord[0][3], ctx.currentTexCoord[1][3]);
}

export function setImmediateCubeDirection(ctx: OpenGLContext, vertex: number, r0: number, r1: number, q0 = 1, q1 = 1): void {
    let data = ctx.immediateCubeDirections;
    const needed = (vertex + 1) * 2;
    if (!data || data.length < needed) {
        const next = new Float32Array(Math.max(needed, data ? data.length * 2 : 256));
        if (data) next.set(data);
        ctx.immediateCubeDirections = data = next;
    }
    data[vertex * 2] = r0;
    data[vertex * 2 + 1] = r1;
    if (q0 !== 1 || q1 !== 1 || ctx.immediateCubeQ) {
        let q = ctx.immediateCubeQ;
        if (!q || q.length < needed) {
            const next = new Float32Array(Math.max(needed, q ? q.length * 2 : 256)).fill(1);
            if (q) next.set(q);
            ctx.immediateCubeQ = q = next;
        }
        q[vertex * 2] = q0; q[vertex * 2 + 1] = q1;
    }
}

export function reserveCubeDirections(arena: GLVertexArena, needed: number): Float32Array {
    let data = arena.cubeDirections;
    if (!data || data.length < needed) {
        const next = new Float32Array(Math.max(needed, data ? data.length * 2 : 256));
        if (data) next.set(data);
        arena.cubeDirections = data = next;
    }
    return data;
}

/** Copy cube R / projective Q in the same primitive order as assembleFlatVerts. */
export function appendCubeDirections(arena: GLVertexArena, source: Float32Array, count: number,
    mode: number, floatOffset: number, indexedQuads = false, sourceQ: Float32Array | null = null): void {
    // Triangle-list vertices already have their final order. Avoid constructing
    // and rereading an identity index array for every cube/projective draw.
    const indices: number[] | null = mode === 4 ? null : [];
    if (indices) {
        if (indexedQuads) for (let i = 0; i < count; i++) indices.push(i);
        else if (mode === 5) for (let i = 0; i + 2 < count; i++) indices.push(i + (i & 1), i + 1 - (i & 1), i + 2);
        else if (mode === 6 || mode === 9) for (let i = 1; i + 1 < count; i++) indices.push(0, i, i + 1);
        else if (mode === 7) for (let i = 0; i + 3 < count; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
        else if (mode === 8) for (let i = 0; i + 3 < count; i += 2) indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
        else for (let i = 0; i < count; i++) indices.push(i);
    }
    const outputCount = indices ? indices.length : indexedQuads ? count : Math.max(0, count - count % 3);
    const offset = floatOffset / VERT_FLOATS * 2, needed = offset + outputCount * 2;
    const data = reserveCubeDirections(arena, needed);
    let q = arena.cubeQ;
    if (sourceQ || q) {
        if (!q || q.length < needed) {
            const next = new Float32Array(Math.max(needed, q ? q.length * 2 : 256)).fill(1);
            if (q) next.set(q);
            arena.cubeQ = q = next;
        }
    }
    if (!indices) {
        for (let i = 0; i < outputCount; i++) {
            data[offset + i * 2] = source[i * 2];
            data[offset + i * 2 + 1] = source[i * 2 + 1];
            if (q) {
                q[offset + i * 2] = sourceQ?.[i * 2] ?? 1;
                q[offset + i * 2 + 1] = sourceQ?.[i * 2 + 1] ?? 1;
            }
        }
        return;
    }
    for (let i = 0; i < indices.length; i++) {
        data[offset + i * 2] = source[indices[i] * 2];
        data[offset + i * 2 + 1] = source[indices[i] * 2 + 1];
        if (q) {
            q[offset + i * 2] = sourceQ?.[indices[i] * 2] ?? 1;
            q[offset + i * 2 + 1] = sourceQ?.[indices[i] * 2 + 1] ?? 1;
        }
    }
}


/** Bake the active unit's homogeneous texture transform after TexGen, before the
 * optional R sideband crosses the renderer boundary. Q need not reach cube sampling:
 * scaling all three resulting direction components by Q cannot change the face. */
export function applyCubeTextureMatrices(ctx: OpenGLContext, offset: number, count: number): void {
    const arena = ctx.vertArena, directions = arena.cubeDirections;
    if (!directions) return;
    for (let unit = 0; unit < 2; unit++) {
        if (!ctx.textureUnits[unit].enabledCube) continue;
        const stack = textureStackForUnit(ctx, unit), m = stack.stack[stack.top];
        for (let vertex = 0; vertex < count; vertex++) {
            const base = offset + vertex * VERT_FLOATS, at = base / VERT_FLOATS * 2 + unit;
            const st = base + 11 + unit * 2;
            const s = arena.data[st], t = arena.data[st + 1], r = directions[at], q = arena.cubeQ?.[at] ?? 1;
            arena.data[st] = m[0] * s + m[4] * t + m[8] * r + m[12] * q;
            arena.data[st + 1] = m[1] * s + m[5] * t + m[9] * r + m[13] * q;
            directions[at] = m[2] * s + m[6] * t + m[10] * r + m[14] * q;
        }
    }
}

/** TexGen Q must be retained until fragment interpolation, never divided at vertices. */
export function prepareGeneratedQ(ctx: OpenGLContext, offset: number, count: number): void {
    if (!ctx.textureUnits.some((unit, i) => i < 2 && (unit.enabled2d || unit.enabledCube) && (unit.texGenMask & 8))) return;
    const arena = ctx.vertArena, needed = (offset / VERT_FLOATS + count) * 2;
    if (!arena.cubeQ || arena.cubeQ.length < needed) {
        const next = new Float32Array(Math.max(needed, arena.cubeQ ? arena.cubeQ.length * 2 : 256)).fill(1);
        if (arena.cubeQ) next.set(arena.cubeQ);
        arena.cubeQ = next;
    }
    // Arena storage is frame-local, but ranges may follow a previous Q-generating draw.
    for (let unit = 0; unit < 2; unit++) {
        if (!(ctx.textureUnits[unit].texGenMask & 8)) continue;
        for (let i = 0; i < count; i++) arena.cubeQ[(offset / VERT_FLOATS + i) * 2 + unit] = 1;
    }
}

export function publishProjectiveQ(ctx: OpenGLContext, offset: number, count: number): number {
    const arena = ctx.vertArena;
    if (!arena.cubeQ) return 0;
    let flags = 0;
    for (let unit = 0; unit < 2; unit++) {
        if (!ctx.textureUnits[unit].enabled2d || ctx.textureUnits[unit].enabledCube) continue;
        let projective = false;
        for (let i = 0; i < count; i++) {
            if ((arena.cubeQ[(offset / VERT_FLOATS + i) * 2 + unit] ?? 1) !== 1) { projective = true; break; }
        }
        if (!projective) continue;
        const needed = (offset / VERT_FLOATS + count) * 2;
        if (!arena.cubeDirections || arena.cubeDirections.length < needed) {
            const next = new Float32Array(Math.max(needed, arena.cubeDirections ? arena.cubeDirections.length * 2 : 256));
            if (arena.cubeDirections) next.set(arena.cubeDirections);
            arena.cubeDirections = next;
        }
        for (let i = 0; i < count; i++) {
            const at = (offset / VERT_FLOATS + i) * 2 + unit;
            arena.cubeDirections[at] = arena.cubeQ[at] ?? 1;
        }
        flags |= unit ? DF_PROJECTIVE1 : DF_PROJECTIVE0;
    }
    return flags;
}
