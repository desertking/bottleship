import { describe, expect, it } from "bun:test";
import {
  type BufferMemoryAdapter,
  GLBufferBindings,
  type GLBufferBudgetOptions,
  type GLBufferContext,
  GLBufferNamespace,
  GL_BUFFER_CONSTANTS as GL,
  createBufferExports,
} from "../../src/worker/modules/opengl32/buffer-objects";

class GuestFaultError extends Error {
  constructor(ptr: number, size: number) {
    super(`Guest fault at 0x${ptr.toString(16)} (${size} bytes)`);
    this.name = "GuestFaultError";
  }
}

class MockGuestMemory implements BufferMemoryAdapter {
  readonly ram = new Uint8Array(64 * 1024);
  readonly dv = new DataView(this.ram.buffer);
  readonly freed: number[] = [];
  private nextAlloc = 0x4000;
  failAlloc = false;
  faultPtrs = new Set<number>();
  readOnlyPtrs = new Set<number>();

  view = (ptr: number, size: number, write = false): Uint8Array => {
    if (ptr === 0 || this.faultPtrs.has(ptr) || (write && this.readOnlyPtrs.has(ptr)) || ptr + size > this.ram.byteLength) {
      throw new GuestFaultError(ptr, size);
    }
    return this.ram.subarray(ptr, ptr + size);
  };

  alloc = (size: number): number => {
    if (this.failAlloc) {
      return 0;
    }
    const aligned = Math.max(16, (size + 15) & ~15);
    const ptr = this.nextAlloc;
    if (ptr + aligned > this.ram.byteLength) {
      return 0;
    }
    this.nextAlloc += aligned;
    return ptr;
  };

  free = (ptr: number): void => {
    this.freed.push(ptr);
  };
}

function makeHarness(budget?: GLBufferBudgetOptions) {
  const ns = new GLBufferNamespace(budget);
  const mem = new MockGuestMemory();
  const ctx: GLBufferContext = { error: GL.NO_ERROR, immediateMode: false };
  const bindings = new GLBufferBindings(ns);
  const api = createBufferExports(ctx, bindings, mem);
  return { ns, mem, ctx, bindings, api };
}

function readI32(mem: MockGuestMemory, ptr: number): number {
  return mem.dv.getInt32(ptr, true);
}

function readU32(mem: MockGuestMemory, ptr: number): number {
  return mem.dv.getUint32(ptr, true);
}

describe("OpenGL Buffer Objects (ARB_vertex_buffer_object)", () => {
  it("reads read-only uploads while guarding writes through output parameters", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 8]);
    mem.ram.set([1, 3, 5, 7], 0x200);
    mem.readOnlyPtrs.add(0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x200, GL.STATIC_DRAW]);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([1, 3, 5, 7]);
    expect(() => api.glGetBufferSubData(ctx, mem.ram, [GL.ARRAY_BUFFER, 0, 4, 0x200])).toThrow(GuestFaultError);
    expect(() => api.glGetBufferParameteriv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_SIZE, 0x200])).toThrow(GuestFaultError);
    expect(() => api.glGetBufferPointerv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_MAP_POINTER, 0x200])).toThrow(GuestFaultError);
    const namesBefore = ns.nameCount;
    expect(() => api.glGenBuffers(ctx, mem.ram, [1, 0x200])).toThrow(GuestFaultError);
    expect(ns.nameCount).toBe(namesBefore);
    expect(ctx.error).toBe(GL.NO_ERROR);
  });
  it("exports every ARB entry point and matching core alias", () => {
    const { api } = makeHarness();
    const names = ["BindBuffer", "GenBuffers", "DeleteBuffers", "IsBuffer", "BufferData",
      "BufferSubData", "GetBufferSubData", "MapBuffer", "UnmapBuffer",
      "GetBufferParameteriv", "GetBufferPointerv"];
    for (const name of names) {
      expect(typeof api[`gl${name}` as keyof typeof api]).toBe("function");
      expect(api[`gl${name}ARB` as keyof typeof api]).toBe(api[`gl${name}` as keyof typeof api]);
    }
  });

  it("reclaims a deleted last-bound object exactly once and rejects zero-store mapping", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 19]);
    expect(api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.READ_WRITE])).toBe(0);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.error = GL.NO_ERROR;
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0, GL.STATIC_DRAW]);
    const object = bindings.arrayBinding!;
    mem.dv.setUint32(0x100, 19, true);
    api.glDeleteBuffers(ctx, mem.ram, [1, 0x100]);
    expect(ns.liveBytes).toBe(0);
    expect(ns.counters.reclaims).toBe(1);
    expect(object.reclaimed).toBe(true);
  });

  it("retains deleted data through a non-current client stack reference", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 20]);
    mem.ram.set([7, 9], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 2, 0x200, GL.STATIC_DRAW]);
    const saved = ns.retain(bindings.arrayBinding!);
    mem.dv.setUint32(0x100, 20, true);
    api.glDeleteBuffers(ctx, mem.ram, [1, 0x100]);
    expect(api.glIsBuffer(ctx, mem.ram, [20])).toBe(0);
    expect(ns.liveBytes).toBe(2);
    bindings.setAttributeBinding(0, saved, mem.free);
    ns.release(saved, mem.free);
    expect(Array.from(bindings.getAttributeBinding(0)!.data)).toEqual([7, 9]);
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 20]);
    expect(bindings.arrayBinding!.serial).not.toBe(saved.serial);
    bindings.setAttributeBinding(0, null, mem.free);
    expect(ns.liveBytes).toBe(0);
    expect(ns.counters.reclaims).toBe(1);
  });

  it("ignores mapped attributes that are disabled at draw time", () => {
    const { mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 21]);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0, GL.STATIC_DRAW]);
    bindings.setAttributeBinding(1, bindings.arrayBinding, mem.free);
    api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.READ_ONLY]);
    expect(bindings.hasMappedDrawConflict(false, new Set([0]))).toBe(false);
    expect(bindings.hasMappedDrawConflict(false, new Set([1]))).toBe(true);
    api.glUnmapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER]);
  });

  it("GenBuffers reserves names with IsBuffer false until first BindBuffer", () => {
    const { ns, mem, ctx, api } = makeHarness();
    const outPtr = 0x100;

    api.glGenBuffersARB(ctx, mem.ram, [2, outPtr]);
    expect(ctx.error).toBe(GL.NO_ERROR);

    const n1 = readU32(mem, outPtr);
    const n2 = readU32(mem, outPtr + 4);
    expect(n1).toBeGreaterThan(0);
    expect(n2).toBeGreaterThan(0);
    expect(n1).not.toBe(n2);
    expect(api.glIsBufferARB(ctx, mem.ram, [n1])).toBe(0);
    expect(api.glIsBuffer(ctx, mem.ram, [n2])).toBe(0);
    expect(ns.reserved.has(n1)).toBe(true);

    api.glBindBufferARB(ctx, mem.ram, [GL.ARRAY_BUFFER, n1]);
    expect(api.glIsBufferARB(ctx, mem.ram, [n1])).toBe(1);
    expect(api.glIsBufferARB(ctx, mem.ram, [n2])).toBe(0);
    expect(ns.reserved.has(n1)).toBe(false);
  });

  it("BindBuffer with arbitrary non-zero name creates state and name reuse does not alias old identity", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    const arbitraryName = 777;

    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, arbitraryName]);
    expect(api.glIsBuffer(ctx, mem.ram, [arbitraryName])).toBe(1);
    const firstObj = bindings.arrayBinding!;
    const firstSerial = firstObj.serial;

    mem.ram.set([10, 20, 30, 40], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x200, GL.STATIC_DRAW]);

    const retained = ns.retain(firstObj);
    mem.dv.setUint32(0x100, arbitraryName, true);
    api.glDeleteBuffers(ctx, mem.ram, [1, 0x100]);
    expect(api.glIsBuffer(ctx, mem.ram, [arbitraryName])).toBe(0);
    expect(bindings.arrayBinding).toBeNull();

    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, arbitraryName]);
    const secondObj = bindings.arrayBinding!;
    expect(secondObj.serial).not.toBe(firstSerial);
    expect(secondObj.size).toBe(0);
    expect(Array.from(retained.data)).toEqual([10, 20, 30, 40]);

    ns.release(retained, mem.free);
    expect(ns.counters.reclaims).toBe(1);
  });

  it("shares namespace across two contexts with independent bindings and current-context-only detach", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    const ctx2: GLBufferContext = { error: GL.NO_ERROR, immediateMode: false };
    const bindings2 = new GLBufferBindings(ns);
    const api2 = createBufferExports(ctx2, bindings2, mem);

    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 55]);
    mem.ram.set([1, 2, 3, 4], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x200, GL.DYNAMIC_DRAW]);
    const obj = bindings.arrayBinding!;
    bindings.setAttributeBinding(3, obj, mem.free);

    api2.glBindBuffer(ctx2, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 55]);
    expect(bindings2.elementBinding).toBe(obj);

    mem.dv.setUint32(0x100, 55, true);
    api.glDeleteBuffers(ctx, mem.ram, [1, 0x100]);

    expect(bindings.arrayBinding).toBeNull();
    expect(bindings.getAttributeBinding(3)).toBeNull();
    expect(bindings2.elementBinding).toBe(obj);
    expect(ns.liveBytes).toBe(4);
    expect(ns.counters.reclaims).toBe(0);

    bindings2.setBinding(GL.ELEMENT_ARRAY_BUFFER, null, mem.free);
    expect(ns.liveBytes).toBe(0);
    expect(ns.counters.reclaims).toBe(1);
  });

  it("validates BufferData bounds, usage, null init, OOM atomicity, and snapshot isolation", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness({
      maxObjectBytes: 16,
      maxLiveBytes: 24,
      maxNames: 4,
    });

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0, GL.STATIC_DRAW]);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.error = GL.NO_ERROR;

    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 1]);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, -1, 0, GL.STATIC_DRAW]);
    expect(ctx.error).toBe(GL.INVALID_VALUE);
    ctx.error = GL.NO_ERROR;

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0, 0xdead]);
    expect(ctx.error).toBe(GL.INVALID_ENUM);
    ctx.error = GL.NO_ERROR;

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 8, 0, GL.STREAM_READ]);
    expect(ctx.error).toBe(GL.NO_ERROR);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

    mem.ram.set([9, 8, 7, 6], 0x300);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x300, GL.STATIC_COPY]);
    mem.ram.set([0, 0, 0, 0], 0x300);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([9, 8, 7, 6]);

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 20, 0, GL.STATIC_DRAW]);
    expect(ctx.error).toBe(GL.OUT_OF_MEMORY);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([9, 8, 7, 6]);
    expect(ns.counters.oom).toBe(1);
  });

  it("allows BufferData to replace a mapped store while freeing old mapping, and preserves mapping on failure", () => {
    const { mem, ctx, bindings, api } = makeHarness({ maxObjectBytes: 8, maxLiveBytes: 16 });
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 10]);
    mem.ram.set([1, 2, 3, 4], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x200, GL.STATIC_DRAW]);

    const mapPtr = api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.WRITE_ONLY]);
    expect(mapPtr).toBeGreaterThan(0);
    expect(bindings.arrayBinding!.mapped).toBe(true);

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 16, 0, GL.STATIC_DRAW]);
    expect(ctx.error).toBe(GL.OUT_OF_MEMORY);
    expect(bindings.arrayBinding!.mapped).toBe(true);
    expect(bindings.arrayBinding!.mapPointer).toBe(mapPtr);
    ctx.error = GL.NO_ERROR;

    mem.ram.set([5, 6], 0x210);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 2, 0x210, GL.DYNAMIC_COPY]);
    expect(ctx.error).toBe(GL.NO_ERROR);
    expect(mem.freed).toContain(mapPtr);
    expect(bindings.arrayBinding!.mapped).toBe(false);
    expect(bindings.arrayBinding!.mapPointer).toBe(0);
    expect(bindings.arrayBinding!.access).toBe(GL.READ_WRITE);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([5, 6]);
  });

  it("handles BufferSubData, GetBufferSubData, and mapped rejection", () => {
    const { mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 2]);
    mem.ram.set([10, 20, 30, 40, 50], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 5, 0x200, GL.DYNAMIC_DRAW]);
    const epochBefore = bindings.elementBinding!.contentEpoch;

    mem.ram.set([99, 88], 0x220);
    api.glBufferSubData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 1, 2, 0x220]);
    expect(ctx.error).toBe(GL.NO_ERROR);
    expect(bindings.elementBinding!.contentEpoch).toBe(epochBefore + 1);

    api.glGetBufferSubData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 1, 3, 0x240]);
    expect(Array.from(mem.ram.subarray(0x240, 0x243))).toEqual([99, 88, 40]);

    api.glBufferSubData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 4, 2, 0x220]);
    expect(ctx.error).toBe(GL.INVALID_VALUE);
    ctx.error = GL.NO_ERROR;

    api.glMapBuffer(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, GL.READ_ONLY]);
    api.glBufferSubData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 0, 1, 0x220]);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.error = GL.NO_ERROR;

    api.glGetBufferSubData(ctx, mem.ram, [GL.ELEMENT_ARRAY_BUFFER, 0, 1, 0x240]);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
  });

  it("handles MapBuffer/UnmapBuffer access modes, nested guards, queries, and draw guard", () => {
    const { mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 3]);
    mem.ram.set([1, 2, 3, 4], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 4, 0x200, GL.DYNAMIC_READ]);
    bindings.setAttributeBinding(0, bindings.arrayBinding, mem.free);

    expect(api.glUnmapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER])).toBe(0);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.error = GL.NO_ERROR;

    const roPtr = api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.READ_ONLY]);
    expect(bindings.hasMappedDrawConflict(false)).toBe(true);
    expect(api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.READ_WRITE])).toBe(0);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.error = GL.NO_ERROR;

    api.glGetBufferParameteriv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_SIZE, 0x100]);
    api.glGetBufferParameteriv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_USAGE, 0x104]);
    api.glGetBufferParameteriv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_ACCESS, 0x108]);
    api.glGetBufferParameteriv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_MAPPED, 0x10c]);
    api.glGetBufferPointerv(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.BUFFER_MAP_POINTER, 0x110]);

    expect(readI32(mem, 0x100)).toBe(4);
    expect(readI32(mem, 0x104)).toBe(GL.DYNAMIC_READ);
    expect(readI32(mem, 0x108)).toBe(GL.READ_ONLY);
    expect(readI32(mem, 0x10c)).toBe(1);
    expect(readU32(mem, 0x110)).toBe(roPtr);

    const epochBeforeRO = bindings.arrayBinding!.contentEpoch;
    mem.ram[roPtr] = 0xff;
    expect(api.glUnmapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER])).toBe(1);
    expect(bindings.arrayBinding!.contentEpoch).toBe(epochBeforeRO);
    expect(bindings.arrayBinding!.data[0]).toBe(1);
    expect(bindings.hasMappedDrawConflict(false)).toBe(false);

    const rwPtr = api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.READ_WRITE]);
    mem.ram[rwPtr + 2] = 77;
    expect(api.glUnmapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER])).toBe(1);
    expect(bindings.arrayBinding!.contentEpoch).toBe(epochBeforeRO + 1);
    expect(bindings.arrayBinding!.data[2]).toBe(77);
  });

  it("propagates guest faults without swallowing as GL errors and preserves first pending error", () => {
    const { mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 4]);
    mem.ram.set([11, 22], 0x200);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 2, 0x200, GL.STATIC_DRAW]);

    mem.faultPtrs.add(0x5000);
    expect(() => api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 2, 0x5000, GL.STATIC_DRAW])).toThrow(
      GuestFaultError,
    );
    expect(ctx.error).toBe(GL.NO_ERROR);
    expect(Array.from(bindings.arrayBinding!.data)).toEqual([11, 22]);

    ctx.immediateMode = { active: true };
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 0]);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
    ctx.immediateMode = false;

    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, -5, 0, GL.STATIC_DRAW]);
    expect(ctx.error).toBe(GL.INVALID_OPERATION);
  });

  it("cleans up mapped pointers and budgets on dispose", () => {
    const { ns, mem, ctx, bindings, api } = makeHarness();
    api.glBindBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, 8]);
    api.glBufferData(ctx, mem.ram, [GL.ARRAY_BUFFER, 16, 0, GL.STATIC_DRAW]);
    const ptr = api.glMapBuffer(ctx, mem.ram, [GL.ARRAY_BUFFER, GL.WRITE_ONLY]);
    expect(ns.liveBytes).toBe(16);

    bindings.dispose(mem.free);
    ns.dispose(mem.free);
    expect(mem.freed).toContain(ptr);
    expect(ns.liveBytes).toBe(0);
    expect(ns.counters.reclaims).toBe(1);
  });
});
