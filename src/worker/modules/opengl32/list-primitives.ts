import type { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { GL_SELECT, GL_TEXTURE0 } from "./constants";
import { applyColorMaterial, type GLListCommand, type OpenGLContext, VERT_FLOATS, VERT_SECONDARY_COLOR } from "./context";
import { assembledVertCount, assembleFlatVerts, createImmediateExports, emitDrawCommandFromPrebaked } from "./immediate";
import { immediateMaterialIndex, resetImmediateMaterials } from "./lighting";
import { SelectionGeometry, selectionListsEnabled } from "./selection-geometry";
import { createMultitextureExports } from "./multitexture";

interface AttributePatch {
    component: number;
    ranges: number[];
    value: number | undefined;
}

interface MaterialStep {
    color: Float32Array | undefined;
    command: GLListCommand;
}

interface PrimitiveVariant {
    vertices: Float32Array;
    inherited: AttributePatch[];
    normal: Float32Array | undefined;
    texCoords: Float32Array[];
    texMasks: number[];
}

export interface ListPrimitive {
    mode: number;
    selection?: SelectionGeometry;
    variants: PrimitiveVariant[];
    materials: MaterialStep[];
    materialIndices: Uint32Array;
    finalColor: Float32Array | undefined;
}

// @transient(constant name set)
const materialNames = new Set(["glMaterialf", "glMateriali", "glMaterialfv", "glMaterialiv"]);
const vertexPattern = /^glVertex[234][fdis]$/;
const normalPattern = /^glNormal3[fdbis]$/;
const colorPattern = /^glColor[34](?:f|d|b|ub|i|ui|s|us)$/;
const texPattern = /^glTexCoord([1-4])([fdis])$/;
const multiTexPattern = /^glMultiTexCoord(1[fd]|2[fd]|[34]f)(?:ARB)?$/;

export function createListPrimitiveCompiler(ctx: OpenGLContext) {
    const scratch: OpenGLContext = Object.assign(Object.create(ctx) as OpenGLContext, {
        enableFlags: new Set(),
        currentColor: new Float32Array(4),
        currentNormal: new Float32Array(3),
        currentTexCoord: ctx.currentTexCoord.map(() => new Float32Array(4)),
        immediateFlatBuf: new Float32Array(256 * VERT_FLOATS),
    });
    const emptyMemory = new Uint8Array(0);
    const handlers = { ...createImmediateExports(scratch), ...createMultitextureExports(scratch) };

    return (commands: GLListCommand[], start: number, end: number, mode: number): ListPrimitive | null => {
        const variants: PrimitiveVariant[] = [];
        const materials: MaterialStep[] = [];
        let finalColor: Float32Array | undefined;
        let materialCount = 0;
        let unitCount = 1;
        for (let i = start; i < end; i++) {
            if (texPattern.test(commands[i].fn)) {
                unitCount = scratch.currentTexCoord.length;
                break;
            }
        }

        for (let unit = 0; unit < unitCount; unit++) {
            scratch.activeTextureUnit = unit;
            scratch.immediateFlatCount = 0;
            materialCount = 0;
            let hasColor = false;
            let pendingColor = false;
            let hasNormal = false;
            const texMasks = scratch.currentTexCoord.map(() => 0);

            for (let i = start; i < end; i++) {
                const cmd = commands[i];
                const { fn, args } = cmd;
                if (materialNames.has(fn)) {
                    if (unit === 0) {
                        materials.push({ color: pendingColor ? scratch.currentColor.slice() : undefined, command: cmd });
                        pendingColor = false;
                    }
                    materialCount++;
                    continue;
                }
                const handler = handlers[fn];
                if (!handler) return null;

                if (vertexPattern.test(fn)) {
                    handler(null as never, emptyMemory, args);
                    const offset = (scratch.immediateFlatCount - 1) * VERT_FLOATS;
                    scratch.immediateFlatBuf[offset + VERT_SECONDARY_COLOR] = materialCount;
                    scratch.immediateFlatBuf[offset + VERT_SECONDARY_COLOR + 1] =
                        (hasColor ? 0xf : 0) | (hasNormal ? 0x70 : 0) |
                        ((texMasks[0] & 3) << 7) | ((texMasks[1] & 3) << 9);
                    continue;
                }

                const tex = texPattern.exec(fn);
                const multiTex = multiTexPattern.exec(fn);
                if (normalPattern.test(fn)) {
                    hasNormal = true;
                } else if (colorPattern.test(fn)) {
                    hasColor = true;
                    pendingColor = true;
                } else if (tex) {
                    const size = tex[1] === "1" && (tex[2] === "f" || tex[2] === "d") ? 2 : Number(tex[1]);
                    texMasks[unit] |= (1 << size) - 1;
                } else if (multiTex) {
                    const target = (args[0] >>> 0) - GL_TEXTURE0;
                    if (target < 0 || target >= texMasks.length) continue;
                    const size = multiTex[1] === "1d" ? 2 : Number(multiTex[1][0]);
                    texMasks[target] |= (1 << size) - 1;
                } else {
                    return null;
                }

                handler(null as never, emptyMemory, args);
            }

            if (unit === 0 && pendingColor) finalColor = scratch.currentColor.slice();
            const count = assembledVertCount(mode, scratch.immediateFlatCount);
            const vertices = new Float32Array(count * VERT_FLOATS);
            assembleFlatVerts(scratch.immediateFlatBuf, scratch.immediateFlatCount, mode, vertices);
            const ranges: number[][] = Array.from({ length: 11 }, () => []);
            for (let offset = 0; offset < vertices.length; offset += VERT_FLOATS) {
                const mask = vertices[offset + VERT_SECONDARY_COLOR + 1];
                for (let component = 0; component < ranges.length; component++) {
                    if (mask & (1 << component)) continue;
                    const spans = ranges[component];
                    const first = offset + 4 + component;
                    if (spans[spans.length - 1] === first) {
                        spans[spans.length - 1] += VERT_FLOATS;
                    } else {
                        spans.push(first, first + VERT_FLOATS);
                    }
                }
                vertices[offset + VERT_SECONDARY_COLOR + 1] = 0;
            }
            const inherited = ranges.flatMap((spans, component) => spans.length > 0
                ? [{ component, ranges: spans, value: undefined }]
                : []);
            variants.push({
                vertices,
                inherited,
                normal: hasNormal ? scratch.currentNormal.slice() : undefined,
                texCoords: scratch.currentTexCoord.map(coords => coords.slice()),
                texMasks,
            });
        }
        return { mode, variants, materials, materialIndices: new Uint32Array(materialCount + 1), finalColor };
    };
}

export function emitListPrimitive(
    ctx: OpenGLContext, primitive: ListPrimitive, run: (cmd: GLListCommand) => void,
): void {
    const { mode, materials, materialIndices, finalColor } = primitive;
    const variant = primitive.variants[ctx.activeTextureUnit] ?? primitive.variants[0];
    const { vertices, inherited, normal, texCoords, texMasks } = variant;
    const selecting = ctx.renderMode === GL_SELECT && selectionListsEnabled();
    for (const patch of selecting ? [] : inherited) {
        const c = patch.component;
        const value = c < 4 ? ctx.currentColor[c] : c < 7 ? ctx.currentNormal[c - 4]
            : ctx.currentTexCoord[c < 9 ? 0 : 1][(c - 7) % 2];
        if (Object.is(patch.value, value)) continue;
        patch.value = value;
        const { ranges } = patch;
        for (let i = 0; i < ranges.length; i += 2) {
            for (let offset = ranges[i]; offset < ranges[i + 1]; offset += VERT_FLOATS) {
                vertices[offset] = value;
            }
        }
    }

    ctx.immediateMode = true;
    ctx.immediatePrimMode = mode;
    ctx.immediateFlatCount = 0;
    resetImmediateMaterials(ctx);
    let remapMaterials = false;
    const setColor = (color: Float32Array) => {
        ctx.currentColor.set(color);
        applyColorMaterial(ctx);
    };
    try {
        for (let i = 0; i < materials.length; i++) {
            const { color, command } = materials[i];
            if (color) setColor(color);
            run(command);
            if (selecting) continue;
            const index = immediateMaterialIndex(ctx);
            materialIndices[i + 1] = index;
            if (index !== i + 1) remapMaterials = true;
        }
        if (finalColor) setColor(finalColor);
        if (normal) ctx.currentNormal.set(normal);
        for (let unit = 0; unit < texMasks.length; unit++) {
            const mask = texMasks[unit];
            for (let component = 0; component < 4; component++) {
                if (mask & (1 << component)) ctx.currentTexCoord[unit][component] = texCoords[unit][component];
            }
        }

        ctx.immediateMode = false;
        const count = vertices.length / VERT_FLOATS;
        if (count === 0) return;
        if (selecting) {
            // Positions are identical across server texture units. The legacy path
            // selects from the assembled stream, so reuse its mode and ordering.
            (primitive.selection ??= new SelectionGeometry(vertices, mode, count, VERT_FLOATS)).draw(ctx);
            return;
        }
        ctx.immediateFlatCount = count;
        emitDrawCommandFromPrebaked(ctx, mode, vertices, count, remapMaterials ? materialIndices : undefined);
    } finally {
        ctx.immediateMode = false;
        ctx.immediateFlatCount = 0;
        resetImmediateMaterials(ctx);
    }
}
