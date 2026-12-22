import { registerProcessGroup } from "../../../src/worker/savestate/process-group";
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
import { Bass } from "../../../src/worker/modules/bass";
import { BinkW32 } from "../../../src/worker/modules/binkw32";
import { Comctl32 } from "../../../src/worker/modules/comctl32";
import { Comdlg32 } from "../../../src/worker/modules/comdlg32";
import { Crtdll } from "../../../src/worker/modules/crtdll";
import { D3dxof } from "../../../src/worker/modules/d3dxof";
import { D3dx9 } from "../../../src/worker/modules/d3dx9";
import { DbgHelp } from "../../../src/worker/modules/dbghelp";
import { DInput } from "../../../src/worker/modules/dinput/dinput";
import { DMusic } from "../../../src/worker/modules/dmusic";
import { DPlayX } from "../../../src/worker/modules/dplayx/dplayx";
import { Dpnet } from "../../../src/worker/modules/dpnet/dpnet";
import { DSound } from "../../../src/worker/modules/dsound/dsound";
import { GdiPlus } from "../../../src/worker/modules/gdiplus";
import { ImageHlp } from "../../../src/worker/modules/imagehlp";
import { Imm32 } from "../../../src/worker/modules/imm32";
import { Msacm32 } from "../../../src/worker/modules/msacm32";
import { Msvcp90 } from "../../../src/worker/modules/msvcp90";
import { Msvcrt } from "../../../src/worker/modules/msvcrt";
import { Msvfw32 } from "../../../src/worker/modules/msvfw32";
import { Netapi32 } from "../../../src/worker/modules/netapi32";
import { ALUT, OpenAL } from "../../../src/worker/modules/openal/openal";
import { Ole32 } from "../../../src/worker/modules/ole32";
import { Quartz } from "../../../src/worker/modules/quartz";
import { Oleaut32 } from "../../../src/worker/modules/oleaut32";
import { OpenGL32 } from "../../../src/worker/modules/opengl32";
import { SmackW32 } from "../../../src/worker/modules/smackw32";
import { Tapi32 } from "../../../src/worker/modules/tapi32";
import { Version } from "../../../src/worker/modules/version";
import { WinMM } from "../../../src/worker/modules/winmm";
import { XInput1_3 } from "../../../src/worker/modules/xinput1_3";
import { Wtsapi32 } from "../../../src/worker/modules/wtsapi32";

export function registerGoldenParticipants() {
    const flags = globalThis as Record<string, unknown>;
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
    registerProcessGroup();
    new Netapi32().initialize(process);
    new Tapi32().initialize(process);
    new OpenGL32().initialize(process);
    const dsound = new DSound();
    Object.assign(dsound, { process });
    const bass = new Bass();
    Object.assign(bass, { process });
    for (const owner of [
        new Avifil32(), bass, new BinkW32(), new Comctl32(), new Comdlg32(), new Crtdll(), new D3dx9(), new D3dxof(), new DbgHelp(),
        new DInput(), new DMusic(), new DPlayX(), new Dpnet(), dsound, new GdiPlus(),
        new ImageHlp(), new Imm32(), new Msacm32(), new Msvcp90(), new Msvcrt(), new Msvfw32(),
        new Ole32(), new Oleaut32(), new Quartz(), new SmackW32(), new Version(),
        new WinMM(), new XInput1_3(), new Netapi32(), new Tapi32(), new Wtsapi32(), new OpenAL(), new ALUT(),
    ]) owner.registerSavestate();
    return { registry: savestateParticipants, legacyCpu };
}
