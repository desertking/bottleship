/**
 * D3DX surface operations.
 */

import { Mem } from '../../core/memory/mem-accessor';
import { Marshaler } from '../../core/memory/marshaler';
import type { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { D3DFMT_A8R8G8B8, D3DFMT_X8R8G8B8 } from '../../backends/webgpu/shared/texture-formats';
import { d3dxLoadSurfaceFromSurface } from '../d3d9/d3dx-bridge';
import { D3D_OK, D3DERR_INVALIDCALL, resolveSurfaceInfo, resolveTextureInfo } from '../d3d9/resource-registry';
import { decodeImageBytes, imageFileFormatOf, loadImageBytesFromVfs, readDdsInfo, ImageFileFormat } from './image-decode';
import { imageInfoWords } from './textures';

const D3DXERR_INVALIDDATA = 0x88760b59;
const D3DX_FILTER_POINT = 2;

type Rect = { left: number; top: number; width: number; height: number };

function boundedRect(ptr: number, width: number, height: number): Rect | null {
    if (!ptr) return { left: 0, top: 0, width, height };
    const left = Mem.readInt32(ptr);
    const top = Mem.readInt32(ptr + 4);
    const right = Mem.readInt32(ptr + 8);
    const bottom = Mem.readInt32(ptr + 12);
    if (left === null || top === null || right === null || bottom === null ||
        left < 0 || top < 0 || right <= left || bottom <= top || right > width || bottom > height) return null;
    return { left, top, width: right - left, height: bottom - top };
}

async function loadSurfaceFile(
    destPtr: number, destRectPtr: number, srcBytes: Uint8Array, srcRectPtr: number,
    filter: number, colorKey: number, sourceInfo: number,
): Promise<number> {
    const dest = resolveSurfaceInfo(destPtr);
    const texture = dest && resolveTextureInfo(dest.texturePtr);
    // Texture-backed 32-bit color surfaces have a CPU pixel store suitable for this path.
    if (!dest || !texture || dest.face >= 0) return D3DERR_INVALIDCALL;
    const format = texture.meta.format;
    if (format !== D3DFMT_A8R8G8B8 && format !== D3DFMT_X8R8G8B8) return D3DERR_INVALIDCALL;
    const dr = boundedRect(destRectPtr, dest.width, dest.height);
    if (!dr) return D3DERR_INVALIDCALL;

    const decoded = await decodeImageBytes(srcBytes);
    const fileFormat = imageFileFormatOf(srcBytes);
    if (!decoded || fileFormat === null) return D3DXERR_INVALIDDATA;
    const sr = boundedRect(srcRectPtr, decoded.width, decoded.height);
    if (!sr) return D3DERR_INVALIDCALL;
    // Equal extents need no resampling; the supported scaling path is point sampling.
    const scaled = dr.width !== sr.width || dr.height !== sr.height;
    if (scaled && filter !== D3DX_FILTER_POINT) return D3DERR_INVALIDCALL;

    const pixels = dest.device.getTextureLevelPixels(dest.texturePtr, dest.level);
    if (!pixels) return D3DERR_INVALIDCALL;
    const output = pixels.data.slice();
    const dst = new DataView(output.buffer, output.byteOffset, output.byteLength);
    const src = new DataView(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength);
    const opaque = format === D3DFMT_X8R8G8B8;
    for (let y = 0; y < dr.height; y++) {
        const sy = sr.top + Math.floor(y * sr.height / dr.height);
        for (let x = 0; x < dr.width; x++) {
            const sx = sr.left + Math.floor(x * sr.width / dr.width);
            const rgba = src.getUint32((sy * decoded.width + sx) * 4, true);
            const argb = ((rgba & 0xff00ff00) | ((rgba & 0xff) << 16) | ((rgba >>> 16) & 0xff)) >>> 0;
            const value = colorKey && argb === colorKey ? 0 : argb;
            dst.setUint32((dr.top + y) * pixels.pitch + (dr.left + x) * 4, opaque ? value | 0xff000000 : value, true);
        }
    }

    if (sourceInfo) {
        const dds = fileFormat === ImageFileFormat.Dds ? readDdsInfo(srcBytes) : null;
        const words = imageInfoWords(decoded.width, decoded.height, dds?.claimedMipLevels ?? 1,
            dds?.format ?? D3DFMT_A8R8G8B8, fileFormat, dds?.depth, dds?.resourceType);
        for (let i = 0; i < words.length; i++) {
            if (!Mem.writeUint32(sourceInfo + i * 4, words[i]!)) return D3DERR_INVALIDCALL;
        }
    }
    return dest.device.setTextureLevelPixels(dest.texturePtr, dest.level, output, pixels.pitch)
        ? D3D_OK : D3DERR_INVALIDCALL;
}

export function createSurfaceExports(): Record<string, ThunkImplementation> {
    const loadPath = (wide: boolean): ThunkImplementation => async (_ctx, mem, args) => {
        const ptr = args[3] >>> 0;
        if (!args[0] || !ptr) return D3DERR_INVALIDCALL;
        const path = wide ? Marshaler.readWideString(mem, ptr) : Marshaler.readString(mem, ptr);
        const data = await loadImageBytesFromVfs(path);
        return data ? loadSurfaceFile(args[0] >>> 0, args[2] >>> 0, data, args[4] >>> 0,
            args[5] >>> 0, args[6] >>> 0, args[7] >>> 0) : D3DXERR_INVALIDDATA;
    };
    return {
        D3DXLoadSurfaceFromSurface: (_ctx, mem, args) => {
            return d3dxLoadSurfaceFromSurface(
                mem,
                args[0] >>> 0,
                args[2] >>> 0,
                args[3] >>> 0,
                args[5] >>> 0,
                args[6] >>> 0,
                args[7] >>> 0,
            );
        },
        D3DXLoadSurfaceFromFileInMemory: (_ctx, _mem, args) => {
            const ptr = args[3] >>> 0;
            const size = args[4] >>> 0;
            const data = ptr && size ? Mem.readBytes(ptr, size) : null;
            if (!data) return D3DERR_INVALIDCALL;
            return loadSurfaceFile(args[0] >>> 0, args[2] >>> 0, data.slice(), args[5] >>> 0,
                args[6] >>> 0, args[7] >>> 0, args[8] >>> 0);
        },
        D3DXLoadSurfaceFromFileA: loadPath(false),
        D3DXLoadSurfaceFromFileW: loadPath(true),
    };
}
