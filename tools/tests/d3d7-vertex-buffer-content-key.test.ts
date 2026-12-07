import { expect, test } from "bun:test";
import { Direct3DVertexBufferObject } from "../../src/worker/modules/ddraw/com-objects";
import { hashGuestRange, unlockedWriteVertexBuffers } from "../../src/worker/backends/webgpu/ddraw/retained-geometry";

test("a vertex buffer's content key changes with every Lock and is absent while locked", () => {
    const vb = new Direct3DVertexBufferObject(0x1000);
    vb.setBufferInfo(0x20000, 0x252, 64, 0, 36);
    const first = vb.contentKey();
    expect(first).toBeDefined();
    expect(vb.contentKey()).toBe(first);
    vb.beginLock();
    expect(vb.contentKey()).toBeUndefined();
    vb.endLock();
    const second = vb.contentKey();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    vb.noteContentWrite();
    expect(vb.contentKey()).not.toBe(second);
});

test("two vertex buffers never share a content key", () => {
    const a = new Direct3DVertexBufferObject(0x1000);
    const b = new Direct3DVertexBufferObject(0x1000);
    expect(a.contentKey()).not.toBe(b.contentKey());
});

test("a buffer written outside Lock loses its key for good", () => {
    const vb = new Direct3DVertexBufferObject(0x1000);
    expect(vb.contentKey()).toBeDefined();
    unlockedWriteVertexBuffers.add(vb.retainSerial);
    try {
        expect(vb.contentKey()).toBeUndefined();
        vb.beginLock();
        vb.endLock();
        expect(vb.contentKey()).toBeUndefined();
    } finally {
        unlockedWriteVertexBuffers.delete(vb.retainSerial);
    }
});

test("the guest range hash sees every byte on aligned and unaligned ranges", () => {
    const memory = new Uint8Array(64);
    for (let i = 0; i < memory.length; i++) memory[i] = i * 7;
    for (const [address, size] of [[0, 32], [3, 29], [8, 13]]) {
        const before = hashGuestRange(memory, address, size);
        expect(hashGuestRange(memory, address, size)).toBe(before);
        memory[address + size - 1] ^= 1;
        expect(hashGuestRange(memory, address, size)).not.toBe(before);
        memory[address + size - 1] ^= 1;
    }
});
