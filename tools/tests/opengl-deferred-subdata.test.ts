import { DeferredVboReplaySession } from "../../src/worker/modules/opengl32/deferred-vbo-replay";
import { GLCommandStream, GLDrawCommandType, CMD_I32, CI_MODE, CI_FLAGS, CI_VERT_COUNT, DF_ELEMENTS_INDEXED } from "../../src/worker/modules/opengl32/context";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createOpenGLContext, type OpenGLContext } from "../../src/worker/modules/opengl32/context";
import { createContextBufferExports, peekBufferBindings } from "../../src/worker/modules/opengl32/buffer-context";
import {
    createPersistentVboFrameView,
    createPersistentVboLayout,
    createPersistentVboLedger,
    EVENT_DATA,
    EVENT_SUBDATA,
    PersistentVboFrame,
} from "../../src/worker/modules/opengl32/deferred-vbo-frame";

const flags = globalThis as { __openglDeferredVboSubDataRanges?: boolean; __openglDeferredVboSubDataJournal?: boolean };
let savedJournal: boolean | undefined;
beforeEach(() => { savedJournal = flags.__openglDeferredVboSubDataJournal; flags.__openglDeferredVboSubDataJournal = false; });
afterEach(() => { flags.__openglDeferredVboSubDataRanges = undefined; flags.__openglDeferredVboSubDataJournal = savedJournal; });

function setupApiFixture(initialBytes = 64) {
    const memory = new Uint8Array(4096);
    const process = { getCurrentMemory: () => memory, memory: { alloc: (_size: number) => 2048, free: (_ptr: number) => {} } } as unknown as OpenGLContext["process"];
    const ctx = createOpenGLContext(process);
    const api = createContextBufferExports(ctx);
    api.glBindBuffer(ctx as never, memory, [0x8892, 1]);
    const bindings = peekBufferBindings(ctx)!;
    const obj = bindings.arrayBinding!;
    for (let i = 0; i < initialBytes; i++) memory[256 + i] = i & 0xff;
    api.glBufferData(ctx as never, memory, [0x8892, initialBytes, 256, 0x88e4]);
    bindings.setAttributeBinding(0, obj);
    Object.assign(ctx.vertexArray, { enabled: true, size: 3, type: 0x1406, stride: 0, pointer: 0 });
    return { ctx, api, memory, obj, bindings };
}

const indices = new Uint32Array([0, 1, 2]);

function makeFrame(resourceByteLength = 512) {
    return new PersistentVboFrame(createPersistentVboLayout({
        resourceByteLength, indexWordLength: 32, maxEvents: 16, maxDraws: 8,
    }));
}

test("subdata range opt-in emits EVENT_SUBDATA for known predecessor with bit-identical reconstruction and full ledger", () => {
    flags.__openglDeferredVboSubDataRanges = true;
    const { ctx, api, memory, obj, bindings } = setupApiFixture(64);
    bindings.setAttributeBinding(1, obj);
    Object.assign(ctx.colorArray, { enabled: true, size: 4, type: 0x1406, stride: 0, pointer: 0 });

    const collector = makeFrame();
    const epochs = new Map<number, number>();
    const ledger = createPersistentVboLedger(1024, 16);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
    expect(ledger.totalBytes).toBe(64);

    // Write patch at nonzero guest memory offset 517 into VBO offset 16 (8 bytes)
    memory.set([0xaa, 0xbb, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44], 517);
    api.glBufferSubData(ctx as never, memory, [0x8892, 16, 8, 517]);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
    expect(ledger.totalBytes).toBe(64);

    const taken = collector.takeTransfer();
    expect(taken.ok).toBe(true);
    if (!taken.ok) return;
    expect(taken.transfer.mainDataBytes).toBe(64);
    expect(taken.transfer.mainSubDataBytes).toBe(8);
    expect(taken.transfer.subDataHits).toBe(1);
    expect(taken.transfer.subDataFallbacks).toBe(1);

    const view = createPersistentVboFrameView(taken.transfer);
    expect(view.eventI32[0]).toBe(EVENT_DATA);
    expect(view.eventI32[8]).toBe(EVENT_SUBDATA);
    expect(view.eventI32[10]).toBe(8);
    expect(view.eventI32[11]).toBe(16);

    const reconstructed = new Uint8Array(64);
    reconstructed.set(view.resourceU8.subarray(view.eventI32[1], view.eventI32[1] + view.eventI32[2]), 0);
    reconstructed.set(view.resourceU8.subarray(view.eventI32[9], view.eventI32[9] + view.eventI32[10]), view.eventI32[11]);
    expect(reconstructed).toEqual(obj.data);
});

test("epoch gap, BufferData, Map/Unmap, and reset fall back to EVENT_DATA; zero-size and fault preserve stamp", () => {
    flags.__openglDeferredVboSubDataRanges = true;
    const { ctx, api, memory, obj } = setupApiFixture(64);
    const collector = makeFrame(2048);
    const epochs = new Map<number, number>();
    const ledger = createPersistentVboLedger(4096, 16);

    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    // Valid subdata followed by zero-size and out-of-range fault: stamp must remain valid
    memory.set([1, 2, 3, 4], 600);
    api.glBufferSubData(ctx as never, memory, [0x8892, 8, 4, 600]);
    api.glBufferSubData(ctx as never, memory, [0x8892, 8, 0, 600]);
    api.glBufferSubData(ctx as never, memory, [0x8892, 60, 8, 600]);
    expect(obj.lastSubDataStamp.valid).toBe(true);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    // Two subdatas (epoch gap 2) -> full EVENT_DATA
    api.glBufferSubData(ctx as never, memory, [0x8892, 0, 4, 600]);
    api.glBufferSubData(ctx as never, memory, [0x8892, 4, 4, 600]);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    // BufferData invalidates stamp -> EVENT_DATA
    api.glBufferSubData(ctx as never, memory, [0x8892, 8, 4, 600]);
    api.glBufferData(ctx as never, memory, [0x8892, 64, 256, 0x88e4]);
    expect(obj.lastSubDataStamp.valid).toBe(false);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    // Map/Unmap invalidates stamp -> EVENT_DATA
    api.glBufferSubData(ctx as never, memory, [0x8892, 8, 4, 600]);
    const mappedPtr = api.glMapBuffer(ctx as never, memory, [0x8892, 0x88ba]);
    expect(mappedPtr).toBeGreaterThan(0);
    api.glUnmapBuffer(ctx as never, memory, [0x8892]);
    expect(obj.lastSubDataStamp.valid).toBe(false);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    // Reset epochs -> unknown object emits full EVENT_DATA even if stamp valid
    api.glBufferSubData(ctx as never, memory, [0x8892, 8, 4, 600]);
    epochs.clear();
    ledger.sizesBySerial.clear();
    ledger.totalBytes = 0;
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);

    const taken = collector.takeTransfer();
    expect(taken.ok).toBe(true);
    if (taken.ok) {
        expect(taken.transfer.subDataHits).toBe(1);
        expect(taken.transfer.subDataFallbacks).toBe(5);
    }
});

test("failed payload cap commits neither events, counters, nor epochs", () => {
    flags.__openglDeferredVboSubDataRanges = true;
    const { ctx, api, memory, obj } = setupApiFixture(64);
    const collector = makeFrame(68); // Fits initial 64B DATA, rejects subsequent 8B SUBDATA
    const epochs = new Map<number, number>();
    const ledger = createPersistentVboLedger(1024, 16);

    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
    const prevEpoch = obj.contentEpoch;
    api.glBufferSubData(ctx as never, memory, [0x8892, 0, 8, 600]);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(false);
    expect(epochs.get(obj.serial)).toBe(prevEpoch);

    const taken = collector.takeTransfer();
    expect(taken.ok).toBe(true);
    if (taken.ok) {
        expect(taken.transfer.drawCount).toBe(1);
        expect(taken.transfer.mainDataBytes).toBe(64);
        expect(taken.transfer.mainSubDataBytes).toBe(0);
        expect(taken.transfer.subDataHits).toBe(0);
        expect(taken.transfer.subDataFallbacks).toBe(1);
    }
});


test("small-range and full-snapshot packets replay identical bits with separate applied-byte receipts", () => {
    flags.__openglDeferredVboSubDataRanges = true;
    const { ctx, api, memory } = setupApiFixture(64);
    const range = makeFrame(), full = makeFrame();
    const rangeEpochs = new Map<number, number>(), fullEpochs = new Map<number, number>();
    const rangeLedger = createPersistentVboLedger(), fullLedger = createPersistentVboLedger();
    for (const [collector, epochs, ledger] of [[range, rangeEpochs, rangeLedger], [full, fullEpochs, fullLedger]] as const) {
        expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
        collector.setDrawCommandIndex(0, 0);
    }
    memory.set([0, 0, 0, 64], 600);
    api.glBufferSubData(ctx as never, memory, [0x8892, 0, 4, 600]);
    expect(range.addDrawAtomic(ctx, indices, 3, 0, 2, rangeEpochs, rangeLedger).ok).toBe(true);
    flags.__openglDeferredVboSubDataRanges = false;
    expect(full.addDrawAtomic(ctx, indices, 3, 0, 2, fullEpochs, fullLedger).ok).toBe(true);
    range.setDrawCommandIndex(1, 1); full.setDrawCommandIndex(1, 1);
    const outputs = [];
    for (const collector of [range, full]) {
        const packet = collector.takeTransfer(); expect(packet.ok).toBe(true); if (!packet.ok) return;
        const commands = new GLCommandStream();
        for (let i = 0; i < 2; i++) {
            const command = commands.alloc(GLDrawCommandType.DRAW) * CMD_I32;
            commands.i32[command + CI_MODE] = 4;
            commands.i32[command + CI_FLAGS] = DF_ELEMENTS_INDEXED;
            commands.i32[command + CI_VERT_COUNT] = 3;
        }
        const result = new DeferredVboReplaySession().materializeFrame(commands, packet.transfer,
            new Float32Array(0), undefined, undefined, undefined);
        expect(result.errors).toBe(0); expect(result.completedDraws).toBe(2);
        outputs.push(result);
    }
    const words = (data: Float32Array) => Array.from(new Uint32Array(data.buffer, data.byteOffset, data.length));
    expect(words(outputs[0].vertArena)).toEqual(words(outputs[1].vertArena));
    expect(outputs[0].workerDataBytes).toBe(64);
    expect(outputs[0].workerSubDataBytes).toBe(4);
    expect(outputs[1].workerDataBytes).toBe(128);
    expect(outputs[1].workerSubDataBytes).toBe(0);
});

test("source memory fault leaves prior stamp untouched and nonzero shadow-view offsets capture correctly", () => {
    flags.__openglDeferredVboSubDataRanges = true;
    const { ctx, api, memory, obj, bindings } = setupApiFixture(64);
    const backing = new Uint8Array(80); backing.set(obj.data, 8);
    bindings.namespace.checkAndApplyData(obj, 64, 0x88e4, backing.subarray(8, 72));
    const collector = makeFrame(), epochs = new Map<number, number>(), ledger = createPersistentVboLedger();
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
    memory.set([9, 8, 7, 6], 600);
    api.glBufferSubData(ctx as never, memory, [0x8892, 12, 4, 600]);
    const before = { ...obj.lastSubDataStamp };
    expect(() => api.glBufferSubData(ctx as never, memory, [0x8892, 12, 4, memory.length - 1])).toThrow();
    expect(obj.lastSubDataStamp).toEqual(before);
    expect(collector.addDrawAtomic(ctx, indices, 3, 0, 2, epochs, ledger).ok).toBe(true);
    const packet = collector.takeTransfer(); expect(packet.ok).toBe(true); if (!packet.ok) return;
    const view = createPersistentVboFrameView(packet.transfer);
    expect(packet.transfer.mainSubDataBytes).toBe(4);
    expect(Array.from(view.resourceU8.subarray(64, 68))).toEqual([9, 8, 7, 6]);
    expect(ledger.totalBytes).toBe(64);
});
