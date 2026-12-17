import {createArrayExports} from "../../src/worker/modules/opengl32/arrays";
import {expect, test} from "bun:test";
import {createOpenGLContext, VERT_FLOATS, CI_TEX_ID0, CMD_I32} from "../../src/worker/modules/opengl32/context";
import {createImmediateExports} from "../../src/worker/modules/opengl32/immediate";
import {createStateExports} from "../../src/worker/modules/opengl32/state";
import {createTextureExports} from "../../src/worker/modules/opengl32/texture";
import {captureOpenGL, restoreOpenGL, createRestoreDebt} from "../../src/worker/modules/opengl32/savestate";
import {createWglState} from "../../src/worker/modules/opengl32/wgl";
import {OpenGLBackendExecutor} from "../../src/worker/backends/webgpu/opengl/opengl-backend-executor";
import {cubeShaderCode} from "../../src/worker/backends/webgpu/opengl/opengl-cube-shader";
import {probeOfflineWgslValidator,validateWgslOffline} from "../d3d9-parity/wgsl-validator";
function fixture() {
 const mem=new Uint8Array(0x10000),ctx=createOpenGLContext({getCurrentMemory:()=>mem} as never);
 const api={...createImmediateExports(ctx),...createStateExports(ctx),...createTextureExports(ctx),...createArrayExports(ctx)};
 const call=(name:string,...args:number[])=>api[name](null as never,mem,args);
 const bits=new DataView(new ArrayBuffer(4));const f=(n:number)=>{bits.setFloat32(0,n,true);return bits.getUint32(0,true);};
 return {ctx,mem,call,f};
}
test("ordinary immediate draws keep the existing vertex layout without cube allocation",()=>{
 const {ctx,call,f}=fixture();call("glBegin",4);
 for(let i=0;i<3;i++)call("glVertex2f",f(i),f(i));call("glEnd");
 expect(VERT_FLOATS).toBe(18);expect(ctx.vertArena.cubeDirections).toBeNull();
 expect(ctx.immediateCubeDirections).toBeNull();expect(ctx.vertArena.used).toBe(54);
});
test("explicit R coordinates follow strip assembly and separate cube binding",()=>{
 const {ctx,call,f}=fixture();call("glBindTexture",0xde1,8);call("glBindTexture",0x8513,7);call("glEnable",0x8513);
 call("glBegin",5);for(let i=0;i<4;i++){call("glTexCoord3f",f(0),f(0),f(i+1));call("glVertex2f",f(i),f(0));}call("glEnd");
 expect([...ctx.vertArena.cubeDirections!.slice(0,12)]).toEqual([1,0,2,0,3,0,3,0,2,0,4,0]);
 expect(ctx.commands.i32[CI_TEX_ID0]).toBe(7);expect(ctx.textureUnits[0].boundTexture).toBe(8);
});
test("pending immediate and assembled cube directions survive restore, old states need no new field",()=>{
 const {ctx,call,f}=fixture();call("glEnable",0x8513);call("glBegin",4);
 call("glTexCoord3f",f(0),f(0),f(-1));call("glVertex2f",f(-1),f(-1));
 const blobs=new Map<string,Uint8Array>();let n=0;
 const io={blob:(data:Uint8Array)=>{const key=String(n++);blobs.set(key,data.slice());return key;}} as never;
 const saved=captureOpenGL(ctx,createWglState(),io);
 restoreOpenGL(ctx,createWglState(),saved,key=>blobs.get(key)!,createRestoreDebt());
 expect(ctx.immediateCubeDirections![0]).toBe(-1);
 call("glVertex2f",f(1),f(-1));call("glVertex2f",f(0),f(1));call("glEnd");
 expect([...ctx.vertArena.cubeDirections!.slice(0,6)]).toEqual([-1,0,-1,0,-1,0]);
 const assembled=captureOpenGL(ctx,createWglState(),io);
 restoreOpenGL(ctx,createWglState(),assembled,key=>blobs.get(key)!,createRestoreDebt());
 expect([...ctx.vertArena.cubeDirections!]).toEqual([-1,0,-1,0,-1,0]);
 const legacy=captureOpenGL(fixture().ctx,createWglState(),io);delete legacy.context.immediateCubeDirections;
 restoreOpenGL(ctx,createWglState(),legacy,key=>blobs.get(key)!,createRestoreDebt());
 expect(ctx.immediateCubeDirections).toBeNull();expect(ctx.vertArena.cubeDirections).toBeNull();
});
test("all mixed 2D/cube shader combinations validate and preserve the original shader",()=>{
 const base=(OpenGLBackendExecutor.prototype as any).buildShaderCode();
 const validator=probeOfflineWgslValidator();
 for(let mask=1;mask<4;mask++) {
  const code=cubeShaderCode(base,mask);expect(code).toContain("@location(6) cubeR: vec2f");
  for(let unit=0;unit<2;unit++)expect(code).toContain(`var tex${unit}: texture_${mask&(1<<unit)?"cube":"2d"}<f32>`);
  if(validator.available){const result=validateWgslOffline(code,validator);expect(result.status,result.diagnostics??result.reason).toBe("passed");}
 }
 expect(base).not.toContain("cubeR");
});

test("cube Normal/Reflection TexGen generates all three coordinates before position transforms",()=>{
 for(const mode of [0x8511,0x8512]) {
  const {ctx,call,f}=fixture();call("glEnable",0x8513);
  call("glNormal3f",f(mode===0x8511?1:0),f(0),f(mode===0x8512?1:0));
  for(let coord=0;coord<3;coord++){call("glTexGeni",0x2000+coord,0x2500,mode);call("glEnable",0xc60+coord);}
  call("glTexCoord3f",f(0),f(0),f(-1));call("glBegin",4);
  for(let i=0;i<3;i++)call("glVertex3f",f(0),f(0),f(-1));call("glEnd");
  expect(ctx.vertArena.data[11]).toBe(mode===0x8511?1:0);
  expect(ctx.vertArena.data[12]).toBe(0);
  expect(ctx.vertArena.cubeDirections![0]).toBe(mode===0x8512?1:0);
 }
});
test("Normal Map uses inverse-transpose normals and rejects Q without changing its mode",()=>{
 const {ctx,call,f}=fixture();call("glEnable",0x8513);
 ctx.modelviewStack.stack[0][0]=2;
 call("glNormal3f",f(1),f(1),f(0));
 for(let coord=0;coord<3;coord++){call("glTexGeni",0x2000+coord,0x2500,0x8511);call("glEnable",0xc60+coord);}
 const previous=ctx.textureUnits[0].texGen[3].mode;
 call("glTexGeni",0x2003,0x2500,0x8511);expect(ctx.error).toBe(0x500);expect(ctx.textureUnits[0].texGen[3].mode).toBe(previous);
 call("glBegin",4);for(let i=0;i<3;i++)call("glVertex2f",f(0),f(0));call("glEnd");
 expect(ctx.vertArena.data[11]).toBe(0.5);expect(ctx.vertArena.data[12]).toBe(1);
});

test("client arrays, CVA and indexed/assembled primitives retain independent R inputs",()=>{
 const {ctx,mem,call}=fixture();call("glEnable",0x8513);
 new Float32Array(mem.buffer,0x1000,12).set([-1,-1,0,1,-1,0,1,1,0,-1,1,0]);
 new Float32Array(mem.buffer,0x2000,12).set([0,0,1,0,0,2,0,0,3,0,0,4]);
 call("glVertexPointer",3,0x1406,0,0x1000);call("glTexCoordPointer",3,0x1406,0,0x2000);
 call("glEnableClientState",0x8074);call("glEnableClientState",0x8078);call("glLockArraysEXT",0,4);
 call("glDrawArrays",6,0,4);
 expect([...ctx.vertArena.cubeDirections!.slice(0,12)]).toEqual([1,0,2,0,3,0,1,0,3,0,4,0]);
 ctx.commands.reset();ctx.vertArena.reset();mem.set([3,1,2],0x3000);call("glDrawElements",4,3,0x1401,0x3000);
 expect([...ctx.vertArena.cubeDirections!.slice(0,6)]).toEqual([4,0,2,0,3,0]);
 ctx.commands.reset();ctx.vertArena.reset();call("glBegin",4);
 for(const index of [2,0,1])call("glArrayElement",index);call("glEnd");
 expect([...ctx.vertArena.cubeDirections!.slice(0,6)]).toEqual([3,0,1,0,2,0]);
});
test("disabled cube coordinate arrays use the current 3D coordinate without allocating for ordinary draws",()=>{
 const {ctx,mem,call,f}=fixture();new Float32Array(mem.buffer,0x1000,9).set([-1,-1,0,1,-1,0,0,1,0]);
 call("glVertexPointer",3,0x1406,0,0x1000);call("glEnableClientState",0x8074);call("glDrawArrays",4,0,3);
 expect(ctx.vertArena.cubeDirections).toBeNull();ctx.commands.reset();ctx.vertArena.reset();
 call("glEnable",0x8513);call("glTexCoord3f",f(0.25),f(0.5),f(-1));call("glDrawArrays",4,0,3);
 expect(ctx.vertArena.data[11]).toBe(0.25);expect(ctx.vertArena.data[12]).toBe(0.5);expect(ctx.vertArena.cubeDirections![0]).toBe(-1);
});

test("TexGen mode scalar/vector float and double ABIs agree with the integer enum",()=>{
 const {ctx,mem,call,f}=fixture();const view=new DataView(mem.buffer);view.setFloat64(0x1000,34066,true);
 const lo=view.getUint32(0x1000,true),hi=view.getUint32(0x1004,true);
 for(const name of ["glTexGenf","glTexGend","glTexGenfv","glTexGendv","glTexGeniv","glTexGeni"]) {
  for(let coord=0;coord<3;coord++) {
   ctx.textureUnits[0].texGen[coord].mode=0x2400;
   if(name==="glTexGenf")call(name,0x2000+coord,0x2500,f(34066));
   else if(name==="glTexGend")call(name,0x2000+coord,0x2500,lo,hi);
   else if(name==="glTexGeni")call(name,0x2000+coord,0x2500,34066);
   else {
    if(name==="glTexGenfv")view.setFloat32(0x1000,34066,true);
    else if(name==="glTexGendv")view.setFloat64(0x1000,34066,true);
    else view.setInt32(0x1000,34066,true);
    call(name,0x2000+coord,0x2500,0x1000);
   }
   expect(ctx.textureUnits[0].texGen[coord].mode).toBe(34066);
  }
 }
 call("glTexGenf",0x2003,0x2500,f(34066));expect(ctx.error).toBe(0x500);
});
