import { expect, test } from 'bun:test';
import { createOpenGLContext, VERT_FLOATS } from '../../src/worker/modules/opengl32/context';
import { applyTexGenFlat } from '../../src/worker/modules/opengl32/immediate';

// Both units and all generated coordinates, with a nonzero arena offset. Object
// planes use object positions regardless of normal/modelview/normalization state.
test('object-linear TexGen keeps exact plane dots and distinct unit R/Q streams', () => {
    const ctx = createOpenGLContext({ getCurrentMemory: () => new Uint8Array(64) } as never);
    const offset = VERT_FLOATS * 2, count = 5;
    const source = Float32Array.from({ length: (count + 4) * VERT_FLOATS }, (_, i) => (i % 23 - 11) / 7);
    const expected = source.slice();
    const directions = new Float32Array(source.length / 9).fill(-11);
    const qs = new Float32Array(source.length / 9).fill(-13);
    const expectedR = directions.slice(), expectedQ = qs.slice();
    ctx.modelviewStack.stack[0].fill(NaN);
    ctx.enableFlags.add(0x0ba1);
    for (let unit = 0; unit < 2; unit++) {
        const state = ctx.textureUnits[unit];
        state.enabledCube = true;
        state.texGenMask = 15;
        for (let coord = 0; coord < 4; coord++) {
            state.texGen[coord].mode = 0x2401;
            const plane = state.texGen[coord].objectPlane;
            plane.set([unit + .15, coord - .2, -.71, .31]);
            for (let i = 0; i < count; i++) {
                const b = offset + i * VERT_FLOATS;
                const value = plane[0]*source[b] + plane[1]*source[b+1] + plane[2]*source[b+2] + plane[3]*source[b+3];
                if (coord === 3) expectedQ[b / VERT_FLOATS * 2 + unit] = value;
                else if (coord === 2) expectedR[b / VERT_FLOATS * 2 + unit] = value;
                else expected[b + 11 + 2 * unit + coord] = value;
            }
        }
    }
    applyTexGenFlat(ctx, source, offset, count, directions, qs);
    expect(new Uint32Array(source.buffer)).toEqual(new Uint32Array(expected.buffer));
    expect(new Uint32Array(directions.buffer)).toEqual(new Uint32Array(expectedR.buffer));
    expect(new Uint32Array(qs.buffer)).toEqual(new Uint32Array(expectedQ.buffer));
});

test('unavailable generated R/Q streams leave ordinary vertex data untouched', () => {
    const ctx = createOpenGLContext({ getCurrentMemory: () => new Uint8Array(64) } as never);
    const data = Float32Array.from({ length: VERT_FLOATS * 3 }, (_, i) => i / 3), expected = data.slice();
    ctx.textureUnits[0].texGenMask = 12;
    // These otherwise non-object modes are immaterial without their outputs.
    ctx.textureUnits[0].texGen[2].mode = 0x8512;
    ctx.textureUnits[0].texGen[3].mode = 0x2400;
    applyTexGenFlat(ctx, data, 0, 3);
    expect(new Uint32Array(data.buffer)).toEqual(new Uint32Array(expected.buffer));
});
