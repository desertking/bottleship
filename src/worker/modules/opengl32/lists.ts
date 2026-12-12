import { needsTextureSideband } from "./cube-coordinates";
import type { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import type { GLDisplayList, GLListCommand, OpenGLContext } from "./context";
import {
    GL_COMPILE, GL_COMPILE_AND_EXECUTE, GL_INVALID_VALUE, GL_INVALID_OPERATION, GL_RENDER,
    GL_2_BYTES, GL_3_BYTES, GL_4_BYTES, GL_UNSIGNED_BYTE, GL_SHORT, GL_UNSIGNED_SHORT,
    GL_INT, GL_UNSIGNED_INT, GL_BYTE, GL_FLOAT,
} from "./constants";
import { createListPrimitiveCompiler, emitListPrimitive, type ListPrimitive } from "./list-primitives";

import { compileListMesh, drawListMesh, type ListMesh } from "./list-mesh";
import { savestatesEnabled } from "../../savestate/participant";
import { applyLoadMatrixfBits } from "./matrix";
import { applyTexGenPlaneBits } from "./state";
import { INTERNAL_LIST_BARRIER, resetListRecordingState } from "./array-list-recording";

const RECORDED_CALL_LISTS = "glCallListsRecorded";
export const RECORDED_LOAD_MATRIXF = "glLoadMatrixfRecorded";
export const RECORDED_TEX_GENFV = "glTexGenfvRecorded";
const MAX_LIST_NESTING = 64;
const MAX_PLAN_ITEMS = 65536;
const MAX_LIST_GEOMETRY_BYTES = 32 * 1024 * 1024;

type ListItem = GLListCommand | ListPrimitive;
type ListPlan = { items: ListItem[] | null; base: number | null };

function readListNames(ctx: OpenGLContext, args: number[], visit: (name: number) => void): void {
    const n = args[0] | 0;
    const type = args[1] >>> 0;
    let ptr = args[2] >>> 0;
    if (n <= 0 || ptr === 0) return;

    const mem = ctx.process.getCurrentMemory();
    const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    for (let i = 0; i < n; i++) {
        switch (type) {
            case GL_BYTE: visit(view.getInt8(ptr)); ptr++; break;
            case GL_UNSIGNED_BYTE: visit(view.getUint8(ptr)); ptr++; break;
            case GL_SHORT: visit(view.getInt16(ptr, true)); ptr += 2; break;
            case GL_UNSIGNED_SHORT: visit(view.getUint16(ptr, true)); ptr += 2; break;
            case GL_INT: visit(view.getInt32(ptr, true)); ptr += 4; break;
            case GL_UNSIGNED_INT: visit(view.getUint32(ptr, true)); ptr += 4; break;
            case GL_FLOAT: visit(view.getFloat32(ptr, true) | 0); ptr += 4; break;
            case GL_2_BYTES: visit(view.getUint16(ptr)); ptr += 2; break;
            case GL_3_BYTES: visit((view.getUint16(ptr) << 8) | view.getUint8(ptr + 2)); ptr += 3; break;
            case GL_4_BYTES: visit(view.getUint32(ptr)); ptr += 4; break;
            default: return;
        }
    }
}

export function snapshotCallLists(ctx: OpenGLContext, args: number[]): GLListCommand {
    const command: GLListCommand = { fn: RECORDED_CALL_LISTS, args: [] };
    readListNames(ctx, args, name => command.args.push(name));
    return command;
}

export function createListExports(ctx: OpenGLContext): Record<string, ThunkImplementation> {
    const exports: Record<string, ThunkImplementation> = {};
    const compilePrimitive = createListPrimitiveCompiler(ctx);
    // @transient(opt-in GPU geometry is disabled for sessions with savestates)
    const meshes = new WeakMap<GLDisplayList, ListMesh>();
    // @transient(GPU mesh byte budget per display-list table, rebuilt when lists are replayed after a restore)
    const meshBytes = new WeakMap<OpenGLContext["displayLists"], number>();

    function dropMesh(list: GLDisplayList): void {
        const mesh = meshes.get(list);
        if (!mesh) return;
        meshes.delete(list);
        meshBytes.set(ctx.displayLists, meshBytes.get(ctx.displayLists)! - mesh.vertices.byteLength);
    }
    const gpuListsEnabled = () => (globalThis as { __glListMeshes?: boolean }).__glListMeshes === true && !savestatesEnabled();
    // @transient(prebake cache, rebuilt from the saved display-list commands)
    const localItems = new WeakMap<GLDisplayList, ListItem[] | null>();
    // @transient(prebake cache, rebuilt from the saved display-list commands)
    let plans = new WeakMap<GLDisplayList, ListPlan>();
    // @transient(recursion depth of the replay in progress, zero between calls)
    let replayDepth = 0;

    function compileLocal(list: GLDisplayList): ListItem[] | null {
        // The established prebake has no homogeneous-coordinate stream. Keep
        // untextured lists eligible, but replay textured four-component input.
        if (ctx.textureUnits.some(unit => unit.enabled2d) &&
            list.commands.some(command => /^(glTexCoord4|glMultiTexCoord4)/.test(command.fn))) return null;
        const cached = localItems.get(list);
        if (cached !== undefined) return cached;
        const items: ListItem[] = [];
        const { commands } = list;
        if (commands.some(command => (command.fn === "glEnable" && (command.args[0] === 0x8513 || command.args[0] === 0xc63)))) {
            localItems.set(list, null);
            return null;
        }
        for (let i = 0; i < commands.length; i++) {
            const command = commands[i];
            if (command.fn === "glBegin") {
                let end = i + 1;
                while (end < commands.length && commands[end].fn !== "glEnd") end++;
                const primitive = end < commands.length
                    ? compilePrimitive(commands, i + 1, end, command.args[0] >>> 0) : null;
                if (!primitive) {
                    localItems.set(list, null);
                    return null;
                }
                items.push(primitive);
                i = end;
            } else if (command.fn === "glEnd" || command.fn === "glCallLists") {
                localItems.set(list, null);
                return null;
            } else {
                items.push(command);
            }
        }
        localItems.set(list, items);
        return items;
    }

    function resolvePlan(list: GLDisplayList): ListItem[] | null {
        const startBase = ctx.listBase;
        const cached = plans.get(list);
        if (cached && (cached.base === null || cached.base === startBase)) return cached.items;

        const items: ListItem[] = [];
        const stack = new Set<GLDisplayList>();
        let base = startBase;
        let relative = false;
        let budget = MAX_PLAN_ITEMS;
        const append = (current: GLDisplayList | undefined): boolean => {
            if (!current) return true;
            if (stack.size >= MAX_LIST_NESTING || stack.has(current)) return false;
            const local = compileLocal(current);
            if (!local) return false;
            stack.add(current);
            for (const item of local) {
                if (--budget < 0) return false;
                if ("fn" in item && item.fn === "glCallList") {
                    if (!append(ctx.displayLists.get(item.args[0] >>> 0))) return false;
                } else if ("fn" in item && item.fn === RECORDED_CALL_LISTS) {
                    relative = true;
                    for (const offset of item.args) {
                        if (--budget < 0 || !append(ctx.displayLists.get((base + offset) >>> 0))) return false;
                    }
                } else {
                    if ("fn" in item && item.fn === "glListBase") base = item.args[0] >>> 0;
                    items.push(item);
                }
            }
            stack.delete(current);
            return true;
        };
        const resolved = append(list) ? items : null;
        plans.set(list, { items: resolved, base: relative ? startBase : null });
        return resolved;
    }

    const replayList: ThunkImplementation = (sysCtx, mem, args) => {
        const list = ctx.displayLists.get(args[0] >>> 0);
        if (!list || replayDepth >= MAX_LIST_NESTING) return 0;

        if (replayDepth === 0 && ctx.renderMode === GL_RENDER && gpuListsEnabled()) {
            const mesh = meshes.get(list);
            if (mesh && drawListMesh(ctx, mesh)) return 0;
        }

        const glModule = ctx.process.getModule("opengl32");
        const table = glModule?.exports;
        if (!table) return 0;
        const run = (cmd: GLListCommand): void => {
            if (cmd.fn === RECORDED_CALL_LISTS) {
                for (const name of cmd.args) replayList(sysCtx, mem, [(ctx.listBase + name) >>> 0]);
            } else if (cmd.fn === RECORDED_LOAD_MATRIXF) {
                applyLoadMatrixfBits(ctx, cmd.args);
            } else if (cmd.fn === RECORDED_TEX_GENFV) {
                applyTexGenPlaneBits(ctx, cmd.args[0], cmd.args[1], cmd.args, 2);
            } else if (cmd.fn === INTERNAL_LIST_BARRIER) {
                // No-op barrier forcing raw replay for snapshotted VBO/array draws.
            } else {
                const fn = table[cmd.fn];
                if (typeof fn === "function") fn(sysCtx, mem, cmd.args);
            }
        };

        const prevReplay = ctx.replayingList;
        ctx.replayingList = true;
        replayDepth++;
        try {
            const plan = replayDepth === 1 && !ctx.immediateMode && ctx.renderMode !== 0x1c02
                && !needsTextureSideband(ctx) ? resolvePlan(list) : null;
            for (const item of plan ?? list.commands) {
                if ("fn" in item) run(item);
                else emitListPrimitive(ctx, item, run);
            }
        } finally {
            replayDepth--;
            ctx.replayingList = prevReplay;
        }
        return 0;
    };

    exports['glGenLists'] = (_c, _m, args): number => {
        const range = args[0] | 0;
        if (range <= 0) return 0;
        const base = ctx.nextListId;
        ctx.nextListId += range;
        return base;
    };

    exports['glDeleteLists'] = (_c, _m, args): number => {
        const list = args[0] >>> 0;
        const range = args[1] | 0;
        let deleted = false;
        for (let i = 0; i < range; i++) {
            const id = (list + i) >>> 0;
            const entry = ctx.displayLists.get(id);
            if (!entry) continue;
            dropMesh(entry);
            ctx.displayLists.delete(id);
            deleted = true;
        }
        if (deleted) plans = new WeakMap();
        return 0;
    };

    exports['glNewList'] = (_c, _m, args): number => {
        const list = args[0] >>> 0;
        const mode = args[1] >>> 0;
        if (list === 0) { ctx.error = GL_INVALID_VALUE; return 0; }
        if (mode !== GL_COMPILE && mode !== GL_COMPILE_AND_EXECUTE) { ctx.error = GL_INVALID_VALUE; return 0; }
        if (ctx.compilingList !== null) { ctx.error = GL_INVALID_OPERATION; return 0; }
        ctx.compilingList = list;
        ctx.compilingListMode = mode;
        ctx.compilingCommands = [];
        resetListRecordingState(ctx);
        return 0;
    };

    exports['glEndList'] = (): number => {
        if (ctx.compilingList === null) { ctx.error = GL_INVALID_OPERATION; return 0; }
        const list: GLDisplayList = { commands: ctx.compilingCommands, prebaked: null };
        const previous = ctx.displayLists.get(ctx.compilingList);
        if (previous) dropMesh(previous);
        if (gpuListsEnabled()) {
            const used = meshBytes.get(ctx.displayLists) ?? 0;
            const mesh = compileListMesh(ctx, list, MAX_LIST_GEOMETRY_BYTES - used);
            if (mesh) {
                meshes.set(list, mesh);
                meshBytes.set(ctx.displayLists, used + mesh.vertices.byteLength);
            }
        }
        ctx.displayLists.set(ctx.compilingList, list);
        plans = new WeakMap();
        ctx.compilingList = null;
        ctx.compilingCommands = [];
        resetListRecordingState(ctx);
        return 0;
    };

    exports['glCallList'] = replayList;

    exports['glCallLists'] = (sysCtx, mem, args): number => {
        readListNames(ctx, args, name => replayList(sysCtx, mem, [(ctx.listBase + name) >>> 0]));
        return 0;
    };

    exports['glListBase'] = (_c, _m, args): number => {
        ctx.listBase = args[0] >>> 0;
        return 0;
    };

    exports['glIsList'] = (_c, _m, args): number => {
        return ctx.displayLists.has(args[0] >>> 0) ? 1 : 0;
    };

    return exports;
}
