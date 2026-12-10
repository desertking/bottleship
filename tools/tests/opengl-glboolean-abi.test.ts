import {expect,test} from 'bun:test';
import {createOpenGLContext,CI_FLAGS,DF_DEPTH_MASK} from '../../src/worker/modules/opengl32/context';
import {createStateExports} from '../../src/worker/modules/opengl32/state';
import {createImmediateExports} from '../../src/worker/modules/opengl32/immediate';
import {registerWriteBufferGLStateFunctions} from '../../src/worker/modules/opengl32/wbuf-state';
function fixture(){const mem=new Uint8Array(64),ctx=createOpenGLContext({getCurrentMemory:()=>mem} as never),api={...createStateExports(ctx),...createImmediateExports(ctx)};return{mem,ctx,api,call:(name:string,args:number[])=>api[name](null as never,mem,args)};}
const cases=[{raw:[0x100,0,0,1],mask:[false,false,false,true]},{raw:[0xffffffff,0x321200,0xffff0001,0xffffff00],mask:[true,false,true,false]},{raw:[0x100,0x200,0xffffff00,0x123400],mask:[false,false,false,false]},{raw:[2,128,255,1],mask:[true,true,true,true]}];
test('GLboolean color-mask arguments use unsigned low byte, including real Prey 0x100 false',()=>{
 const {ctx,call}=fixture();for(const {raw,mask} of cases){call('glColorMask',raw);expect([ctx.colorMaskR,ctx.colorMaskG,ctx.colorMaskB,ctx.colorMaskA]).toEqual(mask);}
});
test('GLboolean depth mask ignores high bits and reaches the emitted depth-write flag',()=>{
 const {ctx,call}=fixture();for(const raw of [0,0x100,0xffffff00,1,0x10001,255]){
  call('glDepthMask',[raw]);expect(ctx.depthMask).toBe(!!(raw&255));
  ctx.commands.reset();ctx.vertArena.reset();call('glBegin',[4]);for(let i=0;i<3;i++)call('glVertex2i',[0,0]);call('glEnd',[]);
  expect(!!(ctx.commands.i32[CI_FLAGS]&DF_DEPTH_MASK)).toBe(!!(raw&255));
 }
});
test('raw WBUF state delivery has the identical GLboolean ABI for color and depth masks',()=>{
 const {ctx,api}=fixture();const handlers:Record<string,(m8:Uint8Array,m32:Uint32Array,p:number)=>void>={};
 const dispatcher={registerWriteBufferFunction:(_d:string,name:string,_n:number,h:typeof handlers[string])=>{handlers[name]=h;return true;},registerZeroArgWriteBufferFunction:()=>true};
 registerWriteBufferGLStateFunctions(dispatcher,api,api,ctx);
 const words=new Uint32Array(8),bytes=new Uint8Array(words.buffer);
 for(const {raw,mask} of cases){words.set(raw,1);handlers.glColorMask(bytes,words,4);expect([ctx.colorMaskR,ctx.colorMaskG,ctx.colorMaskB,ctx.colorMaskA]).toEqual(mask);}
 words[1]=0x100;handlers.glDepthMask(bytes,words,4);expect(ctx.depthMask).toBe(false);words[1]=0xffffff01;handlers.glDepthMask(bytes,words,4);expect(ctx.depthMask).toBe(true);
});
