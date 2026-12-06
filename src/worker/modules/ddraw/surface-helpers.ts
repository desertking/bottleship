/**
 * Shared helpers for surface operations (Blt, Flip, copy regions).
 */
import type { Rect } from "./helpers";
import type { DirectDrawSurfaceState } from "./com-objects";
import { isRenderSurface } from "./com-objects";
import { absToRel } from "./helpers";
import { isValidAddress } from "../../core/memory/address-guard";
import { toPlainGuestMemory } from "../../core/memory/guest-memory";
import { RectPool } from "./rect-pool";
import { Logger, LogCategory } from "../../core/logger";
import { convertRGBAToSurface } from "./gpu-texture-utils";
import {
    decodeSurfaceFormatToRgba8,
    getSurfaceFormatLayout,
    blockCompressedBlockBytes,
    isBlockCompressedFormat,
} from "../../backends/webgpu/shared/texture-formats";

// Module-level rect pool to reduce allocations in hot paths
// @transient(host allocation pool)
const rectPool = new RectPool(8);

/** A DDPF_FOURCC surface whose fourCC names a block-compressed layout (DXT*, BC4/5). */
export const isCompressedSurface = (s: DirectDrawSurfaceState): boolean => {
    const fourCC = s.format.fourCC;
    return fourCC !== undefined && isBlockCompressedFormat(fourCC);
};

/**
 * Blt leg for a block-compressed SOURCE into a linear destination.
 *
 * A game holding DXT data (the on-disk form) may create its video-memory texture in an RGB
 * format and rely on DirectDraw's documented behaviour: a Blt between different pixel formats
 * CONVERTS. The linear copy paths address source pixels as `x * bpp/8`, which for 4x4 block
 * storage reads two block endpoint colours followed by four bytes of block indices — the
 * indices land in the destination as pixels and the result is periodic noise that still
 * carries the image's shape, so it reads as a "pitch bug" rather than a missing decode.
 *
 * Returns false when it does not apply, so the caller keeps its normal path.
 */
export const copyCompressedSurfaceRegion = (
    mem: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRectInput: Rect,
    dstRectInput: Rect,
    colorKey?: { low: number; high: number }
): boolean => {
    if (!isCompressedSurface(src) || isCompressedSurface(dst)) return false;

    const srcRect = clipRect(srcRectInput, src.width, src.height);
    const dstRect = clipRect(dstRectInput, dst.width, dst.height);
    if (!srcRect || !dstRect) return true; // fully clipped — nothing to copy, but handled

    // The decode is whole-surface, so a game blitting small rects out of a big compressed
    // atlas every frame would pay for the whole atlas each time. rgbaScratchVersion is the
    // existing "this cache matches the current pixels" stamp — honour it, and stamp it back
    // ONLY when no key was applied, because keyed texels carry zeroed alpha that is not the
    // surface's content and must never be served to another reader as if it were.
    const key = colorKey ?? src.srcColorKey;
    const expected = src.width * src.height * 4;
    const cacheable = isRenderSurface(src);
    const fresh = cacheable && !key && src.rgbaScratch?.length === expected &&
        src.rgbaScratchVersion === src.version;

    const layout = getSurfaceFormatLayout(src.format, src.width, src.height);
    const decoded = fresh ? src.rgbaScratch! : decodeSurfaceFormatToRgba8(
        mem,
        src.surfacePtr,
        src.width,
        src.height,
        Math.max(src.pitch, layout.pitch),
        src.format,
        src.rgbaScratch,
        key
    );
    if (cacheable && !fresh) {
        src.rgbaScratch = decoded;
        src.rgbaScratchVersion = key ? -1 : src.version;
    }

    const srcW = srcRect.right - srcRect.left;
    const srcH = srcRect.bottom - srcRect.top;
    const dstW = dstRect.right - dstRect.left;
    const dstH = dstRect.bottom - dstRect.top;

    const dstBpp = Math.max(1, dst.format.bpp >> 3);
    const dstOrigin = dst.surfacePtr + dstRect.top * dst.pitch + dstRect.left * dstBpp;

    // Tightly-packed dstW x dstH RGBA — convertRGBAToSurface writes `width` pixels per row at
    // `pitch` stride, so the destination sub-rect is just an offset origin. With a colour key
    // the decode zeroes the alpha of keyed texels and the destination has no alpha to carry
    // that, so the patch starts as the CURRENT destination content and keyed texels are simply
    // left alone — which is what a keyed Blt means.
    const patch = colorKey
        ? new Uint8ClampedArray(decodeSurfaceFormatToRgba8(
            mem, dstOrigin, dstW, dstH, dst.pitch, dst.format))
        : new Uint8ClampedArray(dstW * dstH * 4);
    const patch32 = new Uint32Array(patch.buffer);
    const decoded32 = new Uint32Array(decoded.buffer, decoded.byteOffset, src.width * src.height);
    for (let dy = 0; dy < dstH; dy++) {
        const sy = srcRect.top + ((dy * srcH / dstH) | 0);
        const srcRow = sy * src.width + srcRect.left;
        const dstRow = dy * dstW;
        for (let dx = 0; dx < dstW; dx++) {
            const texel = decoded32[srcRow + ((dx * srcW / dstW) | 0)];
            if (colorKey && (texel >>> 24) === 0) continue;
            patch32[dstRow + dx] = texel;
        }
    }

    convertRGBAToSurface(patch, mem, dstOrigin, dstW, dstH, dst.pitch, dst.format);

    Logger.verbose(LogCategory.DDRAW,
        `Blt: decompressed 0x${src.format.fourCC!.toString(16)} source 0x${src.surfacePtr.toString(16)} ` +
        `${srcW}x${srcH} → 0x${dst.surfacePtr.toString(16)} ${dstW}x${dstH} bpp=${dst.format.bpp}`);
    return true;
};

/**
 * Copy leg for a block-compressed DESTINATION.
 *
 * Same-format, unscaled copies move whole blocks; `pitch` is a block-row stride there, so the
 * row count and byte count are in blocks, not pixels. Everything else would need a block
 * encoder we do not have: it is refused rather than laying linear pixels over block storage.
 *
 * Returns false when the destination is linear, so the caller keeps its normal path.
 */
export const copyBlockCompressedRegion = (
    memory: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRectInput: Rect,
    dstRectInput: Rect
): boolean => {
    if (!isCompressedSurface(dst)) return false;

    const srcRect = clipRect(srcRectInput, src.width, src.height);
    const dstRect = clipRect(dstRectInput, dst.width, dst.height);
    if (!srcRect || !dstRect) return true; // fully clipped — nothing to copy, but handled

    const w = srcRect.right - srcRect.left;
    const h = srcRect.bottom - srcRect.top;
    const onBlockGrid = (r: Rect, s: DirectDrawSurfaceState): boolean =>
        (r.left & 3) === 0 && (r.top & 3) === 0 &&
        ((r.right & 3) === 0 || r.right === s.width) &&
        ((r.bottom & 3) === 0 || r.bottom === s.height);
    if (src.format.fourCC !== dst.format.fourCC ||
        w !== dstRect.right - dstRect.left || h !== dstRect.bottom - dstRect.top ||
        !onBlockGrid(srcRect, src) || !onBlockGrid(dstRect, dst)) {
        Logger.warn(LogCategory.DDRAW,
            `Blt: cannot copy into block-compressed dest 0x${dst.surfacePtr.toString(16)} ` +
            `(fourCC=0x${dst.format.fourCC!.toString(16)}) from fourCC=0x${(src.format.fourCC ?? 0).toString(16)} ` +
            `${w}x${h} — leaving dest unchanged`);
        return true;
    }

    const mem = toPlainGuestMemory(memory);
    const blockBytes = blockCompressedBlockBytes(dst.format.fourCC!);
    const rowBytes = ((w + 3) >> 2) * blockBytes;
    const rows = (h + 3) >> 2;
    const srcBase = src.surfacePtr + (srcRect.top >> 2) * src.pitch + (srcRect.left >> 2) * blockBytes;
    const dstBase = dst.surfacePtr + (dstRect.top >> 2) * dst.pitch + (dstRect.left >> 2) * blockBytes;
    const bottomUp = src.surfacePtr === dst.surfacePtr && dstBase > srcBase;
    for (let i = 0; i < rows; i++) {
        const row = bottomUp ? rows - 1 - i : i;
        const srcAbs = srcBase + row * src.pitch;
        const dstAbs = dstBase + row * dst.pitch;
        if (!isValidAddress(mem, srcAbs, rowBytes) || !isValidAddress(mem, dstAbs, rowBytes)) continue;
        const srcRel = absToRel(mem, srcAbs);
        mem.copyWithin(absToRel(mem, dstAbs), srcRel, srcRel + rowBytes);
    }
    return true;
};

export const clipRect = (rect: Rect, width: number, height: number): Rect | null => {
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(width, rect.right);
    const bottom = Math.min(height, rect.bottom);
    if (left >= right || top >= bottom) {
        return null;
    }
    return { left, top, right, bottom };
};

const rowSpanValid = (mem: Uint8Array, base: number, pitch: number, rows: number, rowBytes: number): boolean =>
    rows > 0 && rowBytes > 0 && pitch >= rowBytes && isValidAddress(mem, base, (rows - 1) * pitch + rowBytes);

// @transient(synchronous CPU stretch scratch)
let stretchSampleMap = new Int32Array(0);
// @transient(key of the synchronous CPU stretch scratch)
let stretchSourceWidth = 0;
// @transient(key of the synchronous CPU stretch scratch)
let stretchDestWidth = 0;
function stretchSamples(srcWidth: number, dstWidth: number): Int32Array | null {
    if (dstWidth > 8192) return null;
    if (stretchSampleMap.length < dstWidth) stretchSampleMap = new Int32Array(dstWidth);
    if (stretchSourceWidth !== srcWidth || stretchDestWidth !== dstWidth) {
        for (let x = 0; x < dstWidth; x++) stretchSampleMap[x] = (x * srcWidth / dstWidth) | 0;
        stretchSourceWidth = srcWidth;
        stretchDestWidth = dstWidth;
    }
    return stretchSampleMap;
}

/**
 * Copy pixel data between two DirectDraw surfaces.
 */
export const copySurfaceRegion = (
    mem: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRectInput: Rect,
    dstRectInput: Rect
): void => {
    // Unwrap v86's per-element Proxy to a plain (JIT-fast) view for the duration of this
    // synchronous copy. Safe: a pure pixel-copy loop executes no guest code, so the WASM
    // buffer cannot grow/detach mid-loop. This is what kills the ~50× proxy tax on Blt
    // (IDirectDrawSurface7_Blt spike: ~154ms/call → single-digit ms). Same pattern as the
    // colour-key readback fix; the always-live Proxy stays for views held across re-entry.
    mem = toPlainGuestMemory(mem);
    if (copyBlockCompressedRegion(mem, src, dst, srcRectInput, dstRectInput)) return;

    // First take copies we can mutate for coordinated clipping (using pool to reduce allocations)
    const srcRect = rectPool.acquireCopy(srcRectInput);
    const dstRect = rectPool.acquireCopy(dstRectInput);

    // Align rectangles when source starts before surface (negative coords)
    if (srcRect.left < 0) {
        const delta = -srcRect.left;
        srcRect.left = 0;
        srcRect.right += delta;
        dstRect.left += delta;
        dstRect.right += delta;
    }
    if (srcRect.top < 0) {
        const delta = -srcRect.top;
        srcRect.top = 0;
        srcRect.bottom += delta;
        dstRect.top += delta;
        dstRect.bottom += delta;
    }

    // Align when destination starts before surface
    if (dstRect.left < 0) {
        const delta = -dstRect.left;
        dstRect.left = 0;
        dstRect.right += delta;
        srcRect.left += delta;
        srcRect.right += delta;
    }
    if (dstRect.top < 0) {
        const delta = -dstRect.top;
        dstRect.top = 0;
        dstRect.bottom += delta;
        srcRect.top += delta;
        srcRect.bottom += delta;
    }

    // Detect stretch before coordinated clipping (which forces 1:1 dimensions)
    const preSrcW = srcRect.right - srcRect.left;
    const preSrcH = srcRect.bottom - srcRect.top;
    const preDstW = dstRect.right - dstRect.left;
    const preDstH = dstRect.bottom - dstRect.top;

    if ((preSrcW !== preDstW || preSrcH !== preDstH) && preSrcW > 0 && preSrcH > 0 && preDstW > 0 && preDstH > 0) {
        // Nearest-neighbor stretch path — clip each rect independently
        srcRect.right = Math.min(srcRect.right, src.width);
        srcRect.bottom = Math.min(srcRect.bottom, src.height);
        dstRect.right = Math.min(dstRect.right, dst.width);
        dstRect.bottom = Math.min(dstRect.bottom, dst.height);

        const srcW = srcRect.right - srcRect.left;
        const srcH = srcRect.bottom - srcRect.top;
        const dstW = dstRect.right - dstRect.left;
        const dstH = dstRect.bottom - dstRect.top;

        if (srcW > 0 && srcH > 0 && dstW > 0 && dstH > 0) {
            const srcBpp = Math.max(1, Math.floor(src.format.bpp / 8));
            const dstBpp = Math.max(1, Math.floor(dst.format.bpp / 8));
            const copyBpp = Math.min(srcBpp, dstBpp);
            const memSize = mem.length;
            const stretchSpansValid =
                rowSpanValid(mem, src.surfacePtr + srcRect.top * src.pitch + srcRect.left * srcBpp, src.pitch, srcH, srcW * srcBpp) &&
                rowSpanValid(mem, dst.surfacePtr + dstRect.top * dst.pitch + dstRect.left * dstBpp, dst.pitch, dstH, dstW * dstBpp);

            const view16 = copyBpp === 2 && (mem.byteOffset & 1) === 0
                ? new Uint16Array(mem.buffer, mem.byteOffset, Math.floor(memSize / 2)) : null;
            const view32 = copyBpp === 4 && (mem.byteOffset & 3) === 0
                ? new Uint32Array(mem.buffer, mem.byteOffset, Math.floor(memSize / 4)) : null;
            // Reuse the same nearest-neighbor x coordinates on every row. Keep the
            // division order so a sample on an integer boundary takes the same texel.
            const samples = (view16 || view32) && dstH > 1 ? stretchSamples(srcW, dstW) : null;

            for (let dy = 0; dy < dstH; dy++) {
                const sy = (dy * srcH / dstH) | 0;
                const srcRowBase = src.surfacePtr + (srcRect.top + sy) * src.pitch + srcRect.left * srcBpp;
                const dstRowBase = dst.surfacePtr + (dstRect.top + dy) * dst.pitch + dstRect.left * dstBpp;

                if (!stretchSpansValid && (!isValidAddress(mem, srcRowBase, srcW * srcBpp) ||
                    !isValidAddress(mem, dstRowBase, dstW * dstBpp))) continue;

                const srcRowRel = absToRel(mem, srcRowBase);
                const dstRowRel = absToRel(mem, dstRowBase);
                if (srcRowRel < 0 || dstRowRel < 0 ||
                    srcRowRel + srcW * srcBpp > memSize ||
                    dstRowRel + dstW * dstBpp > memSize) continue;

                if (view16 && samples && ((srcRowRel | dstRowRel) & 1) === 0) {
                    const si = srcRowRel >>> 1, di = dstRowRel >>> 1;
                    for (let dx = 0; dx < dstW; dx++) view16[di + dx] = view16[si + samples[dx]];
                } else if (view32 && samples && ((srcRowRel | dstRowRel) & 3) === 0) {
                    const si = srcRowRel >>> 2, di = dstRowRel >>> 2;
                    for (let dx = 0; dx < dstW; dx++) view32[di + dx] = view32[si + samples[dx]];
                } else if (copyBpp === 2) {
                    for (let dx = 0; dx < dstW; dx++) {
                        const sx = (dx * srcW / dstW) | 0;
                        const si = srcRowRel + sx * 2;
                        const di = dstRowRel + dx * 2;
                        mem[di] = mem[si];
                        mem[di + 1] = mem[si + 1];
                    }
                } else if (copyBpp === 4) {
                    for (let dx = 0; dx < dstW; dx++) {
                        const sx = (dx * srcW / dstW) | 0;
                        const si = srcRowRel + sx * 4;
                        const di = dstRowRel + dx * 4;
                        mem[di] = mem[si];
                        mem[di + 1] = mem[si + 1];
                        mem[di + 2] = mem[si + 2];
                        mem[di + 3] = mem[si + 3];
                    }
                } else {
                    for (let dx = 0; dx < dstW; dx++) {
                        const sx = (dx * srcW / dstW) | 0;
                        const si = srcRowRel + sx * copyBpp;
                        const di = dstRowRel + dx * copyBpp;
                        for (let b = 0; b < copyBpp; b++) {
                            mem[di + b] = mem[si + b];
                        }
                    }
                }
            }
        }

        rectPool.release(srcRect);
        rectPool.release(dstRect);
        return;
    }

    // 1:1 copy path — clip right/bottom edges against source and destination bounds,
    // keeping rectangles the same size after clipping.
    const maxWidth = Math.min(src.width - srcRect.left, dst.width - dstRect.left);
    const maxHeight = Math.min(src.height - srcRect.top, dst.height - dstRect.top);
    if (maxWidth <= 0 || maxHeight <= 0) {
        rectPool.release(srcRect);
        rectPool.release(dstRect);
        return;
    }

    srcRect.right = Math.min(srcRect.right, srcRect.left + maxWidth);
    dstRect.right = dstRect.left + (srcRect.right - srcRect.left);

    srcRect.bottom = Math.min(srcRect.bottom, srcRect.top + maxHeight);
    dstRect.bottom = dstRect.top + (srcRect.bottom - srcRect.top);

    const bytesPerPixel = Math.max(1, Math.floor(src.format.bpp / 8));
    const width = Math.min(srcRect.right - srcRect.left, dstRect.right - dstRect.left);
    const height = Math.min(srcRect.bottom - srcRect.top, dstRect.bottom - dstRect.top);
    if (width <= 0 || height <= 0) {
        rectPool.release(srcRect);
        rectPool.release(dstRect);
        return;
    }

    const rowBytes = width * bytesPerPixel;
    const srcBase = src.surfacePtr + srcRect.top * src.pitch + srcRect.left * bytesPerPixel;
    const dstBase = dst.surfacePtr + dstRect.top * dst.pitch + dstRect.left * bytesPerPixel;
    const srcEnd = srcBase + (height - 1) * src.pitch + rowBytes;
    const dstEnd = dstBase + (height - 1) * dst.pitch + rowBytes;
    const memSize = mem.length;
    const spansValid = rowSpanValid(mem, srcBase, src.pitch, height, rowBytes) &&
        rowSpanValid(mem, dstBase, dst.pitch, height, rowBytes);
    const sameSurface = src.surfacePtr === dst.surfacePtr;
    const bottomUp = sameSurface && dstRect.top > srcRect.top && dstRect.top < srcRect.top + height;
    if (spansValid && srcBase >= 0 && dstBase >= 0 && srcEnd <= memSize && dstEnd <= memSize) {
        if (src.pitch === rowBytes && dst.pitch === rowBytes &&
            (sameSurface || srcEnd <= dstBase || dstEnd <= srcBase)) {
            mem.copyWithin(dstBase, srcBase, srcEnd);
        } else {
            const step = bottomUp ? -1 : 1;
            const y = bottomUp ? height - 1 : 0;
            let s = srcBase + y * src.pitch, d = dstBase + y * dst.pitch;
            for (let rows = height; rows > 0; rows--) {
                mem.copyWithin(d, s, s + rowBytes);
                s += step * src.pitch;
                d += step * dst.pitch;
            }
        }
    } else {
        const step = bottomUp ? -1 : 1;
        let y = bottomUp ? height - 1 : 0;
        for (let rows = height; rows > 0; rows--, y += step) {
            const s = srcBase + y * src.pitch, d = dstBase + y * dst.pitch;
            if (!spansValid && (!isValidAddress(mem, s, rowBytes) || !isValidAddress(mem, d, rowBytes))) continue;
            if (s < 0 || d < 0 || s + rowBytes > memSize || d + rowBytes > memSize) continue;
            mem.copyWithin(d, s, s + rowBytes);
        }
    }

    // Release pooled rects
    rectPool.release(srcRect);
    rectPool.release(dstRect);
};

/**
 * Copy pixel data between two DirectDraw surfaces with source colorkey transparency.
 * Pixels matching the colorkey range are skipped (not copied).
 */
export const copySurfaceRegionWithColorKey = (
    mem: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRectInput: Rect,
    dstRectInput: Rect,
    colorKey: { low: number; high: number },
    stretch = false,
): void => {
    // Plain (JIT-fast) view for this synchronous copy — see copySurfaceRegion note.
    mem = toPlainGuestMemory(mem);

    // Same clipping logic as copySurfaceRegion
    let srcRect = { ...srcRectInput };
    let dstRect = { ...dstRectInput };

    if (srcRect.left < 0) {
        const delta = -srcRect.left;
        srcRect.left = 0;
        srcRect.right += delta;
        dstRect.left += delta;
        dstRect.right += delta;
    }
    if (srcRect.top < 0) {
        const delta = -srcRect.top;
        srcRect.top = 0;
        srcRect.bottom += delta;
        dstRect.top += delta;
        dstRect.bottom += delta;
    }
    if (dstRect.left < 0) {
        const delta = -dstRect.left;
        dstRect.left = 0;
        dstRect.right += delta;
        srcRect.left += delta;
        srcRect.right += delta;
    }
    if (dstRect.top < 0) {
        const delta = -dstRect.top;
        dstRect.top = 0;
        dstRect.bottom += delta;
        srcRect.top += delta;
        srcRect.bottom += delta;
    }

    if (stretch) {
        const srcWidth = Math.min(srcRect.right, src.width) - srcRect.left;
        const srcHeight = Math.min(srcRect.bottom, src.height) - srcRect.top;
        const dstWidth = Math.min(dstRect.right, dst.width) - dstRect.left;
        const dstHeight = Math.min(dstRect.bottom, dst.height) - dstRect.top;
        if (srcWidth <= 0 || srcHeight <= 0 || dstWidth <= 0 || dstHeight <= 0) return;
        if (srcWidth !== dstWidth || srcHeight !== dstHeight) {
            stretchSurfaceWithColorKey(mem, src, dst, srcRect, dstRect,
                srcWidth, srcHeight, dstWidth, dstHeight, colorKey);
            return;
        }
    }

    const maxWidth = Math.min(src.width - srcRect.left, dst.width - dstRect.left);
    const maxHeight = Math.min(src.height - srcRect.top, dst.height - dstRect.top);
    if (maxWidth <= 0 || maxHeight <= 0) return;

    srcRect.right = Math.min(srcRect.right, srcRect.left + maxWidth);
    dstRect.right = dstRect.left + (srcRect.right - srcRect.left);
    srcRect.bottom = Math.min(srcRect.bottom, srcRect.top + maxHeight);
    dstRect.bottom = dstRect.top + (srcRect.bottom - srcRect.top);

    const bytesPerPixel = Math.max(1, Math.floor(src.format.bpp / 8));
    const width = Math.min(srcRect.right - srcRect.left, dstRect.right - dstRect.left);
    const height = Math.min(srcRect.bottom - srcRect.top, dstRect.bottom - dstRect.top);
    if (width <= 0 || height <= 0) return;

    const memSize = mem.length;
    // The key is expressed in the surface's pixel format and only its COLOUR bits are
    // significant — the padding/alpha bits of an X8R8G8B8 or X1R5G5B5 surface are
    // don't-care. Games write SetColorKey(0x00ff00ff) while the surface holds
    // 0xffff00ff, so a raw full-DWORD compare never matches and the "transparent"
    // texels are copied opaque. Paletted formats carry no RGB masks; there the key IS
    // the raw index, so fall back to the full value.
    const ckMask = ((src.format.rMask | src.format.gMask | src.format.bMask) >>> 0) || 0xffffffff;
    const ckLow = ((colorKey.low >>> 0) & ckMask) >>> 0;
    const ckHigh = ((colorKey.high >>> 0) & ckMask) >>> 0;

    const ckRange = ckHigh - ckLow;
    const singleKey = ckRange === 0;
    const mask32 = ckMask | 0;
    const key32 = ckLow | 0;
    const byteBase = mem.byteOffset;
    const view16 = bytesPerPixel === 2 && (byteBase & 1) === 0
        ? new Uint16Array(mem.buffer, byteBase, mem.length >>> 1) : null;
    const view32 = bytesPerPixel === 4 && (byteBase & 3) === 0
        ? new Int32Array(mem.buffer, byteBase, mem.length >>> 2) : null;

    for (let y = 0; y < height; y++) {
        const srcAbsOffset = src.surfacePtr + (srcRect.top + y) * src.pitch + srcRect.left * bytesPerPixel;
        const dstAbsOffset = dst.surfacePtr + (dstRect.top + y) * dst.pitch + dstRect.left * bytesPerPixel;

        const srcRelOffset = absToRel(mem, srcAbsOffset);
        const dstRelOffset = absToRel(mem, dstAbsOffset);

        if (srcRelOffset < 0 || dstRelOffset < 0) continue;
        if (srcRelOffset + width * bytesPerPixel > memSize) continue;
        if (dstRelOffset + width * bytesPerPixel > memSize) continue;

        if (bytesPerPixel === 1) {
            for (let x = 0; x < width; x++) {
                const pixel = mem[srcRelOffset + x]!;
                const keyOffset = ((pixel & ckMask) - ckLow) >>> 0;
                if (keyOffset <= ckRange) continue;
                mem[dstRelOffset + x] = pixel;
            }
            continue;
        }
        if (view16 && ((srcRelOffset | dstRelOffset) & 1) === 0) {
            const s16 = srcRelOffset >>> 1, d16 = dstRelOffset >>> 1;
            if (singleKey) {
                for (let x = 0; x < width; x++) {
                    const pixel = view16[s16 + x]!;
                    if ((pixel & ckMask) !== ckLow) view16[d16 + x] = pixel;
                }
                continue;
            }
            for (let x = 0; x < width; x++) {
                const pixel = view16[s16 + x]!;
                const keyOffset = ((pixel & ckMask) - ckLow) >>> 0;
                if (keyOffset <= ckRange) continue;
                view16[d16 + x] = pixel;
            }
            continue;
        }
        if (view32 && ((srcRelOffset | dstRelOffset) & 3) === 0) {
            const s32 = srcRelOffset >>> 2, d32 = dstRelOffset >>> 2;
            if (singleKey) {
                for (let x = 0; x < width; x++) {
                    const pixel = view32[s32 + x]!;
                    if ((pixel & mask32) !== key32) view32[d32 + x] = pixel;
                }
                continue;
            }
            for (let x = 0; x < width; x++) {
                const pixel = view32[s32 + x]!;
                const keyOffset = ((pixel & mask32) - key32) >>> 0;
                if (keyOffset <= ckRange) continue;
                view32[d32 + x] = pixel;
            }
            continue;
        }
        for (let x = 0; x < width; x++) {
            const srcPixelOffset = srcRelOffset + x * bytesPerPixel;
            const dstPixelOffset = dstRelOffset + x * bytesPerPixel;

            // Read source pixel
            let pixel = 0;
            if (bytesPerPixel === 2) {
                pixel = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8);
            } else if (bytesPerPixel === 4) {
                pixel = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8) |
                        (mem[srcPixelOffset + 2] << 16) | (mem[srcPixelOffset + 3] << 24);
                pixel >>>= 0; // Ensure unsigned
            } else if (bytesPerPixel === 3) {
                pixel = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8) | (mem[srcPixelOffset + 2] << 16);
            } else {
                pixel = mem[srcPixelOffset];
            }

            // Check colorkey - skip if pixel matches colorkey range
            const keyOffset = ((pixel & ckMask) - ckLow) >>> 0;
            if (keyOffset <= ckRange) {
                continue; // Transparent - don't copy
            }

            // Copy pixel to destination
            if (bytesPerPixel === 2) {
                mem[dstPixelOffset] = pixel & 0xff;
                mem[dstPixelOffset + 1] = (pixel >> 8) & 0xff;
            } else if (bytesPerPixel === 4) {
                mem[dstPixelOffset] = pixel & 0xff;
                mem[dstPixelOffset + 1] = (pixel >> 8) & 0xff;
                mem[dstPixelOffset + 2] = (pixel >> 16) & 0xff;
                mem[dstPixelOffset + 3] = (pixel >> 24) & 0xff;
            } else if (bytesPerPixel === 3) {
                mem[dstPixelOffset] = pixel & 0xff;
                mem[dstPixelOffset + 1] = (pixel >> 8) & 0xff;
                mem[dstPixelOffset + 2] = (pixel >> 16) & 0xff;
            } else {
                mem[dstPixelOffset] = pixel & 0xff;
            }
        }
    }
};

function stretchSurfaceWithColorKey(
    mem: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRect: Rect,
    dstRect: Rect,
    srcWidth: number,
    srcHeight: number,
    dstWidth: number,
    dstHeight: number,
    key: { low: number; high: number },
): void {
    const srcBpp = Math.max(1, Math.floor(src.format.bpp / 8));
    const dstBpp = Math.max(1, Math.floor(dst.format.bpp / 8));
    const copyBpp = Math.min(srcBpp, dstBpp);
    const mask = (src.format.rMask | src.format.gMask | src.format.bMask) || -1;
    const low = (key.low & mask) >>> 0;
    const high = (key.high & mask) >>> 0;
    const samples = stretchSamples(srcWidth, dstWidth);
    for (let y = 0; y < dstHeight; y++) {
        const sy = srcRect.top + Math.floor(y * srcHeight / dstHeight);
        const si = absToRel(mem, src.surfacePtr + sy * src.pitch + srcRect.left * srcBpp);
        const di = absToRel(mem, dst.surfacePtr + (dstRect.top + y) * dst.pitch + dstRect.left * dstBpp);
        if (si < 0 || di < 0 || si + srcWidth * srcBpp > mem.length || di + dstWidth * dstBpp > mem.length) continue;
        for (let x = 0; x < dstWidth; x++) {
            const sx = samples?.[x] ?? Math.floor(x * srcWidth / dstWidth);
            const srcPixel = si + sx * srcBpp;
            const dstPixel = di + x * dstBpp;
            let packed = 0;
            for (let b = 0; b < srcBpp; b++) packed |= mem[srcPixel + b] << (b * 8);
            const color = (packed & mask) >>> 0;
            if (color >= low && color <= high) continue;
            for (let b = 0; b < copyBpp; b++) mem[dstPixel + b] = mem[srcPixel + b];
        }
    }
}

/**
 * Copy pixel data between two DirectDraw surfaces using a simple ROP3 operation.
 * Supports common cursor ops (SRCCOPY, SRCAND, SRCPAINT, SRCINVERT, DSTINVERT).
 */
export const copySurfaceRegionWithRop = (
    mem: Uint8Array,
    src: DirectDrawSurfaceState,
    dst: DirectDrawSurfaceState,
    srcRectInput: Rect,
    dstRectInput: Rect,
    rop3: number
): void => {
    // Plain (JIT-fast) view for this synchronous copy — see copySurfaceRegion note.
    mem = toPlainGuestMemory(mem);

    let srcRect = { ...srcRectInput };
    let dstRect = { ...dstRectInput };

    if (srcRect.left < 0) {
        const delta = -srcRect.left;
        srcRect.left = 0;
        srcRect.right += delta;
        dstRect.left += delta;
        dstRect.right += delta;
    }
    if (srcRect.top < 0) {
        const delta = -srcRect.top;
        srcRect.top = 0;
        srcRect.bottom += delta;
        dstRect.top += delta;
        dstRect.bottom += delta;
    }
    if (dstRect.left < 0) {
        const delta = -dstRect.left;
        dstRect.left = 0;
        dstRect.right += delta;
        srcRect.left += delta;
        srcRect.right += delta;
    }
    if (dstRect.top < 0) {
        const delta = -dstRect.top;
        dstRect.top = 0;
        dstRect.bottom += delta;
        srcRect.top += delta;
        srcRect.bottom += delta;
    }

    const maxWidth = Math.min(src.width - srcRect.left, dst.width - dstRect.left);
    const maxHeight = Math.min(src.height - srcRect.top, dst.height - dstRect.top);
    if (maxWidth <= 0 || maxHeight <= 0) return;

    srcRect.right = Math.min(srcRect.right, srcRect.left + maxWidth);
    dstRect.right = dstRect.left + (srcRect.right - srcRect.left);
    srcRect.bottom = Math.min(srcRect.bottom, srcRect.top + maxHeight);
    dstRect.bottom = dstRect.top + (srcRect.bottom - srcRect.top);

    const bytesPerPixel = Math.max(1, Math.floor(src.format.bpp / 8));
    const width = Math.min(srcRect.right - srcRect.left, dstRect.right - dstRect.left);
    const height = Math.min(srcRect.bottom - srcRect.top, dstRect.bottom - dstRect.top);
    if (width <= 0 || height <= 0) return;

    const memSize = mem.length;
    const mask = bytesPerPixel === 4 ? 0xffffffff : (1 << (bytesPerPixel * 8)) - 1;

    const applyRop = (s: number, d: number): number => {
        switch (rop3 & 0xff) {
            case 0xcc: return s & mask;           // SRCCOPY
            case 0x88: return (s & d) & mask;     // SRCAND
            case 0xee: return (s | d) & mask;     // SRCPAINT
            case 0x66: return (s ^ d) & mask;     // SRCINVERT
            case 0x55: return (~d) & mask;        // DSTINVERT
            case 0x00: return 0;                  // BLACKNESS
            case 0xff: return mask;               // WHITENESS
            case 0xaa: return d & mask;           // DST (NOP)
            default: return s & mask;             // Fallback to SRCCOPY
        }
    };

    for (let y = 0; y < height; y++) {
        const srcAbsOffset = src.surfacePtr + (srcRect.top + y) * src.pitch + srcRect.left * bytesPerPixel;
        const dstAbsOffset = dst.surfacePtr + (dstRect.top + y) * dst.pitch + dstRect.left * bytesPerPixel;

        const srcRelOffset = absToRel(mem, srcAbsOffset);
        const dstRelOffset = absToRel(mem, dstAbsOffset);

        if (srcRelOffset < 0 || dstRelOffset < 0) continue;
        if (srcRelOffset + width * bytesPerPixel > memSize) continue;
        if (dstRelOffset + width * bytesPerPixel > memSize) continue;

        for (let x = 0; x < width; x++) {
            const srcPixelOffset = srcRelOffset + x * bytesPerPixel;
            const dstPixelOffset = dstRelOffset + x * bytesPerPixel;

            let s = 0;
            let d = 0;
            if (bytesPerPixel === 2) {
                s = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8);
                d = mem[dstPixelOffset] | (mem[dstPixelOffset + 1] << 8);
            } else if (bytesPerPixel === 4) {
                s = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8) |
                    (mem[srcPixelOffset + 2] << 16) | (mem[srcPixelOffset + 3] << 24);
                d = mem[dstPixelOffset] | (mem[dstPixelOffset + 1] << 8) |
                    (mem[dstPixelOffset + 2] << 16) | (mem[dstPixelOffset + 3] << 24);
                s >>>= 0; d >>>= 0;
            } else if (bytesPerPixel === 3) {
                s = mem[srcPixelOffset] | (mem[srcPixelOffset + 1] << 8) | (mem[srcPixelOffset + 2] << 16);
                d = mem[dstPixelOffset] | (mem[dstPixelOffset + 1] << 8) | (mem[dstPixelOffset + 2] << 16);
            } else {
                s = mem[srcPixelOffset];
                d = mem[dstPixelOffset];
            }

            const out = applyRop(s, d);
            if (bytesPerPixel === 2) {
                mem[dstPixelOffset] = out & 0xff;
                mem[dstPixelOffset + 1] = (out >> 8) & 0xff;
            } else if (bytesPerPixel === 4) {
                mem[dstPixelOffset] = out & 0xff;
                mem[dstPixelOffset + 1] = (out >> 8) & 0xff;
                mem[dstPixelOffset + 2] = (out >> 16) & 0xff;
                mem[dstPixelOffset + 3] = (out >> 24) & 0xff;
            } else if (bytesPerPixel === 3) {
                mem[dstPixelOffset] = out & 0xff;
                mem[dstPixelOffset + 1] = (out >> 8) & 0xff;
                mem[dstPixelOffset + 2] = (out >> 16) & 0xff;
            } else {
                mem[dstPixelOffset] = out & 0xff;
            }
        }
    }
};

export const buildFullRect = (surface: DirectDrawSurfaceState): Rect => ({
    left: 0,
    top: 0,
    right: surface.width,
    bottom: surface.height,
});

/** Whether writing `rect` replaces every pixel of the surface. */
export const rectCoversSurface = (rect: Rect, surface: DirectDrawSurfaceState): boolean =>
    rect.left <= 0 && rect.top <= 0 && rect.right >= surface.width && rect.bottom >= surface.height;
