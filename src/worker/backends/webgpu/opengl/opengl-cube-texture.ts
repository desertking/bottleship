import type { GLCubeImage, GLTextureObject } from "../../../modules/opengl32/context";

export interface CompleteCubeTexture {
    size: number;
    levels: GLCubeImage[][];
}

/** A cube is sampled only if every required face/level has matching dimensions and
 * format. Undefined or inconsistent image sets are incomplete, not driver errors. */
export function completeCubeTexture(texture: GLTextureObject): CompleteCubeTexture | null {
    if (texture.target !== 0x8513 || !texture.cubeImages) return null;
    const base = texture.cubeImages["0:0"];
    if (!base) return null;
    const size = base.width - 2 * base.border;
    if (size <= 0 || (size & (size - 1)) !== 0 || base.width !== base.height) return null;
    const mipmapped = texture.minFilter !== 0x2600 && texture.minFilter !== 0x2601;
    const count = mipmapped ? 1 + Math.floor(Math.log2(size)) : 1;
    const levels: GLCubeImage[][] = [];
    for (let level = 0; level < count; level++) {
        const faces: GLCubeImage[] = [];
        const extent = Math.max(1, size >> level) + base.border * 2;
        for (let face = 0; face < 6; face++) {
            const image = texture.cubeImages[`${face}:${level}`];
            if (!image || image.width !== extent || image.height !== extent
                || image.border !== base.border || image.internalFormat !== base.internalFormat
                || image.data.length !== extent * extent * 4) return null;
            faces.push(image);
        }
        levels.push(faces);
    }
    return { size, levels };
}

export interface CubeTextureResource {
    texture: GPUTexture;
    view: GPUTextureView;
    size: number;
    mipLevelCount: number;
    version: number;
}

/** Upload GL's +X,-X,+Y,-Y,+Z,-Z images to WebGPU's matching cube layers. Border
 * texels stay in guest storage; WebGPU cube images hold only the interior. Border
 * sampling modes still require a shader implementation before advertising ARB. */
export function uploadCubeTexture(device: GPUDevice, queue: GPUQueue, source: GLTextureObject,
    previous?: CubeTextureResource): CubeTextureResource | null {
    const cube = completeCubeTexture(source);
    if (!cube) return null;
    const recreate = !previous || previous.size !== cube.size || previous.mipLevelCount !== cube.levels.length;
    let resource = previous;
    if (recreate) {
        const texture = device.createTexture({
            size: { width: cube.size, height: cube.size, depthOrArrayLayers: 6 },
            mipLevelCount: cube.levels.length,
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        resource = { texture, view: texture.createView({ dimension: "cube" }), size: cube.size,
            mipLevelCount: cube.levels.length, version: -1 };
        previous?.texture.destroy();
    }
    if (!resource) return null;
    if (recreate || resource.version !== source.gpuVersion || source.dirty) {
        for (let level = 0; level < cube.levels.length; level++) for (let face = 0; face < 6; face++) {
            const image = cube.levels[level][face], border = image.border;
            const size = image.width - 2 * border;
            queue.writeTexture({ texture: resource.texture, mipLevel: level, origin: { x: 0, y: 0, z: face } },
                image.data, { offset: (border * image.width + border) * 4, bytesPerRow: image.width * 4, rowsPerImage: image.height },
                { width: size, height: size, depthOrArrayLayers: 1 });
        }
        resource.version = source.gpuVersion;
        source.dirty = false;
    }
    return resource;
}
