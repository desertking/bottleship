import type { SessionBinding } from "../../savestate/session-binding";
import { GL_ATTRIB_SCHEMA, captureAttribStacks, restoreAttribStacks, type GLAttribStacks } from "./attrib-stack";
import { configureDeferredGeometryContext, disposeDeferredVboGeometry, getDeferredVboGeometryStats } from "./deferred-vbo-geometry";
import { getSimdIndexWords } from "./client-arrays";
import { readThirdTextureStats } from "./third-texture";
import { registerFastPathGLFunctions } from "./fast-draw";
import { IModule } from "../../core/module";
import { Process } from "../../core/process";
import { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { WebGPUBackend } from "../../backends/webgpu/webgpu-backend";
import { createOpenGLContext, OpenGLContext, GLFrameSnapshot, resetOpenGLContext } from "./context";
import { OpenGLPresenter } from "./presenter";
import { OpenGLBackendExecutor } from "../../backends/webgpu/opengl/opengl-backend-executor";
import { buildOpenGLDebugInfo, OpenGLDebugInfo } from "./diagnostics";
import { createStateExports } from "./state";
import { createMatrixExports } from "./matrix";
import { createQueryExports } from "./query";
import { createImmediateExports, registerWriteBufferGLFunctions } from "./immediate";
import { createTextureExports } from "./texture";
import { createWglExports, createWglState, resetWglState, wglSwapInterval, type WglState } from "./wgl";
import { createListExports, RECORDED_LOAD_MATRIXF, RECORDED_TEX_GENFV, snapshotCallLists } from "./lists";
import { createArrayExports } from "./arrays";
import { createMultitextureExports } from "./multitexture";
import {
    createContextBufferExports, disposeBufferBindings, getBufferDiagnostics,
    peekBufferBindings, type GLBufferDiagnostics,
} from "./buffer-context";
import { captureClientStack, restoreClientStack, createClientAttribExports, resetClientAttribStack } from "./client-attrib";
import {
    notifyListRecordingCommand, recordArrayListCommand, resetListRecordingState,
} from "./array-list-recording";
import { registerWriteBufferGLStateFunctions } from "./wbuf-state";
import { registerWriteBufferGLPointerStateFunctions } from "./pointer-state-wbuf";
import { GL_COMPILE, GL_EYE_PLANE, GL_OBJECT_PLANE, GL_Q, GL_S, GL_TEXTURE0 } from "./constants";
import { resetImmediateMaterials } from "./lighting";
import { savestateParticipants, savestatesEnabled } from "../../savestate/participant";
import type { SaveValue } from "../../savestate/value-codec";
import {
    OPENGL32_SCHEMA, captureOpenGL, createRestoreDebt, migrateOpenGLTexGen, migrateOpenGLCubeData, migrateOpenGLCubeMatrix, prepareOpenGL, restoreOpenGL, settleRestoreDebt,
    type OpenGLSavedState,
} from "./savestate";
import { GLRingRun } from "./ring-run";

/**
 * A display list owns vector attribute values from the compilation call, not
 * the guest address. Canonical scalar commands retain that ownership on raw
 * replay as well as on the prebaked path.
 */
function snapshotAttributeVector(name: string, args: number[], ctx: OpenGLContext): { fn: string; args: number[] } | null {
    const match = /^gl(Vertex|Normal|Color|TexCoord|MultiTexCoord)([1-4])(ub|ui|us|b|s|i|f|d)v(ARB)?$/.exec(name);
    if (!match) return null;
    const family = match[1], count = Number(match[2]), type = match[3];
    const multi = family === "MultiTexCoord";
    // Other MultiTexCoord vector exports are stubs; do not turn them into
    // working scalar calls or read an address the original stub never used.
    if (multi && (type !== "f" || (count !== 2 && count !== 4))) return null;
    const unit = (args[0] >>> 0) - GL_TEXTURE0;
    if (multi && (unit < 0 || unit >= ctx.currentTexCoord.length)) return null;
    const memory = ctx.process.getCurrentMemory();
    const ptr = args[multi ? 1 : 0] >>> 0;
    const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
    const values: number[] = multi ? [args[0]] : [];
    const size = type === "d" ? 8 : type === "f" || type === "i" || type === "ui" ? 4
        : type === "s" || type === "us" ? 2 : 1;
    for (let i = 0; i < count; i++) {
        const offset = ptr + i * size;
        switch (type) {
            // Scalar float thunks consume IEEE bits; doubles consume JS numbers.
            case "f": values.push(view.getUint32(offset, true)); break;
            case "d": values.push(view.getFloat64(offset, true)); break;
            case "i": values.push(view.getInt32(offset, true)); break;
            case "ui": values.push(view.getUint32(offset, true)); break;
            case "s": values.push(view.getInt16(offset, true)); break;
            case "us": values.push(view.getUint16(offset, true)); break;
            case "b": values.push(view.getInt8(offset)); break;
            case "ub": values.push(view.getUint8(offset)); break;
        }
    }
    return { fn: name.replace(/v(ARB)?$/, "$1"), args: values };
}
function snapshotPointerStateCommand(
    name: string,
    args: number[],
    ctx: OpenGLContext,
): { fn: string; args: number[] } | null {
    if (name === "glLoadMatrixf") {
        const ptr = args[0] >>> 0;
        const memory = ctx.process.getCurrentMemory();
        if (ptr === 0 || ptr + 64 > memory.byteLength) return null;
        const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
        const bits: number[] = new Array(16);
        for (let i = 0; i < 16; i++) bits[i] = view.getUint32(ptr + i * 4, true);
        return { fn: RECORDED_LOAD_MATRIXF, args: bits };
    }
    if (name === "glTexGenfv") {
        const coord = args[0] >>> 0;
        const pname = args[1] >>> 0;
        if (coord < GL_S || coord > GL_Q || (pname !== GL_OBJECT_PLANE && pname !== GL_EYE_PLANE)) {
            return null;
        }
        const ptr = args[2] >>> 0;
        const memory = ctx.process.getCurrentMemory();
        if (ptr === 0 || ptr + 16 > memory.byteLength) return null;
        const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
        return {
            fn: RECORDED_TEX_GENFV,
            args: [
                coord,
                pname,
                view.getUint32(ptr, true),
                view.getUint32(ptr + 4, true),
                view.getUint32(ptr + 8, true),
                view.getUint32(ptr + 12, true),
            ],
        };
    }
    return null;
}

const IMMEDIATE_CLIENT_STATE_COMMANDS: SessionBinding<"@transient(immutable command names)", ReadonlySet<string>> = new Set([
    "glVertexPointer", "glNormalPointer", "glColorPointer", "glTexCoordPointer",
    "glEdgeFlagPointer", "glIndexPointer",
    "glEnableClientState", "glDisableClientState",
    "glClientActiveTexture", "glClientActiveTextureARB",
    "glInterleavedArrays",
    "glPushClientAttrib", "glPopClientAttrib",
    "glLockArraysEXT", "glUnlockArraysEXT",
    "glGetIntegerv", "glGetFloatv", "glGetDoublev", "glGetBooleanv",
    "glGetPointerv", "glGetString", "glGetError", "glIsEnabled", "glIsTexture",
    "glGetTexEnvfv", "glGetTexEnviv", "glGetTexParameterfv", "glGetTexParameteriv",
    "glGetTexLevelParameterfv", "glGetTexLevelParameteriv", "glAreTexturesResident",
]);

function isImmediateClientStateCommand(name: string): boolean {
    return IMMEDIATE_CLIENT_STATE_COMMANDS.has(name);
}

export function recordOpenGLDisplayListCall(
    ctx: OpenGLContext,
    name: string,
    args: number[],
): boolean {
    if (ctx.compilingList === null) return false;
    if (peekBufferBindings(ctx) && recordArrayListCommand(ctx, name, args)) {
        return ctx.compilingListMode === GL_COMPILE;
    }
    const snapshot = name === "glCallLists" ? snapshotCallLists(ctx, args)
        : snapshotAttributeVector(name, args, ctx)
        ?? snapshotPointerStateCommand(name, args, ctx);
    const recorded = snapshot ?? { fn: name, args: [...args] };
    ctx.compilingCommands.push(recorded);
    if (peekBufferBindings(ctx)) {
        notifyListRecordingCommand(ctx, recorded.fn, recorded.args.length);
    }
    return ctx.compilingListMode === GL_COMPILE;
}

export class OpenGL32 implements IModule {
    name = "opengl32";
    exports: Record<string, ThunkImplementation> = {};
    private context: OpenGLContext | null = null;
    private wgl: WglState = createWglState();
    private restoreDebt = createRestoreDebt();

    registerSavestate(): () => void {
        const removeAttribs = savestateParticipants.add({
            id: 'opengl32-attrib', version: 1, order: 60, schema: GL_ATTRIB_SCHEMA as unknown as SaveValue,
            capture: () => {
                if (!this.context) throw new Error("opengl32: the module is not initialized");
                const saved = captureAttribStacks(this.context);
                saved.client = captureClientStack(this.context);
                return saved as unknown as SaveValue;
            },
            restore: (saved) => {
                if (!this.context) throw new Error("opengl32: the module is not initialized");
                const { server, client } = saved as unknown as GLAttribStacks;
                restoreAttribStacks(this.context, { server, client: [] });
                restoreClientStack(this.context, client);
            },
        });
        const removeContext = savestateParticipants.add({
            id: 'opengl32', version: 8, order: 59, covers: ['opengl32', 'glu32'], schema: OPENGL32_SCHEMA as unknown as SaveValue,
            migrations: {
                4: { schemaHash: 'ca0bccc7148e42a1', migrate: migrateOpenGLTexGen },
                5: { schemaHash: 'bb8044ebb5fc4461', migrate: migrateOpenGLCubeData },
                6: { schemaHash: '0c646ca0c8d420de', migrate: migrateOpenGLCubeMatrix },
                7: { schemaHash: '3e13d27a9cf9f9da', migrate: saved => saved },
            },
            prepare: () => {
                if (this.context && peekBufferBindings(this.context)) throw new Error("opengl32: diagnostic VBO state cannot be saved as AB2");
                if (this.context && this.context.vertArena.thirdTexCoordUsed > 0) throw new Error("OpenGL third-texture probe: snapshot unavailable");
                return prepareOpenGL(this.context);
            },
            capture: (io) => {
                if (this.context && peekBufferBindings(this.context)) throw new Error("opengl32: diagnostic VBO state cannot be captured as AB2");
                if (!this.context) throw new Error("opengl32: the module is not initialized");
                if (this.context.vertArena.thirdTexCoordUsed > 0) throw new Error("OpenGL third-texture probe: snapshot unavailable");
                return captureOpenGL(this.context, this.wgl, io) as unknown as SaveValue;
            },
            restore: (saved, io) => {
                if (this.context && peekBufferBindings(this.context)) throw new Error("opengl32: diagnostic VBO state cannot restore AB2");
                if (!this.context) throw new Error("opengl32: the module is not initialized");
                restoreOpenGL(this.context, this.wgl, saved as unknown as OpenGLSavedState, io.blob, this.restoreDebt);
                const glu = this.context.process?.getModule?.("glu32") as { dropCachedStrings?: () => void } | undefined;
                glu?.dropCachedStrings?.();
            },
        });
        return () => { removeContext(); removeAttribs(); };
    }

    initialize(process: Process): void {
        if (savestatesEnabled()) this.registerSavestate();
        this.wgl = createWglState();
        this.restoreDebt = createRestoreDebt();
        this.context = createOpenGLContext(process);
        configureDeferredGeometryContext(this.context, () => this.wgl.contexts.size === 1 && this.wgl.currentHglrc !== 0);
        this.context.presenter = new OpenGLPresenter(this.context, () => wglSwapInterval(this.wgl));

        let raw: Record<string, ThunkImplementation> = {};
        Object.assign(this.exports, createStateExports(this.context));
        Object.assign(this.exports, createClientAttribExports(this.context));
        Object.assign(this.exports, createMatrixExports(this.context));
        Object.assign(this.exports, createQueryExports(this.context, {
            vboDiagnosticsAllowed: () => (globalThis as { __openglVboEnabled?: boolean }).__openglVboEnabled !== false
                && this.wgl.contexts.size === 1 && this.wgl.currentHglrc !== 0,
        }));
        Object.assign(this.exports, createImmediateExports(this.context));
        Object.assign(this.exports, createTextureExports(this.context));
        Object.assign(this.exports, createWglExports(this.context, undefined, this.wgl));
        Object.assign(this.exports, createListExports(this.context));
        Object.assign(this.exports, createArrayExports(this.context, () => ({
            color4f: raw["glColor4f"],
            normal3f: raw["glNormal3f"],
            vertex4f: raw["glVertex4f"],
            multiTexCoord4f: raw["glMultiTexCoord4f"],
        })));
        Object.assign(this.exports, createMultitextureExports(this.context));
        Object.assign(this.exports, createContextBufferExports(this.context));

        // Display-list recording wrapper:
        // when glNewList(.., GL_COMPILE/GL_COMPILE_AND_EXECUTE) is active,
        // capture all non-list-control calls into ctx.compilingCommands.
        const listControl = new Set<string>([
            "glNewList",
            "glEndList",
            "glDeleteLists",
            "glGenLists",
            "glIsList",
            // Client selection/feedback state is executed even during GL_COMPILE.
            "glSelectBuffer",
            "glFeedbackBuffer",
            "glRenderMode",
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
        ]);

        raw = { ...this.exports };
        for (const [name, impl] of Object.entries(this.exports)) {
            if (listControl.has(name)) continue;
            this.exports[name] = (sysCtx, mem, args) => {
                const ctx = this.context;
                if (!ctx || ctx.replayingList) {
                    return impl(sysCtx, mem, args);
                }
                if (ctx.compilingList !== null && peekBufferBindings(ctx) && isImmediateClientStateCommand(name)) {
                    return impl(sysCtx, mem, args);
                }

                if (recordOpenGLDisplayListCall(ctx, name, args)) {
                    return 0;
                }

                return impl(sysCtx, mem, args);
            };
        }

        // Register Tier-0 write-buffer stubs for high-frequency immediate-mode functions.
        // Stubs may not exist yet (PE loading is deferred); registerWriteBufferGLFunctions
        // uses the pending-registration mechanism and will be applied at applyPendingRegistrations().
        const runner = (globalThis as { __noGlRingRun?: boolean }).__noGlRingRun ? undefined : new GLRingRun(this.context);
        registerWriteBufferGLFunctions(process.dispatcher, this.context, runner);

        // State / bind / array-pointer entrypoints drain through the table above, so this
        // must run AFTER the display-list wrapper has replaced every entry.
        registerWriteBufferGLStateFunctions(process.dispatcher, this.exports, raw, this.context, runner);
        registerWriteBufferGLPointerStateFunctions(process.dispatcher, this.exports, raw, this.context);
        registerFastPathGLFunctions(process.dispatcher, this.exports);
    }

    setBackend(backend: WebGPUBackend): void {
        if (!this.context) return;
        this.context.backend = backend;
        this.context.executor?.destroy();
        this.context.executor = null;
        settleRestoreDebt(this.context, this.restoreDebt);
    }

    getFrameSnapshot(): GLFrameSnapshot {
        if (!this.context) {
            return { frameId: 0, drawCalls: 0, presents: 0, texUploads: 0, clearCalls: 0, vertexCount: 0 };
        }
        return { ...this.context.frameSnapshot };
    }

    getDebugResourcesInfo(): OpenGLDebugInfo | null {
        if (!this.context) return null;
        return buildOpenGLDebugInfo(this.context);
    }

    getBufferDiagnostics(): GLBufferDiagnostics | null {
        if (!this.context) return null;
        return getBufferDiagnostics(this.context, this.wgl.contexts.size);
    }

    getDeferredGeometryStats(): (ReturnType<typeof getDeferredVboGeometryStats> & { simdIndexWords: number }) | null {
        return this.context ? { ...getDeferredVboGeometryStats(this.context), simdIndexWords: getSimdIndexWords() } : null;
    }

    getThirdTextureStats() {
        const captured = readThirdTextureStats(this.context);
        return captured ? { ...captured, renderedDraws: this.context?.executor?.getRenderedThirdTextureDraws() ?? 0 } : null;
    }

    getContext(): OpenGLContext | null {
        return this.context;
    }

    reset(): void {
        if (this.context) {
            disposeDeferredVboGeometry(this.context);
            resetListRecordingState(this.context);
            resetClientAttribStack(this.context);
            disposeBufferBindings(this.context);
            resetOpenGLContext(this.context);
            resetImmediateMaterials(this.context);
        }
        // The next game gets fresh WGL state: the cached extensions string lived in the old
        // guest memory, and contexts and swap intervals belonged to the old windows.
        resetWglState(this.wgl);
        this.restoreDebt = createRestoreDebt();
    }
}
