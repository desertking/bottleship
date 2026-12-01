import { System } from '../../core/system';
import { savestateParticipants, type FieldPolicy } from '../../savestate/participant';
import { CaptureRefusal } from '../../savestate/object-codecs';
import type { SaveValue } from '../../savestate/value-codec';
import { registerLossTrackedDevice } from '../../core/gpu/gpu-device-loss-contract';
import { D3D8DeviceAdapter, type D3D8SavedDevice } from '../../backends/webgpu/d3d8/d3d8-device-adapter';
import { WebGPUBackend } from '../../backends/webgpu/webgpu-backend';
import { FFPRenderer } from '../../backends/webgpu/shared';
import type { DirectDrawSurfaceState } from '../ddraw/com-objects';
import { captureSurfaceState, gpuHoldsLatest, restoreSurfaceState } from '../ddraw/com-objects';
import {
    d3d8ComRefCounts, deviceBackBufferSurfaces, deviceBoundDepthStencil, deviceClipStatus, deviceCreationParams,
    deviceRenderTargetOverride, devices, deviceWindowed, implicitDepthStencils, resourceToDevice, surfaceInfo,
    textureD3DFormat, textureLevelSurfaces, textureMeta, type D3D8SurfaceInfo, type D3D8TextureMeta,
} from './shared-state';
import { d3d8SceneState } from './device-lifecycle';
import { d3d8OpenBitmapLocks } from './resources';

const deviceSchemaFields = {
    suppressGdiOverlay: 'host', deviceIsWindowed: 'save', presentWindow: 'save', renderStates: 'save', textureStates: 'save',
    transforms: 'save', mvpDirty: 'derive', cachedMVP: 'derive', viewport: 'save', fvf: 'save', activeVertexShaderHandle: 'save',
    warnedShaderFallbacks: 'transient', streamSources: 'save', indexIB: 'save', baseVertexIndex: 'save', texturePalettes: 'save',
    textures: 'save', textureHandles: 'save', pixelShaderHandle: 'save', shaders: 'save', programmable: 'host',
    vbGpuBuffers: 'derive', ibGpuBuffers: 'derive', vbDirty: 'derive', ibDirty: 'derive', syntheticDeclFvf: 'derive',
    syntheticDeclStride: 'derive', declInterleave: 'derive', declStreamStrides: 'derive', declScratch: 'transient',
    fanGather: 'transient', fanOut16: 'transient', fanOut32: 'transient', depthStencilSurfacePtr: 'save', renderTarget: 'save',
    rtOverride: 'save', prevPresentTime: 'transient', presentCount: 'save', frameIdCounter: 'save', frameSnapshot: 'transient',
    vbData: 'save', ibData: 'save', texSurfaces: 'save', material: 'save', lights: 'save', lightsEnabled: 'save',
    ffpLighting: 'derive', ffpLightingAmbient: 'save', ffpWorld: 'derive', ffpView: 'derive', ffpWorldView: 'derive',
    texMatricesScratch: 'transient', stageTexturesScratch: 'transient', blendPaletteScratch: 'transient',
    indexedBlendPaletteScratch: 'transient', presentInterval: 'save', presentMultiSampleType: 'save', clipPlanes: 'save',
    stateBlockRecorder: 'transient', stateBlocks: 'save', nextStateBlockToken: 'save', drawDiagCount: 'transient',
    drawDiagFrame: 'transient', drawDiagMaxPerFrame: 'transient', presentComposite: 'derive', presentPlan: 'transient',
    presentCompositeDst: 'transient', renderer: 'host',
} as const satisfies Record<string, FieldPolicy>;

export const D3D8_DEVICE_FIELDS = {
    ...deviceSchemaFields,
    declScratchIndexKey: 'derive',
    declScratchVertexCount: 'derive',
    declScratchVertexKey: 'derive',
    directDeclLayouts: 'derive',
    directFvfLayouts: 'derive',
    arena: 'host', bytes: 'host', drawOutcomes: 'transient', drawPlan: 'transient',
    drawScrubMaxShadow: 'derive', ffpVertexPlanner: 'derive', frameHandoffFormat: 'host',
    frameSink: 'host', frameSinkSerial: 'transient', frameVehicle: 'host',
    frontBufferArmed: 'transient', frontBufferCopy: 'derive', frontBufferLanding: 'derive',
    gpuWrites: 'derive', lastFrameDrawCount: 'transient', lastPresentSource: 'derive',
    lockRanges: 'refuse', multiplyScratch: 'transient', prefetchEpoch: 'transient',
    presentSerial: 'transient', programmableLinkAvailable: 'derive', readLockCandidates: 'transient',
    readbackRgba: 'transient', readbacksInFlight: 'refuse', renderTwin: 'host', role: 'host',
    splitDrainDrawMark: 'transient', splitFetchTexture: 'host', splitFramesRemote: 'host',
    splitFrontResult: 'transient', splitLossSource: 'host', splitPresentGate: 'host', splitScreen: 'host',
    staleServeBytes: 'transient', surfaces: 'derive', twinAddresses: 'derive',
    unregisterGpuObserver: 'host', upScratchOff: 'transient', upScratchSize: 'transient',
    warnedUnarmedFrontBuffer: 'transient',
} as const satisfies Record<string, FieldPolicy | 'refuse'>;

interface SavedSurfaceInfo { ptr: number; texturePtr: number; level: number; surface: number; d3dFormat: number; role?: string; pool?: number }

export interface D3D8State {
    surfaces: Array<Record<string, unknown>>;
    droppedGpuContents: number[];
    devices: Array<{ ptr: number; device: D3D8SavedDevice }>;
    resourceToDevice: Array<[number, number]>;
    surfaceInfo: SavedSurfaceInfo[];
    textureD3DFormat: Array<[number, number]>;
    textureMeta: Array<[number, D3D8TextureMeta]>;
    textureLevelSurfaces: Array<[number, Array<[number, number]>]>;
    deviceBoundDepthStencil: Array<[number, number]>;
    implicitDepthStencils: number[];
    deviceBackBufferSurfaces: Array<[number, number]>;
    deviceRenderTargetOverride: Array<[number, number]>;
    deviceClipStatus: Array<[number, { clipUnion: number; clipIntersection: number }]>;
    deviceWindowed: Array<[number, boolean]>;
    deviceCreationParams: Array<[number, { adapter: number; deviceType: number; hFocusWindow: number; behaviorFlags: number }]>;
    comRefCounts: Array<[number, number]>;
    sceneOpen: Array<[number, boolean]>;
}

export const D3D8_SCHEMA = {
    device: deviceSchemaFields,
    state: ['comRefCounts', 'deviceBackBufferSurfaces', 'deviceBoundDepthStencil', 'deviceClipStatus', 'deviceCreationParams',
        'deviceRenderTargetOverride', 'deviceWindowed', 'devices', 'droppedGpuContents', 'implicitDepthStencils', 'resourceToDevice', 'sceneOpen',
        'surfaceInfo', 'surfaces', 'textureD3DFormat', 'textureLevelSurfaces', 'textureMeta'],
} as const;

function* liveSurfaces(): Iterable<DirectDrawSurfaceState> {
    for (const d of devices.values()) {
        yield d.renderTarget;
        for (const st of d.texSurfaces.values()) yield st;
        for (const st of d.textures) if (st) yield st;
    }
    for (const info of surfaceInfo.values()) yield info.surface;
}

export async function readBackD3D8Surfaces(): Promise<number> {
    let read = 0;
    for (const d of devices.values()) {
        const surfaces = new Map<number, DirectDrawSurfaceState>([
            [D3D8DeviceAdapter.BACK_BUFFER_ID, d.renderTarget],
            ...d.texSurfaces,
        ]);
        for (const [ptr, info] of surfaceInfo) {
            if (resourceToDevice.get(ptr) === d || resourceToDevice.get(info.texturePtr) === d) {
                surfaces.set(ptr, info.surface);
            }
        }
        const seen = new Set<DirectDrawSurfaceState>();
        for (const [id, st] of surfaces) {
            if (seen.has(st)) continue;
            seen.add(st);
            if (await d.readSavestateSurface(id, st)) read++;
        }
    }
    return read;
}

export function captureD3D8State(): D3D8State {
    if (d3d8OpenBitmapLocks().size > 0) throw new CaptureRefusal('d3d8: a texture or surface is locked');
    for (const [ptr, open] of d3d8SceneState()) {
        if (open) throw new CaptureRefusal(`d3d8: device 0x${ptr.toString(16)} is inside BeginScene`);
    }
    for (const d of devices.values()) {
        const refusal = d.savestateRefusal();
        if (refusal) throw new CaptureRefusal(refusal);
    }
    const table = new Map<DirectDrawSurfaceState, number>();
    const order: DirectDrawSurfaceState[] = [];
    const visit = (st: DirectDrawSurfaceState) => {
        if (table.has(st)) return;
        table.set(st, order.length);
        order.push(st);
        for (const m of st.mipSublevels ?? []) visit(m);
    };
    for (const st of liveSurfaces()) visit(st);
    for (const d of devices.values()) {
        const rt = (d as unknown as { rtOverride: DirectDrawSurfaceState | null }).rtOverride;
        if (rt) visit(rt);
    }
    const ref = (st: DirectDrawSurfaceState) => {
        const id = table.get(st);
        if (id === undefined) throw new CaptureRefusal('d3d8: a surface is not reachable from the device tables');
        return id;
    };
    const droppedGpuContents: number[] = [];
    const surfaces = order.map((st, id) => {
        if (st.surfacePtr === 0 && gpuHoldsLatest(st)) {
            droppedGpuContents.push(id);
            return captureSurfaceState({ ...st, cpuSyncedVersion: (st as { version: number }).version } as DirectDrawSurfaceState, m => table.get(m) ?? null);
        }
        return captureSurfaceState(st, m => table.get(m) ?? null);
    });
    const devicePtrOf = new Map<D3D8DeviceAdapter, number>();
    for (const [ptr, d] of devices) devicePtrOf.set(d, ptr);
    const deviceRef = (d: D3D8DeviceAdapter) => {
        const ptr = devicePtrOf.get(d);
        if (ptr === undefined) throw new CaptureRefusal('d3d8: a resource belongs to a device that is gone');
        return ptr;
    };
    return {
        surfaces,
        droppedGpuContents,
        devices: [...devices].map(([ptr, d]) => ({ ptr, device: d.captureSavestate(ref) })),
        resourceToDevice: [...resourceToDevice].map(([k, d]) => [k, deviceRef(d)]),
        surfaceInfo: [...surfaceInfo].map(([ptr, i]) => ({
            ptr, texturePtr: i.texturePtr, level: i.level, surface: ref(i.surface), d3dFormat: i.d3dFormat,
            ...(i.role !== undefined ? { role: i.role } : {}), ...(i.pool !== undefined ? { pool: i.pool } : {}),
        })),
        textureD3DFormat: [...textureD3DFormat],
        textureMeta: [...textureMeta].map(([k, m]) => [k, { ...m }]),
        textureLevelSurfaces: [...textureLevelSurfaces].map(([k, m]) => [k, [...m]]),
        deviceBoundDepthStencil: [...deviceBoundDepthStencil],
        implicitDepthStencils: [...implicitDepthStencils],
        deviceBackBufferSurfaces: [...deviceBackBufferSurfaces],
        deviceRenderTargetOverride: [...deviceRenderTargetOverride],
        deviceClipStatus: [...deviceClipStatus].map(([k, v]) => [k, { ...v }]),
        deviceWindowed: [...deviceWindowed],
        deviceCreationParams: [...deviceCreationParams].map(([k, v]) => [k, { ...v }]),
        comRefCounts: [...d3d8ComRefCounts()],
        sceneOpen: [...d3d8SceneState()],
    };
}

async function deviceRenderer(): Promise<{ renderer: InstanceType<typeof FFPRenderer>; backend: WebGPUBackend }> {
    const system = System.getInstance();
    const process = system.process;
    if (!process?.canvas) throw new Error('d3d8: no canvas to restore the device on');
    let backend = system.services.render.getBackend() as WebGPUBackend | null;
    if (!backend || backend.kind !== 'webgpu') {
        backend = new WebGPUBackend();
        await backend.initialize(process.canvas);
        system.services.render.setBackend(backend);
    }
    const ddraw = process.getModule?.('ddraw') as { context?: { executor?: InstanceType<typeof FFPRenderer> } } | undefined;
    const renderer = ddraw?.context?.executor ?? new FFPRenderer(backend);
    return { renderer, backend };
}

export async function restoreD3D8State(s: D3D8State, makeRenderer: typeof deviceRenderer = deviceRenderer): Promise<void> {
    if (devices.size > 0 || surfaceInfo.size > 0) throw new Error('d3d8: a savestate loads only into a fresh worker, before Direct3D 8 is used');
    const restored = s.surfaces.map(saved => restoreSurfaceState(saved));
    for (const st of restored) {
        if (!st.mipSublevels) continue;
        st.mipSublevels = st.mipSublevels.map(m => {
            const id = (m as unknown as { mipRef?: number }).mipRef;
            return id === undefined ? m : restored[id]!;
        });
    }
    const surface = (id: number) => {
        const st = restored[id];
        if (!st) throw new Error(`d3d8: savestate names surface ${id}, which it does not hold`);
        return st;
    };
    const byPtr = new Map<number, D3D8DeviceAdapter>();
    if (s.devices.length > 0) {
        const { renderer, backend } = await makeRenderer();
        for (const { ptr, device: saved } of s.devices) {
            const device = new D3D8DeviceAdapter(renderer, saved.width, saved.height, backend);
            device.restoreSavestate(saved, surface);
            if (byPtr.size === 0) {
                for (const st of restored) device.restoreBitmapPixels(st);
            }
            devices.set(ptr, device);
            byPtr.set(ptr, device);
            registerLossTrackedDevice(ptr);
            if (!saved.deviceIsWindowed) System.getInstance().requestHostResize?.(saved.width, saved.height, { modeSet: true });
        }
    }
    for (const [k, ptr] of s.resourceToDevice) {
        const d = byPtr.get(ptr);
        if (d) resourceToDevice.set(k, d);
    }
    for (const i of s.surfaceInfo) {
        const info: D3D8SurfaceInfo = { texturePtr: i.texturePtr, level: i.level, surface: surface(i.surface), d3dFormat: i.d3dFormat };
        if (i.role !== undefined) info.role = i.role as D3D8SurfaceInfo['role'];
        if (i.pool !== undefined) info.pool = i.pool;
        surfaceInfo.set(i.ptr, info);

        // The module tables survive old saves, but adapter lookups use their
        // own map keyed by the same COM pointers. Rebuild it from those tables.
        const device = resourceToDevice.get(i.ptr) ?? resourceToDevice.get(i.texturePtr);
        if (!device) continue;
        if (info.role === 'backbuffer') {
            device.registerSurfaceAlias(i.ptr, D3D8DeviceAdapter.BACK_BUFFER_ID);
        } else if (info.level === 0 && device.texSurfaces.get(info.texturePtr) === info.surface) {
            device.registerSurfaceAlias(i.ptr, info.texturePtr);
        } else {
            device.bindSurface(i.ptr, info.surface);
        }
    }
    for (const [k, v] of s.textureD3DFormat) textureD3DFormat.set(k, v);
    for (const [k, v] of s.textureMeta) textureMeta.set(k, { ...v });
    for (const [k, v] of s.textureLevelSurfaces) textureLevelSurfaces.set(k, new Map(v));
    for (const [k, v] of s.deviceBoundDepthStencil) deviceBoundDepthStencil.set(k, v);
    for (const v of s.implicitDepthStencils) implicitDepthStencils.add(v);
    for (const [k, v] of s.deviceBackBufferSurfaces) deviceBackBufferSurfaces.set(k, v);
    for (const [k, v] of s.deviceRenderTargetOverride) deviceRenderTargetOverride.set(k, v);
    for (const [k, v] of s.deviceClipStatus) deviceClipStatus.set(k, { ...v });
    for (const [k, v] of s.deviceWindowed) deviceWindowed.set(k, v);
    for (const [k, v] of s.deviceCreationParams) deviceCreationParams.set(k, { ...v });
    const refs = d3d8ComRefCounts();
    refs.clear();
    for (const [k, v] of s.comRefCounts) refs.set(k, v);
    const scenes = d3d8SceneState();
    scenes.clear();
    for (const [k, v] of s.sceneOpen) scenes.set(k, v);
}

function refusing<T>(run: () => T): T {
    try {
        return run();
    } catch (e) {
        if (e instanceof CaptureRefusal) throw e;
        throw new CaptureRefusal(e instanceof Error ? e.message : String(e));
    }
}

export function registerD3D8Participant(): void {
    savestateParticipants.add({
        id: 'd3d8', version: 1, order: 62, covers: ['d3d8'], schema: D3D8_SCHEMA as unknown as SaveValue,
        prepare: async () => { await readBackD3D8Surfaces(); },
        capture: () => refusing(() => captureD3D8State()) as unknown as SaveValue,
        restore: (s) => restoreD3D8State(s as unknown as D3D8State),
    });
}
