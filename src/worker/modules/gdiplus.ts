/**
 * gdiplus.dll — GDI+ HLE module.
 *
 * Implements the subset of GDI+ needed by Alawar casual games (Montezuma etc.):
 * image loading (PNG/JPG/BMP/TGA), bitmap manipulation, and drawing via
 * OffscreenCanvas + ImageBitmap for GPU-accelerated compositing.
 */

import { IModule } from "../core/module";
import { Process } from "../core/process";
import { ThunkImplementation } from "../core/thunking/thunk-dispatcher";
import { Marshaler } from "../core/memory/marshaler";
import { System } from "../core/system";
import { Logger, LogCategory } from "../core/logger";
import { asBlobPart, asArrayBufferView } from "../../dom-buffer";
import { CaptureRefusal } from "../savestate/object-codecs";
import { savestateParticipants, savestatesEnabled } from "../savestate/participant";
import { Mem } from "../core/memory/mem-accessor";
import { bundledFontFamilies, resolveWindowsFontName } from "./gdi32/font-map";
import { installedFontLineMetrics } from "./gdi32/font-resource";
import { createWindowClientDC, publishWindowDC } from "./user32/window";
import { windows } from "./user32/shared-state";
import { createImageStreamLoader } from "./gdiplus-stream";

// GpStatus enum
const Ok = 0;
const GenericError = 1;
const InvalidParameter = 2;
const OutOfMemory = 3;
const NotImplemented = 6;
const Win32Error = 8;
const UnknownImageFormat = 13;
const FontFamilyNotFound = 14;

interface GpFontFamily {
    name: string;
    em: number;
    ascent: number;
    descent: number;
    spacing: number;
}

interface GpFont {
    family: GpFontFamily;
    size: number;
    style: number;
    unit: number;
}

// head.unitsPerEm and hhea metrics from the regular faces in public/fonts.
/** @transient(fixed font metrics shared by every session) */
const bundledLineMetrics = new Map([
    ["liberation sans", { em: 2048, ascent: 1854, descent: 434, spacing: 2355 }],
    ["liberation serif", { em: 2048, ascent: 1825, descent: 443, spacing: 2355 }],
    ["liberation mono", { em: 2048, ascent: 1705, descent: 615, spacing: 2320 }],
]);
/** @transient(fixed index of bundled fonts) */
const knownBundledFamilies = new Set(bundledFontFamilies().map(name => name.toLowerCase()));
const displayDpi = 96;

function sizeInPixels(font: GpFont, dpi: number): number {
    return font.size * [1, 1, 1, dpi / 72, dpi, dpi / 300, dpi / 25.4][font.unit];
}

// PixelFormat constants
const PixelFormat32bppARGB = 0x0026200A;
const PixelFormat32bppRGB  = 0x00022009;
const PixelFormat24bppRGB  = 0x00021808;

// ImageLockMode flags
const ImageLockModeRead      = 1;
const ImageLockModeWrite     = 2;
const ImageLockModeUserInputBuf = 4;

// BitmapData struct offsets (20 bytes total)
const BD_WIDTH        = 0;   // UINT
const BD_HEIGHT       = 4;   // UINT
const BD_STRIDE       = 8;   // INT
const BD_PIXELFORMAT  = 12;  // INT
const BD_SCAN0        = 16;  // void*
const BITMAP_DATA_SIZE = 24; // padded

// ---------------------------------------------------------------------------
// GpImage — internal representation of a GDI+ image/bitmap
// ---------------------------------------------------------------------------
interface GpImage {
    handle: number;
    width: number;
    height: number;
    pixelFormat: number;
    imageBitmap: ImageBitmap | null;   // For fast drawImage (hot path)
    rgba: Uint8Array | null;           // Lazy: populated on first LockBits
    locked: boolean;
    lockBitsPtr: number;               // Guest memory for locked pixel data
    lockFlags: number;
}

// ---------------------------------------------------------------------------
// GpGraphics — wraps an OffscreenCanvas 2D context
// ---------------------------------------------------------------------------
interface GpGraphicsState {
    handle: number;
    canvas: OffscreenCanvas;
    ctx: OffscreenCanvasRenderingContext2D;
    sourceImage: number;  // handle of GpImage this was created from
    hdc?: number;
    windowDC?: { hwnd: number; hdc: number };
}

// ---------------------------------------------------------------------------
// TGA parser (uncompressed + RLE, 24/32-bit)
// ---------------------------------------------------------------------------
function decodeTGA(data: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
    if (data.length < 18) return null;

    const idLength   = data[0];
    const imageType  = data[2];   // 2=uncompressed RGB, 10=RLE RGB
    const width      = data[12] | (data[13] << 8);
    const height     = data[14] | (data[15] << 8);
    const bpp        = data[16];  // 24 or 32
    const descriptor = data[17];
    const topDown    = (descriptor & 0x20) !== 0;

    if (width <= 0 || height <= 0 || (bpp !== 24 && bpp !== 32)) return null;
    if (imageType !== 2 && imageType !== 10) return null;

    const pixelBytes = bpp / 8;
    const rgba = new Uint8Array(width * height * 4);
    let src = 18 + idLength;

    if (imageType === 2) {
        // Uncompressed
        for (let i = 0; i < width * height; i++) {
            const row = topDown ? Math.floor(i / width) : (height - 1 - Math.floor(i / width));
            const col = i % width;
            const dst = (row * width + col) * 4;
            rgba[dst]     = data[src + 2]; // R
            rgba[dst + 1] = data[src + 1]; // G
            rgba[dst + 2] = data[src];     // B
            rgba[dst + 3] = bpp === 32 ? data[src + 3] : 255;
            src += pixelBytes;
        }
    } else {
        // RLE
        let pixel = 0;
        while (pixel < width * height && src < data.length) {
            const packet = data[src++];
            const count = (packet & 0x7F) + 1;
            const isRLE = (packet & 0x80) !== 0;

            if (isRLE) {
                const b = data[src], g = data[src + 1], r = data[src + 2];
                const a = bpp === 32 ? data[src + 3] : 255;
                src += pixelBytes;
                for (let j = 0; j < count && pixel < width * height; j++, pixel++) {
                    const row = topDown ? Math.floor(pixel / width) : (height - 1 - Math.floor(pixel / width));
                    const col = pixel % width;
                    const dst = (row * width + col) * 4;
                    rgba[dst] = r; rgba[dst + 1] = g; rgba[dst + 2] = b; rgba[dst + 3] = a;
                }
            } else {
                for (let j = 0; j < count && pixel < width * height; j++, pixel++) {
                    const row = topDown ? Math.floor(pixel / width) : (height - 1 - Math.floor(pixel / width));
                    const col = pixel % width;
                    const dst = (row * width + col) * 4;
                    rgba[dst]     = data[src + 2];
                    rgba[dst + 1] = data[src + 1];
                    rgba[dst + 2] = data[src];
                    rgba[dst + 3] = bpp === 32 ? data[src + 3] : 255;
                    src += pixelBytes;
                }
            }
        }
    }

    return { width, height, rgba };
}

// ---------------------------------------------------------------------------
// Helper: create ImageBitmap from RGBA Uint8Array
// ---------------------------------------------------------------------------
async function imageBitmapFromRGBA(rgba: Uint8Array, width: number, height: number): Promise<ImageBitmap> {
    const clamped = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    const imageData = new ImageData(asArrayBufferView(clamped), width, height);
    return createImageBitmap(imageData);
}

// ---------------------------------------------------------------------------
// Helper: extract RGBA pixels from ImageBitmap
// ---------------------------------------------------------------------------
function extractRGBA(img: GpImage): Uint8Array {
    if (img.rgba) return img.rgba;

    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d")!;
    if (img.imageBitmap) {
        ctx.drawImage(img.imageBitmap, 0, 0);
    }
    const id = ctx.getImageData(0, 0, img.width, img.height);
    img.rgba = new Uint8Array(id.data.buffer);
    return img.rgba;
}

// ===========================================================================
export class GdiPlus implements IModule {
    name = "gdiplus";
    exports: Record<string, ThunkImplementation> = {};
    private process!: Process;

    // Handle tables — handles start at 0x70000 to avoid collision with GDI handles
    private nextHandle = 0x70000;
    private gpImages = new Map<number, GpImage>();
    private gpGraphics = new Map<number, GpGraphicsState>();
    private gpFontFamilies = new Map<number, GpFontFamily>();
    private gpFonts = new Map<number, GpFont>();

    private allocHandle(): number { return this.nextHandle++; }

    private registerFontExports(): void {
        const floatBits = new DataView(new ArrayBuffer(4));
        const readFloatArg = (bits: number) => {
            floatBits.setUint32(0, bits, true);
            return floatBits.getFloat32(0, true);
        };
        const publish = <T>(objects: Map<number, T>, value: T, out: number): number => {
            const handle = this.allocHandle();
            if (!out || !Mem.writeUint32(out >>> 0, handle)) return InvalidParameter;
            objects.set(handle, value);
            return Ok;
        };
        const fontFamily = (name: string, out: number): number => {
            const metrics = installedFontLineMetrics(name)
                ?? (knownBundledFamilies.has(name.toLowerCase())
                    ? bundledLineMetrics.get(resolveWindowsFontName(name).toLowerCase()) : undefined);
            return metrics ? publish(this.gpFontFamilies, { name, ...metrics }, out) : FontFamilyNotFound;
        };
        const familyFor = (handle: number) => this.gpFontFamilies.get(handle >>> 0);
        const fontFor = (handle: number) => this.gpFonts.get(handle >>> 0);

        this.exports.GdipCreateFontFamilyFromName = (_ctx, mem, [name, collection, out]) =>
            name && !collection && out ? fontFamily(Marshaler.readWideString(mem, name >>> 0), out) : InvalidParameter;
        this.exports.GdipGetGenericFontFamilySansSerif = (_ctx, _mem, [out]) => fontFamily("Microsoft Sans Serif", out);
        this.exports.GdipGetGenericFontFamilySerif = (_ctx, _mem, [out]) => fontFamily("Times New Roman", out);
        this.exports.GdipGetGenericFontFamilyMonospace = (_ctx, _mem, [out]) => fontFamily("Courier New", out);
        this.exports.GdipGetFamilyName = (_ctx, _mem, [handle, out]) => {
            const family = familyFor(handle);
            if (!family || !out) return InvalidParameter;
            const name = new Uint8Array(64); // WCHAR[LF_FACESIZE]
            const view = new DataView(name.buffer);
            for (let i = 0; i < Math.min(family.name.length, 31); i++) {
                view.setUint16(i * 2, family.name.charCodeAt(i), true);
            }
            return Mem.writeBytes(out >>> 0, name) ? Ok : InvalidParameter;
        };
        this.exports.GdipCloneFontFamily = (_ctx, _mem, [handle, out]) => {
            const family = familyFor(handle);
            return family ? publish(this.gpFontFamilies, family, out) : InvalidParameter;
        };
        this.exports.GdipDeleteFontFamily = (_ctx, _mem, [handle]) =>
            this.gpFontFamilies.delete(handle >>> 0) ? Ok : InvalidParameter;
        this.exports.GdipIsStyleAvailable = (_ctx, _mem, [handle, style, out]) => {
            return familyFor(handle) && out && Mem.writeUint32(out >>> 0, (style & ~15) === 0 ? 1 : 0)
                ? Ok : InvalidParameter;
        };
        const metrics: Record<string, "em" | "ascent" | "descent" | "spacing"> = {
            GdipGetEmHeight: "em", GdipGetCellAscent: "ascent",
            GdipGetCellDescent: "descent", GdipGetLineSpacing: "spacing",
        };
        for (const [exportName, metric] of Object.entries(metrics)) {
            this.exports[exportName] = (_ctx, _mem, [handle, _style, out]) => {
                const family = familyFor(handle);
                return family && out && Mem.writeUint16(out >>> 0, family[metric]) ? Ok : InvalidParameter;
            };
        }

        this.exports.GdipCreateFont = (_ctx, _mem, [handle, sizeBits, style, unit, out]) => {
            const family = familyFor(handle);
            const size = readFloatArg(sizeBits);
            if (!family || !Number.isFinite(size) || size < 0 || (style & ~15) !== 0 || (unit >>> 0) > 6) return InvalidParameter;
            return publish(this.gpFonts, { family, size, style, unit }, out);
        };
        this.exports.GdipCloneFont = (_ctx, _mem, [handle, out]) => {
            const font = fontFor(handle);
            return font ? publish(this.gpFonts, font, out) : InvalidParameter;
        };
        this.exports.GdipDeleteFont = (_ctx, _mem, [handle]) => this.gpFonts.delete(handle >>> 0) ? Ok : InvalidParameter;
        this.exports.GdipGetFamily = (_ctx, _mem, [handle, out]) => {
            const font = fontFor(handle);
            return font ? publish(this.gpFontFamilies, font.family, out) : InvalidParameter;
        };
        this.exports.GdipGetFontSize = (_ctx, _mem, [handle, out]) => {
            const font = fontFor(handle);
            return font && out && Mem.writeFloat32(out >>> 0, font.size) ? Ok : InvalidParameter;
        };
        for (const [exportName, property] of [["GdipGetFontStyle", "style"], ["GdipGetFontUnit", "unit"]] as const) {
            this.exports[exportName] = (_ctx, _mem, [handle, out]) => {
                const font = fontFor(handle);
                return font && out && Mem.writeUint32(out >>> 0, font[property]) ? Ok : InvalidParameter;
            };
        }
        const writeHeight = (handle: number, dpi: number, out: number): number => {
            const font = fontFor(handle);
            if (!font || !out || !Number.isFinite(dpi) || dpi <= 0) return InvalidParameter;
            // World, display, pixel, point, inch, document (1/300in), millimeter.
            const height = sizeInPixels(font, dpi) * font.family.spacing / font.family.em;
            return Mem.writeFloat32(out >>> 0, height) ? Ok : InvalidParameter;
        };
        this.exports.GdipGetFontHeight = (_ctx, _mem, [handle, _graphics, out]) => writeHeight(handle, displayDpi, out);
        this.exports.GdipGetFontHeightGivenDPI = (_ctx, _mem, [handle, dpi, out]) =>
            writeHeight(handle, readFloatArg(dpi), out);
        this.exports.GdipGetLogFontW = (_ctx, _mem, [handle, graphics, out]) => {
            const font = fontFor(handle);
            if (!font || !this.gpGraphics.has(graphics >>> 0) || !out) return InvalidParameter;
            const logFont = new Uint8Array(92);
            const view = new DataView(logFont.buffer);
            view.setInt32(0, -Math.round(sizeInPixels(font, displayDpi)), true);
            view.setInt32(16, font.style & 1 ? 700 : 400, true);
            logFont[20] = (font.style >>> 1) & 1;
            logFont[21] = (font.style >>> 2) & 1;
            logFont[22] = (font.style >>> 3) & 1;
            logFont[23] = 1; // DEFAULT_CHARSET
            for (let i = 0; i < Math.min(font.family.name.length, 31); i++) {
                view.setUint16(28 + i * 2, font.family.name.charCodeAt(i), true);
            }
            return Mem.writeBytes(out >>> 0, logFont) ? Ok : InvalidParameter;
        };
    }

    registerSavestate(): () => void {
        return savestateParticipants.add({
            id: 'gdiplus', version: 1, covers: ['gdiplus'], schema: ['nextHandle'],
            capture: () => {
                if (this.gpImages.size || this.gpGraphics.size || this.gpFontFamilies.size || this.gpFonts.size) {
                    throw new CaptureRefusal('gdiplus: live image, graphics, or font handles');
                }
                return this.nextHandle;
            },
            restore: (saved) => {
                if (typeof saved !== 'number' || !Number.isSafeInteger(saved) || saved < 0x70000) {
                    throw new Error('gdiplus: invalid saved handle counter');
                }
                this.reset();
                this.nextHandle = saved;
            },
        });
    }

    initialize(process: Process): void {
        if (savestatesEnabled()) this.registerSavestate();
        this.process = process;
        const self = this;
        this.registerFontExports();
        const createFromDC = (hdc: number, out: number, windowDC?: GpGraphicsState["windowDC"]): number => {
            const ctx = System.getInstance().gdiContext.getDC(hdc);
            if (!ctx || !out) return InvalidParameter;
            const handle = this.allocHandle();
            if (!Mem.writeUint32(out >>> 0, handle)) return InvalidParameter;
            this.gpGraphics.set(handle, { handle, canvas: ctx.canvas, ctx, sourceImage: 0, hdc, windowDC });
            return Ok;
        };
        this.exports.GdipCreateFromHDC = (_ctx, _mem, [hdc, out]) => createFromDC(hdc >>> 0, out);
        this.exports.GdipCreateFromHWND = (_ctx, _mem, [window, out]) => {
            const hwnd = window >>> 0;
            if (!out || (hwnd && !windows.has(hwnd))) return InvalidParameter;
            const gdi = System.getInstance().gdiContext;
            const hdc = createWindowClientDC(gdi, hwnd);
            const status = createFromDC(hdc, out, { hwnd, hdc });
            if (status !== Ok && hdc) gdi.releaseDC(hdc);
            return status;
        };
        const getDpi: ThunkImplementation = (_ctx, _mem, [handle, out]) =>
            this.gpGraphics.has(handle >>> 0) && out && Mem.writeFloat32(out >>> 0, displayDpi)
                ? Ok : InvalidParameter;
        this.exports.GdipGetDpiX = getDpi;
        this.exports.GdipGetDpiY = getDpi;

        // ---------------------------------------------------------------
        // GdiplusStartup / GdiplusShutdown
        // ---------------------------------------------------------------
        this.exports["GdiplusStartup"] = (ctx, mem, args) => {
            const pToken = args[0];
            const pInput = args[1];
            // const pOutput = args[2]; // unused
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);

            if (pToken) view.setUint32(pToken, 0x6D1B0001, true); // dummy token
            Logger.log(LogCategory.SYSTEM, `GdiplusStartup(token=0x${pToken.toString(16)}, input=0x${pInput.toString(16)})`);
            return Ok;
        };

        this.exports["GdiplusShutdown"] = (_ctx, _mem, _args) => {
            Logger.log(LogCategory.SYSTEM, "GdiplusShutdown");
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipAlloc / GdipFree
        // ---------------------------------------------------------------
        this.exports["GdipAlloc"] = (_ctx, _mem, args) => {
            const size = args[0];
            if (size <= 0) return 0;
            try {
                return process.memory.alloc(size);
            } catch {
                return 0;
            }
        };

        this.exports["GdipFree"] = (_ctx, _mem, args) => {
            // Arena allocator — no-op free
            Logger.verbose(LogCategory.SYSTEM, `GdipFree(0x${args[0].toString(16)})`);
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipCreateBitmapFromFile (async — file I/O)
        // ---------------------------------------------------------------
        this.exports["GdipCreateBitmapFromFile"] = async (_ctx, mem, args) => {
            const pFilename = args[0];
            const pImage    = args[1]; // out: GpImage**
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);

            const filename = Marshaler.readWideString(mem, pFilename);
            Logger.log(LogCategory.SYSTEM, `GdipCreateBitmapFromFile("${filename}")`);

            if (!pImage) return InvalidParameter;

            try {
                const system = System.getInstance();
                const vfs = system.fileSystem;
                const normalized = filename.replace(/\\/g, "/");

                const fh = await vfs.open(normalized, 0x80000000, 3); // GENERIC_READ, OPEN_EXISTING
                if (!fh) {
                    Logger.warn(LogCategory.SYSTEM, `GdipCreateBitmapFromFile: file not found "${normalized}"`);
                    view.setUint32(pImage, 0, true);
                    return Win32Error;
                }

                const fileSize = vfs.getFileSize(normalized);
                const data = await vfs.read(fh, fileSize);

                let width: number, height: number;
                let imageBitmap: ImageBitmap;
                let rgba: Uint8Array | null = null;

                // Detect format by magic bytes
                if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) {
                    // PNG
                    imageBitmap = await createImageBitmap(new Blob([asBlobPart(data)], { type: "image/png" }));
                    width = imageBitmap.width;
                    height = imageBitmap.height;
                } else if (data[0] === 0xFF && data[1] === 0xD8) {
                    // JPEG
                    imageBitmap = await createImageBitmap(new Blob([asBlobPart(data)], { type: "image/jpeg" }));
                    width = imageBitmap.width;
                    height = imageBitmap.height;
                } else if (data[0] === 0x42 && data[1] === 0x4D) {
                    // BMP
                    imageBitmap = await createImageBitmap(new Blob([asBlobPart(data)], { type: "image/bmp" }));
                    width = imageBitmap.width;
                    height = imageBitmap.height;
                } else {
                    // Assume TGA
                    const tga = decodeTGA(data);
                    if (!tga) {
                        Logger.warn(LogCategory.SYSTEM, `GdipCreateBitmapFromFile: unsupported format "${normalized}"`);
                        view.setUint32(pImage, 0, true);
                        return GenericError;
                    }
                    width = tga.width;
                    height = tga.height;
                    rgba = tga.rgba;
                    imageBitmap = await imageBitmapFromRGBA(rgba, width, height);
                }

                const handle = self.allocHandle();
                self.gpImages.set(handle, {
                    handle,
                    width, height,
                    pixelFormat: PixelFormat32bppARGB,
                    imageBitmap,
                    rgba,
                    locked: false,
                    lockBitsPtr: 0,
                    lockFlags: 0,
                });

                view.setUint32(pImage, handle, true);
                Logger.verbose(LogCategory.SYSTEM, `GdipCreateBitmapFromFile -> handle=0x${handle.toString(16)} (${width}x${height})`);
                return Ok;
            } catch (e) {
                Logger.error(LogCategory.SYSTEM, `GdipCreateBitmapFromFile failed: ${e}`);
                const view2 = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
                view2.setUint32(pImage, 0, true);
                return GenericError;
            }
        };

        const loadImageFromStream = createImageStreamLoader(process, async ({ chunks, out }) => {
            let bitmap: ImageBitmap;
            try {
                bitmap = await createImageBitmap(new Blob(chunks.map(asBlobPart)));
            } catch {
                return UnknownImageFormat;
            }
            const handle = self.allocHandle();
            if (!Mem.writeUint32(out, handle)) {
                bitmap.close();
                return InvalidParameter;
            }
            self.gpImages.set(handle, {
                handle,
                width: bitmap.width,
                height: bitmap.height,
                pixelFormat: PixelFormat32bppARGB,
                imageBitmap: bitmap,
                rgba: null,
                locked: false,
                lockBitsPtr: 0,
                lockFlags: 0,
            });
            return Ok;
        });
        this.exports.GdipLoadImageFromStream = loadImageFromStream;
        this.exports.GdipLoadImageFromStreamICM = loadImageFromStream;
        this.exports.GdipCreateBitmapFromStream = loadImageFromStream;
        this.exports.GdipCreateBitmapFromStreamICM = loadImageFromStream;

        // ---------------------------------------------------------------
        // GdipCloneImage
        // ---------------------------------------------------------------
        this.exports["GdipCloneImage"] = async (_ctx, mem, args) => {
            const srcHandle = args[0];
            const pClone    = args[1];
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);

            const src = self.gpImages.get(srcHandle);
            if (!src || !pClone) { if (pClone) view.setUint32(pClone, 0, true); return InvalidParameter; }

            const rgba = extractRGBA(src);
            const clonedRgba = new Uint8Array(rgba);
            const ib = await imageBitmapFromRGBA(clonedRgba, src.width, src.height);

            const handle = self.allocHandle();
            self.gpImages.set(handle, {
                handle,
                width: src.width, height: src.height,
                pixelFormat: src.pixelFormat,
                imageBitmap: ib,
                rgba: clonedRgba,
                locked: false,
                lockBitsPtr: 0,
                lockFlags: 0,
            });

            view.setUint32(pClone, handle, true);
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipDisposeImage
        // ---------------------------------------------------------------
        this.exports["GdipDisposeImage"] = (_ctx, _mem, args) => {
            const handle = args[0];
            const img = self.gpImages.get(handle);
            if (!img) return InvalidParameter;

            if (img.imageBitmap) img.imageBitmap.close();
            self.gpImages.delete(handle);
            return Ok;
        };

        // ---------------------------------------------------------------
        // Getters: Width, Height, PixelFormat, PaletteSize, Palette
        // ---------------------------------------------------------------
        this.exports["GdipGetImageWidth"] = (_ctx, mem, args) => {
            const img = self.gpImages.get(args[0]);
            if (!img) return InvalidParameter;
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
            view.setUint32(args[1], img.width, true);
            return Ok;
        };

        this.exports["GdipGetImageHeight"] = (_ctx, mem, args) => {
            const img = self.gpImages.get(args[0]);
            if (!img) return InvalidParameter;
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
            view.setUint32(args[1], img.height, true);
            return Ok;
        };

        this.exports["GdipGetImagePixelFormat"] = (_ctx, mem, args) => {
            const img = self.gpImages.get(args[0]);
            if (!img) return InvalidParameter;
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
            view.setInt32(args[1], img.pixelFormat, true);
            return Ok;
        };

        this.exports["GdipGetImagePaletteSize"] = (_ctx, mem, args) => {
            // All images are 32bpp ARGB — no palette
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
            if (args[1]) view.setInt32(args[1], 0, true);
            return Ok;
        };

        this.exports["GdipGetImagePalette"] = (_ctx, _mem, _args) => {
            // No palette for 32bpp
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipCreateBitmapFromScan0
        // ---------------------------------------------------------------
        this.exports["GdipCreateBitmapFromScan0"] = async (_ctx, mem, args) => {
            const width  = args[0];
            const height = args[1];
            const stride = args[2]; // signed
            const format = args[3];
            const scan0  = args[4];
            const pOut   = args[5];
            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);

            if (!pOut || width <= 0 || height <= 0) return InvalidParameter;

            let rgba: Uint8Array;
            if (scan0) {
                // Copy pixel data from guest memory
                const absStride = Math.abs(stride) || width * 4;
                rgba = new Uint8Array(width * height * 4);
                for (let y = 0; y < height; y++) {
                    const srcRow = scan0 + y * absStride;
                    const dstOff = y * width * 4;
                    for (let x = 0; x < width * 4 && srcRow + x < mem.length; x++) {
                        rgba[dstOff + x] = mem[srcRow + x];
                    }
                }
            } else {
                rgba = new Uint8Array(width * height * 4); // zeroed
            }

            const ib = await imageBitmapFromRGBA(rgba, width, height);
            const handle = self.allocHandle();
            self.gpImages.set(handle, {
                handle,
                width, height,
                pixelFormat: PixelFormat32bppARGB,
                imageBitmap: ib,
                rgba,
                locked: false,
                lockBitsPtr: 0,
                lockFlags: 0,
            });

            view.setUint32(pOut, handle, true);
            Logger.verbose(LogCategory.SYSTEM, `GdipCreateBitmapFromScan0(${width}x${height}) -> 0x${handle.toString(16)}`);
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipBitmapLockBits
        // ---------------------------------------------------------------
        this.exports["GdipBitmapLockBits"] = (_ctx, mem, args) => {
            const imgHandle = args[0];
            const pRect     = args[1]; // may be NULL (lock entire bitmap)
            const flags     = args[2];
            const reqFormat = args[3];
            const pBD       = args[4]; // out: BitmapData*

            const img = self.gpImages.get(imgHandle);
            if (!img || !pBD) return InvalidParameter;
            if (img.locked) return Win32Error; // already locked

            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);

            // Determine lock region
            let x = 0, y = 0, w = img.width, h = img.height;
            if (pRect) {
                x = view.getInt32(pRect, true);
                y = view.getInt32(pRect + 4, true);
                w = view.getInt32(pRect + 8, true);
                h = view.getInt32(pRect + 12, true);
            }

            // Ensure RGBA is available
            const rgba = extractRGBA(img);

            // Allocate guest memory for locked pixels
            const stride = w * 4;
            const dataSize = stride * h;
            const guestPtr = process.memory.alloc(dataSize);

            // Copy RGBA sub-rect to guest memory
            for (let row = 0; row < h; row++) {
                const srcOff = ((y + row) * img.width + x) * 4;
                const dstOff = guestPtr + row * stride;
                mem.set(rgba.subarray(srcOff, srcOff + stride), dstOff);
            }

            // Fill BitmapData struct
            view.setUint32(pBD + BD_WIDTH, w, true);
            view.setUint32(pBD + BD_HEIGHT, h, true);
            view.setInt32(pBD + BD_STRIDE, stride, true);
            view.setInt32(pBD + BD_PIXELFORMAT, PixelFormat32bppARGB, true);
            view.setUint32(pBD + BD_SCAN0, guestPtr, true);

            img.locked = true;
            img.lockBitsPtr = guestPtr;
            img.lockFlags = flags;

            Logger.verbose(LogCategory.SYSTEM, `GdipBitmapLockBits(0x${imgHandle.toString(16)}, ${x},${y} ${w}x${h}) -> scan0=0x${guestPtr.toString(16)}`);
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipBitmapUnlockBits
        // ---------------------------------------------------------------
        this.exports["GdipBitmapUnlockBits"] = async (_ctx, mem, args) => {
            const imgHandle = args[0];
            // const pBD = args[1]; // BitmapData* (we already stored the info)

            const img = self.gpImages.get(imgHandle);
            if (!img || !img.locked) return InvalidParameter;

            // If write access was requested, copy back from guest to RGBA
            if ((img.lockFlags & ImageLockModeWrite) || (img.lockFlags & ImageLockModeRead) === 0) {
                const rgba = img.rgba!;
                const stride = img.width * 4;
                const dataSize = stride * img.height;
                const src = img.lockBitsPtr;

                // Full-image copy back (common case — game locks entire bitmap)
                rgba.set(mem.subarray(src, src + dataSize));

                // Recreate ImageBitmap from updated RGBA
                if (img.imageBitmap) img.imageBitmap.close();
                img.imageBitmap = await imageBitmapFromRGBA(rgba, img.width, img.height);
            }

            img.locked = false;
            img.lockBitsPtr = 0;
            img.lockFlags = 0;
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipGetImageGraphicsContext
        // ---------------------------------------------------------------
        this.exports["GdipGetImageGraphicsContext"] = (_ctx, mem, args) => {
            const imgHandle = args[0];
            const pGfx      = args[1]; // out: GpGraphics**

            const img = self.gpImages.get(imgHandle);
            if (!img || !pGfx) return InvalidParameter;

            const canvas = new OffscreenCanvas(img.width, img.height);
            const ctx2d = canvas.getContext("2d");
            if (!ctx2d) return GenericError;

            // Draw existing content onto the canvas
            if (img.imageBitmap) {
                ctx2d.drawImage(img.imageBitmap, 0, 0);
            }

            const handle = self.allocHandle();
            self.gpGraphics.set(handle, {
                handle,
                canvas,
                ctx: ctx2d,
                sourceImage: imgHandle,
            });

            const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
            view.setUint32(pGfx, handle, true);
            return Ok;
        };

        // ---------------------------------------------------------------
        // GdipDrawImageI — HOT PATH
        // ---------------------------------------------------------------
        this.exports["GdipDrawImageI"] = (_ctx, _mem, args) => {
            const gfxHandle = args[0];
            const imgHandle = args[1];
            const x = args[2] | 0; // signed int
            const y = args[3] | 0;

            const gfx = self.gpGraphics.get(gfxHandle);
            const img = self.gpImages.get(imgHandle);

            if (gfx && img?.imageBitmap) {
                gfx.ctx.drawImage(img.imageBitmap, x, y);
                if (gfx.hdc) System.getInstance().gdiContext.markDirty(gfx.hdc);
            }
            return Ok;
        };

        this.exports.GdipDrawImageRectRectI = (_ctx, _mem, args) => {
            const [graphics, image, destX, destY, destW, destH, srcX, srcY, srcW, srcH, unit, attrs, callback] = args;
            const gfx = self.gpGraphics.get(graphics >>> 0);
            const img = self.gpImages.get(image >>> 0);
            if (!gfx || !img) return InvalidParameter;
            if (unit !== 2 || attrs || callback) return NotImplemented;
            if (img.imageBitmap) {
                gfx.ctx.drawImage(img.imageBitmap, srcX | 0, srcY | 0, srcW | 0, srcH | 0,
                    destX | 0, destY | 0, destW | 0, destH | 0);
                if (gfx.hdc) System.getInstance().gdiContext.markDirty(gfx.hdc);
            }
            return Ok;
        };
        this.exports.GdipDrawImageRectI = (ctx, mem, [graphics, image, x, y, width, height]) => {
            const img = self.gpImages.get(image >>> 0);
            if (!img) return InvalidParameter;
            return this.exports.GdipDrawImageRectRectI(ctx, mem, [
                graphics, image, x, y, width, height, 0, 0, img.width, img.height, 2, 0, 0, 0,
            ]);
        };

        // ---------------------------------------------------------------
        // GdipDeleteGraphics
        // ---------------------------------------------------------------
        this.exports["GdipDeleteGraphics"] = (_ctx, _mem, args) => {
            const handle = args[0];
            const gfx = self.gpGraphics.get(handle);
            if (!gfx) return InvalidParameter;

            // Sync canvas content back to the source image
            const img = self.gpImages.get(gfx.sourceImage);
            if (img) {
                // Update RGBA from canvas
                const id = gfx.ctx.getImageData(0, 0, gfx.canvas.width, gfx.canvas.height);
                img.rgba = new Uint8Array(id.data.buffer);

                // Recreate ImageBitmap (sync not possible — schedule async update)
                if (img.imageBitmap) img.imageBitmap.close();
                img.imageBitmap = null; // will be recreated lazily

                // Schedule async ImageBitmap recreation
                imageBitmapFromRGBA(img.rgba, img.width, img.height).then(ib => {
                    if (self.gpImages.has(img.handle)) {
                        img.imageBitmap = ib;
                    } else {
                        ib.close();
                    }
                });
            }

            if (gfx.windowDC) {
                const { hwnd, hdc } = gfx.windowDC;
                publishWindowDC(hwnd, hdc);
                System.getInstance().gdiContext.releaseDC(hdc);
            }
            self.gpGraphics.delete(handle);
            return Ok;
        };
    }

    reset(): void {
        for (const img of this.gpImages.values()) {
            try { img.imageBitmap?.close(); } catch { /* ignore */ }
        }
        this.gpImages.clear();
        for (const gfx of this.gpGraphics.values()) {
            if (gfx.windowDC) System.getInstance().gdiContext.releaseDC(gfx.windowDC.hdc);
        }
        this.gpGraphics.clear();
        this.gpFontFamilies.clear();
        this.gpFonts.clear();
        this.nextHandle = 0x70000;
    }
}
