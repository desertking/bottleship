import { invalidateJournal, reclaimJournal, recordJournalSubData } from "./deferred-vbo-journal";
export type Thunk = (_ctx: unknown, mem: Uint8Array, args: number[]) => number;

export const GL_BUFFER_CONSTANTS = {
  NO_ERROR: 0,
  INVALID_ENUM: 0x500,
  INVALID_VALUE: 0x501,
  INVALID_OPERATION: 0x502,
  OUT_OF_MEMORY: 0x505,

  ARRAY_BUFFER: 0x8892,
  ARRAY_BUFFER_ARB: 0x8892,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  ELEMENT_ARRAY_BUFFER_ARB: 0x8893,

  BUFFER_SIZE: 0x8764,
  BUFFER_SIZE_ARB: 0x8764,
  BUFFER_USAGE: 0x8765,
  BUFFER_USAGE_ARB: 0x8765,
  BUFFER_ACCESS: 0x88bb,
  BUFFER_ACCESS_ARB: 0x88bb,
  BUFFER_MAPPED: 0x88bc,
  BUFFER_MAPPED_ARB: 0x88bc,
  BUFFER_MAP_POINTER: 0x88bd,
  BUFFER_MAP_POINTER_ARB: 0x88bd,

  READ_ONLY: 0x88b8,
  READ_ONLY_ARB: 0x88b8,
  WRITE_ONLY: 0x88b9,
  WRITE_ONLY_ARB: 0x88b9,
  READ_WRITE: 0x88ba,
  READ_WRITE_ARB: 0x88ba,

  STREAM_DRAW: 0x88e0,
  STREAM_READ: 0x88e1,
  STREAM_COPY: 0x88e2,
  STATIC_DRAW: 0x88e4,
  STATIC_READ: 0x88e5,
  STATIC_COPY: 0x88e6,
  DYNAMIC_DRAW: 0x88e8,
  DYNAMIC_READ: 0x88e9,
  DYNAMIC_COPY: 0x88ea,
} as const;

const VALID_USAGES = new Set<number>([
  GL_BUFFER_CONSTANTS.STREAM_DRAW,
  GL_BUFFER_CONSTANTS.STREAM_READ,
  GL_BUFFER_CONSTANTS.STREAM_COPY,
  GL_BUFFER_CONSTANTS.STATIC_DRAW,
  GL_BUFFER_CONSTANTS.STATIC_READ,
  GL_BUFFER_CONSTANTS.STATIC_COPY,
  GL_BUFFER_CONSTANTS.DYNAMIC_DRAW,
  GL_BUFFER_CONSTANTS.DYNAMIC_READ,
  GL_BUFFER_CONSTANTS.DYNAMIC_COPY,
]);

const VALID_ACCESS = new Set<number>([
  GL_BUFFER_CONSTANTS.READ_ONLY,
  GL_BUFFER_CONSTANTS.WRITE_ONLY,
  GL_BUFFER_CONSTANTS.READ_WRITE,
]);

const DEFAULT_MAX_OBJECT_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_LIVE_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_NAMES = 65536;

export class GLBufferError extends Error {
  readonly glError: number;

  constructor(glError: number, message?: string) {
    super(message ?? `GL error 0x${glError.toString(16)}`);
    this.name = "GLBufferError";
    this.glError = glError;
  }
}

export interface BufferMemoryAdapter {
  view(ptr: number, size: number, write?: boolean): Uint8Array;
  alloc(size: number): number;
  free(ptr: number): void;
}

export interface GLBufferContext {
  error: number;
  immediateMode?: boolean | { active?: boolean; inBeginEnd?: boolean };
}

export interface GLBufferBudgetOptions {
  maxObjectBytes?: number;
  maxLiveBytes?: number;
  maxNames?: number;
  onFreeMapping?: (ptr: number) => void;
}

export interface GLBufferCounters {
  uploads: number;
  subUpdates: number;
  maps: number;
  unmaps: number;
  bytesUploaded: number; // allocated store bytes, including NULL-source BufferData
  bytesSourceCopied: number;
  nullDataUploads: number;
  bytesMapWritten: number;
  bytesSubUpdated: number;
  contentEpochs: number;
  reclaims: number;
  oom: number;
  sameSizeUploads: number;
  sameSizeBytes: number;
  reusedUploads: number;
  reusedBytes: number;
  bindCalls: number;
  redundantBindCalls: number;
}

export interface GLBufferSubDataStamp {
  valid: boolean;
  predecessorEpoch: number;
  newEpoch: number;
  offset: number;
  size: number;
  logicalStoreSize: number;
}

/** Owned CPU shadow buffer object with monotonic identity and content epoch. */
export class GLBufferObject {
  readonly name: number;
  readonly serial: number;
  contentEpoch = 0;
  usage: number = GL_BUFFER_CONSTANTS.STATIC_DRAW;
  access: number = GL_BUFFER_CONSTANTS.READ_WRITE;
  mapped = false;
  mapPointer = 0;
  mapLength = 0;
  data: Uint8Array = new Uint8Array(0);
  size = 0;
  deleted = false;
  reclaimed = false;
  refCount = 0;
  readonly lastSubDataStamp: GLBufferSubDataStamp = {
    valid: false,
    predecessorEpoch: 0,
    newEpoch: 0,
    offset: 0,
    size: 0,
    logicalStoreSize: 0,
  };

  constructor(name: number, serial: number) {
    this.name = name;
    this.serial = serial;
  }
}

/** Shared buffer namespace managing reserved names, live objects, zombies, and memory budgets. */
export class GLBufferNamespace {
  readonly reserved = new Set<number>();
  readonly objects = new Map<number, GLBufferObject>();
  readonly maxObjectBytes: number;
  readonly maxLiveBytes: number;
  readonly maxNames: number;
  readonly counters: GLBufferCounters = {
    uploads: 0,
    subUpdates: 0,
    maps: 0,
    unmaps: 0,
    bytesUploaded: 0,
    bytesSourceCopied: 0,
    nullDataUploads: 0,
    bytesMapWritten: 0,
    bytesSubUpdated: 0,
    contentEpochs: 0,
    reclaims: 0,
    oom: 0,
    sameSizeUploads: 0,
    sameSizeBytes: 0,
    reusedUploads: 0,
    reusedBytes: 0,
    bindCalls: 0,
    redundantBindCalls: 0,
  };

  private nextSerial = 1;
  private nextGenName = 1;
  private _liveBytes = 0;
  private _onFreeMapping?: (ptr: number) => void;

  constructor(options: GLBufferBudgetOptions = {}) {
    this.maxObjectBytes = options.maxObjectBytes ?? DEFAULT_MAX_OBJECT_BYTES;
    this.maxLiveBytes = options.maxLiveBytes ?? DEFAULT_MAX_LIVE_BYTES;
    this.maxNames = options.maxNames ?? DEFAULT_MAX_NAMES;
    this._onFreeMapping = options.onFreeMapping;
  }

  get liveBytes(): number {
    return this._liveBytes;
  }

  get nameCount(): number {
    return this.reserved.size + this.objects.size;
  }

  setFreeMappingHandler(fn: (ptr: number) => void): void {
    this._onFreeMapping = fn;
  }

  isBuffer(name: number): boolean {
    return name !== 0 && this.objects.has(name);
  }

  reserveNames(count: number): number[] {
    if (count < 0) {
      throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
    }
    if (count === 0) {
      return [];
    }
    if (this.nameCount + count > this.maxNames) {
      this.counters.oom++;
      throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
    }
    const names: number[] = [];
    while (names.length < count) {
      const candidate = this.nextGenName;
      this.nextGenName = candidate >= 0xffffffff ? 1 : candidate + 1;
      if (candidate === 0 || this.reserved.has(candidate) || this.objects.has(candidate)) {
        continue;
      }
      this.reserved.add(candidate);
      names.push(candidate);
    }
    return names;
  }

  getOrCreateOnBind(name: number): GLBufferObject {
    const existing = this.objects.get(name);
    if (existing) {
      return existing;
    }
    const wasReserved = this.reserved.delete(name);
    if (!wasReserved && this.nameCount + 1 > this.maxNames) {
      this.counters.oom++;
      throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
    }
    const obj = new GLBufferObject(name, this.nextSerial++);
    this.objects.set(name, obj);
    return obj;
  }

  retain(obj: GLBufferObject): GLBufferObject {
    obj.refCount++;
    return obj;
  }

  release(obj: GLBufferObject, freeFn?: (ptr: number) => void): void {
    if (obj.refCount > 0) {
      obj.refCount--;
    }
    if (obj.deleted && obj.refCount === 0) {
      this.reclaimObject(obj, freeFn);
    }
  }

  deleteName(name: number, currentBindings?: GLBufferBindings, freeFn?: (ptr: number) => void): void {
    if (name === 0) {
      return;
    }
    this.reserved.delete(name);
    const obj = this.objects.get(name);
    if (!obj) {
      return;
    }
    this.objects.delete(name);
    obj.deleted = true;
    currentBindings?.detachObject(obj, freeFn);
    if (obj.refCount === 0) {
      this.reclaimObject(obj, freeFn);
    }
  }

  checkAndApplyData(
    obj: GLBufferObject,
    newSize: number,
    usage: number,
    newData: Uint8Array,
    freeFn?: (ptr: number) => void,
  ): void {
    if (obj.mapped && obj.mapPointer !== 0) {
      const free = freeFn ?? this._onFreeMapping;
      free?.(obj.mapPointer);
    }
    obj.mapped = false;
    obj.mapPointer = 0;
    obj.mapLength = 0;
    obj.access = GL_BUFFER_CONSTANTS.READ_WRITE;
    obj.usage = usage;
    this._liveBytes += newSize - obj.size;
    obj.data = newData;
    obj.size = newSize;
    obj.contentEpoch++;
    invalidateJournal(obj);
    obj.lastSubDataStamp.valid = false;
    this.counters.uploads++;
    this.counters.bytesUploaded += newSize;
    this.counters.contentEpochs++;
  }

  assertBudgetForSize(currentSize: number, newSize: number): void {
    if (newSize > this.maxObjectBytes || this._liveBytes - currentSize + newSize > this.maxLiveBytes) {
      this.counters.oom++;
      throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
    }
  }

  dispose(freeFn?: (ptr: number) => void): void {
    this.reserved.clear();
    for (const obj of this.objects.values()) {
      obj.deleted = true;
      if (obj.refCount === 0) {
        this.reclaimObject(obj, freeFn);
      }
    }
    this.objects.clear();
  }

  private reclaimObject(obj: GLBufferObject, freeFn?: (ptr: number) => void): void {
    if (obj.reclaimed) return;
    obj.reclaimed = true;
    reclaimJournal(this, obj);
    obj.lastSubDataStamp.valid = false;
    if (obj.mapped && obj.mapPointer !== 0) {
      const free = freeFn ?? this._onFreeMapping;
      free?.(obj.mapPointer);
    }
    obj.mapped = false;
    obj.mapPointer = 0;
    obj.mapLength = 0;
    if (obj.size > 0) {
      this._liveBytes -= obj.size;
      obj.size = 0;
      obj.data = new Uint8Array(0);
    }
    this.counters.reclaims++;
  }
}

/** Per-context buffer bindings sharing a GLBufferNamespace. */
export class GLBufferBindings {
  readonly namespace: GLBufferNamespace;
  arrayBinding: GLBufferObject | null = null;
  elementBinding: GLBufferObject | null = null;
  readonly attributeBindings = new Map<number, GLBufferObject>();

  constructor(namespace: GLBufferNamespace) {
    this.namespace = namespace;
  }

  getBinding(target: number): GLBufferObject | null {
    if (target === GL_BUFFER_CONSTANTS.ARRAY_BUFFER) {
      return this.arrayBinding;
    }
    if (target === GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER) {
      return this.elementBinding;
    }
    throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
  }

  setBinding(target: number, obj: GLBufferObject | null, freeFn?: (ptr: number) => void): void {
    if (target === GL_BUFFER_CONSTANTS.ARRAY_BUFFER) {
      this.replaceRef(this.arrayBinding, obj, freeFn);
      this.arrayBinding = obj;
      return;
    }
    if (target === GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER) {
      this.replaceRef(this.elementBinding, obj, freeFn);
      this.elementBinding = obj;
      return;
    }
    throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
  }

  setAttributeBinding(slot: number, obj: GLBufferObject | null, freeFn?: (ptr: number) => void): void {
    const prev = this.attributeBindings.get(slot) ?? null;
    if (prev === obj) {
      return;
    }
    if (prev) {
      this.namespace.release(prev, freeFn);
    }
    if (obj) {
      this.namespace.retain(obj);
      this.attributeBindings.set(slot, obj);
    } else {
      this.attributeBindings.delete(slot);
    }
  }

  getAttributeBinding(slot: number): GLBufferObject | null {
    return this.attributeBindings.get(slot) ?? null;
  }

  detachObject(obj: GLBufferObject, freeFn?: (ptr: number) => void): void {
    if (this.arrayBinding === obj) {
      this.arrayBinding = null;
      this.namespace.release(obj, freeFn);
    }
    if (this.elementBinding === obj) {
      this.elementBinding = null;
      this.namespace.release(obj, freeFn);
    }
    for (const [slot, bound] of this.attributeBindings.entries()) {
      if (bound === obj) {
        this.attributeBindings.delete(slot);
        this.namespace.release(obj, freeFn);
      }
    }
  }

  /** Draw-time guard: returns true if any active attribute or element binding is currently mapped. */
  hasMappedDrawConflict(checkElementBuffer = false, enabledSlots?: ReadonlySet<number>): boolean {
    for (const [slot, obj] of this.attributeBindings) {
      if ((!enabledSlots || enabledSlots.has(slot)) && obj.mapped) {
        return true;
      }
    }
    if (checkElementBuffer && this.elementBinding?.mapped) {
      return true;
    }
    return false;
  }

  dispose(freeFn?: (ptr: number) => void): void {
    if (this.arrayBinding) {
      this.namespace.release(this.arrayBinding, freeFn);
      this.arrayBinding = null;
    }
    if (this.elementBinding) {
      this.namespace.release(this.elementBinding, freeFn);
      this.elementBinding = null;
    }
    for (const obj of this.attributeBindings.values()) {
      this.namespace.release(obj, freeFn);
    }
    this.attributeBindings.clear();
  }

  private replaceRef(prev: GLBufferObject | null, next: GLBufferObject | null, freeFn?: (ptr: number) => void): void {
    if (prev === next) {
      return;
    }
    if (next) {
      this.namespace.retain(next);
    }
    if (prev) {
      this.namespace.release(prev, freeFn);
    }
  }
}

function isInImmediateMode(ctx: GLBufferContext): boolean {
  const im = ctx.immediateMode;
  if (typeof im === "boolean") {
    return im;
  }
  if (im && typeof im === "object") {
    return Boolean(im.active ?? im.inBeginEnd);
  }
  return false;
}

function recordError(ctx: GLBufferContext, glError: number): void {
  if (ctx.error === GL_BUFFER_CONSTANTS.NO_ERROR) {
    ctx.error = glError;
  }
}

function assertTarget(target: number): void {
  if (target !== GL_BUFFER_CONSTANTS.ARRAY_BUFFER && target !== GL_BUFFER_CONSTANTS.ELEMENT_ARRAY_BUFFER) {
    throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
  }
}

function requireBound(bindings: GLBufferBindings, target: number): GLBufferObject {
  assertTarget(target);
  const obj = bindings.getBinding(target);
  if (!obj) {
    throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
  }
  return obj;
}

function runGuarded(ctx: GLBufferContext, fn: () => number, fallback = 0): number {
  if (isInImmediateMode(ctx)) {
    recordError(ctx, GL_BUFFER_CONSTANTS.INVALID_OPERATION);
    return fallback;
  }
  try {
    return fn();
  } catch (err) {
    if (err instanceof GLBufferError) {
      recordError(ctx, err.glError);
      return fallback;
    }
    throw err;
  }
}

function asDataView(view: Uint8Array): DataView {
  return new DataView(view.buffer, view.byteOffset, view.byteLength);
}

/** Local diagnostic observer runs after successful API mutation, independently of dispatch route. */
function notifyBufferMutation(kind: "data" | "subdata", namespace: GLBufferNamespace,
  object: GLBufferObject, offset: number, size: number): void {
  const flags = globalThis as {
    __openglVboReplayProbe?: boolean;
    __openglVboMutationObserver?: (kind: "data" | "subdata", namespace: GLBufferNamespace,
      object: GLBufferObject, offset: number, size: number) => void;
    __openglVboMutationObserverError?: string;
  };
  if (flags.__openglVboReplayProbe !== true || typeof flags.__openglVboMutationObserver !== "function") return;
  try { flags.__openglVboMutationObserver(kind, namespace, object, offset, size); }
  catch (error) { flags.__openglVboMutationObserverError = String(error); }
}

function isVboDataStoreReuseEnabled(): boolean {
  return (globalThis as { __openglVboReuseDataStore?: boolean }).__openglVboReuseDataStore === true;
}

export interface GLBufferExports {
  glBindBuffer: Thunk;
  glBindBufferARB: Thunk;
  glGenBuffers: Thunk;
  glGenBuffersARB: Thunk;
  glDeleteBuffers: Thunk;
  glDeleteBuffersARB: Thunk;
  glIsBuffer: Thunk;
  glIsBufferARB: Thunk;
  glBufferData: Thunk;
  glBufferDataARB: Thunk;
  glBufferSubData: Thunk;
  glBufferSubDataARB: Thunk;
  glGetBufferSubData: Thunk;
  glGetBufferSubDataARB: Thunk;
  glMapBuffer: Thunk;
  glMapBufferARB: Thunk;
  glUnmapBuffer: Thunk;
  glUnmapBufferARB: Thunk;
  glGetBufferParameteriv: Thunk;
  glGetBufferParameterivARB: Thunk;
  glGetBufferPointerv: Thunk;
  glGetBufferPointervARB: Thunk;
}

/** Creates ARB and core buffer-object thunk handlers wired to context, bindings, and guest memory. */
export function createBufferExports(
  ctx: GLBufferContext,
  state: GLBufferBindings,
  memory: BufferMemoryAdapter,
): GLBufferExports {
  const ns = state.namespace;
  ns.setFreeMappingHandler(memory.free);

  const bindBuffer: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const name = args[1] >>> 0;
      assertTarget(target);
      const prev = state.getBinding(target);
      if (name === 0) {
        state.setBinding(target, null, memory.free);
        ns.counters.bindCalls++;
        if (prev === null) {
          ns.counters.redundantBindCalls++;
        }
        return 0;
      }
      const obj = ns.getOrCreateOnBind(name);
      state.setBinding(target, obj, memory.free);
      ns.counters.bindCalls++;
      if (prev === obj) {
        ns.counters.redundantBindCalls++;
      }
      return 0;
    });

  const genBuffers: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const n = args[0] | 0;
      const ptr = args[1] >>> 0;
      if (n < 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      if (n === 0) {
        return 0;
      }
      if (ns.nameCount + n > ns.maxNames) {
        ns.counters.oom++;
        throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
      }
      const view = memory.view(ptr, n * 4, true);
      const names = ns.reserveNames(n);
      const dv = asDataView(view);
      for (let i = 0; i < n; i++) {
        dv.setUint32(i * 4, names[i], true);
      }
      return 0;
    });

  const deleteBuffers: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const n = args[0] | 0;
      const ptr = args[1] >>> 0;
      if (n < 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      if (n === 0) {
        return 0;
      }
      const view = memory.view(ptr, n * 4);
      const dv = asDataView(view);
      for (let i = 0; i < n; i++) {
        ns.deleteName(dv.getUint32(i * 4, true), state, memory.free);
      }
      return 0;
    });

  const isBuffer: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => (ns.isBuffer(args[0] >>> 0) ? 1 : 0));

  const bufferData: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const size = args[1] | 0;
      const dataPtr = args[2] >>> 0;
      const usage = args[3] >>> 0;
      assertTarget(target);
      if (!VALID_USAGES.has(usage)) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
      }
      if (size < 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      const obj = requireBound(state, target);
      ns.assertBudgetForSize(obj.size, size);
      const guestView = dataPtr !== 0 && size > 0 ? memory.view(dataPtr, size) : null;
      const canReuseSameSize = size === obj.size && obj.data.byteLength === size && !obj.mapped;
      const reuseStore = canReuseSameSize && isVboDataStoreReuseEnabled();
      let newData: Uint8Array;
      if (reuseStore) {
        newData = obj.data;
      } else {
        try {
          newData = new Uint8Array(size);
        } catch {
          ns.counters.oom++;
          throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
        }
      }
      if (guestView) {
        newData.set(guestView);
      } else if (reuseStore && size > 0) {
        newData.fill(0);
      }
      ns.checkAndApplyData(obj, size, usage, newData, memory.free);
      if (canReuseSameSize) {
        ns.counters.sameSizeUploads++;
        ns.counters.sameSizeBytes += size;
        if (reuseStore) {
          ns.counters.reusedUploads++;
          ns.counters.reusedBytes += size;
        }
      }
      if (guestView) ns.counters.bytesSourceCopied += size;
      else ns.counters.nullDataUploads++;
      obj.lastSubDataStamp.valid = false;
      notifyBufferMutation("data", ns, obj, 0, size);
      return 0;
    });

  const bufferSubData: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const offset = args[1] | 0;
      const size = args[2] | 0;
      const dataPtr = args[3] >>> 0;
      assertTarget(target);
      if (offset < 0 || size < 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      const obj = requireBound(state, target);
      if (obj.mapped) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
      }
      if (offset + size > obj.size) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      if (size === 0) {
        return 0;
      }
      const guestView = memory.view(dataPtr, size);
      obj.data.set(guestView, offset);
      const predecessorEpoch = obj.contentEpoch;
      const newEpoch = ++obj.contentEpoch;
      recordJournalSubData(ns, obj, predecessorEpoch, newEpoch, offset, size);
      ns.counters.subUpdates++;
      ns.counters.bytesSubUpdated += size;
      ns.counters.contentEpochs++;
      const stamp = obj.lastSubDataStamp;
      if ((globalThis as { __openglDeferredVboSubDataRanges?: boolean }).__openglDeferredVboSubDataRanges === true) {
        stamp.predecessorEpoch = predecessorEpoch;
        stamp.newEpoch = newEpoch;
        stamp.offset = offset;
        stamp.size = size;
        stamp.logicalStoreSize = obj.size;
        stamp.valid = true;
      } else if (stamp.valid) {
        stamp.valid = false;
      }
      notifyBufferMutation("subdata", ns, obj, offset, size);
      return 0;
    });

  const getBufferSubData: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const offset = args[1] | 0;
      const size = args[2] | 0;
      const dataPtr = args[3] >>> 0;
      assertTarget(target);
      if (offset < 0 || size < 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      const obj = requireBound(state, target);
      if (obj.mapped) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
      }
      if (offset + size > obj.size) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_VALUE);
      }
      if (size === 0) {
        return 0;
      }
      const guestView = memory.view(dataPtr, size, true);
      guestView.set(obj.data.subarray(offset, offset + size));
      return 0;
    });

  const mapBuffer: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const access = args[1] >>> 0;
      assertTarget(target);
      if (!VALID_ACCESS.has(access)) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
      }
      const obj = requireBound(state, target);
      if (obj.mapped) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
      }
      if (obj.size === 0) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
      }
      const ptr = memory.alloc(obj.size) >>> 0;
      if (ptr === 0) {
        ns.counters.oom++;
        throw new GLBufferError(GL_BUFFER_CONSTANTS.OUT_OF_MEMORY);
      }
      if (obj.size > 0) {
        try {
          const guestView = memory.view(ptr, obj.size, true);
          guestView.set(obj.data);
        } catch (err) {
          memory.free(ptr);
          throw err;
        }
      }
      obj.mapped = true;
      invalidateJournal(obj);
      obj.access = access;
      obj.mapPointer = ptr;
      obj.mapLength = obj.size;
      obj.lastSubDataStamp.valid = false;
      ns.counters.maps++;
      return ptr;
    });

  const unmapBuffer: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const obj = requireBound(state, target);
      if (!obj.mapped) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_OPERATION);
      }
      if (obj.access !== GL_BUFFER_CONSTANTS.READ_ONLY) {
        if (obj.mapLength > 0 && obj.mapPointer !== 0) {
          const guestView = memory.view(obj.mapPointer, obj.mapLength);
          obj.data.set(guestView);
          ns.counters.bytesMapWritten += obj.mapLength;
        }
        obj.contentEpoch++;
        ns.counters.contentEpochs++;
      }
      obj.lastSubDataStamp.valid = false;
      invalidateJournal(obj);
      const ptr = obj.mapPointer;
      obj.mapped = false;
      obj.mapPointer = 0;
      obj.mapLength = 0;
      if (ptr !== 0) {
        memory.free(ptr);
      }
      ns.counters.unmaps++;
      return 1;
    });

  const getBufferParameteriv: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const pname = args[1] >>> 0;
      const paramsPtr = args[2] >>> 0;
      assertTarget(target);
      let value: number;
      const obj = requireBound(state, target);
      switch (pname) {
        case GL_BUFFER_CONSTANTS.BUFFER_SIZE:
          value = obj.size | 0;
          break;
        case GL_BUFFER_CONSTANTS.BUFFER_USAGE:
          value = obj.usage | 0;
          break;
        case GL_BUFFER_CONSTANTS.BUFFER_ACCESS:
          value = obj.access | 0;
          break;
        case GL_BUFFER_CONSTANTS.BUFFER_MAPPED:
          value = obj.mapped ? 1 : 0;
          break;
        default:
          throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
      }
      const dv = asDataView(memory.view(paramsPtr, 4, true));
      dv.setInt32(0, value, true);
      return 0;
    });

  const getBufferPointerv: Thunk = (_c, _mem, args) =>
    runGuarded(ctx, () => {
      const target = args[0] >>> 0;
      const pname = args[1] >>> 0;
      const paramsPtr = args[2] >>> 0;
      assertTarget(target);
      if (pname !== GL_BUFFER_CONSTANTS.BUFFER_MAP_POINTER) {
        throw new GLBufferError(GL_BUFFER_CONSTANTS.INVALID_ENUM);
      }
      const obj = requireBound(state, target);
      const dv = asDataView(memory.view(paramsPtr, 4, true));
      dv.setUint32(0, obj.mapped ? obj.mapPointer : 0, true);
      return 0;
    });

  return {
    glBindBuffer: bindBuffer,
    glBindBufferARB: bindBuffer,
    glGenBuffers: genBuffers,
    glGenBuffersARB: genBuffers,
    glDeleteBuffers: deleteBuffers,
    glDeleteBuffersARB: deleteBuffers,
    glIsBuffer: isBuffer,
    glIsBufferARB: isBuffer,
    glBufferData: bufferData,
    glBufferDataARB: bufferData,
    glBufferSubData: bufferSubData,
    glBufferSubDataARB: bufferSubData,
    glGetBufferSubData: getBufferSubData,
    glGetBufferSubDataARB: getBufferSubData,
    glMapBuffer: mapBuffer,
    glMapBufferARB: mapBuffer,
    glUnmapBuffer: unmapBuffer,
    glUnmapBufferARB: unmapBuffer,
    glGetBufferParameteriv: getBufferParameteriv,
    glGetBufferParameterivARB: getBufferParameteriv,
    glGetBufferPointerv: getBufferPointerv,
    glGetBufferPointervARB: getBufferPointerv,
  };
}
