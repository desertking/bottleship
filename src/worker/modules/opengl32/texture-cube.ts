/** Cube image storage. The capability remains unadvertised until drawing and texgen
 * implement the complete ARB_texture_cube_map contract. */
import type { ThunkImplementation } from "../../core/thunking/thunk-dispatcher";
import { boundTextureStorageId, type OpenGLContext, type GLTextureObject, type GLCubeImage } from "./context";
import { GL_IMPL_MAX_TEXTURE_SIZE, GL_INVALID_ENUM, GL_INVALID_VALUE, GL_INVALID_OPERATION } from "./constants";
import { applyInternalFormatComponents, resolveTexImage2DInternalFormat } from "./texture";

export const CUBE_TARGET = 0x8513;
export const CUBE_FIRST_FACE = 0x8515;
export const isCubeFace = (target: number): boolean => target >= CUBE_FIRST_FACE && target < CUBE_FIRST_FACE + 6;
export const cubeImageKey = (target: number, level: number): string => `${target - CUBE_FIRST_FACE}:${level}`;
export function cubeImage(ctx: OpenGLContext, target: number, level: number): GLCubeImage | undefined {
    return ctx.textures.get(boundTextureStorageId(ctx.textureUnits[ctx.activeTextureUnit], CUBE_TARGET))?.cubeImages?.[cubeImageKey(target, level)];
}
const maxLevel = Math.floor(Math.log2(GL_IMPL_MAX_TEXTURE_SIZE));
const powerOfTwoOrZero = (n: number) => n === 0 || (n > 0 && (n & (n - 1)) === 0);

type SyncThunk = (...args: Parameters<ThunkImplementation>) => number;

export function createCubeTextureExports(ctx: OpenGLContext, ensureTexture: (id: number) => GLTextureObject): Record<string, SyncThunk> {
    function validLevel(level: number): boolean {
        if (ctx.immediateMode) { ctx.error = GL_INVALID_OPERATION; return false; }
        if (level < 0 || level > maxLevel) { ctx.error = GL_INVALID_VALUE; return false; }
        return true;
    }
    function object(): GLTextureObject {
        const tex = ensureTexture(boundTextureStorageId(ctx.textureUnits[ctx.activeTextureUnit], CUBE_TARGET));
        if (!tex.target) { tex.minFilter = 0x2702; tex.magFilter = 0x2601; }
        tex.target = CUBE_TARGET;
        return tex;
    }
    function changed(tex: GLTextureObject): number {
        tex.dirty = true; tex.gpuVersion++; ctx.frameSnapshot.texUploads++;
        return 0;
    }
    function validPixels(format: number, type: number): boolean {
        if (![0x1903,0x1904,0x1905,0x1906,0x1907,0x1908,0x1909,0x190a,0x80e0,0x80e1].includes(format)
            || ![0x1400,0x1401,0x1402,0x1403,0x1404,0x1405,0x1406,...PACKED.keys()].includes(type)) {
            ctx.error = GL_INVALID_ENUM; return false;
        }
        const packed = PACKED.get(type);
        if (packed && (packed.bits.length === 3 ? format !== 0x1907 : format !== 0x1908 && format !== 0x80e1)) {
            ctx.error = GL_INVALID_OPERATION; return false;
        }
        return true;
    }
    function decode(pixels: number, width: number, height: number, format: number, type: number): Uint8Array {
        return decodeCubePixels(ctx.process.getCurrentMemory(), pixels >>> 0, width, height, format, type,
            ctx.unpackAlignment, ctx.unpackRowLength, ctx.unpackSkipPixels, ctx.unpackSkipRows);
    }
    const exports: Record<string, SyncThunk> = {};
    exports.glTexImage2D = (_c, _m, args) => {
        const [target, level, requestedFormat, width, height, border, format, type, pixels] = args.map(v => v | 0);
        const internalFormat = resolveTexImage2DInternalFormat(requestedFormat);
        if (!validLevel(level)) return 0;
        const interior = width - 2 * border;
        if (border < 0 || border > 1 || width !== height || interior < 0 || !powerOfTwoOrZero(interior)
            || interior > Math.max(1, GL_IMPL_MAX_TEXTURE_SIZE >> level)) { ctx.error = GL_INVALID_VALUE; return 0; }
        if (!validPixels(format, type)) return 0;
        // Unknown internal formats must not silently become RGBA.
        if (!(internalFormat >= 1 && internalFormat <= 4) && ![0x1906,0x1907,0x1908,0x1909,0x190a,0x8049].includes(internalFormat)
            && internalFormat !== 0x2a10 && !(internalFormat >= 0x803b && internalFormat <= 0x805b)) {
            ctx.error = GL_INVALID_VALUE; return 0;
        }
        const data = pixels && width ? decode(pixels, width, height, format, type) : new Uint8Array(width * height * 4);
        applyInternalFormatComponents(data, internalFormat);
        const tex = object();
        (tex.cubeImages ??= {})[cubeImageKey(target, level)] = {width, height, border, internalFormat, data};
        // Base dimensions are useful to caches, but no face is aliased to the 2D image.
        if (level === 0) { tex.width = width; tex.height = height; tex.internalFormat = internalFormat; }
        return changed(tex);
    };
    exports.glTexSubImage2D = (_c, _m, args) => {
        const [target, level, x, y, width, height, format, type, pixels] = args.map(v => v | 0);
        if (!validLevel(level)) return 0;
        const image = cubeImage(ctx, target, level);
        if (!image) { ctx.error = GL_INVALID_OPERATION; return 0; }
        const b = image.border;
        if (width < 0 || height < 0 || x < -b || y < -b || x + width > image.width - b || y + height > image.height - b) {
            ctx.error = GL_INVALID_VALUE; return 0;
        }
        if (!validPixels(format, type) || width === 0 || height === 0) return 0;
        const sub = decode(pixels, width, height, format, type);
        applyInternalFormatComponents(sub, image.internalFormat);
        for (let row = 0; row < height; row++) image.data.set(sub.subarray(row * width * 4, (row + 1) * width * 4), ((y + b + row) * image.width + x + b) * 4);
        return changed(object());
    };
    return exports;
}

// Packed pixel field order is specified from most significant to least significant;
// REV variants reverse field significance, not the external component order.
/** @transient(immutable pixel-layout lookup; never modified after construction) */
const PACKED = new Map<number, { bytes: number; bits: number[]; reverse?: boolean }>([
    [0x8032,{bytes:1,bits:[3,3,2]}],[0x8362,{bytes:1,bits:[3,3,2],reverse:true}],
    [0x8363,{bytes:2,bits:[5,6,5]}],[0x8364,{bytes:2,bits:[5,6,5],reverse:true}],
    [0x8033,{bytes:2,bits:[4,4,4,4]}],[0x8365,{bytes:2,bits:[4,4,4,4],reverse:true}],
    [0x8034,{bytes:2,bits:[5,5,5,1]}],[0x8366,{bytes:2,bits:[5,5,5,1],reverse:true}],
    [0x8035,{bytes:4,bits:[8,8,8,8]}],[0x8367,{bytes:4,bits:[8,8,8,8],reverse:true}],
    [0x8036,{bytes:4,bits:[10,10,10,2]}],[0x8368,{bytes:4,bits:[10,10,10,2],reverse:true}],
]);
export function decodeCubePixels(mem: Uint8Array, pointer: number, width: number, height: number, format: number, type: number,
    alignment: number, rowLength: number, skipPixels: number, skipRows: number): Uint8Array {
    const channels = format === 0x1907 || format === 0x80e0 ? 3 : format === 0x1908 || format === 0x80e1 ? 4 : format === 0x190a ? 2 : 1;
    const packed = PACKED.get(type);
    const bytes = packed?.bytes ?? (type === 0x1400 || type === 0x1401 ? 1 : type === 0x1402 || type === 0x1403 ? 2 : 4);
    const pixelBytes = packed ? bytes : bytes * channels;
    const stride = Math.ceil((rowLength || width) * pixelBytes / alignment) * alignment;
    const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength), out = new Uint8Array(width * height * 4);
    function scalar(at: number): number {
        switch (type) {
            case 0x1400:return Math.max(0,view.getInt8(at)/127);
            case 0x1401:return view.getUint8(at)/255;
            case 0x1402:return Math.max(0,view.getInt16(at,true)/32767);
            case 0x1403:return view.getUint16(at,true)/65535;
            case 0x1404:return Math.max(0,view.getInt32(at,true)/2147483647);
            case 0x1405:return view.getUint32(at,true)/4294967295;
            default:return view.getFloat32(at,true);
        }
    }
    for (let y=0;y<height;y++) for(let x=0;x<width;x++) {
        const at=pointer+(y+skipRows)*stride+(x+skipPixels)*pixelBytes;
        const c=[0,0,0,1];
        if (packed) {
            const value=bytes===1?view.getUint8(at):bytes===2?view.getUint16(at,true):view.getUint32(at,true);
            let shift=packed.reverse?0:bytes*8;
            for(let k=0;k<channels;k++) {
                const bits=packed.bits[k]; if(!packed.reverse)shift-=bits;
                const mask=(1<<bits)-1;c[k]=((value>>>shift)&mask)/mask;
                if(packed.reverse)shift+=bits;
            }
        } else for(let k=0;k<channels;k++) c[k]=scalar(at+k*bytes);
        let rgba=c;
        if(format===0x1904)rgba=[0,c[0],0,1];
        else if(format===0x1905)rgba=[0,0,c[0],1];
        else if(format===0x1906)rgba=[0,0,0,c[0]];
        else if(format===0x1909)rgba=[c[0],c[0],c[0],1];
        else if(format===0x190a)rgba=[c[0],c[0],c[0],c[1]];
        else if(format===0x80e0||format===0x80e1)rgba=[c[2],c[1],c[0],c[3]];
        for(let k=0;k<4;k++)out[(y*width+x)*4+k]=Math.round(Math.max(0,Math.min(1,rgba[k]))*255);
    }
    return out;
}
