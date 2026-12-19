import type { SessionBinding } from "../../savestate/session-binding";
import type { GLClientAttribEntry } from "./attrib-stack";
import type { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import type { GLArrayPointer, OpenGLContext } from "./context";
import type { GLBufferObject } from "./buffer-objects";
import { freeGuestMappingFn, peekBufferBindings } from "./buffer-context";

export const MAX_CLIENT_ATTRIB_STACK_DEPTH = 16;

const GL_CLIENT_PIXEL_STORE_BIT = 0x00000001;
const GL_CLIENT_VERTEX_ARRAY_BIT = 0x00000002;
const GL_STACK_OVERFLOW = 0x0503;
const GL_STACK_UNDERFLOW = 0x0504;
const GL_INVALID_OPERATION = 0x0502;
const GL_ARRAY_BUFFER = 0x8892;
const GL_ELEMENT_ARRAY_BUFFER = 0x8893;

interface PixelStoreSnapshot {
    packAlignment: number;
    packRowLength: number;
    packSkipPixels: number;
    packSkipRows: number;
    unpackAlignment: number;
    unpackRowLength: number;
    unpackSkipPixels: number;
    unpackSkipRows: number;
}

interface VertexArraySnapshot {
    vertexArray: GLArrayPointer;
    normalArray: GLArrayPointer;
    colorArray: GLArrayPointer;
    texCoordArrays: GLArrayPointer[];
    clientActiveTextureUnit: number;
    arrayBinding: GLBufferObject | null;
    elementBinding: GLBufferObject | null;
    attributeBindings: Map<number, GLBufferObject> | null;
}

export interface ClientAttribEntry {
    mask: number;
    pixel: PixelStoreSnapshot | null;
    vertex: VertexArraySnapshot | null;
}

const clientAttribStacks: SessionBinding<"@participant(opengl32-attrib)", WeakMap<OpenGLContext, ClientAttribEntry[]>> = new WeakMap();

function cloneArrayPointer(arr: GLArrayPointer): GLArrayPointer {
    return {
        size: arr.size,
        type: arr.type,
        stride: arr.stride,
        pointer: arr.pointer,
        enabled: arr.enabled,
    };
}

function copyArrayPointer(dst: GLArrayPointer, src: GLArrayPointer): void {
    dst.size = src.size;
    dst.type = src.type;
    dst.stride = src.stride;
    dst.pointer = src.pointer;
    dst.enabled = src.enabled;
}

function releaseVertexBufferRefs(ctx: OpenGLContext, vertex: VertexArraySnapshot): void {
    const bindings = peekBufferBindings(ctx);
    if (!bindings) return;
    const ns = bindings.namespace;
    const freeFn = freeGuestMappingFn(ctx);
    if (vertex.arrayBinding) ns.release(vertex.arrayBinding, freeFn);
    if (vertex.elementBinding) ns.release(vertex.elementBinding, freeFn);
    if (vertex.attributeBindings) {
        for (const obj of vertex.attributeBindings.values()) {
            ns.release(obj, freeFn);
        }
    }
}

export function getClientAttribStackDepth(ctx: OpenGLContext): number {
    return clientAttribStacks.get(ctx)?.length ?? 0;
}

export function getClientAttribStackEntries(ctx: OpenGLContext): readonly ClientAttribEntry[] {
    return clientAttribStacks.get(ctx) ?? [];
}

export function resetClientAttribStack(ctx: OpenGLContext): void {
    const stack = clientAttribStacks.get(ctx);
    if (!stack) return;
    for (let i = stack.length - 1; i >= 0; i--) {
        const entry = stack[i];
        if (entry.vertex) {
            releaseVertexBufferRefs(ctx, entry.vertex);
        }
    }
    stack.length = 0;
    clientAttribStacks.delete(ctx);
}

export function captureClientStack(ctx: OpenGLContext): GLClientAttribEntry[] {
    return getClientAttribStackEntries(ctx).map(({ mask, pixel, vertex }) => {
        const fields: GLClientAttribEntry["fields"] = Object.entries(pixel ?? {});
        if (vertex) {
            for (const key of ["vertexArray", "normalArray", "colorArray", "texCoordArrays", "clientActiveTextureUnit"] as const) {
                fields.push([key, vertex[key]]);
            }
        }
        return structuredClone({ mask, fields });
    });
}

export function restoreClientStack(ctx: OpenGLContext, saved: GLClientAttribEntry[]): void {
    resetClientAttribStack(ctx);
    if (!saved.length) return;
    const stack = structuredClone(saved).map(({ mask, fields }) => {
        const { vertexArray, normalArray, colorArray, texCoordArrays, clientActiveTextureUnit, ...pixel } =
            Object.fromEntries(fields) as unknown as PixelStoreSnapshot & VertexArraySnapshot;
        return {
            mask,
            pixel: mask & GL_CLIENT_PIXEL_STORE_BIT ? pixel : null,
            vertex: mask & GL_CLIENT_VERTEX_ARRAY_BIT ? {
                vertexArray, normalArray, colorArray, texCoordArrays, clientActiveTextureUnit,
                arrayBinding: null, elementBinding: null, attributeBindings: null,
            } : null,
        };
    });
    clientAttribStacks.set(ctx, stack);
}

export function createClientAttribExports(ctx: OpenGLContext): Record<string, ThunkImplementation> {
    const exports: Record<string, ThunkImplementation> = {};

    exports["glPushClientAttrib"] = (_c, _m, args): number => {
        if (ctx.immediateMode) {
            ctx.error ||= GL_INVALID_OPERATION;
            return 0;
        }
        let stack = clientAttribStacks.get(ctx);
        if (stack && stack.length >= MAX_CLIENT_ATTRIB_STACK_DEPTH) {
            ctx.error ||= GL_STACK_OVERFLOW;
            return 0;
        }
        const mask = args[0] >>> 0;

        const pixel: PixelStoreSnapshot | null = (mask & GL_CLIENT_PIXEL_STORE_BIT) !== 0 ? {
            packAlignment: ctx.packAlignment,
            packRowLength: ctx.packRowLength,
            packSkipPixels: ctx.packSkipPixels,
            packSkipRows: ctx.packSkipRows,
            unpackAlignment: ctx.unpackAlignment,
            unpackRowLength: ctx.unpackRowLength,
            unpackSkipPixels: ctx.unpackSkipPixels,
            unpackSkipRows: ctx.unpackSkipRows,
        } : null;

        let vertex: VertexArraySnapshot | null = null;
        if ((mask & GL_CLIENT_VERTEX_ARRAY_BIT) !== 0) {
            const bindings = peekBufferBindings(ctx);
            let arrayBinding: GLBufferObject | null = null;
            let elementBinding: GLBufferObject | null = null;
            let attributeBindings: Map<number, GLBufferObject> | null = null;
            if (bindings) {
                const ns = bindings.namespace;
                arrayBinding = bindings.arrayBinding ? ns.retain(bindings.arrayBinding) : null;
                elementBinding = bindings.elementBinding ? ns.retain(bindings.elementBinding) : null;
                attributeBindings = new Map<number, GLBufferObject>();
                for (const [slot, obj] of bindings.attributeBindings) {
                    attributeBindings.set(slot, ns.retain(obj));
                }
            }
            vertex = {
                vertexArray: cloneArrayPointer(ctx.vertexArray),
                normalArray: cloneArrayPointer(ctx.normalArray),
                colorArray: cloneArrayPointer(ctx.colorArray),
                texCoordArrays: ctx.texCoordArrays.map(cloneArrayPointer),
                clientActiveTextureUnit: ctx.clientActiveTextureUnit,
                arrayBinding,
                elementBinding,
                attributeBindings,
            };
        }

        if (!stack) {
            stack = [];
            clientAttribStacks.set(ctx, stack);
        }
        stack.push({ mask, pixel, vertex });
        return 0;
    };

    exports["glPopClientAttrib"] = (): number => {
        if (ctx.immediateMode) {
            ctx.error ||= GL_INVALID_OPERATION;
            return 0;
        }
        const stack = clientAttribStacks.get(ctx);
        if (!stack || stack.length === 0) {
            ctx.error ||= GL_STACK_UNDERFLOW;
            return 0;
        }
        const entry = stack.pop()!;

        if (entry.pixel) {
            ctx.packAlignment = entry.pixel.packAlignment;
            ctx.packRowLength = entry.pixel.packRowLength;
            ctx.packSkipPixels = entry.pixel.packSkipPixels;
            ctx.packSkipRows = entry.pixel.packSkipRows;
            ctx.unpackAlignment = entry.pixel.unpackAlignment;
            ctx.unpackRowLength = entry.pixel.unpackRowLength;
            ctx.unpackSkipPixels = entry.pixel.unpackSkipPixels;
            ctx.unpackSkipRows = entry.pixel.unpackSkipRows;
        }

        if (entry.vertex) {
            copyArrayPointer(ctx.vertexArray, entry.vertex.vertexArray);
            copyArrayPointer(ctx.normalArray, entry.vertex.normalArray);
            copyArrayPointer(ctx.colorArray, entry.vertex.colorArray);
            for (let i = 0; i < ctx.texCoordArrays.length && i < entry.vertex.texCoordArrays.length; i++) {
                copyArrayPointer(ctx.texCoordArrays[i], entry.vertex.texCoordArrays[i]);
            }
            ctx.clientActiveTextureUnit = entry.vertex.clientActiveTextureUnit;

            const bindings = peekBufferBindings(ctx);
            if (bindings) {
                const freeFn = freeGuestMappingFn(ctx);
                bindings.setBinding(GL_ARRAY_BUFFER, entry.vertex.arrayBinding, freeFn);
                bindings.setBinding(GL_ELEMENT_ARRAY_BUFFER, entry.vertex.elementBinding, freeFn);
                for (const slot of Array.from(bindings.attributeBindings.keys())) {
                    if (!entry.vertex.attributeBindings?.has(slot)) {
                        bindings.setAttributeBinding(slot, null, freeFn);
                    }
                }
                if (entry.vertex.attributeBindings) {
                    for (const [slot, obj] of entry.vertex.attributeBindings) {
                        bindings.setAttributeBinding(slot, obj, freeFn);
                    }
                }
                releaseVertexBufferRefs(ctx, entry.vertex);
            }
        }
        return 0;
    };

    return exports;
}
