import {expect, test} from 'bun:test';
import {deliverProtectedFault} from '../../src/worker/wwt/cpu-protected';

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
