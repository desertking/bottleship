import { ModuleDescriptor, FunctionDescriptor, ParameterDescriptor } from "./types";

const buildParams = (count: number): ParameterDescriptor[] => {
    const params: ParameterDescriptor[] = [];
    for (let i = 0; i < count; i++) {
        params.push({ name: `arg${i}`, type: "u32" });
    }
    return params;
};

const makeFunc = (name: string, argCount: number, overrides: Partial<FunctionDescriptor> = {}): FunctionDescriptor => ({
    ...overrides,
    name,
    params: overrides.params ?? buildParams(argCount),
    returnType: overrides.returnType ?? "u32",
    callingConvention: overrides.callingConvention ?? "stdcall",
});

export const gdiplusModule: ModuleDescriptor = {
    name: "gdiplus",
    functions: [
        makeFunc("GdiplusStartup", 3),
        makeFunc("GdiplusShutdown", 1),
        makeFunc("GdipAlloc", 1),
        makeFunc("GdipFree", 1),
        makeFunc("GdipCreateBitmapFromFile", 2),
        makeFunc("GdipCreateBitmapFromStream", 2),
        makeFunc("GdipCreateBitmapFromStreamICM", 2),
        makeFunc("GdipLoadImageFromStream", 2),
        makeFunc("GdipLoadImageFromStreamICM", 2),
        makeFunc("GdipCloneImage", 2),
        makeFunc("GdipDisposeImage", 1),
        makeFunc("GdipGetImageWidth", 2),
        makeFunc("GdipGetImageHeight", 2),
        makeFunc("GdipGetImagePixelFormat", 2),
        makeFunc("GdipGetImagePaletteSize", 2),
        makeFunc("GdipGetImagePalette", 3),
        makeFunc("GdipCreateBitmapFromScan0", 6),
        makeFunc("GdipBitmapLockBits", 5),
        makeFunc("GdipBitmapUnlockBits", 2),
        makeFunc("GdipGetImageGraphicsContext", 2),
        makeFunc("GdipDrawImageI", 4),
        makeFunc("GdipDrawImageRectI", 6),
        makeFunc("GdipDrawImageRectRectI", 14),
        makeFunc("GdipDeleteGraphics", 1),
        makeFunc("GdipCreateFontFamilyFromName", 3),
        makeFunc("GdipGetGenericFontFamilySansSerif", 1),
        makeFunc("GdipGetGenericFontFamilySerif", 1),
        makeFunc("GdipGetGenericFontFamilyMonospace", 1),
        makeFunc("GdipGetFamilyName", 3),
        makeFunc("GdipCloneFontFamily", 2),
        makeFunc("GdipDeleteFontFamily", 1),
        makeFunc("GdipIsStyleAvailable", 3),
        makeFunc("GdipGetEmHeight", 3),
        makeFunc("GdipGetCellAscent", 3),
        makeFunc("GdipGetCellDescent", 3),
        makeFunc("GdipGetLineSpacing", 3),
        makeFunc("GdipCreateFont", 5),
        makeFunc("GdipCloneFont", 2),
        makeFunc("GdipDeleteFont", 1),
        makeFunc("GdipGetFamily", 2),
        makeFunc("GdipGetFontSize", 2),
        makeFunc("GdipGetFontStyle", 2),
        makeFunc("GdipGetFontUnit", 2),
        makeFunc("GdipGetFontHeight", 3),
        makeFunc("GdipGetFontHeightGivenDPI", 3),
        makeFunc("GdipCreateFromHDC", 2),
        makeFunc("GdipCreateFromHWND", 2),
        makeFunc("GdipGetDpiX", 2),
        makeFunc("GdipGetDpiY", 2),
        makeFunc("GdipGetLogFontW", 3),
    ]
};
