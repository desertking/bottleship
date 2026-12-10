import {expect, test} from 'bun:test';
import {deliverProtectedFault} from '../../src/worker/wwt/cpu-protected';
import {ThunkDispatcher} from '../../src/worker/core/thunking/thunk-dispatcher';

const BASE=0x100, CONTEXT=BASE+0x50;
function guest(){
 const mem8=new Uint8Array(0x10000),view=new DataView(mem8.buffer);
 const cpu:any={mem8,reg32:new Int32Array(8),cr:new Int32Array(8),sreg:new Uint16Array(6),dreg:new Int32Array(8),segment_offsets:new Int32Array(6),segment_limits:new Uint32Array(6),segment_is_null:new Uint8Array(6),instruction_pointer:new Int32Array(1),flags:new Int32Array([0x302]),flags_changed:new Int32Array(1),cpl:new Uint8Array(1),gdtr_offset:new Int32Array([0x1000]),gdtr_size:new Int32Array([31]),idtr_offset:new Int32Array([0x2000]),idtr_size:new Int32Array([2047]),in_hlt:new Uint8Array(1)};
 view.setUint32(0x1008,0x0000ffff,true);view.setUint32(0x100c,0x00cf9b00,true);cpu.sreg[1]=8;cpu.reg32[4]=0x9000;
 view.setUint16(0x2008,0x3000,true);view.setUint16(0x200a,8,true);view.setUint8(0x200d,0x8e);
 return{cpu,view};
}
const faults:any={SINGLE_STEP:0x80000004};
test('hardware TF cause sets DR6.BS including a POPF that cleared live TF',()=>{
 const{cpu,view}=guest();cpu.flags[0]=0x202;
 expect(deliverProtectedFault(cpu,view,faults,faults.SINGLE_STEP,0x4000,0x4000,false)).toBe(true);
 expect(cpu.dreg[6]>>>0).toBe(0xffff4ff0);
});
test('non-TF debug trap does not invent BS and preserves other debug causes',()=>{
 const{cpu,view}=guest();cpu.dreg[6]=0xffff0ff1;
 expect(deliverProtectedFault(cpu,view,faults,faults.SINGLE_STEP,0x4000,0,false)).toBe(true);
 expect(cpu.dreg[6]>>>0).toBe(0xffff0ff1);
});
test('x86 context publishes the actual debug-register status rather than inventing a cause',()=>{
 const{cpu,view}=guest(),d:any=Object.create(ThunkDispatcher.prototype);
 view.setUint32(CONTEXT,0x10007,true);cpu.dreg.set([1,2,3,4,0,0,0xffff4ff0,0x400]);
 d._snapshotSehControlContext(cpu,view,CONTEXT,0x202);
 expect(view.getUint32(CONTEXT,true)).toBe(0x10017);
 expect([4,8,12,16,20,24].map(x=>view.getUint32(CONTEXT+x,true))).toEqual([1,2,3,4,0xffff4ff0,0x400]);
 cpu.dreg[6]=0xffff0ff0;d._snapshotSehControlContext(cpu,view,CONTEXT,0x202);
 expect(view.getUint32(CONTEXT+20,true)&0x4000).toBe(0);
});
function restore(contextFlags:number,direct=true){
 const{cpu,view}=guest(),d:any=Object.create(ThunkDispatcher.prototype);
 d.cachedDataView=view;d.sehScratchAddr=BASE;d.memLength=cpu.mem8.length;d.sehDispatchStack=[{scratchAddr:BASE,kind:'av',generation:1}];d._leaveSehCriticalRuntime=()=>{};
 view.setUint32(CONTEXT,contextFlags,true);for(let i=0;i<4;i++)view.setUint32(CONTEXT+4+i*4,0x1000+i,true);view.setUint32(CONTEXT+20,0,true);view.setUint32(CONTEXT+24,0xffffffff,true);view.setUint32(CONTEXT+0xb8,0x4000,true);view.setUint32(CONTEXT+0xc4,0x9000,true);
 if(direct)cpu.resumeExceptionContext=(pc:number,sp:number)=>{cpu.instruction_pointer[0]=pc;cpu.reg32[4]=sp};cpu.dreg[6]=0xffff4ff0;cpu.dreg[7]=0x400;
 d._handleSehDispatchResult(cpu);return cpu;
}
test('valid x86 debug return clears BS and preserves reserved bits',()=>{
 const cpu=restore(0x10017);expect(cpu.dreg[6]>>>0).toBe(0xffff0ff0);expect(cpu.dreg[7]>>>0).toBe(0xffff2755);expect([...cpu.dreg.subarray(0,4)]).toEqual([0x1000,0x1001,0x1002,0x1003]);
});
for(const f of [0x10007,0x10,0x100010])test(`unavailable/wrong-architecture debug context ${f.toString(16)} is ignored`,()=>{
 const cpu=restore(f);expect(cpu.dreg[6]>>>0).toBe(0xffff4ff0);expect(cpu.dreg[7]>>>0).toBe(0x400);
});

test('snapshot without a debug-register bank does not advertise unavailable fields',()=>{
 const{cpu,view}=guest(),d:any=Object.create(ThunkDispatcher.prototype);delete cpu.dreg;view.setUint32(CONTEXT,0x10007,true);
 d._snapshotSehControlContext(cpu,view,CONTEXT,0x202);expect(view.getUint32(CONTEXT,true)).toBe(0x10007);
});

test('legacy RET bridge restores the same debug context without changing its stack contract',()=>{
 const cpu=restore(0x10017,false),v=new DataView(cpu.mem8.buffer);
 expect(cpu.dreg[6]>>>0).toBe(0xffff0ff0);expect(cpu.reg32[4]).toBe(0x8ffc);expect(v.getUint32(0x8ffc,true)).toBe(0x4000);
});
