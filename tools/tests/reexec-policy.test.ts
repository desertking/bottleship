import { expect, test } from "bun:test";
import { restartSelfInWorker } from "../../src/worker/reexec-policy";

test("only a self re-exec with the deployment flag restarts inside the worker", () => {
    expect(restartSelfInWorker({ hasPayload: true, patches: 0, inWorkerFlag: true })).toBe(true);
    expect(restartSelfInWorker({ hasPayload: true, patches: 0, inWorkerFlag: undefined })).toBe(false);
    expect(restartSelfInWorker({ hasPayload: true, patches: 0, inWorkerFlag: "1" })).toBe(false);
    expect(restartSelfInWorker({ hasPayload: true, imagePath: "C:\\GAME\\GAME.EXE", patches: 0, inWorkerFlag: true })).toBe(false);
    expect(restartSelfInWorker({ hasPayload: true, patches: 2, inWorkerFlag: true })).toBe(false);
    expect(restartSelfInWorker({ hasPayload: false, patches: 0, inWorkerFlag: true })).toBe(false);
});
