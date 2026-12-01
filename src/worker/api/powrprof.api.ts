import type { ModuleDescriptor } from "./types";

export const powrprofModule: ModuleDescriptor = {
    name: "powrprof",
    functions: [{
        name: "CallNtPowerInformation",
        callingConvention: "stdcall",
        returnType: "u32",
        params: [
            { name: "informationLevel", type: "u32" },
            { name: "inputBuffer", type: "ptr" },
            { name: "inputLength", type: "u32" },
            { name: "outputBuffer", type: "ptr" },
            { name: "outputLength", type: "u32" },
        ],
    }],
};
