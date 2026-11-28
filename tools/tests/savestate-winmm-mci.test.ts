import { describe, expect, test } from "bun:test";
import { WinmmMci } from "../../src/worker/modules/winmm-mci";

const host = { readAnsiString: () => "", writeAnsiString: () => true, readWideString: () => "", writeWideString: () => true };

type Devices = { mciDevices: Map<number, Record<string, unknown>>; mciAliases: Map<string, number>; nextMCIDeviceId: number };

function mci(devices: Array<Record<string, unknown>>): WinmmMci & Devices {
    const m = new WinmmMci(host) as WinmmMci & Devices;
    for (const d of devices) m.mciDevices.set(d.id as number, d);
    return m;
}

const wave = { id: 3, name: "waveaudio", alias: "snd", mode: "stopped", timeFormat: "milliseconds", timeFormatId: 0, deviceType: "waveaudio", notifyHwnd: 0x20004, windowRect: { x: 1, y: 2, w: 3, h: 4 } };

describe("winmm MCI savestate", () => {
    test("an open non-media device, its alias and the next id survive a restore into a fresh subsystem", () => {
        const m = mci([wave]);
        m.mciAliases.set("snd", 3);
        m.nextMCIDeviceId = 4;
        const s = m.captureState();
        expect(s.devices).toEqual([{ device: wave, sequencer: null }]);
        const fresh = mci([]);
        fresh.restoreState(structuredClone(s));
        expect(fresh.openDeviceCount()).toBe(1);
        expect(fresh.captureState()).toEqual(s);
        expect(fresh.nextMCIDeviceId).toBe(4);
        expect(() => fresh.restoreState(s)).toThrow("fresh worker");
    });

    test("video, CD playback and an in-flight notification refuse by name", () => {
        expect(() => mci([{ ...wave, deviceType: "avivideo", videoEngineHandle: 1 }]).captureState()).toThrow("video playback is not part of a savestate");
        expect(() => mci([{ ...wave, deviceType: "cdaudio", cdPlayToken: 9 }]).captureState()).toThrow("CD playback is not part of a savestate");
        expect(() => mci([{ ...wave, notifyTimer: 5 }]).captureState()).toThrow("try saving again");
        expect(() => mci([{ ...wave, mciWaitActive: true }]).captureState()).toThrow("try saving again");
    });

    test("a stopped AVI device keeps its seek point, stream metadata and preloaded file", () => {
        const video = {
            ...wave, deviceType: 'avivideo', elementName: 'intro.avi',
            videoEngineHandle: 0, videoFrameDurationMs: 40, videoFrameCount: 50, videoSeekFrame: 12,
            videoFileBytes: Uint8Array.of(82, 73, 70, 70),
        };
        const state = mci([video]).captureState();
        const fresh = mci([]);
        fresh.restoreState(structuredClone(state));
        expect(fresh.captureState()).toEqual(state);
        expect(fresh.mciDevices.get(video.id)).toMatchObject({
            videoFrameDurationMs: 40, videoFrameCount: 50, videoSeekFrame: 12,
            videoFileBytes: video.videoFileBytes,
        });
    });

    test("a playing sequencer without a player is refused", () => {
        expect(() => mci([{ ...wave, deviceType: "sequencer", mode: "playing" }]).captureState()).toThrow("without a player");
    });
});
