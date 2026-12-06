/**
 * D3DX9 HLE — single implementation for all versioned d3dx9_XX.dll names.
 */

import { IModule } from '../../core/module';
import { Process } from '../../core/process';
import { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { Logger, LogCategory } from '../../core/logger';
import { d3dx9Module } from '../../api/d3dx9.api';
import { d3d9SplitFlush } from '../d3d9/split';
import { createMathExports } from './math';
import { createSurfaceExports } from './surfaces';
import { createTextureExports } from './textures';
import { createEffectExports, resetEffectState, type EffectSavestate, type SavedEffects } from './effects';
import { captureD3DXBuffers, createBufferExports, resetD3DXBuffers, restoreD3DXBuffers, type SavedD3DXBuffers } from './buffer';
import { createFontExports, resetD3DXFonts } from './font';
import { createEffectPoolExports, resetEffectPools, resetEffectPoolVtable } from './effect-pool';
import { createShaderExports, resetShaderAsmState } from './shaders';
import { captureD3DXCompiler, createCompileShaderExports, resetCompileShaderState, restoreD3DXCompiler, type SavedD3DXCompiler } from './compile-shader';
import { createConstantTableExports, captureD3DXConstantTables, restoreD3DXConstantTables, type SavedD3DXConstantTables, resetD3DXConstantTables } from './constant-table';
import { createTextureRequirementExports } from './texture-requirements';
import { resetEffectInstances } from './effect-state';
import { resetEffectApplyWarnings, resetEffectZeroConstantCensus } from './effect-apply';
import { resetEffectParamWriteCensus } from './effect-values';
import { CaptureRefusal } from '../../savestate/object-codecs';
import type { SaveValue } from '../../savestate/value-codec';
import { savestateParticipants, savestatesEnabled, schemaHash } from '../../savestate/participant';

interface SavedD3dx9 extends SavedEffects {
    buffers: SavedD3DXBuffers;
    compiler: SavedD3DXCompiler | null;
    constantTables: SavedD3DXConstantTables;
}

const effectSchema = ['vtable', 'strings', 'effects'];
const bufferSchema = [...effectSchema, 'buffers'];
const compilerSchema = [...bufferSchema, 'compiler'];

const D3D_OK = 0;
const D3DERR_INVALIDCALL = 0x8876086c;

/** @transient(diagnostics only) */
const warnedStubs = new Set<string>();

function warnOnce(name: string, detail: string): void {
    if (warnedStubs.has(name)) return;
    warnedStubs.add(name);
    Logger.warn(LogCategory.SYSTEM, `d3dx9:${name} stub — ${detail}`);
}

function invalidCall(name: string): number {
    warnOnce(name, 'returning D3DERR_INVALIDCALL');
    return D3DERR_INVALIDCALL;
}

export class D3dx9 implements IModule {
    name = 'd3dx9';
    exports: Record<string, ThunkImplementation> = {};
    private effects?: EffectSavestate;
    private process?: Process;
    private objectApiUsed: string | null = null;

    registerSavestate(): () => void {
        return savestateParticipants.add({
            id: 'd3dx9', version: 5, order: 59, covers: ['d3dx9'],
            schema: [...compilerSchema, 'constantTables'],
            migrations: {
                1: {
                    schemaHash: schemaHash(null),
                    migrate: () => ({ vtable: null, strings: [], effects: [] }),
                },
                2: {
                    schemaHash: schemaHash(effectSchema),
                    migrate: value => ({ ...value as unknown as SavedEffects, buffers: { vtable: null, entries: [] } }) as unknown as SaveValue,
                },
                4: {
                    schemaHash: schemaHash(compilerSchema),
                    migrate: value => ({ ...value as Record<string, SaveValue>, constantTables: { vtable: null, entries: [] } }),
                },
                3: {
                    schemaHash: schemaHash(bufferSchema),
                    migrate: value => ({ ...value as Record<string, SaveValue>, compiler: null }),
                },
            },
            capture: () => {
                if (this.objectApiUsed) throw new CaptureRefusal(`d3dx9: object state may be live after ${this.objectApiUsed}`);
                return {
                    ...(this.effects?.capture() ?? { vtable: null, strings: [], effects: [] }),
                    buffers: captureD3DXBuffers(),
                    compiler: captureD3DXCompiler(),
                    constantTables: captureD3DXConstantTables(),
                } as unknown as SaveValue;
            },
            restore: saved => {
                const state = saved as unknown as SavedD3dx9;
                this.effects?.restore(state);
                // The dispatcher participant clears pending WBUF records later in the restore.
                // Submit the recreated shader objects before it restores the saved queue state.
                d3d9SplitFlush();
                if (this.process) {
                    restoreD3DXBuffers(this.process, state.buffers);
                    restoreD3DXConstantTables(this.process, state.constantTables);
                }
                restoreD3DXCompiler(state.compiler);
                this.objectApiUsed = null;
            },
        });
    }

    initialize(process: Process): void {
        this.process = process;
        const saveEnabled = savestatesEnabled();
        if (saveEnabled) this.registerSavestate();
        const debugMute = () => 0;
        this.exports['DebugSetMute'] = debugMute;
        this.exports['D3DXDebugMute'] = debugMute;
        this.exports['D3DXCheckVersion'] = () => 1;

        Object.assign(this.exports, createMathExports(process.dispatcher));
        Object.assign(this.exports, createSurfaceExports());
        Object.assign(this.exports, createTextureExports());
        Object.assign(this.exports, createTextureRequirementExports());

        Object.assign(this.exports, createEffectExports(process, hooks => { this.effects = hooks; }));
        Object.assign(this.exports, createBufferExports(process), createCompileShaderExports(process));
        Object.assign(this.exports, createShaderExports(process), createConstantTableExports());
        // These helpers can retain object state that lacks a snapshot codec.
        const objectExports = {
            ...createEffectPoolExports(process),
            ...createFontExports(process),
        };
        for (const [name, handler] of Object.entries(objectExports)) {
            this.exports[name] = !saveEnabled ? handler : (...args) => {
                this.objectApiUsed ??= name;
                return handler(...args);
            };
        }

        this.exports['D3DXTessellateNPatches'] = () => D3DERR_INVALIDCALL;
        this.exports['D3DXSavePRTCompBufferToFileW'] = () => D3DERR_INVALIDCALL;

        const fontSpriteStubs = [
            'D3DXCreateSprite',
        ];
        for (const name of fontSpriteStubs) {
            this.exports[name] = () => invalidCall(name);
        }

        for (const func of d3dx9Module.functions) {
            if (!this.exports[func.name]) {
                this.exports[func.name] = () => invalidCall(func.name);
            }
        }
    }

    reset(): void {
        this.objectApiUsed = null;
        warnedStubs.clear();
        resetEffectState();
        resetD3DXBuffers();
        resetD3DXFonts();
        resetEffectPools();
        resetEffectPoolVtable();
        resetShaderAsmState();
        resetCompileShaderState();
        resetD3DXConstantTables();
        // The effect registry is keyed by GUEST pointer: leaving it populated lets a new
        // effect that lands on a recycled address inherit the previous process's model.
        resetEffectInstances();
        resetEffectApplyWarnings();
        resetEffectZeroConstantCensus();
        resetEffectParamWriteCensus();
    }
}
