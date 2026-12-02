import type { ModuleDescriptor } from "./types";

export const uiautomationcoreModule: ModuleDescriptor = {
    name: "uiautomationcore",
    functions: [{
        // No automation tree is exposed, so provider teardown and unhandled
        // WM_GETOBJECT requests both return an empty LRESULT.
        name: "UiaReturnRawElementProvider",
        callingConvention: "stdcall",
        returnType: "i32",
        params: [
            { name: "hwnd", type: "handle" },
            { name: "wParam", type: "u32" },
            { name: "lParam", type: "i32" },
            { name: "provider", type: "ptr" },
        ],
    }],
};
