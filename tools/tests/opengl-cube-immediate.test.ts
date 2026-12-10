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
 const api={...createImmediateExports(ctx),...createStateExports(ctx),...createTextureExports(ctx)};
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
