import { expect, test } from "bun:test";
import { deploymentWorkerFlags, wwtDeploymentRam } from "../../src/deployment-config";

test("deployment worker flags accept a name list or a map and ignore non-flag names", () => {
    expect(deploymentWorkerFlags({ workerFlags: ["__ddrawEnumeratedDepthsOnly", "x", 3 as unknown as string] })).toEqual([["__ddrawEnumeratedDepthsOnly", true]]);
    expect(deploymentWorkerFlags({ workerFlags: { __a: false, b: true } })).toEqual([["__a", false]]);
    expect(deploymentWorkerFlags({})).toEqual([]);
});

test("a WWT deployment can reserve more guest RAM without reducing the bundle's RAM", () => {
    const MiB = 1024 * 1024;
    expect(wwtDeploymentRam(768 * MiB, null)).toBe(768 * MiB);
    expect(wwtDeploymentRam(768 * MiB, { wwtMinimumRamMiB: 832 })).toBe(832 * MiB);
    expect(wwtDeploymentRam(1536 * MiB, { wwtMinimumRamMiB: 832 })).toBe(1536 * MiB);
    expect(wwtDeploymentRam(768 * MiB, { wwtMinimumRamMiB: 2049 })).toBe(768 * MiB);
    expect(wwtDeploymentRam(768 * MiB, { wwtMinimumRamMiB: 832.5 })).toBe(768 * MiB);
});
