import {OpenGLBackendExecutor} from '../../src/worker/backends/webgpu/opengl/opengl-backend-executor';
import {probeOfflineWgslValidator,validateWgslOffline} from '../d3d9-parity/wgsl-validator';
import {captureOpenGL,restoreOpenGL,createRestoreDebt} from '../../src/worker/modules/opengl32/savestate';
import {createWglState} from '../../src/worker/modules/opengl32/wgl';
import {expect,test} from 'bun:test';
import {createOpenGLContext,VERT_FLOATS,CI_FLAGS,DF_PROJECTIVE0,DF_PROJECTIVE1,DF_CUBE1} from '../../src/worker/modules/opengl32/context';
import {createImmediateExports} from '../../src/worker/modules/opengl32/immediate';
import {createStateExports} from '../../src/worker/modules/opengl32/state';
import {createArrayExports} from '../../src/worker/modules/opengl32/arrays';
import {createMultitextureExports} from '../../src/worker/modules/opengl32/multitexture';
import {cubeShaderCode} from '../../src/worker/backends/webgpu/opengl/opengl-cube-shader';
function fixture(){
 const mem=new Uint8Array(0x10000),ctx=createOpenGLContext({getCurrentMemory:()=>mem} as never);
 const api={...createImmediateExports(ctx),...createStateExports(ctx),...createArrayExports(ctx),...createMultitextureExports(ctx)};
 const call=(name:string,...args:number[])=>api[name](null as never,mem,args);
 const scratch=new DataView(new ArrayBuffer(4));const f=(v:number)=>{scratch.setFloat32(0,v,true);return scratch.getUint32(0,true)};
 const draw=(q=false)=>{call('glBegin',4);for(const x of [-1,1,0]){call('glTexCoord4f',f(.65),f(.5),f(0),f(q?1+.9*x:1));call('glVertex2f',f(x),f(0));}call('glEnd');};
 return{mem,ctx,call,f,draw};
}
test('projective immediate Q stays separate from S until fragment sampling; ordinary 2D allocates nothing',()=>{
 const {ctx,call,draw}=fixture();call('glEnable',0xde1);draw();expect(ctx.vertArena.cubeDirections).toBeNull();
 ctx.commands.reset();ctx.vertArena.reset();draw(true);
 expect(ctx.commands.i32[CI_FLAGS]&DF_PROJECTIVE0).toBe(DF_PROJECTIVE0);
 expect([...ctx.vertArena.cubeDirections!.slice(0,6)]).toEqual([Math.fround(.1),0,Math.fround(1.9),0,1,0]);
 for(let i=0;i<3;i++)expect(ctx.vertArena.data[i*VERT_FLOATS+11]).toBe(Math.fround(.65));expect(VERT_FLOATS).toBe(18);
});
test('Q-only object TexGen prevents clip-cache bypass and disable restores default sampling',()=>{
 const {mem,ctx,call,draw}=fixture();call('glEnable',0xde1);
 new Float32Array(mem.buffer,0x1000,4).set([.9,0,0,1]);call('glTexGeni',0x2003,0x2500,0x2401);call('glTexGenfv',0x2003,0x2501,0x1000);call('glEnable',0xc63);draw();
 expect(ctx.commands.i32[CI_FLAGS]&DF_PROJECTIVE0).toBe(DF_PROJECTIVE0);
 expect(ctx.vertArena.cubeDirections![0]).toBeCloseTo(.1,6);expect(ctx.vertArena.cubeDirections![2]).toBeCloseTo(1.9,6);
 call('glDisable',0xc63);ctx.commands.reset();ctx.vertArena.reset();draw();expect(ctx.commands.i32[CI_FLAGS]&DF_PROJECTIVE0).toBe(0);
});
test('DrawElements four-component coordinates preserve indexed Q and other units current S/T',()=>{
 const {mem,ctx,call}=fixture();call('glEnable',0xde1);
 new Float32Array(mem.buffer,0x1000,9).set([-1,0,0,1,0,0,0,1,0]);
 new Float32Array(mem.buffer,0x2000,12).set([.65,.5,0,.1,.65,.5,0,1.9,.65,.5,0,1]);mem.set([1,0,2],0x3000);
 call('glVertexPointer',3,0x1406,0,0x1000);call('glTexCoordPointer',4,0x1406,0,0x2000);call('glEnableClientState',0x8074);call('glEnableClientState',0x8078);call('glDrawElements',4,3,0x1401,0x3000);
 expect([ctx.vertArena.cubeDirections![0],ctx.vertArena.cubeDirections![2],ctx.vertArena.cubeDirections![4]]).toEqual([Math.fround(1.9),Math.fround(.1),1]);
});
test('direct array draws default the new Q range and preserve earlier projective coordinates', () => {
    const { mem, ctx, call, f } = fixture();
    new Float32Array(mem.buffer, 0x1000, 9).set([-1, 0, 0, 1, 0, 0, 0, 1, 0]);
    new Float32Array(mem.buffer, 0x2000, 12).set([0, 0, 0, .25, 0, 0, 0, .5, 0, 0, 0, 1]);
    call('glEnable', 0xde1);
    call('glActiveTexture', 0x84c1);
    call('glEnable', 0x8513);
    call('glMultiTexCoord3f', 0x84c1, f(.25), f(.5), f(-1));
    call('glVertexPointer', 3, 0x1406, 0, 0x1000);
    call('glEnableClientState', 0x8074);
    call('glEnableClientState', 0x8078);

    call('glTexCoordPointer', 4, 0x1406, 16, 0x2000);
    call('glDrawArrays', 4, 0, 3);
    call('glTexCoordPointer', 3, 0x1406, 16, 0x2000);
    call('glDrawArrays', 4, 0, 3);

    expect([...ctx.vertArena.cubeQ!.slice(0, 12)]).toEqual([.25, 1, .5, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect([...ctx.vertArena.cubeDirections!.slice(0, 12)]).toEqual([.25, -1, .5, -1, 1, -1, 0, -1, 0, -1, 0, -1]);
    expect(ctx.commands.count).toBe(2);
});
test('unit-one projection and simultaneous cube direction use distinct stream components',()=>{
 const {ctx,call,f}=fixture();call('glEnable',0xde1);call('glTexCoord4f',f(.65),f(.5),f(0),f(.25));
 call('glActiveTexture',0x84c1);call('glEnable',0x8513);call('glMultiTexCoord3f',0x84c1,f(0),f(0),f(-1));
 call('glBegin',4);for(let i=0;i<3;i++)call('glVertex2f',f(0),f(0));call('glEnd');
 const flags=ctx.commands.i32[CI_FLAGS];expect(flags&DF_PROJECTIVE0).toBe(DF_PROJECTIVE0);expect(flags&DF_CUBE1).toBe(DF_CUBE1);expect(flags&DF_PROJECTIVE1).toBe(0);
 expect([...ctx.vertArena.cubeDirections!.slice(0,2)]).toEqual([.25,-1]);
});
test('projective shader divides interpolated coordinates only in the selected fragment sample',()=>{
 const base='@location(5) secondary: vec3f,\n@location(4) secondary: vec3f,\nout.fogCoord = input.fogDist;\nvar tex0: texture_2d<f32>;\nvar tex1: texture_2d<f32>;\ntextureSample(tex0, samp0, input.uv0);\ntextureSample(tex1, samp1, input.uv1);';
 const code=cubeShaderCode(base,6);expect(code).toContain('input.uv0 / input.cubeR.x');expect(code).toContain('var tex1: texture_cube<f32>');expect(code).toContain('vec3f(input.uv1, input.cubeR.y)');
});

test('all projective and mixed-cube shaders validate with Naga',()=>{
 const validator=probeOfflineWgslValidator();
 const base=(OpenGLBackendExecutor.prototype as unknown as {buildShaderCode():string}).buildShaderCode();
 for(const mask of [4,8,12,6,9]){
  const code=cubeShaderCode(base,mask);
  if(validator.available){const result=validateWgslOffline(code,validator);expect(result.status,result.diagnostics??result.reason).toBe('passed');}
 }
});
test('queued projective Q and draw selection survive ordinary capture/restore',()=>{
 const {ctx,call,draw}=fixture();call('glEnable',0xde1);draw(true);
 const blobs=new Map<string,Uint8Array>();let next=0;
 const saved=captureOpenGL(ctx,createWglState(),{blob:(data:Uint8Array)=>{const k=String(next++);blobs.set(k,data.slice());return k;}} as never);
 ctx.commands.reset();ctx.vertArena.reset();restoreOpenGL(ctx,createWglState(),saved,k=>blobs.get(k)!,createRestoreDebt());
 expect(ctx.commands.i32[CI_FLAGS]&DF_PROJECTIVE0).toBe(DF_PROJECTIVE0);expect(ctx.vertArena.cubeDirections![0]).toBe(Math.fround(.1));
});
