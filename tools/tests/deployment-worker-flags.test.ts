import { expect, test } from "bun:test";
import { deploymentWorkerFlags } from "../../src/deployment-config";

test("deployment worker flags accept a name list or a map and ignore non-flag names", () => {
    expect(deploymentWorkerFlags({ workerFlags: ["__ddrawEnumeratedDepthsOnly", "x", 3 as unknown as string] })).toEqual([["__ddrawEnumeratedDepthsOnly", true]]);
    expect(deploymentWorkerFlags({ workerFlags: { __a: false, b: true } })).toEqual([["__a", false]]);
    expect(deploymentWorkerFlags({})).toEqual([]);
});
