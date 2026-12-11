/**
 * StructCapture write-buffer coverage for fixed-size OpenGL pointer-state setters.
 *
 * Only `glLoadMatrixf` (16 floats) and `glTexGenfv` (4 floats for GL_OBJECT_PLANE /
 * GL_EYE_PLANE across GL_S..GL_Q) are registered here. The guest-side trampoline copies
 * the struct payload into the WBUF ring AT CALL TIME after validating scalar range guards
 * and pointer bounds; the drain handler reads exclusively from the provided ring buffer
 * (`mem8`/`mem32`), never re-reading live guest memory.
 */

import type { ThunkImplementation, WriteBufHandler } from "../../core/thunking/thunk-dispatcher";
import type { StructCaptureScalarGuard } from "../d3d9/capture-trampolines";
import { Logger, LogCategory } from "../../core/logger";
import { APIRegistry } from "../../core/api-registry";
import type { OpenGLContext } from "./context";
import { GL_COMPILE, GL_EYE_PLANE, GL_OBJECT_PLANE, GL_Q, GL_S } from "./constants";
import { applyLoadMatrixfFromMemory } from "./matrix";
import { applyTexGenPlaneFromMemory } from "./state";
import { RECORDED_LOAD_MATRIXF, RECORDED_TEX_GENFV } from "./lists";

export const GL_TEXGENFV_GUARDS: readonly StructCaptureScalarGuard[] = [
    { argIndex: 0, min: GL_S, max: GL_Q },
    { argIndex: 1, min: GL_OBJECT_PLANE, max: GL_EYE_PLANE },
];

/**
 * Register StructCapture WBUF trampolines for `glLoadMatrixf` and `glTexGenfv`.
 * Must be called AFTER `index.ts` installs the display-list wrapper so `ctx.compilingList`
 * semantics are preserved on the ring path.
 *
 * Kill-switches:
 *   - `globalThis.__noGlPointerStateWbuf` disables only this pointer-state wave for clean A/B.
 *   - `globalThis.__noGlStateWbuf` disables all GL state WBUF waves, including this one.
 */
export function registerWriteBufferGLPointerStateFunctions(
    dispatcher: any,
    exports: Record<string, ThunkImplementation>,
    _raw?: Record<string, ThunkImplementation>,
    ctx?: OpenGLContext,
): void {
    if (!ctx || typeof dispatcher?.registerStructCaptureWriteBufferFunction !== "function") return;
    const flags = globalThis as { __noGlPointerStateWbuf?: boolean; __noGlStateWbuf?: boolean };
    if (flags.__noGlPointerStateWbuf || flags.__noGlStateWbuf) {
        Logger.log(
            LogCategory.SYSTEM,
            `[WBUF] opengl32 pointer-state ring DISABLED (${flags.__noGlPointerStateWbuf ? "__noGlPointerStateWbuf" : "__noGlStateWbuf"})`,
        );
        return;
    }

    const apiRegistry = APIRegistry.getInstance();
    let count = 0;

    if (typeof exports["glLoadMatrixf"] === "function") {
        const declared = apiRegistry.getArgCount("opengl32", "glLoadMatrixf");
        if (declared !== undefined && declared !== 1) {
            Logger.error(
                LogCategory.SYSTEM,
                `[WBUF] opengl32:glLoadMatrixf arity 1 disagrees with the API descriptor (${declared}) — left on the OUT trap`,
            );
        } else {
            const matrixHandler: WriteBufHandler = (mem8, mem32, dataPtr) => {
                if (ctx.compilingList !== null && !ctx.replayingList) {
                    const base = (dataPtr >> 2) + 1;
                    const bits: number[] = new Array(16);
                    for (let i = 0; i < 16; i++) bits[i] = mem32[base + i] >>> 0;
                    ctx.compilingCommands.push({ fn: RECORDED_LOAD_MATRIXF, args: bits });
                    if (ctx.compilingListMode === GL_COMPILE) return;
                }
                applyLoadMatrixfFromMemory(ctx, mem8, dataPtr + 4);
            };
            dispatcher.registerStructCaptureWriteBufferFunction(
                "opengl32",
                "glLoadMatrixf",
                1,
                0,
                16,
                matrixHandler,
            );
            count++;
        }
    }

    if (typeof exports["glTexGenfv"] === "function") {
        const declared = apiRegistry.getArgCount("opengl32", "glTexGenfv");
        if (declared !== undefined && declared !== 3) {
            Logger.error(
                LogCategory.SYSTEM,
                `[WBUF] opengl32:glTexGenfv arity 3 disagrees with the API descriptor (${declared}) — left on the OUT trap`,
            );
        } else {
            const planeHandler: WriteBufHandler = (mem8, mem32, dataPtr) => {
                const base = dataPtr >> 2;
                const coord = mem32[base] >>> 0;
                const pname = mem32[base + 1] >>> 0;
                if (ctx.compilingList !== null && !ctx.replayingList) {
                    ctx.compilingCommands.push({
                        fn: RECORDED_TEX_GENFV,
                        args: [
                            coord,
                            pname,
                            mem32[base + 3] >>> 0,
                            mem32[base + 4] >>> 0,
                            mem32[base + 5] >>> 0,
                            mem32[base + 6] >>> 0,
                        ],
                    });
                    if (ctx.compilingListMode === GL_COMPILE) return;
                }
                applyTexGenPlaneFromMemory(ctx, coord, pname, mem8, dataPtr + 12);
            };
            dispatcher.registerStructCaptureWriteBufferFunction(
                "opengl32",
                "glTexGenfv",
                3,
                2,
                4,
                planeHandler,
                GL_TEXGENFV_GUARDS,
            );
            count++;
        }
    }

    Logger.log(
        LogCategory.SYSTEM,
        `[WBUF] Registered ${count} opengl32 pointer-state StructCapture entrypoints`,
    );
}
