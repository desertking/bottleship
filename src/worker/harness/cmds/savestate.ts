/**
 * savestateReadiness() — is the session at a point a snapshot could be taken, and if not,
 * the named blockers (issue #66). Read-only.
 */
import type { HarnessService } from "../service";
import { System } from "../../core/system";
import { leaseRegistry } from "../../core/memory/lease-registry";
import { sehDispatchInFlight } from "../../core/seh-dispatch";
import { groupEnabled, holdGroup, standaloneChildren } from "../../savestate/process-group";
import { target } from "../../savestate/host";
import { captureSession } from "../../savestate/session";
import { pendingMessageBoxes } from "../../runtime/dialog-bridge";
import { hasWaitingModalPump } from "../../modules/user32/modal-dialog-state";
import { d3d9SavestateBlocker } from "../../modules/d3d9/savestate";
import { videoEngine } from "../../../video/video-engine";
import type { Avifil32 } from "../../modules/avifil32";
import type { WinMM } from "../../modules/winmm";
import { assessReadiness, type Readiness } from "../../savestate/readiness";
import { deleteSlot, exportStartImageSlot, lastLoad, listSlots, readSavestateChunk, readStartImageFile, requestLoadOnNextBoot, saveToSlot, startImageFileList, startImageStatus } from "../../savestate/host";
import { haltAtSafePoint, type HaltIo } from "../../savestate/halt";
import { dispatchFrameSavestates } from "../../core/thunking/callback-resume";

export function registerSavestateCommands(svc: HarnessService): void {
    svc.register("savestateReadiness", () => readiness());
    svc.register("savestateSave", async (args) => saveToSlot(String(args[0] ?? "quick"), () => holdGroup(() => haltAtSafePoint(haltIo())), permanentBlockers));
    svc.register("savestateSlots", async () => listSlots());
    svc.register("savestateDelete", async (args) => deleteSlot(String(args[0] ?? "")));
    svc.register("savestateLoadOnNextBoot", async (args) => {
        await requestLoadOnNextBoot(String(args[0] ?? "quick"));
        return { pending: String(args[0] ?? "quick"), reloadRequired: true, note: "the load runs when the game boots in a fresh worker: reload the tab" };
    });
    svc.register("savestateLastLoad", () => lastLoad());
    svc.register("startImageStatus", () => startImageStatus());
    svc.register("startImageExport", async (args) => {
        const out = await exportStartImageSlot(String(args[0] ?? "startabbild"));
        return { manifest: out.manifest, slot: toBase64(out.slot), ...(out.refStats ? { refStats: out.refStats } : {}) };
    });
    svc.register("savestateChunk", async (args) => toBase64(await readSavestateChunk(String(args[0] ?? ""))));
    svc.register("startImagePack", async (args) => {
        const hashes = args[0];
        if (!Array.isArray(hashes) || hashes.length > 512) throw new Error("Invalid start image pack");
        const chunks = await Promise.all(hashes.map(hash => readSavestateChunk(String(hash))));
        const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        return bytes;
    });
    svc.register("startImageFiles", () => startImageFileList());
    svc.register("startImageFile", async (args) => toBase64(await readStartImageFile(String(args[0] ?? ""))));
}

function unsavedVideos(): number {
    const avi = System.getInstance().process?.getModule?.('avifil32') as Avifil32 | undefined;
    return videoEngine.unsavedSessionCount(avi?.savedDormantVideoHandles());
}

function readiness(): Readiness {
    const system = System.getInstance();
    const dispatcher = system.process?.dispatcher;
    const winmm = system.process?.getModule?.('winmm') as WinMM | undefined;
    return assessReadiness({
        asyncParks: () => dispatcher?.asyncParks() ?? [],
        pendingAsyncRestores: () => dispatcher?.pendingAsyncRestoreCount() ?? 0,
        pendingCallbacks: () => (inFlightSaved() ? 0 : dispatcher?.callbackManager?.pendingCallbackCount() ?? 0),
        multimediaCallbackBlocker: () => winmm?.savestateCallbackBlocker() ?? null,
        suspendedFrames: () => (inFlightSaved() ? [] : dispatcher?.callbackManager?.suspendedFrames() ?? []),
        modalPumpArmed: hasWaitingModalPump,
        pendingModals: () => pendingMessageBoxes().length,
        writeBufferPendingBytes: () => dispatcher?.writeBufferPendingBytes() ?? 0,
        sehDispatchInFlight,
        activeLeases: () => leaseRegistry.activeLeaseCount(),
        graphicsCaptureBlocker: d3d9SavestateBlocker,
        pendingOverlayWrites: () => system.fileSystem.pendingOverlayWrites(),
        liveChildProcesses: standaloneChildren,
        videoSessions: unsavedVideos,
    });
}

function haltIo(): HaltIo {
    const g = globalThis as unknown as { __harnessPause?: () => void; __harnessResume?: () => void };
    return {
        isPaused: () => System.getInstance().isPaused,
        pause: () => g.__harnessPause?.(),
        resume: () => g.__harnessResume?.(),
        isRunning: () => (System.getInstance().process?.v86 as { is_running?: () => boolean } | undefined)?.is_running?.() ?? false,
        flushWriteBuffer: () => System.getInstance().process?.dispatcher?.executeWbufQueue(),
        flushOverlay: () => System.getInstance().fileSystem.flushAll(true),
        readiness,
        sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    };
}

function permanentBlockers(): string[] {
    const out: string[] = [];
    if (standaloneChildren() > 0) out.push('a child process is running');
    if (unsavedVideos() > 0) out.push('a video is playing');
    return out;
}

function toBase64(bytes: Uint8Array): string {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

function inFlightSaved(): boolean {
    const cm = System.getInstance().process?.dispatcher?.callbackManager;
    return dispatchFrameSavestates() && !!cm && cm.inFlightRefusal() === null;
}

export async function freezeMember(port: MessagePort, image: Uint8Array): Promise<void> {
    let point: Awaited<ReturnType<typeof haltAtSafePoint>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        if (!groupEnabled()) throw new Error('member has no group identity');
        const release = new Promise<void>(ok => { port.onmessage = () => ok(); });
        const unavailable = permanentBlockers();
        if (unavailable.length) throw new Error(unavailable.join(', '));
        point = await haltAtSafePoint(haltIo());
        const current = point;
        const result = await captureSession(target('member'), new Set(), () => current.stillReady());
        current.stillReady();
        port.postMessage({ snapshot: { image, bytes: result.bytes, chunks: [...result.pending] } });
        await Promise.race([release, new Promise<void>(ok => { timer = setTimeout(ok, 30000); })]);
    } catch (error) {
        port.postMessage({ error: String(error) });
    } finally {
        clearTimeout(timer);
        point?.release();
        port.close();
    }
}
