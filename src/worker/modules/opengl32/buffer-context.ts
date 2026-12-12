import { getRawBufferGatherDiagnostics, resetRawBufferGatherCache } from "./buffer-gather-cache";
import { getDenseBufferCensus, resetDenseBufferCensus } from "./buffer-census";
import { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { MemoryAccessError } from "../../core/thunking/thunk-errors";
import { MemoryAllocationError } from "../../core/memory/allocation-error";
import { toPlainGuestMemory } from "../../core/memory/guest-memory";
import { OpenGLContext, GLArrayPointer } from "./context";
import type { GuestViews } from "./client-arrays";
import {
    GLBufferBindings,
    GLBufferCounters,
    GLBufferExports,
    GLBufferNamespace,
    GLBufferObject,
    createBufferExports,
} from "./buffer-objects";

export const BUFFER_SLOT_VERTEX = 0;
export const BUFFER_SLOT_COLOR = 1;
export const BUFFER_SLOT_NORMAL = 2;
export const BUFFER_SLOT_TC0 = 3;
export const BUFFER_SLOT_TC1 = 4;

const BUFFER_EXPORT_NAMES: readonly (keyof GLBufferExports)[] = [
    "glBindBuffer", "glBindBufferARB",
    "glGenBuffers", "glGenBuffersARB",
    "glDeleteBuffers", "glDeleteBuffersARB",
    "glIsBuffer", "glIsBufferARB",
    "glBufferData", "glBufferDataARB",
    "glBufferSubData", "glBufferSubDataARB",
    "glGetBufferSubData", "glGetBufferSubDataARB",
    "glMapBuffer", "glMapBufferARB",
    "glUnmapBuffer", "glUnmapBufferARB",
    "glGetBufferParameteriv", "glGetBufferParameterivARB",
    "glGetBufferPointerv", "glGetBufferPointervARB",
];

export interface GLBufferDrawCounters {
    vboDraws: number;
    vboVertices: number;
    clientIndexBytes: number;
}

export interface GLBufferDiagnostics {
    liveBytes: number;
    nameCount: number;
    reservedNames: number;
    objectCount: number;
    arrayBinding: number;
    elementBinding: number;
    attributeBindings: Record<number, number>;
    counters: GLBufferCounters;
    drawCounters: GLBufferDrawCounters;
    contextCount?: number;
    scope?: string;
    census?: ReturnType<typeof getDenseBufferCensus>;
    gatherCache?: ReturnType<typeof getRawBufferGatherDiagnostics>;
}

interface BufferContextEntry {
    bindings: GLBufferBindings;
    exports: GLBufferExports | null;
    drawCounters: GLBufferDrawCounters;
}

interface ShadowViewCacheEntry {
    buffer: ArrayBufferLike;
    byteOffset: number;
    byteLength: number;
    views: GuestViews;
}

const contextEntries = new WeakMap<OpenGLContext, BufferContextEntry>();
const shadowViewsCache = new WeakMap<GLBufferObject, ShadowViewCacheEntry>();
const namespaceOwners = new WeakMap<GLBufferNamespace, Set<OpenGLContext>>();

function freeGuestMapping(ctx: OpenGLContext): (ptr: number) => void {
    return (ptr: number) => ctx.process.memory.free(ptr);
}

export function freeGuestMappingFn(ctx: OpenGLContext): (ptr: number) => void {
    return freeGuestMapping(ctx);
}

/** Non-allocating lookup: returns null when no buffer API has been called on `ctx`. */
export function peekBufferBindings(ctx: OpenGLContext): GLBufferBindings | null {
    return contextEntries.get(ctx)?.bindings ?? null;
}

/** True when VBO feature is explicitly opted in or buffer state has already been created on `ctx`. */
export function isBufferFeatureActive(ctx: OpenGLContext): boolean {
    return (globalThis as { __openglVboEnabled?: boolean }).__openglVboEnabled === true
        || peekBufferBindings(ctx) !== null;
}

export function checkedGuestMemoryView(ctx: OpenGLContext, ptr: number, size: number, write = false): Uint8Array {
    const addr = ptr >>> 0;
    const mem = toPlainGuestMemory(ctx.process.getCurrentMemory());
    if (addr === 0 || size < 0 || addr + size > mem.length) {
        throw new MemoryAccessError(
            `opengl32 buffer memory access out of bounds: 0x${addr.toString(16)} (${size} bytes)`,
        );
    }
    const proc = ctx.process as unknown as {
        addressSpace?: {
            validateRange?(p: number, s: number, access: "r" | "w"): boolean;
            pageTableManager?: { isRangeAccessible?(p: number, s: number, write?: boolean): boolean };
        };
        pageTableManager?: { isRangeAccessible?(p: number, s: number, write?: boolean): boolean };
    };
    if (proc.addressSpace?.validateRange) {
        const ok = proc.addressSpace.validateRange(addr, size, write ? "w" : "r");
        if (ok === false) {
            throw new MemoryAccessError(
                `opengl32 buffer memory range invalid: 0x${addr.toString(16)} (${size} bytes)`,
            );
        }
    }
    const ptm = proc.pageTableManager ?? proc.addressSpace?.pageTableManager;
    if (ptm?.isRangeAccessible && !ptm.isRangeAccessible(addr, size, write)) {
        throw new MemoryAccessError(
            `opengl32 buffer page range not accessible: 0x${addr.toString(16)} (${size} bytes)`,
        );
    }
    return mem.subarray(addr, addr + size);
}

function ensureContextEntry(ctx: OpenGLContext): BufferContextEntry {
    let entry = contextEntries.get(ctx);
    if (!entry) {
        const ns = new GLBufferNamespace({ onFreeMapping: freeGuestMapping(ctx) });
        entry = {
            bindings: new GLBufferBindings(ns),
            exports: null,
            drawCounters: { vboDraws: 0, vboVertices: 0, clientIndexBytes: 0 },
        };
        contextEntries.set(ctx, entry);
        namespaceOwners.set(ns, new Set([ctx]));
    }
    return entry;
}

function ensureBufferExports(ctx: OpenGLContext): GLBufferExports {
    const entry = ensureContextEntry(ctx);
    if (!entry.exports) {
        const freeFn = freeGuestMapping(ctx);
        entry.exports = createBufferExports(ctx, entry.bindings, {
            view: (ptr: number, size: number, write = false) => checkedGuestMemoryView(ctx, ptr, size, write),
            alloc(size: number): number {
                try {
                    return ctx.process.memory.alloc(size, "HEAP", undefined, 16) >>> 0;
                } catch (err) {
                    if (err instanceof MemoryAllocationError) return 0;
                    throw err;
                }
            },
            free: freeFn,
        });
    }
    return entry.exports;
}

/** Lazily delegates all 22 ARB/core buffer thunks; no state is allocated until first buffer API call. */
export function createContextBufferExports(ctx: OpenGLContext): Record<string, ThunkImplementation> {
    const exports: Record<string, ThunkImplementation> = {};
    for (const name of BUFFER_EXPORT_NAMES) {
        exports[name] = (sysCtx, mem, args) => ensureBufferExports(ctx)[name](sysCtx, mem, args);
    }
    return exports;
}

/** Capture the current GL_ARRAY_BUFFER binding into `slot` if buffer state exists. */
export function captureArrayBuffer(ctx: OpenGLContext, slot: number): void {
    const state = peekBufferBindings(ctx);
    if (!state) return;
    state.setAttributeBinding(slot, state.arrayBinding);
}

export function getAttributeBuffer(ctx: OpenGLContext, slot: number): GLBufferObject | null {
    return peekBufferBindings(ctx)?.getAttributeBinding(slot) ?? null;
}

export function getElementBuffer(ctx: OpenGLContext): GLBufferObject | null {
    return peekBufferBindings(ctx)?.elementBinding ?? null;
}

export function hasArraySource(ctx: OpenGLContext, slot: number, arr: GLArrayPointer): boolean {
    return arr.enabled && (arr.pointer !== 0 || getAttributeBuffer(ctx, slot) !== null);
}

/** Typed views over an owned CPU shadow buffer, invalidated when `obj.data` backing changes. */
export function bufferViews(obj: GLBufferObject): GuestViews {
    const data = obj.data;
    const off = data.byteOffset;
    const len = data.byteLength;
    const cached = shadowViewsCache.get(obj);
    if (cached && cached.buffer === data.buffer && cached.byteOffset === off && cached.byteLength === len) {
        return cached.views;
    }
    const views: GuestViews = {
        u8: data,
        dv: new DataView(data.buffer, off, len),
        f32: (off & 3) === 0 ? new Float32Array(data.buffer, off, len >>> 2) : null,
        u16: (off & 1) === 0 ? new Uint16Array(data.buffer, off, len >>> 1) : null,
        u32: (off & 3) === 0 ? new Uint32Array(data.buffer, off, len >>> 2) : null,
    };
    shadowViewsCache.set(obj, { buffer: data.buffer, byteOffset: off, byteLength: len, views });
    return views;
}

export function recordBufferDrawStats(ctx: OpenGLContext, vertexCount: number, clientIndexBytes: number, elements: boolean): void {
    const entry = contextEntries.get(ctx);
    if (!entry) return;
    const b = entry.bindings;
    const usedVbo = (elements && b.elementBinding !== null)
        || (ctx.vertexArray.enabled && b.getAttributeBinding(BUFFER_SLOT_VERTEX) !== null)
        || (ctx.colorArray.enabled && b.getAttributeBinding(BUFFER_SLOT_COLOR) !== null)
        || (ctx.normalArray.enabled && b.getAttributeBinding(BUFFER_SLOT_NORMAL) !== null)
        || (ctx.texCoordArrays[0]?.enabled && b.getAttributeBinding(BUFFER_SLOT_TC0) !== null)
        || (ctx.texCoordArrays[1]?.enabled && b.getAttributeBinding(BUFFER_SLOT_TC1) !== null);
    if (usedVbo) {
        entry.drawCounters.vboDraws++;
        entry.drawCounters.vboVertices += vertexCount;
    }
    entry.drawCounters.clientIndexBytes += clientIndexBytes;
}

export function getBufferDiagnostics(ctx: OpenGLContext, contextCount?: number): GLBufferDiagnostics | null {
    const entry = contextEntries.get(ctx);
    if (!entry) return null;
    const { bindings, drawCounters } = entry;
    const ns = bindings.namespace;
    const attributeBindings: Record<number, number> = {};
    for (const [slot, obj] of bindings.attributeBindings) {
        attributeBindings[slot] = obj.name;
    }
    return {
        liveBytes: ns.liveBytes,
        nameCount: ns.nameCount,
        reservedNames: ns.reserved.size,
        objectCount: ns.objects.size,
        arrayBinding: bindings.arrayBinding?.name ?? 0,
        elementBinding: bindings.elementBinding?.name ?? 0,
        attributeBindings,
        counters: { ...ns.counters },
        drawCounters: { ...drawCounters },
        ...(contextCount !== undefined ? { contextCount } : {}),
        scope: "singleContext/noAB2",
        census: getDenseBufferCensus(ctx),
        gatherCache: getRawBufferGatherDiagnostics(ctx),
    };
}

export function disposeBufferBindings(ctx: OpenGLContext): void {
    resetDenseBufferCensus(ctx);
    resetRawBufferGatherCache(ctx);
    const entry = contextEntries.get(ctx);
    if (!entry) return;
    const freeFn = freeGuestMapping(ctx);
    entry.bindings.dispose(freeFn);
    const owners = namespaceOwners.get(entry.bindings.namespace);
    owners?.delete(ctx);
    if (!owners || owners.size === 0) {
        entry.bindings.namespace.dispose(freeFn);
    }
    contextEntries.delete(ctx);
}
