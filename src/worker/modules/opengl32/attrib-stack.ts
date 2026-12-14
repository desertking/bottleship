import type { GLArrayPointer, GLLightState, GLTextureUnit, OpenGLContext } from "./context";
import { GL_STACK_OVERFLOW, GL_STACK_UNDERFLOW } from "./constants";

const MAX_ATTRIB_STACK_DEPTH = 16;

const GL_CURRENT_BIT = 0x1;
const GL_POINT_BIT = 0x2;
const GL_LINE_BIT = 0x4;
const GL_POLYGON_BIT = 0x8;
const GL_PIXEL_MODE_BIT = 0x20;
const GL_LIGHTING_BIT = 0x40;
const GL_FOG_BIT = 0x80;
const GL_DEPTH_BUFFER_BIT = 0x100;
const GL_STENCIL_BUFFER_BIT = 0x400;
const GL_VIEWPORT_BIT = 0x800;
const GL_TRANSFORM_BIT = 0x1000;
const GL_ENABLE_BIT = 0x2000;
const GL_COLOR_BUFFER_BIT = 0x4000;
const GL_HINT_BIT = 0x8000;
const GL_TEXTURE_BIT = 0x40000;
const GL_SCISSOR_BIT = 0x80000;

const GL_CLIENT_PIXEL_STORE_BIT = 0x1;
const GL_CLIENT_VERTEX_ARRAY_BIT = 0x2;

const range = (first: number, count: number): number[] => Array.from({ length: count }, (_, i) => first + i);

const GROUPS: ReadonlyArray<{ bit: number; fields: readonly (keyof OpenGLContext)[]; caps: readonly number[] }> = [
    { bit: GL_CURRENT_BIT, fields: ["currentColor", "currentNormal", "currentTexCoord", "rasterPosX", "rasterPosY", "rasterPosZ", "rasterPosW", "rasterPosValid"], caps: [] },
    { bit: GL_POINT_BIT, fields: ["pointSize"], caps: [0x0B10] },
    { bit: GL_LINE_BIT, fields: ["lineWidth", "lineStippleFactor", "lineStipplePattern"], caps: [0x0B20, 0x0B24] },
    { bit: GL_POLYGON_BIT, fields: ["cullFace", "frontFace", "polygonModeFront", "polygonModeBack", "polygonOffsetFactor", "polygonOffsetUnits"], caps: [0x0B44, 0x0B41, 0x0B42, 0x8037, 0x2A01, 0x2A02] },
    { bit: GL_PIXEL_MODE_BIT, fields: ["pixelZoomX", "pixelZoomY"], caps: [] },
    {
        bit: GL_LIGHTING_BIT,
        fields: [
            "shadeModel", "lights", "lightModelAmbient", "colorMaterialFace", "colorMaterialParam",
            "materialFrontAmbient", "materialFrontDiffuse", "materialFrontSpecular", "materialFrontEmission", "materialFrontShininess",
            "materialBackAmbient", "materialBackDiffuse", "materialBackSpecular", "materialBackEmission", "materialBackShininess",
        ],
        caps: [0x0B50, 0x0B57, ...range(0x4000, 8)],
    },
    { bit: GL_FOG_BIT, fields: ["fogMode", "fogDensity", "fogStart", "fogEnd", "fogColor"], caps: [0x0B60] },
    { bit: GL_DEPTH_BUFFER_BIT, fields: ["depthFunc", "depthMask", "clearDepth"], caps: [0x0B71] },
    {
        bit: GL_STENCIL_BUFFER_BIT,
        fields: ["stencilFunc", "stencilRef", "stencilMask", "stencilFail", "stencilZFail", "stencilZPass", "stencilWriteMask", "clearStencil"],
        caps: [0x0B90],
    },
    { bit: GL_VIEWPORT_BIT, fields: ["viewportX", "viewportY", "viewportW", "viewportH", "viewportFromGuest", "depthRangeNear", "depthRangeFar"], caps: [] },
    { bit: GL_TRANSFORM_BIT, fields: ["matrixMode", "clipPlanes"], caps: [0x0BA1, 0x803A, ...range(0x3000, 6)] },
    {
        bit: GL_COLOR_BUFFER_BIT,
        fields: ["alphaFunc", "alphaRef", "blendSrc", "blendDst", "logicOp", "colorMaskR", "colorMaskG", "colorMaskB", "colorMaskA", "clearR", "clearG", "clearB", "clearA"],
        caps: [0x0BC0, 0x0BE2, 0x0BD0, 0x0BF1, 0x0BF2],
    },
    { bit: GL_SCISSOR_BIT, fields: ["scissorX", "scissorY", "scissorW", "scissorH", "scissorFromGuest"], caps: [0x0C11] },
    { bit: GL_TEXTURE_BIT, fields: ["activeTextureUnit"], caps: [] },
];

const CLIENT_GROUPS: ReadonlyArray<{ bit: number; fields: readonly (keyof OpenGLContext)[] }> = [
    {
        bit: GL_CLIENT_PIXEL_STORE_BIT,
        fields: ["unpackAlignment", "unpackRowLength", "unpackSkipPixels", "unpackSkipRows", "packAlignment", "packRowLength", "packSkipPixels", "packSkipRows"],
    },
    { bit: GL_CLIENT_VERTEX_ARRAY_BIT, fields: ["vertexArray", "normalArray", "colorArray", "texCoordArrays", "clientActiveTextureUnit"] },
];

type Saved = unknown;

export interface GLAttribEntry {
    mask: number;
    fields: Array<[string, Saved]>;
    caps: Array<[number, boolean]>;
    units: GLTextureUnit[] | null;
    unitEnables: Array<[boolean, number]> | null;
    hints: Array<[number, number]> | null;
}

export interface GLClientAttribEntry {
    mask: number;
    fields: Array<[string, Saved]>;
}

export interface GLAttribStacks {
    server: GLAttribEntry[];
    client: GLClientAttribEntry[];
}

export const GL_ATTRIB_SCHEMA = {
    server: ["caps", "fields", "hints", "mask", "unitEnables", "units"],
    client: ["fields", "mask"],
    stacks: ["client", "server"],
};

// @participant(opengl32-attrib)
const stacks = new WeakMap<OpenGLContext, GLAttribStacks>();

function stacksOf(ctx: OpenGLContext): GLAttribStacks {
    let s = stacks.get(ctx);
    if (!s) stacks.set(ctx, s = { server: [], client: [] });
    return s;
}

function copy<T>(value: T): T {
    return structuredClone(value);
}

function assign(ctx: OpenGLContext, key: string, value: Saved): void {
    const target = ctx as unknown as Record<string, unknown>;
    const current = target[key];
    if (ArrayBuffer.isView(current) && ArrayBuffer.isView(value) && (current as Float32Array).length === (value as Float32Array).length) {
        (current as Float32Array).set(value as Float32Array);
        return;
    }
    if (key === "lights" && Array.isArray(current) && Array.isArray(value)) {
        (value as GLLightState[]).forEach((light, i) => {
            const into = (current as GLLightState[])[i];
            if (!into) return;
            for (const [k, v] of Object.entries(light)) assign(into as unknown as OpenGLContext, k, v);
        });
        return;
    }
    if (key === "currentTexCoord" && Array.isArray(current) && Array.isArray(value)) {
        (value as Float32Array[]).forEach((coord, i) => { (current as Float32Array[])[i]?.set(coord); });
        return;
    }
    if (Array.isArray(current) && Array.isArray(value) && (key === "texCoordArrays")) {
        (value as GLArrayPointer[]).forEach((pointer, i) => { if (current[i]) Object.assign(current[i] as GLArrayPointer, pointer); });
        return;
    }
    if (current && typeof current === "object" && value && typeof value === "object" && !Array.isArray(value)) {
        Object.assign(current, value);
        return;
    }
    target[key] = copy(value);
}

function capOn(ctx: OpenGLContext, cap: number): boolean {
    return ctx.enableFlags.has(cap);
}

function setCap(ctx: OpenGLContext, cap: number, on: boolean): void {
    if (on) ctx.enableFlags.add(cap);
    else ctx.enableFlags.delete(cap);
}

export function pushAttrib(ctx: OpenGLContext, mask: number): void {
    const s = stacksOf(ctx);
    if (s.server.length >= MAX_ATTRIB_STACK_DEPTH) {
        ctx.error = GL_STACK_OVERFLOW;
        return;
    }
    const fields: Array<[string, Saved]> = [];
    const caps = new Map<number, boolean>();
    for (const group of GROUPS) {
        if (!(mask & group.bit)) continue;
        for (const key of group.fields) fields.push([key, copy(ctx[key])]);
        for (const cap of group.caps) caps.set(cap, capOn(ctx, cap));
    }
    if (mask & GL_ENABLE_BIT) {
        for (const cap of ctx.enableFlags) caps.set(cap, capOn(ctx, cap));
    }
    const texture = (mask & GL_TEXTURE_BIT) !== 0;
    const enable = (mask & (GL_ENABLE_BIT | GL_TEXTURE_BIT)) !== 0;
    s.server.push({
        mask,
        fields,
        caps: [...caps],
        units: texture ? copy(ctx.textureUnits) : null,
        unitEnables: enable ? ctx.textureUnits.map(u => [u.enabled2d, u.texGenMask] as [boolean, number]) : null,
        hints: mask & GL_HINT_BIT ? [...ctx.hints] : null,
    });
}

export function popAttrib(ctx: OpenGLContext): void {
    const entry = stacksOf(ctx).server.pop();
    if (!entry) {
        ctx.error = GL_STACK_UNDERFLOW;
        return;
    }
    for (const [key, value] of entry.fields) assign(ctx, key, value);
    if (entry.mask & GL_ENABLE_BIT) {
        const saved = new Set(entry.caps.filter(([, on]) => on).map(([cap]) => cap));
        for (const cap of [...ctx.enableFlags]) if (capOn(ctx, cap) && !saved.has(cap)) setCap(ctx, cap, false);
    }
    for (const [cap, on] of entry.caps) setCap(ctx, cap, on);
    if (entry.units) {
        entry.units.forEach((unit, i) => {
            const into = ctx.textureUnits[i];
            if (!into) return;
            for (const [k, v] of Object.entries(unit)) {
                if (k !== "enabled2d" && k !== "texGenMask") assign(into as unknown as OpenGLContext, k, v);
            }
        });
    }
    if (entry.unitEnables) {
        entry.unitEnables.forEach(([enabled2d, texGenMask], i) => {
            const into = ctx.textureUnits[i];
            if (!into) return;
            into.enabled2d = enabled2d;
            into.texGenMask = texGenMask;
        });
    }
    if (entry.hints) ctx.hints = new Map(entry.hints);
}

export function pushClientAttrib(ctx: OpenGLContext, mask: number): void {
    const s = stacksOf(ctx);
    if (s.client.length >= MAX_ATTRIB_STACK_DEPTH) {
        ctx.error = GL_STACK_OVERFLOW;
        return;
    }
    const fields: Array<[string, Saved]> = [];
    for (const group of CLIENT_GROUPS) {
        if (mask & group.bit) for (const key of group.fields) fields.push([key, copy(ctx[key])]);
    }
    s.client.push({ mask, fields });
}

export function popClientAttrib(ctx: OpenGLContext): void {
    const entry = stacksOf(ctx).client.pop();
    if (!entry) {
        ctx.error = GL_STACK_UNDERFLOW;
        return;
    }
    for (const [key, value] of entry.fields) assign(ctx, key, value);
}

export function attribStackDepths(ctx: OpenGLContext): { server: number; client: number } {
    const s = stacksOf(ctx);
    return { server: s.server.length, client: s.client.length };
}

export function captureAttribStacks(ctx: OpenGLContext): GLAttribStacks {
    return copy(stacksOf(ctx));
}

export function restoreAttribStacks(ctx: OpenGLContext, saved: GLAttribStacks): void {
    stacks.set(ctx, copy(saved));
}

export function clearAttribStacks(ctx: OpenGLContext): void {
    stacks.delete(ctx);
}
