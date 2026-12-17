import {expect, test} from "bun:test";
import {completeCubeTexture, uploadCubeTexture} from "../../src/worker/backends/webgpu/opengl/opengl-cube-texture";
import type {GLTextureObject} from "../../src/worker/modules/opengl32/context";
function cube() {
    const tex={id:7,target:0x8513,cubeImages:{},width:2,height:2,internalFormat:0x1908,data:null,
        wrapS:0x812f,wrapT:0x812f,minFilter:0x2703,magFilter:0x2601,dirty:true,gpuVersion:1} as GLTextureObject;
    for(let level=0;level<2;level++)for(let face=0;face<6;face++) {
        const width=2>>level;
        tex.cubeImages![`${face}:${level}`]={width,height:width,border:0,internalFormat:0x1908,data:new Uint8Array(width*width*4).fill(face*10+level)};
    }
    return tex;
}
test("cube completeness requires all six matching faces and all filtered mip levels",()=>{
    const tex=cube();expect(completeCubeTexture(tex)?.levels.length).toBe(2);
    delete tex.cubeImages!["5:1"];expect(completeCubeTexture(tex)).toBeNull();
    tex.minFilter=0x2601;expect(completeCubeTexture(tex)?.levels.length).toBe(1);
    tex.cubeImages!["3:0"].internalFormat=0x1907;expect(completeCubeTexture(tex)).toBeNull();
});
test("GPU upload uses a cube view and distinct layer/mip destinations, then reuses unchanged resources",()=>{
    (globalThis as any).GPUTextureUsage={TEXTURE_BINDING:4,COPY_DST:2};
    const textures:any[]=[], writes:any[]=[];
    const device={createTexture:(descriptor:any)=>{const entry={descriptor,destroyed:false,view:null as any,
        createView(view:any){this.view=view;return view;},destroy(){this.destroyed=true;}};textures.push(entry);return entry;}} as unknown as GPUDevice;
    const queue={writeTexture:(destination:any,data:Uint8Array,layout:any,size:any)=>writes.push({destination,data:data.slice(),layout,size})} as unknown as GPUQueue;
    const tex=cube();const first=uploadCubeTexture(device,queue,tex)!;
    expect(textures[0].descriptor.size.depthOrArrayLayers).toBe(6);expect(textures[0].view.dimension).toBe("cube");
    expect(writes).toHaveLength(12);
    for(let level=0;level<2;level++)for(let face=0;face<6;face++) {
        const write=writes[level*6+face];expect(write.destination.mipLevel).toBe(level);
        expect(write.destination.origin.z).toBe(face);expect(write.data[0]).toBe(face*10+level);
    }
    expect(uploadCubeTexture(device,queue,tex,first)).toBe(first);expect(writes).toHaveLength(12);
    tex.minFilter=0x2601;uploadCubeTexture(device,queue,tex,first);
    expect(textures).toHaveLength(2);expect(textures[0].destroyed).toBe(true);
});
