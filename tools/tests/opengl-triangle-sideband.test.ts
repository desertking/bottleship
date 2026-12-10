import { expect, test } from 'bun:test';
import { GLVertexArena, VERT_FLOATS } from '../../src/worker/modules/opengl32/context';
import { appendCubeDirections } from '../../src/worker/modules/opengl32/cube-coordinates';

test('triangle sideband discards incomplete primitive and preserves prefix/trailing data', () => {
    const arena = new GLVertexArena(16);
    arena.cubeDirections = new Float32Array(32).fill(-7);
    arena.cubeQ = new Float32Array(32).fill(-9);
    const source = new Float32Array([0, -0, NaN, Infinity, -Infinity, 1, 11, 12, 13, 14]);
    const expected = arena.cubeDirections.slice(), expectedQ = arena.cubeQ.slice();
    for (let i = 0; i < 6; i++) { expected[i + 2] = source[i]; expectedQ[i + 2] = 1; }
    appendCubeDirections(arena, source, 5, 4, VERT_FLOATS);
    expect(new Uint32Array(arena.cubeDirections.buffer)).toEqual(new Uint32Array(expected.buffer));
    expect(new Uint32Array(arena.cubeQ.buffer)).toEqual(new Uint32Array(expectedQ.buffer));
});

test('indexed quad source retains all vertices even when mode is triangles', () => {
    const arena = new GLVertexArena(16);
    const source = Float32Array.from({ length: 10 }, (_, i) => i + .25);
    const sourceQ = Float32Array.from({ length: 10 }, (_, i) => i - .75);
    appendCubeDirections(arena, source, 5, 4, 0, true, sourceQ);
    expect([...arena.cubeDirections!.slice(0, 10)]).toEqual([...source]);
    expect([...arena.cubeQ!.slice(0, 10)]).toEqual([...sourceQ]);
});

test('triangle strip keeps alternating winding in both sideband streams', () => {
    const arena = new GLVertexArena(16);
    const source = new Float32Array([0, 10, 1, 11, 2, 12, 3, 13]);
    const sourceQ = new Float32Array([4, 14, 5, 15, 6, 16, 7, 17]);
    appendCubeDirections(arena, source, 4, 5, 0, false, sourceQ);
    expect([...arena.cubeDirections!.slice(0, 12)]).toEqual([0, 10, 1, 11, 2, 12, 2, 12, 1, 11, 3, 13]);
    expect([...arena.cubeQ!.slice(0, 12)]).toEqual([4, 14, 5, 15, 6, 16, 6, 16, 5, 15, 7, 17]);
});
