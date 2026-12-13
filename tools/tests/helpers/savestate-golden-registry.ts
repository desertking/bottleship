import { System } from "../../../src/worker/core/system";
import type { Process } from "../../../src/worker/core/process";
import { WwtEmulator } from "../../../src/worker/wwt/emulator";
import { registerChildWorkingDirectory, registerCoreParticipants } from "../../../src/worker/savestate/core-participants";
import { savestateParticipants } from "../../../src/worker/savestate/participant";
import { registerD3D8Participant } from "../../../src/worker/modules/d3d8/savestate";
import { registerD3D9Participant } from "../../../src/worker/modules/d3d9/savestate";
import type { DDrawContext } from "../../../src/worker/modules/ddraw/context";
import { registerDDrawParticipant } from "../../../src/worker/modules/ddraw/savestate";
import { registerMssSavestate } from "../../../src/worker/modules/mss32/savestate";
import { createMSSContext } from "../../../src/worker/modules/mss32/context";
import { registerWinsockSavestate } from "../../../src/worker/modules/wsa-savestate";
import { getWsaProcessState } from "../../../src/worker/modules/wsa-stub-shared";
import { createPaintingExports } from "../../../src/worker/modules/gdi32/painting";
import { createInputExports } from "../../../src/worker/modules/user32/input";
import { createMessageExports } from "../../../src/worker/modules/user32/message";
import { createSystemExports } from "../../../src/worker/modules/user32/system";
import { Avifil32 } from "../../../src/worker/modules/avifil32";
import { BinkW32 } from "../../../src/worker/modules/binkw32";
import { Comctl32 } from "../../../src/worker/modules/comctl32";
import { Comdlg32 } from "../../../src/worker/modules/comdlg32";
import { D3dxof } from "../../../src/worker/modules/d3dxof";
import { D3dx9 } from "../../../src/worker/modules/d3dx9";
import { DbgHelp } from "../../../src/worker/modules/dbghelp";
import { DInput } from "../../../src/worker/modules/dinput/dinput";
import { DMusic } from "../../../src/worker/modules/dmusic";
import { DPlayX } from "../../../src/worker/modules/dplayx/dplayx";
import { DSound } from "../../../src/worker/modules/dsound/dsound";
import { GdiPlus } from "../../../src/worker/modules/gdiplus";
import { ImageHlp } from "../../../src/worker/modules/imagehlp";
import { Imm32 } from "../../../src/worker/modules/imm32";
import { Msacm32 } from "../../../src/worker/modules/msacm32";
import { Msvcp90 } from "../../../src/worker/modules/msvcp90";
import { Msvcrt } from "../../../src/worker/modules/msvcrt";
import { Msvfw32 } from "../../../src/worker/modules/msvfw32";
import { Ole32 } from "../../../src/worker/modules/ole32";
import { Quartz } from "../../../src/worker/modules/quartz";
import { Oleaut32 } from "../../../src/worker/modules/oleaut32";
import { OpenGL32 } from "../../../src/worker/modules/opengl32";
import { SmackW32 } from "../../../src/worker/modules/smackw32";
import { Version } from "../../../src/worker/modules/version";
import { WinMM } from "../../../src/worker/modules/winmm";
import { XInput1_3 } from "../../../src/worker/modules/xinput1_3";

export function registerGoldenParticipants() {
    const internals = savestateParticipants as unknown as { list: unknown[]; statelessList: Map<string, string> };
    const listBefore = [...internals.list];
    const statelessBefore = new Map(internals.statelessList);
    const flags = globalThis as Record<string, unknown>;
    const flagsBefore = { savestates: flags.__savestates, dispatchFrame: flags.__savestateDispatchFrame };
    const restoreFlag = (key: string, value: unknown) => {
        if (value === undefined) delete flags[key]; else flags[key] = value;
    };
    flags.__savestates = true;
    flags.__savestateDispatchFrame = true;
    const system = System.getInstance();
    const process = {
        v86: Object.create(WwtEmulator.prototype), environment: new Map(), dispatcher: {},
        getCurrentMemory: () => new Uint8Array(0),
    } as unknown as Process;
    registerCoreParticipants();
    const legacyCpu = savestateParticipants.schemas().cpu;
    const previous = system.process;
    system.process = process;
    try {
        registerCoreParticipants();
        registerChildWorkingDirectory(process);
    } finally {
        system.process = previous;
    }
    createPaintingExports();
    createInputExports();
    createMessageExports();
    createSystemExports();
    registerD3D8Participant();
    registerD3D9Participant();
    const context = {
        textureHandles: new Map(), matrices: new Set(), surfaces: { primary: 0, backBuffer: 0 },
        resourceProvider: system.resourceProvider, deferredSurfacePtrFrees: [],
    } as unknown as DDrawContext;
    const bitmaps = new Map<number, number>();
    registerDDrawParticipant({ context: () => context, bitmapSurfaces: () => bitmaps, surfaceStates: () => [] });
    registerMssSavestate(createMSSContext(process));
    registerWinsockSavestate(process, getWsaProcessState(process));
    new OpenGL32().initialize(process);
    const dsound = new DSound();
    Object.assign(dsound, { process });
    for (const owner of [
        new Avifil32(), new BinkW32(), new Comctl32(), new Comdlg32(), new D3dx9(), new D3dxof(), new DbgHelp(),
        new DInput(), new DMusic(), new DPlayX(), dsound, new GdiPlus(),
        new ImageHlp(), new Imm32(), new Msacm32(), new Msvcp90(), new Msvcrt(), new Msvfw32(),
        new Ole32(), new Oleaut32(), new Quartz(), new SmackW32(), new Version(),
        new WinMM(), new XInput1_3(),
    ]) owner.registerSavestate();
    const dispose = () => {
        restoreFlag("__savestates", flagsBefore.savestates);
        restoreFlag("__savestateDispatchFrame", flagsBefore.dispatchFrame);
        internals.list.splice(0, internals.list.length, ...listBefore);
        internals.statelessList.clear();
        for (const [key, value] of statelessBefore) internals.statelessList.set(key, value);
    };
    return { registry: savestateParticipants, legacyCpu, dispose };
}
