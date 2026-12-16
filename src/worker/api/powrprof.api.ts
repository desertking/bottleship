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
    }, {
        name: "GetPwrCapabilities",
        params: [{ name: "capabilities", type: "ptr", direction: "out" }],
        returnType: "u32",
        callingConvention: "stdcall",
        onUnimplemented: "zero",
    }],
};
