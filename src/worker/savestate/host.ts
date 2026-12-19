import { BUFFER_EXPORT_NAMES } from "../modules/opengl32/buffer-names";
import type { PersistedRegistryState } from '../runtime/filesystem/registry-persistence';
import { System } from '../core/system';
import { resolveThunkedDllAlias } from '../core/dll-aliases';
import { restoreBootExceptionHandler } from '../core/bootloader';
import { WwtEmulator } from '../wwt/emulator';
import { urlmonFallbackExports } from '../api/urlmon-fallback';
import { Logger, LogCategory } from '../core/logger';
import { OpfsPackDir, PackedChunkStore, sha256Hex } from './chunk-store';
import { inLanes, STORE_LANES, validateRamManifest, writeRamChunks } from './ram';
import { captureSession, checkSavestate, coverageRefusal, restoreSession, RestoreFailed, savestateIncompatibilities, type SavestateTarget } from './session';
import { CaptureRefusal } from './object-codecs';
import type { ChunkStore } from './chunk-store';
import type { SafePoint } from './halt';
import { savestateParticipants, savestatesEnabled, type ParticipantRegistry } from './participant';
import { fetchStartImageBytes } from './stall-fetch';
import { coverageModules } from './core-participants';
import type { CompatibilityKey } from './container';
import { OpfsDir, SlotStore, type Dir, type SlotInfo } from './slots';
import { gameIdToContainerDir } from '@bottleship/formats/wgb/container-id';
import { WGB_BLOCK_INDEX_ENTRY, type ZipArchive } from '@bottleship/formats/zip';
import { archivePackage, type StartImagePackage } from './package-refs';
import { gameBaseUrl, type DeploymentConfig } from '../../deployment-config';
import { exportStartImage, markStartImageFailed, prefetchPackedStartImage, stageStartImageCandidates, startImageKey, startImageKeys, startImageRegistryFits, START_IMAGE_SLOT, type StartImageExport, type StartImageFile, type StartImageOutcome } from './start-image';

declare const __BUILD_SHA__: string;

export interface BootIdentity {
    gameId: string;
    contentHash: string;
    configHash: string;
    bootLayout: string;
    legacyLayouts: string[];
    child?: true;
}

/** @transient(identity of the current boot, recomputed at every entry point) */
let boot: BootIdentity | null = null;

const text = (s: string) => new TextEncoder().encode(s);

/** @transient(text of the last entry-point failure, named by every later save or load) */
let bootError = '';


export function noteBootError(message: string): void { bootError = message; }

/** @transient(game package of the current boot, read by start image export and staging) */
let bootPackage: StartImagePackage | null = null;

export function noteBootPackage(archive: ZipArchive | null): void { bootPackage = archive ? archivePackage(archive) : null; }

function startImagePackage(): StartImagePackage | undefined {
    return (globalThis as { __startImageRefs?: boolean }).__startImageRefs === false ? undefined : bootPackage ?? undefined;
}


const safeJson = (v: unknown): string => {
    try { return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) ?? ''; } catch { return ''; }
};

export interface BundleEntryKey { name: string; size: number; crc32?: number }
export interface BootLayout { thunks: readonly (readonly [number, string])[]; modules: readonly string[] }

const HOST_ONLY_CONFIG = ['quality', 'qualityUserPref', 'network'];

export function guestConfig(config: Record<string, unknown>): Record<string, unknown> {
    const out = { ...config };
    for (const key of HOST_ONLY_CONFIG) delete out[key];
    return out;
}

function isPackingOnlyEntry(name: string): boolean {
    const lower = name.toLowerCase();
    return lower === 'manifest.json' || lower === WGB_BLOCK_INDEX_ENTRY;
}

function withoutBlockIndex(manifest: unknown): unknown {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return manifest;
    const { blockIndex: _blockIndex, ...rest } = manifest as Record<string, unknown>;
    return rest;
}

export async function noteBootIdentity(input: {
    gameId: string; manifest: unknown; entries: BundleEntryKey[]; config: Record<string, unknown>; layout: BootLayout;
    legacyMprImports?: ReadonlyMap<number, readonly string[]>;
    child?: true;
}): Promise<BootIdentity> {
    const entries = input.entries.filter(e => !isPackingOnlyEntry(e.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map(e => [e.name, e.size, e.crc32 ?? null]);
    const layout = input.layout;
    const legacyLayouts: string[] = [];
    let thunks = layout.thunks;
    let modules = layout.modules;
    const wwt = System.getInstance().process?.v86 instanceof WwtEmulator;
    const addLegacyLayout = async (current: BootLayout, includeCurrent = true): Promise<void> => {
        if (includeCurrent) legacyLayouts.push(await sha256Hex(text(safeJson(current))));
        // The layout-bound WWT images can predate the three transform HLE stubs.
        const optionalFamilies = [/^gm8-(?:collision|name-lookup)-hle@/i];
        if (wwt) optionalFamilies.push(/^dxa-transforms-hle@/i);
        for (const family of optionalFamilies) {
            const thunks: Array<[number, string]> = [];
            let removed = 0;
            for (const [id, name] of current.thunks) {
                if (family.test(name)) removed++;
                else thunks.push([id - removed, name]);
            }
            if (removed) legacyLayouts.push(await sha256Hex(text(safeJson({ thunks, modules: current.modules }))));
        }
    };
    await addLegacyLayout(layout, false);
    let legacyMprImports = input.legacyMprImports;
    {
        const buffers = new Set(BUFFER_EXPORT_NAMES.map(name => "opengl32:" + name.toLowerCase()));
        const kept: Array<[number, string]> = [];
        const imports = new Map<number, readonly string[]>();
        let removed = 0;
        for (const [id, name] of thunks) {
            if (buffers.delete(name.toLowerCase())) removed++;
            else kept.push([id - removed, name]);
            const legacy = legacyMprImports?.get(id);
            if (legacy) imports.set(id - removed, [...(imports.get(id - removed) ?? []), ...legacy]);
        }
        if (removed) {
            thunks = kept;
            if (legacyMprImports) legacyMprImports = imports;
            await addLegacyLayout({ thunks, modules });
        }
    }
    {
        const laterExports = new Set([
            'gdi32:getglyphindicesw',
            'ntdll:ntqueryinformationprocess', 'ntdll:zwqueryinformationprocess', 'ntdll:zwquerysysteminformation',
            'mss32:_ail_get_directsound_info@12', 'mss32:_ail_lock_mutex@0', 'mss32:_ail_unlock_mutex@0',
            'mss32:_ail_quick_load_and_play@12', 'mss32:_ail_register_3d_eos_callback@8', 'mss32:_ail_set_3d_rolloff_factor@8',
            'mss32:_ail_set_3d_user_data@12', 'mss32:_ail_set_digital_master_room_type@8', 'mss32:_ail_set_sample_reverb_levels@12',
            'mss32:_ail_set_stream_reverb_levels@12', 'mss32:_ail_stream_loop_count@4',
            'crt:wcstok', 'crt:_copysign', 'crt:iswascii', 'crt:_resetstkoflw', 'crt:fwprintf', 'crt:swscanf',
            'crt:??0exception@@qae@xz', 'crt:?what@exception@@ubepbdxz',
            'crt:?_set_se_translator@@yap6axipau_exception_pointers@@@zp6axi0@z@z', 'crt:_crt_rtc_init',
            'crt:__security_error_handler',
        ]);
        const kept: Array<[number, string]> = [];
        const priorMprImports = new Map<number, readonly string[]>();
        const once = new Set<string>();
        let removed = 0;
        for (const [id, name] of thunks) {
            const [dll, fn] = name.toLowerCase().split(':', 2);
            const alias = resolveThunkedDllAlias(dll!);
            const family = dll === 'msvcr90' || alias === 'msvcrt' ? 'crt' : alias;
            if (fn !== undefined && laterExports.has(`${family}:${fn}`) && !once.has(`${dll}:${fn}`)) {
                once.add(`${dll}:${fn}`);
                removed++;
                continue;
            }
            kept.push([id - removed, name]);
            const imports = legacyMprImports?.get(id);
            if (imports) priorMprImports.set(id - removed, imports);
        }
        if (removed) {
            thunks = kept;
            if (legacyMprImports) legacyMprImports = priorMprImports;
            await addLegacyLayout({ thunks, modules });
        }
    }
    {
        const wideCrtExports = new Set([
            '_findfirst64', '_findnext64', '_findfirsti64', '_findnexti64', '_wfindfirst', '_wfindnext',
            '_wfindfirsti64', '_wfindnexti64', '_wfindfirst64i32', '_wfindnext64i32', '_wfindfirst64', '_wfindnext64',
            '_wmkdir', '_wrmdir', '_wchdir', '_wgetcwd', '_wgetdcwd', '_wchmod', '_wunlink', '_wremove', '_wrename',
        ]);
        const crt = (dll: string) => dll === 'msvcr90' || resolveThunkedDllAlias(dll) === 'msvcrt';
        const previous: Array<[number, string]> = [];
        const once = new Set<string>();
        let removed = 0;
        for (const [id, name] of thunks) {
            const [dll, fn] = name.toLowerCase().split(':', 2);
            if (fn !== undefined && crt(dll!) && wideCrtExports.has(fn) && !once.has(`${dll}:${fn}`)) {
                once.add(`${dll}:${fn}`);
                removed++;
            } else previous.push([id - removed, name]);
        }
        if (removed) {
            thunks = previous;
            await addLegacyLayout({ thunks, modules });
        }
    }
    // d3dxof was added after the layouts carried by existing start images.
    // The snapshots retain their own thunk table; keep the prior identity reachable.
    {
        let removed = 0;
        const previous: Array<[number, string]> = [];
        for (const [id, name] of thunks) {
            if (name.toLowerCase() === 'd3dxof:directxfilecreate') removed++;
            else previous.push([id - removed, name]);
        }
        const previousModules = modules.filter(name => name.toLowerCase().replace(/\.dll$/, '') !== 'd3dxof');
        if (removed || previousModules.length !== modules.length) {
            thunks = previous;
            modules = previousModules;
            await addLegacyLayout({ thunks, modules });
        }
    }
    // Existing snapshots carry their own thunk table. Walk backwards through
    // releases that added static exports and retain each intermediate layout.
    const beforeCompatibilityExports = [
        'd3dx9:d3dxloadsurfacefromfileinmemory', 'd3dx9:d3dxloadsurfacefromfilea',
        'd3dx9:d3dxloadsurfacefromfilew', 'd3dx9:d3dxplanenormalize',
        'd3dx9:d3dxmatrixscaling', 'd3dx9:d3dxmatrixrotationx',
        'd3dx9:d3dxmatrixrotationz', 'd3dx9:d3dxmatrixrotationquaternion',
        'd3dx9:d3dxquaternionslerp', 'd3dx9:d3dxvec3transformnormal', 'd3dx9:d3dxgetfvfvertexsize',
        'dbghelp:imagervatova',
        'gdiplus:gdipcreatebitmapfromstream', 'gdiplus:gdipcreatebitmapfromstreamicm',
        'gdiplus:gdiploadimagefromstream', 'gdiplus:gdiploadimagefromstreamicm',
        'gdiplus:gdipdrawimagerecti', 'gdiplus:gdipdrawimagerectrecti',
        'gdiplus:gdipcreatefontfamilyfromname', 'gdiplus:gdipgetgenericfontfamilysansserif',
        'gdiplus:gdipgetgenericfontfamilyserif', 'gdiplus:gdipgetgenericfontfamilymonospace',
        'gdiplus:gdipgetfamilyname', 'gdiplus:gdipclonefontfamily',
        'gdiplus:gdipdeletefontfamily', 'gdiplus:gdipisstyleavailable',
        'gdiplus:gdipgetemheight', 'gdiplus:gdipgetcellascent',
        'gdiplus:gdipgetcelldescent', 'gdiplus:gdipgetlinespacing',
        'gdiplus:gdipcreatefont', 'gdiplus:gdipclonefont',
        'gdiplus:gdipdeletefont', 'gdiplus:gdipgetfamily',
        'gdiplus:gdipgetfontsize', 'gdiplus:gdipgetfontstyle',
        'gdiplus:gdipgetfontunit', 'gdiplus:gdipgetfontheight',
        'gdiplus:gdipgetfontheightgivendpi', 'gdiplus:gdipcreatefromhdc',
        'gdiplus:gdipcreatefromhwnd', 'gdiplus:gdipgetdpix',
        'gdiplus:gdipgetdpiy', 'gdiplus:gdipgetlogfontw',
        'kernel32:k32enumprocessmodules', 'kernel32:k32enumprocessmodulesex',
        'kernelbase:k32enumprocessmodules', 'kernelbase:k32enumprocessmodulesex',
        'msvcrt:wcstok_s', 'msvcrt:_lock_file', 'msvcrt:_unlock_file',
        'msvcr90:wcstok_s', 'msvcr90:_lock_file', 'msvcr90:_unlock_file',
        'user32:getprocesswindowstation', 'user32:getuserobjectinformationa',
        'user32:getuserobjectinformationw', 'user32:oemtocharbuffa',
        'mscoree:_corexemain', 'mscoree:corbindtoruntimeex',
        'powrprof:callntpowerinformation',
        'uiautomationcore:uiareturnrawelementprovider',
    ];
    const addedModules = new Set(['msftedit', 'powrprof', 'uiautomationcore']);
    const previousModules = modules.filter(name => !addedModules.has(name.toLowerCase().replace(/\.dll$/, '')));
    const fontAndMmioExports = [
        'gdi32:getcharwidthi', 'gdi32:getcharabcwidthsi', 'gdi32:getcharacterplacementw', 'winmm:mmioopenw',
    ];
    const exportKey = (name: string): string => {
        const [dll, fn] = name.toLowerCase().split(':', 2);
        return resolveThunkedDllAlias(dll!) === 'd3dx9' ? `d3dx9:${fn}` : name.toLowerCase();
    };
    const shaderSemanticsExports = ['d3dx9:d3dxgetshaderinputsemantics'];
    const startupExports = [
        'user32:charupperbuffw', 'user32:charlowerbuffw', 'msvcrt:_setjmp', 'msvcr90:_setjmp', 'oleaut32:oabuildversion',
    ];
    const transposeExports = ['d3dx9:d3dxmatrixtranspose', 'd3dx9:d3dxmatrixmultiplytranspose'];
    const swabExports = ['msvcr90:_swab', 'msvcrt:_swab'];
    const urlmonExports = urlmonFallbackExports.map(({ name }) => `urlmon:${name.toLowerCase()}`);
    function withoutExports(source: BootLayout['thunks'], exports: ReadonlySet<string>): BootLayout['thunks'] {
        const kept: Array<[number, string]> = [];
        let removed = 0;
        for (const [id, name] of source) {
            if (exports.has(exportKey(name))) removed++;
            else kept.push([id - removed, name]);
        }
        return kept;
    }
    // Older D3DX compatibility builds already had the mesh and OEM helpers,
    // before the font/MMIO and CLR-host changes were combined with them.
    const beforeClrHost = new Set([...beforeCompatibilityExports.filter(name =>
        !name.startsWith('d3dx9:') && name !== 'user32:oemtocharbuffa'), ...fontAndMmioExports, ...swabExports,
        ...urlmonExports, ...transposeExports, ...startupExports, ...shaderSemanticsExports]);
    const previousD3dxThunks = withoutExports(thunks, beforeClrHost);
    if (previousD3dxThunks.some(([, name]) => exportKey(name).startsWith('d3dx9:') &&
        beforeCompatibilityExports.includes(exportKey(name)))) {
        await addLegacyLayout({ thunks: previousD3dxThunks, modules: previousModules });
    }
    for (const exports of [
        shaderSemanticsExports,
        startupExports,
        transposeExports,
        urlmonExports,
        beforeCompatibilityExports,
        fontAndMmioExports,
        swabExports,
        ['gdi32:getbitmapdimensionex', 'gdi32:setbitmapdimensionex', 'ole32:cocreateinstanceex', 'ole32:gethglobalfromstream'],
    ]) {
        const firstExports = new Set(exports);
        const previous: Array<[number, string]> = [];
        const priorMprImports = new Map<number, readonly string[]>();
        let removed = 0;
        for (const [id, name] of thunks) {
            if (firstExports.delete(exportKey(name))) removed++;
            else previous.push([id - removed, name]);
            const imports = legacyMprImports?.get(id);
            if (imports) {
                const previousId = id - removed;
                priorMprImports.set(previousId, [...(priorMprImports.get(previousId) ?? []), ...imports]);
            }
        }
        const moduleCount = modules.length;
        if (exports === beforeCompatibilityExports) modules = previousModules;
        if (!removed && moduleCount === modules.length) continue;
        thunks = previous;
        legacyMprImports = priorMprImports;
        await addLegacyLayout({ thunks, modules });
        if (exports === beforeCompatibilityExports) {
            const withoutSwab = withoutExports(thunks, new Set(swabExports));
            if (withoutSwab.length !== thunks.length) await addLegacyLayout({ thunks: withoutSwab, modules });
        }
    }
    const beforeUpstreamSync = new Set([
        'kernel32:readdirectorychangesw', 'kernelbase:readdirectorychangesw',
        'ddraw:acquireddthreadlock', 'ddraw:releaseddthreadlock', 'ddraw:ddinternallock', 'ddraw:ddinternalunlock',
        'ddraw:completecreatesysmemsurface', 'ddraw:d3dparseunknowncommand',
        'msvcrt:_ltow', 'msvcrt:_ltow_s', 'msvcrt:wcscpy_s', 'msvcrt:wcscat_s',
        'msvcrt:wcsncpy_s', 'msvcrt:wcsncat_s', 'msvcrt:_wfullpath', 'msvcrt:_wmakepath_s',
        'msvcrt:_wsplitpath_s', 'msvcrt:swprintf_s', 'msvcrt:_snwprintf_s',
        'mss32:_ail_register_eob_callback@8',
        'mss32:_ail_quick_load_mem@8', 'mss32:_ail_quick_play@8', 'mss32:_ail_quick_status@4',
        'mss32:_ail_quick_set_volume@12', 'mss32:_ail_quick_halt@4', 'mss32:_ail_quick_unload@4',
        'mss32:ail_quick_load_mem', 'mss32:ail_quick_play', 'mss32:ail_quick_status',
        'mss32:ail_quick_set_volume', 'mss32:ail_quick_halt', 'mss32:ail_quick_unload',
    ]);
    const earlier: Array<[number, string]> = [];
    const keptLate: Array<[number, string]> = [];
    const seenOnce = new Set<string>();
    let added = 0;
    let addedOnce = 0;
    let lateMpr = false;
    for (const [id, name] of thunks) {
        const [dll, fn] = name.toLowerCase().split(':', 2);
        const alias = resolveThunkedDllAlias(dll!);
        const key = `${alias}:${fn}`;
        const dropped = alias === 'mpr' || beforeUpstreamSync.has(key);
        if (dropped) added++;
        else earlier.push([id - added, name]);
        if (dropped && (alias !== 'mpr' || !seenOnce.has(key))) {
            seenOnce.add(key);
            addedOnce++;
        } else {
            if (dropped) lateMpr = true;
            keptLate.push([id - addedOnce, name]);
        }
        for (const legacy of legacyMprImports?.get(id) ?? []) {
            earlier.push([id - --added, legacy]);
        }
    }
    const earlierModules = modules.filter(name => name.toLowerCase().replace(/\.dll$/, '') !== 'mpr');
    let lateThunks: Array<[number, string]> | null = lateMpr ? keptLate : null;
    if (added || legacyMprImports?.size || earlierModules.length !== modules.length) {
        thunks = earlier;
        modules = earlierModules;
        await addLegacyLayout({ thunks, modules });
        if (lateThunks) await addLegacyLayout({ thunks: lateThunks, modules });
    }
    for (const exports of [
        ['kernel32:addvectoredexceptionhandler', 'kernel32:removevectoredexceptionhandler',
            'kernelbase:addvectoredexceptionhandler', 'kernelbase:removevectoredexceptionhandler',
            'ntdll:rtladdvectoredexceptionhandler', 'ntdll:rtlremovevectoredexceptionhandler'],
        ['netapi32:netstatisticsget'],
        ['kernel32:openfilemappingw', 'kernelbase:openfilemappingw'],
    ]) {
        const prior: Array<[number, string]> = [];
        let removed = 0;
        for (const [id, name] of thunks) {
            if (exports.includes(name.toLowerCase())) removed++;
            else prior.push([id - removed, name]);
        }
        if (lateThunks) {
            const late: Array<[number, string]> = [];
            let lateRemoved = 0;
            for (const [id, name] of lateThunks) {
                if (exports.includes(name.toLowerCase())) lateRemoved++;
                else late.push([id - lateRemoved, name]);
            }
            if (lateRemoved) {
                lateThunks = late;
                await addLegacyLayout({ thunks: lateThunks, modules });
            }
        }
        if (removed === 0) continue;
        thunks = prior;
        await addLegacyLayout({ thunks, modules });
    }
    boot = {
        gameId: input.gameId,
        contentHash: await sha256Hex(text(safeJson([withoutBlockIndex(input.manifest), entries]))),
        configHash: await sha256Hex(text(safeJson(guestConfig(input.config)))),
        bootLayout: await sha256Hex(text(safeJson(layout))),
        legacyLayouts: [...new Set(legacyLayouts)],
        ...(input.child && { child: true }),
    };
    return boot;
}

export function currentBootIdentity(): BootIdentity | null { return boot; }

export { savestatesEnabled };

function requireEnabled(): void {
    if (!savestatesEnabled()) throw new Error('savestate: disabled (set the worker flag __savestates before loading the game)');
}

function requireBoot(): BootIdentity {
    requireEnabled();
    if (!boot) throw new Error(bootError ? `savestate: ${bootError}` : 'savestate: no boot identity (the game has not reached its entry point)');
    return boot;
}

export function target(overlay: string): SavestateTarget {
    const identity = requireBoot();
    return {
        guestMemory: () => {
            const process = System.getInstance().process;
            if (!process) throw new Error('savestate: no process');
            return process.getCurrentMemory();
        },
        compatibilityKey: (): CompatibilityKey => ({
            buildSha: typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev',
            ...(System.getInstance().process?.v86 instanceof WwtEmulator ? { cpuBackend: 'wwt-i386' as const } : {}),
            contentHash: identity.contentHash,
            configHash: identity.configHash,
            bootLayout: identity.bootLayout,
            participants: savestateParticipants.schemas(),
        }),
        overlayState: () => overlay,
        registryState: () => System.getInstance().registry.serialize().keys,
        acceptsBootLayout: (layout) => identity.legacyLayouts.includes(layout),
        gameId: () => identity.gameId,
        touchedModules: () => coverageModules(),
    };
}

async function overlayDigest(): Promise<string> {
    return sha256Hex(text((await System.getInstance().fileSystem.describeOverlay()).join('\n')));
}

/** @transient(in-flight save/delete/collect operations per game, serialised so a collection never runs inside a save) */
const gameLocks = new Map<string, Promise<unknown>>();

export async function withGameLock<T>(game: string, run: () => Promise<T>): Promise<T> {
    const locks = (globalThis as { navigator?: { locks?: { request<R>(name: string, cb: () => Promise<R>): Promise<R> } } }).navigator?.locks;
    const guarded = locks ? () => locks.request(`savestate:${game}`, run) : run;
    const previous = gameLocks.get(game) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(guarded);
    gameLocks.set(game, next);
    try {
        return await next;
    } finally {
        if (gameLocks.get(game) === next) gameLocks.delete(game);
    }
}

const SLOT_NAME = /^[a-z0-9_-]{1,32}$/i;

function checkSlotName(slot: string): string {
    if (!SLOT_NAME.test(slot)) throw new Error(`savestate: bad slot name ${slot}`);
    return slot;
}

function gameDir(): string {
    const identity = requireBoot();
    const game = gameIdToContainerDir(identity.gameId);
    return identity.child ? `${game}-child-${identity.contentHash.slice(0, 24)}` : game;
}

export interface SavestateStorage {
    gameDir(game: string): Promise<Dir>;
    chunks(game: string): Promise<ChunkStore>;
}

const STORAGE_ROOT = ['bottleship', 'savestates'];

const opfsStorage: SavestateStorage = {
    gameDir: (game) => OpfsDir.open([...STORAGE_ROOT, game]),
    chunks: async (game) => PackedChunkStore.open(await OpfsPackDir.open([...STORAGE_ROOT, game, 'chunks'])),
};

export async function openGameStore(storage: SavestateStorage, game: string): Promise<SlotStore> {
    const dir = await storage.gameDir(game);
    const slots = await dir.dir('slots', true);
    if (!slots) throw new Error(`savestate: no slot directory for ${game}`);
    return new SlotStore(slots, await storage.chunks(game));
}

const gameStore = (game: string) => openGameStore(opfsStorage, game);

const PENDING = 'pending-load.json';
export const PENDING_TTL_MS = 15 * 60 * 1000;

function decodePendingLoad(bytes: Uint8Array): { slot?: unknown; at?: unknown } {
    try { return JSON.parse(new TextDecoder().decode(bytes)) ?? {}; } catch { return {}; }
}

export async function writePendingLoad(storage: SavestateStorage, game: string, slot: string, now: number): Promise<void> {
    await (await storage.gameDir(game)).write(PENDING, text(JSON.stringify({ slot, at: now })));
}

export async function requestLoadOnNextBoot(slot: string): Promise<void> {
    const game = gameDir();
    checkSlotName(slot);
    await withGameLock(game, async () => {
        if (!(await (await gameStore(game)).read(slot))) throw new Error(`savestate: slot ${slot} is empty`);
        await writePendingLoad(opfsStorage, game, slot, Date.now());
    });
}

export type PendingLoadOutcome =
    | { kind: 'none' }
    | { kind: 'needs-fresh-worker'; slot: string }
    | { kind: 'expired'; slot: string }
    | { kind: 'restored'; name: string; ms: number; overlayChanged: boolean; participants: number };

export interface PendingLoadInput {
    participants?: ParticipantRegistry;
    storage: SavestateStorage;
    game: string;
    target: SavestateTarget;
    freshWorker: boolean;
    now: number;
}

/**
 * Runs the pending load of this game, if any. The pending file belongs to the game; a boot of
 * another game never sees it. A load is only attempted in a worker whose first boot this is;
 * otherwise the request stays for the next fresh worker. Anything thrown before the first
 * write leaves the guest untouched; a RestoreFailed means it is half restored.
 */
export function runPendingLoad(input: PendingLoadInput): Promise<PendingLoadOutcome> {
    return withGameLock(input.game, () => runPendingLoadLocked(input));
}

async function runPendingLoadLocked(input: PendingLoadInput): Promise<PendingLoadOutcome> {
    const dir = await input.storage.gameDir(input.game);
    const bytes = await dir.read(PENDING);
    if (!bytes) return { kind: 'none' };
    const pending = decodePendingLoad(bytes);
    const slot = typeof pending.slot === 'string' ? pending.slot : '';
    if (!input.freshWorker) {
        Logger.warn(LogCategory.SYSTEM, `[SAVESTATE] load of ${slot} needs a fresh worker (reload the tab); the request stays pending`);
        return { kind: 'needs-fresh-worker', slot };
    }
    await dir.remove(PENDING);
    const at = typeof pending.at === 'number' ? pending.at : 0;
    if (!(input.now - at >= 0 && input.now - at <= PENDING_TTL_MS)) return { kind: 'expired', slot };
    const name = checkSlotName(slot);
    const store = await openGameStore(input.storage, input.game);
    const state = await store.read(name);
    if (!state) throw new Error(`savestate: slot ${name} is empty`);
    const t0 = performance.now();
    const check = checkSavestate(input.target, state, input.participants);
    if (!check.ok) throw new Error(`savestate ${name} does not fit this boot: ${check.reasons.join('; ')}`);
    if (check.overlayChanged) Logger.warn(LogCategory.SYSTEM, `[SAVESTATE] ${name}: the game's files changed since it was taken`);
    await restoreSession(input.target, check.state, store.chunkStore, input.participants);
    try {
        restoreBootExceptionHandler(input.target.guestMemory());
        // The host view is derived from the restored windows and display mode.
        System.getInstance().refreshHostView();
    } catch (e) {
        throw new RestoreFailed(e instanceof Error ? e.message : String(e));
    }
    return { kind: 'restored', name, ms: Math.round(performance.now() - t0), overlayChanged: check.overlayChanged, participants: Object.keys(check.state.header.key.participants).length };
}

export type LastLoad = PendingLoadOutcome | { kind: 'refused'; error: string } | { kind: 'failed'; error: string };

/** @transient(outcome of this worker's entry-point load, reported by savestateLastLoad) */
let lastLoadOutcome: LastLoad | null = null;

export function lastLoad(): LastLoad | null {
    requireEnabled();
    return lastLoadOutcome;
}

export async function listSlots(): Promise<{ gameId: string; game: string; slots: SlotInfo[] }> {
    const game = gameDir();
    const t = target('');
    const list = await withGameLock(game, async () =>
        (await gameStore(game)).list(state => savestateIncompatibilities(t, state.header)));
    return { gameId: t.gameId(), game, slots: list };
}

/**
 * Housekeeping before a save or a delete. A failure here leaves the store as readable as it
 * was (nothing is removed that was not packed first), so it is reported and the operation goes on.
 */
async function sweepChunks(chunks: ChunkStore): Promise<void> {
    try {
        const swept = await chunks.sweep?.() as { skipped?: number } | undefined;
        if (swept?.skipped) Logger.warn(LogCategory.SYSTEM, `[SAVESTATE] ${swept.skipped} loose chunk file(s) could not be read and stay where they are`);
    } catch (e) {
        Logger.warn(LogCategory.SYSTEM, `[SAVESTATE] housekeeping of the chunk store failed and is retried at the next save: ${e instanceof Error ? e.message : String(e)}`);
    }
}

export async function deleteSlot(slot: string): Promise<{ removedChunks: number }> {
    const game = gameDir();
    checkSlotName(slot);
    return withGameLock(game, async () => {
        const store = await gameStore(game);
        await sweepChunks(store.chunkStore);
        return { removedChunks: await store.remove(slot) };
    });
}

/**
 * `ms.paused` runs from the halt request to the guest's release, which happens once RAM is copied
 * (`ms.ramCopy`); it starts with the wait for a safe point (`ms.halt`) and the participants'
 * preparation (`ms.prepare`), and the rest of it is the captures listed in `captureMs`. `ms.ramHash` (hashing the copies), `ms.blobHash` (hashing the arrays participants
 * handed over that no earlier save had hashed) and `ms.store` (compressing and writing) run after
 * the release, while the guest is running again.
 */
export interface SaveReport {
    name: string; bytes: number; chunkBytes: number; chunkWrites: number;
    ms: { paused: number; halt: number; prepare: number; ramCopy: number; ramHash: number; blobHash: number; store: number }; sections: Record<string, number>; captureMs: Record<string, number>; ram: unknown;
}

export async function saveToSlot(name: string, halt: () => Promise<SafePoint>, permanentBlockers: () => string[] = () => []): Promise<SaveReport> {
    checkSlotName(name);
    const game = gameDir();
    const early = coverageRefusal({ touchedModules: coverageModules }) ?? permanentBlockers().map(b => `savestate: ${b}`)[0] ?? null;
    if (early) throw new CaptureRefusal(early);
    return withGameLock(game, async () => {
        const store = await gameStore(game);
        await sweepChunks(store.chunkStore);
        const known = new Set(await store.chunkStore.list());
        const t0 = performance.now();
        const safe = await halt();
        const haltedAt = performance.now();
        let resumedAt = 0;
        const resume = (): void => {
            if (resumedAt !== 0) return;
            resumedAt = performance.now();
            safe.release();
        };
        let result;
        try {
            const t = target(await overlayDigest());
            result = await captureSession(t, known, () => safe.stillReady(), undefined, resume);
        } finally {
            resume();
        }
        const t1 = performance.now();
        const sizes = await writeRamChunks(result.pending, store.chunkStore);
        const unsized = [...new Set([...result.manifest.chunks.map(([, hash]) => hash), ...result.blobs.map(([hash]) => hash)])].filter(hash => !sizes.has(hash));
        await inLanes(unsized, 4 * STORE_LANES, async (hash) => { sizes.set(hash, await store.chunkStore.size(hash)); });
        let chunkBytes = 0;
        for (const [, hash] of result.manifest.chunks) chunkBytes += sizes.get(hash) ?? 0;
        for (const [hash] of result.blobs) chunkBytes += sizes.get(hash) ?? 0;
        await store.save(name, result.bytes, chunkBytes);
        const t2 = performance.now();
        return {
            name, bytes: result.bytes.length, chunkBytes, chunkWrites: result.ram.written,
            ms: { paused: Math.round(resumedAt - t0), halt: Math.round(haltedAt - t0), prepare: Math.round(result.prepareMs), ramCopy: Math.round(result.ramCopyMs), ramHash: Math.round(result.ramHashMs), blobHash: Math.round(result.blobHashMs), store: Math.round(t2 - t1) }, sections: result.sections, captureMs: result.captureMs, ram: result.ram,
        };
    });
}

/** @transient(start image staged for this worker's entry-point load, named when that load fails) */
let stagedStartImage: { key: string; registry?: PersistedRegistryState['keys'] } | null = null;

/** @transient(outcome of this worker's start image staging, reported by startImageStatus) */
let startImageOutcome: StartImageOutcome | null = null;

/** @transient(bytes of the start image fetched so far by this worker's staging) */
let startImageStaging: { done: number; total: number } | null = null;

/** @transient(bytes received for this worker's start image, including unfinished requests) */
let startImageReceived = { bytes: 0, postedAt: 0 };

export function startImageStatus(): StartImageOutcome | { kind: 'staging'; done: number; total: number; received: number } | null {
    if (startImageOutcome) return startImageOutcome;
    return startImageStaging ? { kind: 'staging', ...startImageStaging, received: startImageReceived.bytes } : null;
}

function noteStartImageBytes(bytes: number): void {
    startImageReceived.bytes += bytes;
    if (performance.now() - startImageReceived.postedAt >= 1000) postStagingProgress();
}

function postStagingProgress(): void {
    startImageReceived.postedAt = performance.now();
    const total = startImageStaging?.total ?? 0;
    const done = Math.max(startImageStaging?.done ?? 0, Math.min(startImageReceived.bytes, total));
    postStartImageProgress('startimage', total > 0 ? Math.floor(done / total * 100) : 0,
        `${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`);
}

function startImageFileUrl(gameId: string, file: string): string | null {
    const gameBase = gameBaseUrl();
    const base = gameBase ?? globalThis.location?.href;
    if (!base) return null;
    const path = `startabbild/${gameIdToContainerDir(gameId)}/${file}`;
    try { return new URL(gameBase ? path : `../${path}`, base).href; } catch { return null; }
}

async function fetchStartImageFile(gameId: string, file: string, limit: number, signal?: AbortSignal, onBytes = noteStartImageBytes): Promise<Uint8Array | null> {
    const url = startImageFileUrl(gameId, file);
    if (!url) return null;
    return fetchStartImageBytes(url, file, limit, {
        onRetry: (attempt, error) => Logger.warn(LogCategory.SYSTEM, `[STARTIMAGE] ${file}: attempt ${attempt} failed (${String(error)}), retrying`),
        signal, onBytes,
    });
}

export function prefetchStartImage(hint: DeploymentConfig['startImagePrefetch']) {
    if (typeof hint?.gameId !== 'string' || typeof hint.key !== 'string' || !/^[a-f0-9]{16}$/.test(hint.key)) return;
    const { gameId, key } = hint;
    const controller = new AbortController();
    let joined = false;
    let received = 0;
    const prefetch = prefetchPackedStartImage(key, (file, limit) =>
        fetchStartImageFile(gameId, file, limit, controller.signal, bytes => {
            if (joined) noteStartImageBytes(bytes);
            else received += bytes;
        }));
    const stop = (): void => {
        prefetch.stop();
        controller.abort();
    };
    return {
        stop,
        join(actualGame: string, keys: readonly string[]) {
            if (gameId !== actualGame || !keys.includes(key)) {
                stop();
                return undefined;
            }
            joined = true;
            noteStartImageBytes(received);
            return prefetch.take;
        },
    };
}

export async function stageStartImageAtEntry(
    freshWorker: boolean, ownRegistry?: PersistedRegistryState | null, legacyMemoryBytes?: number,
    prefetch?: ReturnType<typeof prefetchStartImage>,
): Promise<StartImageOutcome> {
    stagedStartImage = null;
    startImageOutcome = null;
    startImageStaging = null;
    startImageReceived = { bytes: 0, postedAt: 0 };
    if ((globalThis as { __startImage?: boolean }).__startImage !== true || !freshWorker) return (startImageOutcome = { kind: 'off' });
    let keys: string[] = [];
    let registry: PersistedRegistryState['keys'] | undefined;
    let resizeForLegacyImage = false;
    try {
        const identity = requireBoot();
        const game = gameDir();
        const overlay = await overlayDigest();
        const bootTarget = target(overlay);
        keys = await startImageKeys(bootTarget.compatibilityKey(), identity.legacyLayouts);
        startImageOutcome = await withGameLock(game, async () => {
            const dir = await opfsStorage.gameDir(game);
            const pending = await dir.read(PENDING);
            if (pending) {
                const { slot, at } = decodePendingLoad(pending);
                const age = typeof at === 'number' ? Date.now() - at : Infinity;
                if (typeof slot === 'string' && SLOT_NAME.test(slot) && age >= 0 && age <= PENDING_TTL_MS) {
                    // A save made after restoring a legacy start image still uses the
                    // former RAM size. Keep the pending request for the resized boot.
                    if (legacyMemoryBytes !== undefined && legacyMemoryBytes !== bootTarget.guestMemory().length) {
                        const bytes = await (await gameStore(game)).read(slot);
                        if (bytes) {
                            const check = checkSavestate(bootTarget, bytes);
                            const ram = check.state.header.ram;
                            if (check.ok && ram.length === legacyMemoryBytes) {
                                validateRamManifest(ram, legacyMemoryBytes);
                                return { kind: 'resize', memoryBytes: legacyMemoryBytes } as const;
                            }
                        }
                    }
                    return { kind: 'skipped', reason: 'a saved game was requested' };
                }
            }
            const take = prefetch?.join(identity.gameId, keys);
            return stageStartImageCandidates({
                fetchBytes: async (file, limit) => await take?.(file, limit) ?? fetchStartImageFile(identity.gameId, file, limit),
                store: await gameStore(game),
                gameDir: dir,
                verifySlot: (bytes) => {
                    const check = checkSavestate(bootTarget, bytes);
                    if (!check.ok) throw new Error(`start image does not fit this boot: ${check.reasons.join(', ')}`);
                    registry = check.state.header.registry;
                    if (registry && ownRegistry && !startImageRegistryFits(registry, ownRegistry.keys)) {
                        return 'the game registry differs from the start image (own settings)';
                    }
                    const ram = check.state.header.ram;
                    if (ram.length === legacyMemoryBytes && ram.length !== bootTarget.guestMemory().length) {
                        validateRamManifest(ram, legacyMemoryBytes);
                        resizeForLegacyImage = true;
                        return 'the compatible start image was captured at the former default RAM size';
                    }
                },
                writePending: (slot) => writePendingLoad(opfsStorage, game, slot, Date.now()),
                now: () => performance.now(),
                build: currentBuildSha(),
                overlayFits,
                importFiles: importOverlayFiles,
                package: bootPackage ?? undefined,
                progress: (done, total) => { startImageStaging = { done, total }; postStagingProgress(); },
            }, keys, overlay);
        });
        if (resizeForLegacyImage && legacyMemoryBytes !== undefined) {
            startImageOutcome = { kind: 'resize', memoryBytes: legacyMemoryBytes };
        }
        if (startImageOutcome.kind === 'staged') postStartImageProgress('startimage-restore', 100, '');
    } catch (e) {
        startImageOutcome = { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
    }
    if (startImageOutcome.kind === 'staged') stagedStartImage = { key: startImageOutcome.key, registry };
    Logger.log(LogCategory.SYSTEM, `[STARTIMAGE] ${keys.join(', ')}: ${JSON.stringify(startImageOutcome)}`);
    return startImageOutcome;
}

function postStartImageProgress(phase: string, percent: number, label: string): void {
    try { (self as unknown as { postMessage(m: unknown): void }).postMessage({ type: "loading_progress", phase, percent, label }); } catch { return; }
}

function currentBuildSha(): string {
    return typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev';
}

export const START_IMAGE_CHECK_MS = 6000;

export async function checkStartImageAfterLoad(
    presents: () => number | null, crashed: () => boolean, wait: (ms: number) => Promise<void>,
    stillCurrent: () => boolean,
): Promise<string | null> {
    const key = stagedAfterLoad;
    stagedAfterLoad = null;
    if (!key) return null;
    const game = gameDir();
    const before = presents();
    await wait(START_IMAGE_CHECK_MS);
    if (!stillCurrent()) return null;
    const after = presents();
    const reason = crashed() ? 'the guest faulted right after the load'
        : before !== null && after !== null && after <= before ? `no frame was presented within ${START_IMAGE_CHECK_MS} ms after the load` : null;
    if (!reason) {
        Logger.log(LogCategory.SYSTEM, `[STARTIMAGE] ${key} passed the check after the load (${(after ?? 0) - (before ?? 0)} presents)`);
        return null;
    }
    await opfsStorage.gameDir(game).then(dir => markStartImageFailed(dir, key, reason, currentBuildSha())).catch(() => undefined);
    if (stillCurrent()) startImageOutcome = { kind: 'failed', reason };
    return reason;
}

/** @transient(start image that was restored in this worker and still awaits its check) */
let stagedAfterLoad: string | null = null;

const GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, OPEN_EXISTING = 3, CREATE_ALWAYS = 2;

const SAVE_FILE = /(^|[\\/])[^\\/]*(save|spielstand|slot)[^\\/]*([\\/]|$)|\.(sav|sv[0-9]|sgm|ssv|sg[0-9])$/i;

export function isGameSaveFile(path: string): boolean {
    return SAVE_FILE.test(path);
}

async function overlayFits(files: StartImageFile[], independentSaveDirectories: readonly string[]): Promise<string | null> {
    const vfs = System.getInstance().fileSystem;
    const image = new Map(files.map(f => [f.path.toLowerCase(), f]));
    const savePrefixes = independentSaveDirectories.map(dir => dir.toLowerCase() + '\\');
    for (const e of vfs.listOverlayEntries().entries) {
        if (!isGameSaveFile(e.path)) continue;
        const path = e.path.toLowerCase();
        const f = image.get(path);
        // A menu that discovers its saves on demand can reuse its image with
        // additional save files. Entries captured by the image must still match.
        if (!f && savePrefixes.some(prefix => path.startsWith(prefix))) continue;
        if (!f || f.kind !== e.kind) return `${e.path} is not in the start image`;
        if (e.kind === 'dir') continue;
        if (f.size !== e.size) return `${e.path} differs from the start image`;
        const h = await vfs.open(e.path, GENERIC_READ, OPEN_EXISTING);
        const bytes = h && e.size > 0 ? await vfs.read(h, e.size) : new Uint8Array(0);
        if ((await sha256Hex(bytes)) !== f.hash) return `${e.path} differs from the start image`;
    }
    return null;
}

async function importOverlayFiles(files: Array<{ path: string; kind: 'file' | 'dir'; bytes?: Uint8Array }>): Promise<void> {
    const vfs = System.getInstance().fileSystem;
    for (const f of files.filter(x => x.kind === 'dir')) await vfs.createDirectory(f.path);
    for (const f of files.filter(x => x.kind === 'file')) {
        vfs.ensureParentDirsSync(f.path);
        const h = await vfs.open(f.path, (GENERIC_READ | GENERIC_WRITE) >>> 0, CREATE_ALWAYS);
        if (!h) throw new Error(`start image: cannot create ${f.path}`);
        if (f.bytes && f.bytes.length > 0) await vfs.write(h, f.bytes);
        await vfs.flushFile(f.path);
    }
}

export function startImageFileList(): { entries: Array<{ path: string; kind: 'file' | 'dir'; size: number }>; shadowed: string[] } {
    requireBoot();
    return System.getInstance().fileSystem.listOverlayEntries();
}

export async function readStartImageFile(path: string): Promise<Uint8Array> {
    requireBoot();
    const vfs = System.getInstance().fileSystem;
    const entry = vfs.listOverlayEntries().entries.find(e => e.path === path && e.kind === 'file');
    if (!entry) throw new Error(`start image: ${path} is not a file in the game's overlay`);
    const h = await vfs.open(path, GENERIC_READ, OPEN_EXISTING);
    if (!h) throw new Error(`start image: cannot open ${path}`);
    const bytes = entry.size > 0 ? await vfs.read(h, entry.size) : new Uint8Array(0);
    if (bytes.length !== entry.size) throw new Error(`start image: ${path} read ${bytes.length} of ${entry.size} bytes`);
    return bytes;
}

export async function exportStartImageSlot(slot: string): Promise<StartImageExport> {
    const identity = requireBoot();
    const game = gameDir();
    const overlay = await overlayDigest();
    const key = await startImageKey(target(overlay).compatibilityKey());
    return withGameLock(game, async () => exportStartImage(await gameStore(game), checkSlotName(slot), key, identity.gameId, overlay, Date.now(), startImagePackage()));
}

export async function readSavestateChunk(hash: string): Promise<Uint8Array> {
    const game = gameDir();
    const bytes = await (await gameStore(game)).chunkStore.get(hash);
    if (!bytes) throw new Error(`savestate: chunk ${hash} is not stored`);
    return bytes;
}

export async function restorePendingAtEntry(freshWorker: boolean): Promise<PendingLoadOutcome> {
    lastLoadOutcome = null;
    try {
        const outcome = await runPendingLoad({ storage: opfsStorage, game: gameDir(), target: target(await overlayDigest()), freshWorker, now: Date.now() });
        lastLoadOutcome = outcome;
        if (outcome.kind === 'restored' && outcome.name === START_IMAGE_SLOT && stagedStartImage) {
            const { key, registry } = stagedStartImage;
            if (registry) {
                const store = System.getInstance().registry;
                store.restore({ version: 2, gameId: requireBoot().gameId, lastModified: Date.now(), keys: registry });
                await store.flush();
            }
            stagedAfterLoad = key;
        }
        stagedStartImage = null;
        if (outcome.kind === 'restored') Logger.log(LogCategory.SYSTEM, `[SAVESTATE] restored ${outcome.name} in ${outcome.ms} ms`);
        return outcome;
    } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (stagedStartImage) {
            const { key } = stagedStartImage;
            stagedStartImage = null;
            await opfsStorage.gameDir(gameDir()).then(dir => markStartImageFailed(dir, key, error, currentBuildSha())).catch(() => undefined);
        }
        if (e instanceof RestoreFailed) {
            lastLoadOutcome = { kind: 'failed', error };
            boot = null;
            bootError = `the load failed after it started writing, so this session cannot be saved: ${error}`;
        } else {
            lastLoadOutcome = { kind: 'refused', error };
        }
        throw e;
    }
}
