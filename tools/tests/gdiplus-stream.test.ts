import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { ThunkImplementation } from "../../src/worker/core/thunking/thunk-dispatcher";
import { createImageStreamLoader } from "../../src/worker/modules/gdiplus-stream";

test("GDI+ reads a guest IStream from the start and retains each chunk for decoding", async () => {
    const memory = new Uint8Array(0x20000);
    Mem.bind(() => memory);
    const stream = 0x2000, table = 0x3000, out = 0x4000;
    const seek = 0x5000, read = 0x6000, decode = 0x7000, entry = 0x8000, scratch = 0x9000;
    const callbacks: Array<{ address: number; args: number[]; done: (status: number) => number | null }> = [];
    let decoder: ThunkImplementation | undefined;
    let freed = 0;
    const process = {
        getCurrentMemory: () => memory,
        thunkGenerator: { allocateOneStub: () => ({ address: decode, code: Uint8Array.of(0xc3) }) },
        memory: { alloc: (_size: number, tag: string) => tag === "THUNK_CODE" ? entry : scratch, free: (address: number) => { freed = address; } },
        dispatcher: {
            register: (_module: string, _name: string, implementation: ThunkImplementation) => { decoder = implementation; },
            callbackManager: {
                saveSuspendedThunkContext: () => 1,
                invokeCallback: (address: number, args: number[], _bytes: number, done: (status: number) => number | null) => {
                    callbacks.push({ address, args, done });
                    return { callbackId: callbacks.length };
                },
            },
        },
    };
    Mem.writeUint32(stream, table);
    Mem.writeUint32(table + 3 * 4, read);
    Mem.writeUint32(table + 5 * 4, seek);

    const load = createImageStreamLoader(process as never, async image => {
        expect(image.out).toBe(out);
        expect(image.chunks.map(chunk => chunk.length)).toEqual([65536, 3]);
        expect(image.chunks[0][0]).toBe(0xa1);
        expect(Array.from(image.chunks[1])).toEqual([0xb2, 0xc3, 0xd4]);
        return 0;
    });
    expect(load({} as never, memory, [stream, out])).toMatchObject({ suspendedForCallback: true, stackCleanup: 8 });
    expect(callbacks[0]).toMatchObject({ address: seek, args: [stream, 0, 0, 0, 0] });
    expect(callbacks[0].done(0)).toBeNull();

    const countOut = scratch + 65536;
    expect(callbacks[1]).toMatchObject({ address: read, args: [stream, scratch, 65536, countOut] });
    memory.fill(0xa1, scratch, scratch + 65536);
    Mem.writeUint32(countOut, 65536);
    expect(callbacks[1].done(0)).toBeNull();

    memory.set([0xb2, 0xc3, 0xd4], scratch);
    Mem.writeUint32(countOut, 3);
    expect(callbacks[2].done(1)).toBeNull();
    expect(callbacks[3]).toMatchObject({ address: entry, args: [1] });
    expect(new DataView(memory.buffer).getUint32(entry + 5, true)).toBe(decode);
    expect(freed).toBe(scratch);
    const status = await decoder!({} as never, memory, callbacks[3].args);
    expect(status).toBe(0);
    expect(callbacks[3].done(0)).toBe(0);
});
