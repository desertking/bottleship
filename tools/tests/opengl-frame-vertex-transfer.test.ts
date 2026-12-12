import { expect, test } from 'bun:test';
import type { WebGPUBackend } from '../../src/worker/backends/webgpu/webgpu-backend';
import type { SplitRenderClient } from '../../src/worker/render/split/render-client';
import { GLCommandStream, GLVertexArena, VERT_FLOATS } from '../../src/worker/modules/opengl32/context';
import type { OpenGLPacket } from '../../src/worker/modules/opengl32/render-packets';
import { OpenGLRemoteExecutor } from '../../src/worker/modules/opengl32/remote-executor';

const vertexCount = 120_000;
const used = vertexCount * VERT_FLOATS;

function fixture() {
    const arena = new GLVertexArena(131_072);
    const commands = new GLCommandStream();
    const textures = new Map();
    const samples: Array<{ recycle: boolean; length: number; ends: number[] }> = [];
    const sidebands: number[][] = [];
    let rejectPacket = false;
    const client = {
        async packet(_api: string, _slot: number, message: OpenGLPacket, transfer: Transferable[]) {
            const packet = structuredClone(message, { transfer });
            if (packet.type !== 'frame') return null;
            const { vertices, recycleVertexStorage } = packet;
            samples.push({ recycle: !!recycleVertexStorage, length: vertices.length, ends: [vertices[0], vertices.at(-1)!] });
            if (packet.thirdTexCoords) {
                sidebands.push([packet.cubeDirections?.at(-1) ?? 0, packet.cubeQ?.at(-1) ?? 0, packet.thirdTexCoords.at(-1)!]);
            }
            if (rejectPacket) throw new Error('render worker reset');
            const buffer = vertices.buffer as ArrayBuffer;
            const recycledVertexStorage = recycleVertexStorage ? structuredClone(buffer, { transfer: [buffer] }) : undefined;
            const third = packet.thirdTexCoords?.buffer as ArrayBuffer | undefined;
            const recycledThirdStorage = packet.recycleThirdStorage && third ? structuredClone(third, { transfer: [third] }) : undefined;
            const deferredReply = packet.deferredMode ? {} : undefined;
            return { submitted: true, bitmap: { close() {} }, space: {}, recycledVertexStorage, recycledThirdStorage, deferredReply };
        },
    };
    const backend = { getCanvasSize: () => ({ width: 640, height: 480 }) } as WebGPUBackend;
    const remote = new OpenGLRemoteExecutor(backend, Promise.resolve(client as unknown as SplitRenderClient), () => false);
    const emit = (length = used, present = true) => remote.executeFrame({
        commands, vertArena: arena.data, vertexArenaOwner: arena, usedVertices: length, textures,
        cubeDirections: arena.cubeDirections,
        cubeQ: arena.cubeQ,
        thirdTexCoords: arena.thirdTexCoords?.subarray(0, arena.thirdTexCoordUsed),
        deferredContext: arena.cubeQ ? {} as NonNullable<Parameters<typeof remote.executeFrame>[0]['deferredContext']> : undefined,
    }, undefined, present);
    return { arena, samples, sidebands, emit, remote, reject: () => { rejectPacket = true; } };
}

test('a remote present owns the used prefix and gives the backing buffer back for the next frame', async () => {
    const { arena, samples, emit } = fixture();
    await emit(VERT_FLOATS);
    arena.data[0] = 15;
    arena.data[used - 1] = 72;
    const original = arena.data;
    const transferred = emit();
    expect(arena.data).not.toBe(original);
    arena.data[0] = 23;
    arena.data[used - 1] = 81;
    await transferred;
    expect(original.byteLength).toBe(0);
    expect(samples[1]).toEqual({ recycle: true, length: used, ends: [15, 72] });

    const second = arena.data;
    await emit();
    expect(second.byteLength).toBe(0);
    expect(arena.data.byteLength).toBe(131_072 * VERT_FLOATS * 4);
    expect(samples[2]).toEqual({ recycle: true, length: used, ends: [23, 81] });
});

test('the first remote frame, readback flush and small frames keep the active array', async () => {
    const { arena, samples, emit } = fixture();
    const current = arena.data;
    await emit();
    await emit(used, false);
    await emit(VERT_FLOATS);
    expect(arena.data).toBe(current);
    expect(current.byteLength).toBeGreaterThan(0);
    expect(samples.map(sample => sample.recycle)).toEqual([false, false, false]);
});

test('a rejected frame does not detach replacement storage used by later draws', async () => {
    const { arena, emit, reject } = fixture();
    await emit(VERT_FLOATS);
    const original = arena.data;
    reject();
    const pending = emit();
    const replacement = arena.data;
    await expect(pending).rejects.toThrow('render worker reset');
    expect(original.byteLength).toBe(0);
    expect(arena.data).toBe(replacement);
    expect(replacement.byteLength).toBeGreaterThan(0);
    arena.data[0] = 42;
    expect(arena.data[0]).toBe(42);
});

test('eligible presents transfer owned sideband prefixes and preserve copies on readback', async () => {
    const flags = globalThis as { __openglTransferPresentStorage?: boolean };
    flags.__openglTransferPresentStorage = true;
    try {
        const { arena, emit, sidebands, remote } = fixture();
        await emit(VERT_FLOATS);
        const directions = arena.cubeDirections = new Float32Array(80_000);
        const q = arena.cubeQ = new Float32Array(80_000);
        const third = arena.thirdTexCoords = new Float32Array(120_000);
        arena.thirdTexCoordUsed = 105_000;
        directions[69_999] = 2;
        q[69_999] = 3;
        third[104_999] = 4;
        const vertexWords = 35_000 * VERT_FLOATS;
        await emit(vertexWords, false);
        expect([directions.length, q.length, third.length]).toEqual([80_000, 80_000, 120_000]);
        const pending = emit(vertexWords);
        arena.reset();
        await pending;
        expect([directions.length, q.length, third.length]).toEqual([0, 0, 0]);
        expect(sidebands).toEqual([[2, 3, 4], [2, 3, 4]]);
        expect(remote.getTransportStats().ownedSidebandBytes).toBe((70_000 + 70_000 + 105_000) * 4);
        expect(remote.getTransportStats().ownedVertexBytes).toBe(vertexWords * 4);
    } finally {
        delete flags.__openglTransferPresentStorage;
    }
});
