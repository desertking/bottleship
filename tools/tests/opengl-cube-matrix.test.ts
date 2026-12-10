import {OpenGL32} from "../../src/worker/modules/opengl32";
import {expect,test} from "bun:test";
import {createOpenGLContext,textureStackForUnit,VERT_FLOATS} from "../../src/worker/modules/opengl32/context";
import {createMatrixExports} from "../../src/worker/modules/opengl32/matrix";
import {createImmediateExports} from "../../src/worker/modules/opengl32/immediate";
import {createMultitextureExports} from "../../src/worker/modules/opengl32/multitexture";
import {createStateExports} from "../../src/worker/modules/opengl32/state";
import {createArrayExports} from "../../src/worker/modules/opengl32/arrays";
import {captureOpenGL,restoreOpenGL,createRestoreDebt} from "../../src/worker/modules/opengl32/savestate";
import {createWglState} from "../../src/worker/modules/opengl32/wgl";
function fixture(){
 const mem=new Uint8Array(0x10000),ctx=createOpenGLContext({getCurrentMemory:()=>mem} as never);
 const api={...createMatrixExports(ctx),...createImmediateExports(ctx),...createMultitextureExports(ctx),...createStateExports(ctx),...createArrayExports(ctx)};
 const call=(name:string,...args:number[])=>api[name](null as never,mem,args);
 const bytes=new DataView(new ArrayBuffer(4));const f=(n:number)=>{bytes.setFloat32(0,n,true);return bytes.getUint32(0,true);};
 const draw=()=>{call("glBegin",4);for(let i=0;i<3;i++)call("glVertex3f",f(0),f(0),f(-1));call("glEnd");};
 return{mem,ctx,call,f,draw};
}
test("cube texture matrix follows explicit coordinates and generated normals",()=>{
 for(const generated of [false,true]){
  const {ctx,call,f,draw}=fixture();call("glEnable",0x8513);call("glMatrixMode",0x1702);call("glScalef",f(-1),f(1),f(1));call("glMatrixMode",0x1700);
  call("glTexCoord3f",f(-1),f(0),f(0));
  if(generated){call("glNormal3f",f(-1),f(0),f(0));for(let c=0;c<3;c++){call("glTexGenf",0x2000+c,0x2500,f(0x8511));call("glEnable",0xc60+c);}}
  draw();expect(ctx.vertArena.data[11]).toBe(1);expect(ctx.vertArena.cubeDirections![0]).toBe(0);expect(VERT_FLOATS).toBe(18);
 }
});
test("texture stack belongs to active unit and push/pop leaves modelview untouched",()=>{
 const {ctx,call,f}=fixture();call("glMatrixMode",0x1702);call("glScalef",f(-1),f(1),f(1));
 call("glActiveTexture",0x84c1);expect(ctx.currentMatrix()[0]).toBe(1);call("glPushMatrix");call("glScalef",f(2),f(3),f(4));
 expect(textureStackForUnit(ctx,0).stack[0][0]).toBe(-1);expect(ctx.currentMatrix()[0]).toBe(2);call("glPopMatrix");expect(ctx.currentMatrix()[0]).toBe(1);
 call("glActiveTexture",0x84c0);expect(ctx.currentMatrix()[0]).toBe(-1);expect(ctx.modelviewStack.stack[0][0]).toBe(1);
});
test("non-default Q participates in matrix translation and TexCoord3 resets Q to one",()=>{
 const {ctx,call,f,draw}=fixture();call("glEnable",0x8513);call("glMatrixMode",0x1702);call("glTranslatef",f(2),f(0),f(0));call("glMatrixMode",0x1700);
 call("glTexCoord4f",f(-1),f(0),f(0),f(0.25));draw();expect(ctx.vertArena.data[11]).toBe(-0.5);
 ctx.commands.reset();ctx.vertArena.reset();call("glTexCoord3f",f(-1),f(0),f(0));draw();expect(ctx.vertArena.data[11]).toBe(1);expect(ctx.vertArena.cubeQ).toBeNull();
});
test("four-component arrays supply Q to the cube matrix",()=>{
 const {ctx,mem,call,f}=fixture();call("glEnable",0x8513);call("glMatrixMode",0x1702);call("glTranslatef",f(2),f(0),f(0));call("glMatrixMode",0x1700);
 new Float32Array(mem.buffer,0x1000,9).fill(0);new Float32Array(mem.buffer,0x2000,12).set([-1,0,0,0.25,-1,0,0,0.5,-1,0,0,1]);
 call("glVertexPointer",3,0x1406,0,0x1000);call("glTexCoordPointer",4,0x1406,0,0x2000);call("glEnableClientState",0x8074);call("glEnableClientState",0x8078);call("glDrawArrays",4,0,3);
 expect([ctx.vertArena.data[11],ctx.vertArena.data[VERT_FLOATS+11],ctx.vertArena.data[2*VERT_FLOATS+11]]).toEqual([-0.5,0,1]);
});
test("pending Q and per-unit texture stacks survive capture and restore",()=>{
 const {ctx,call,f,draw}=fixture();call("glEnable",0x8513);call("glMatrixMode",0x1702);call("glTranslatef",f(2),f(0),f(0));
 call("glActiveTexture",0x84c1);call("glPushMatrix");call("glScalef",f(3),f(1),f(1));call("glActiveTexture",0x84c0);call("glMatrixMode",0x1700);
 call("glTexCoord4f",f(-1),f(0),f(0),f(0.25));call("glBegin",4);call("glVertex3f",f(0),f(0),f(-1));
 const blobs=new Map<string,Uint8Array>();let next=0;const saved=captureOpenGL(ctx,createWglState(),{blob:(data:Uint8Array)=>{const k=String(next++);blobs.set(k,data.slice());return k;}} as never);
 restoreOpenGL(ctx,createWglState(),saved,k=>blobs.get(k)!,createRestoreDebt());
 expect(ctx.immediateCubeQ![0]).toBe(0.25);expect(textureStackForUnit(ctx,1).top).toBe(1);expect(textureStackForUnit(ctx,1).stack[1][0]).toBe(3);
 call("glVertex3f",f(0),f(0),f(-1));call("glVertex3f",f(0),f(0),f(-1));call("glEnd");expect(ctx.vertArena.data[11]).toBe(-0.5);
});

test("cube display lists retain R and Q through raw replay under the call-time matrix",()=>{
 const mem=new Uint8Array(0x10000);
 const gl=new OpenGL32();gl.initialize({getCurrentMemory:()=>mem,dispatcher:{},getModule:()=>gl} as never);
 const call=(name:string,...args:number[])=>gl.exports[name](null as never,mem,args);
 const bytes=new DataView(new ArrayBuffer(4));const f=(n:number)=>{bytes.setFloat32(0,n,true);return bytes.getUint32(0,true);};
 call("glNewList",1,0x1300);call("glTexCoord4f",f(-1),f(0),f(0),f(0.25));call("glBegin",4);
 for(let i=0;i<3;i++)call("glVertex3f",f(0),f(0),f(-1));call("glEnd");call("glEndList");
 call("glEnable",0x8513);call("glMatrixMode",0x1702);call("glTranslatef",f(2),f(0),f(0));call("glMatrixMode",0x1700);call("glCallList",1);
 expect(gl.getContext()!.vertArena.cubeDirections).not.toBeNull();expect(gl.getContext()!.vertArena.data[11]).toBe(-0.5);
});
