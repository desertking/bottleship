import {GL_IMPL_MAX_TEXTURE_SIZE} from "../../src/worker/modules/opengl32/constants";
import {expect, test} from "bun:test";
import {Mem} from "../../src/worker/core/memory/mem-accessor";
import {createTextureExports} from "../../src/worker/modules/opengl32/texture";
import {createQueryExports} from "../../src/worker/modules/opengl32/query";
import {createOpenGLContext, boundTextureStorageId} from "../../src/worker/modules/opengl32/context";
import {captureOpenGL, restoreOpenGL, createRestoreDebt} from "../../src/worker/modules/opengl32/savestate";
import {createWglState} from "../../src/worker/modules/opengl32/wgl";
function fixture() {
    const mem=new Uint8Array(0x10000);
    Mem.bind(()=>mem);
    const ctx=createOpenGLContext({getCurrentMemory:()=>mem} as never);
    const api={...createTextureExports(ctx),...createQueryExports(ctx)};
    const call=(name:string,...args:number[])=>api[name](null as never,mem,args);
    const image=(face=0x8515,level=0,size=2,border=0)=>call("glTexImage2D",face,level,0x1908,size,size,border,0x1908,0x1401,0x1000);
    return {mem,ctx,call,image};
}
test("cube faces and levels preserve independent texels, active units and 2D bindings",()=>{
    const {ctx,mem,call,image}=fixture();
    call("glBindTexture",0xde1,8);call("glBindTexture",0x8513,7);
    for(let face=0;face<6;face++)for(let level=0;level<2;level++) {
        mem.fill(20+face*2+level,0x1000,0x1040);image(0x8515+face,level,2>>level);
    }
    expect(ctx.textureUnits[0].boundTexture).toBe(8);
    expect(ctx.textureUnits[0].boundTextureCube).toBe(7);
    expect(Object.keys(ctx.textures.get(7)!.cubeImages!)).toHaveLength(12);
    for(let face=0;face<6;face++)for(let level=0;level<2;level++) {
        call("glGetTexImage",0x8515+face,level,0x1908,0x1401,0x2000);
        expect(mem[0x2000]).toBe(20+face*2+level);
        call("glGetTexLevelParameteriv",0x8515+face,level,0x1000,0x3000);
        expect(Mem.readUint32(0x3000)).toBe(2>>level);
    }
    ctx.activeTextureUnit=1;image();
    expect(ctx.textures.get(boundTextureStorageId(ctx.textureUnits[1],0x8513))!.cubeImages).toBeDefined();
    expect(ctx.textures.get(7)!.cubeImages!["0:0"].data[0]).toBe(20);
});
test("a texture name has one immutable target; deletion unbinds all units",()=>{
    const {ctx,mem,call}=fixture();
    call("glBindTexture",0xde1,7);call("glBindTexture",0x8513,7);
    expect(ctx.error).toBe(0x502);expect(ctx.textureUnits[0].boundTextureCube).toBe(0);
    ctx.error=0;call("glBindTexture",0x8513,8);ctx.activeTextureUnit=1;call("glBindTexture",0x8513,8);
    Mem.writeUint32(0x1000,8);call("glDeleteTextures",1,0x1000);
    expect(ctx.textureUnits.every(u=>u.boundTextureCube===0)).toBe(true);
    expect(ctx.textures.has(8)).toBe(false);expect(ctx.textures.has(7)).toBe(true);
});
test("invalid cube dimensions, levels and subregions preserve existing storage",()=>{
    const {ctx,call,image}=fixture();call("glBindTexture",0x8513,7);image();
    const old=ctx.textures.get(7)!.cubeImages!["0:0"];
    for(const args of [[0x8515,0,0x1908,2,4,0],[0x8515,-1,0x1908,2,2,0],[0x8515,0,0x1908,3,3,0],[0x8515,0,0x1908,2,2,2]]) {
        ctx.error=0;call("glTexImage2D",...args,0x1908,0x1401,0x1000);
        expect(ctx.error).toBe(0x501);expect(ctx.textures.get(7)!.cubeImages!["0:0"]).toBe(old);
    }
    call("glTexSubImage2D",0x8515,0,-1,0,1,1,0x1908,0x1401,0x1000);expect(ctx.error).toBe(0x501);
    ctx.error=0;call("glTexSubImage2D",0x8516,0,0,0,1,1,0x1908,0x1401,0x1000);expect(ctx.error).toBe(0x502);
    ctx.error=0;ctx.immediateMode=true;image();expect(ctx.error).toBe(0x502);
});
test("border addressing, float conversion and subimages use each face's format",()=>{
    const {ctx,mem,call,image}=fixture();call("glBindTexture",0x8513,7);image(0x8515,0,4,1);
    mem.set([11,22,33,44],0x1000);call("glTexSubImage2D",0x8515,0,-1,-1,1,1,0x1908,0x1401,0x1000);
    expect([...ctx.textures.get(7)!.cubeImages!["0:0"].data.slice(0,4)]).toEqual([11,22,33,44]);
    new Float32Array(mem.buffer,0x1000,4).set([1,0.5,-1,2]);
    call("glTexImage2D",0x8516,1,0x1907,1,1,0,0x1908,0x1406,0x1000);
    expect([...ctx.textures.get(7)!.cubeImages!["1:1"].data]).toEqual([255,128,0,255]);
});

test("S3TC internal formats accept ordinary RGBA texels through the uncompressed fallback", () => {
    const { mem, call } = fixture();
    call("glBindTexture", 0x8513, 7);
    call("glBindTexture", 0xde1, 8);
    mem.set([11, 22, 33, 44], 0x1000);
    for (const target of [0x8515, 0x8516, 0xde1]) {
        for (const [requested, actual, alpha] of [[0x83f0, 0x1907, 255], [0x83f3, 0x1908, 44]]) {
            call("glTexImage2D", target, 0, requested, 1, 1, 0, 0x1908, 0x1401, 0x1000);
            expect(call("glGetError")).toBe(0);
            call("glGetTexImage", target, 0, 0x1908, 0x1401, 0x2000);
            expect([...mem.subarray(0x2000, 0x2004)]).toEqual([11, 22, 33, alpha]);
            call("glGetTexLevelParameteriv", target, 0, 0x1003, 0x3000);
            expect(Mem.readUint32(0x3000)).toBe(actual);
            call("glGetTexLevelParameteriv", target, 0, 0x805f, 0x3000);
            expect(Mem.readUint32(0x3000)).toBe(actual === 0x1907 ? 0 : 8);
            call("glGetTexLevelParameteriv", target, 0, 0x86a1, 0x3000);
            expect(Mem.readUint32(0x3000)).toBe(0);
            Mem.writeUint32(0x3000, 123);
            call("glGetTexLevelParameteriv", target, 0, 0x86a0, 0x3000);
            expect(call("glGetError")).toBe(0x502);
            expect(Mem.readUint32(0x3000)).toBe(123);
        }
    }
});

test("cube image texels survive capture without aliasing live state and restore",()=>{
    const {ctx,mem,call,image}=fixture();call("glBindTexture",0x8513,7);mem.fill(77,0x1000,0x1040);image();image(0x8516,1,1);
    const blobs=new Map<string,Uint8Array>();let next=0;
    const saved=captureOpenGL(ctx,createWglState(),{blob:(data:Uint8Array)=>{const key=String(next++);blobs.set(key,data.slice());return key;}} as never);
    ctx.textures.get(7)!.cubeImages!["0:0"].data.fill(99);
    restoreOpenGL(ctx,createWglState(),saved,key=>blobs.get(key)!,createRestoreDebt());
    expect(ctx.textureUnits[0].boundTextureCube).toBe(7);
    expect(ctx.textures.get(7)!.cubeImages!["0:0"].data[0]).toBe(77);
    expect(ctx.textures.get(7)!.cubeImages!["1:1"].data[0]).toBe(77);
});


test("cube maximum and binding queries match the implemented storage limits",()=>{
 const {ctx,call}=fixture();
 call("glGetIntegerv",0x851c,0x3000);expect(Mem.readUint32(0x3000)).toBe(GL_IMPL_MAX_TEXTURE_SIZE);
 call("glBindTexture",0x8513,7);call("glGetIntegerv",0x8514,0x3000);expect(Mem.readUint32(0x3000)).toBe(7);
});
