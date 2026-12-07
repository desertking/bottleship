#![no_std]
#![feature(wasm_numeric_instr)]
#![allow(clippy::all, unused_parens, unused_braces, non_snake_case, unused_mut, unused_variables, unreachable_code)]


use core::ptr::{read_unaligned, write_unaligned};

const NULL_LIMIT: u32 = 0x10000;
const GPR: u32 = 0;
const FK: u32 = 36;
const FR: u32 = 40;
const FA: u32 = 44;
const FB: u32 = 48;
const FC: u32 = 52;
const DF: u32 = 56;
const EFLAGS_SYS: u32 = 60;
const FPU_TOP: u32 = 84;
const FPU_CW: u32 = 88;
const FPU_SW: u32 = 90;
const FPU_TAG: u32 = 92;
const FPU_ST: u32 = 96;
const STORE_PAGE_SHIFT: u32 = 12;

const K_ADD: u32 = 1;
const K_SUB: u32 = 3;
const K_LOGIC: u32 = 5;
const K_INC: u32 = 6;
const K_DEC: u32 = 7;
const K_SHL: u32 = 9;
const K_SHR: u32 = 10;
const K_SAR: u32 = 11;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[inline(always)]
fn mread<T: Copy>(address: u32) -> T {
    unsafe { read_unaligned(core::ptr::with_exposed_provenance(address as usize)) }
}

#[inline(always)]
fn mwrite<T>(address: u32, value: T) {
    unsafe { write_unaligned(core::ptr::with_exposed_provenance_mut(address as usize), value) }
}

#[inline(always)]
fn fsqrt(v: f64) -> f64 { core::arch::wasm32::f64_sqrt(v) }

#[inline(always)]
fn fabs(v: f64) -> f64 { f64::from_bits(v.to_bits() & !(1u64 << 63)) }

const STACK_BELOW: u32 = 0x4000;
const ARG: u32 = 0x40;
const UNDO: usize = 8192;
const ARGSAVE: u32 = 0x100;
const BUDGET: u32 = 2_000_000;

#[derive(Clone, Copy)]
struct Region {
    base: u32,
    len: u32,
}

pub struct M {
    limit: u32,
    map: u32,
    n: usize,
    save: [u8; ARGSAVE as usize],
    undo: [(u32, u32); UNDO],
}

#[derive(Clone, Copy)]
pub struct S {
    r: [u32; 8],
    x: [f64; 16],
    wm: u32,
    top: u32,
    cc: u16,
    sw_rest: u16,
    cc_set: bool,
    pc24: bool,
    bad: bool,
    fk: u32,
    fr: u32,
    fa: u32,
    fb: u32,
    width: u32,
    steps: u32,
    last_ret: u32,
    lo: u32,
    e: u32,
    lim4: u32,
    m: *mut M,
}

impl S {
    #[inline(always)]
    fn enter(&mut self) -> bool {
        self.steps += 1;
        let esp = self.r[4];
        if self.steps > BUDGET || esp.wrapping_sub(self.lo) < 0x400 || esp > self.e { self.bad = true; return true; }
        unsafe { core::hint::assert_unchecked(esp.wrapping_sub(self.lo) >= 0x400 && esp.wrapping_sub(self.lo) <= STACK_BELOW); }
        self.bad
    }

    #[inline(always)]
    fn back(&mut self) -> bool { self.enter() }

    #[inline(always)]
    fn rd32(&mut self, a: u32) -> u32 {
        let ok = a.wrapping_sub(NULL_LIMIT) <= self.lim4;
        self.bad |= !ok;
        mread::<u32>(if ok { a } else { NULL_LIMIT })
    }

    #[inline(always)]
    fn rd8(&mut self, a: u32) -> u32 {
        let ok = a.wrapping_sub(NULL_LIMIT) <= self.lim4 + 3;
        self.bad |= !ok;
        mread::<u8>(if ok { a } else { NULL_LIMIT }) as u32
    }

    #[inline(always)]
    fn rd16(&mut self, a: u32) -> u32 { self.rd8(a) | (self.rd8(a.wrapping_add(1)) << 8) }

    #[inline(always)]
    fn rdf32(&mut self, a: u32) -> f32 { f32::from_bits(self.rd32(a)) }

    #[inline(always)]
    fn wr32(&mut self, a: u32, v: u32) {
        if a.wrapping_sub(self.lo) <= STACK_BELOW + ARGSAVE - 4 { mwrite::<u32>(a, v); return; }
        self.bad |= !slow_wr(self.m, a, v, 4);
    }

    #[inline(always)]
    fn wr8(&mut self, a: u32, v: u32) {
        if a.wrapping_sub(self.lo) < STACK_BELOW + ARGSAVE { mwrite::<u8>(a, v as u8); return; }
        self.bad |= !slow_wr(self.m, a, v, 1);
    }

    #[inline(always)]
    fn wr16(&mut self, a: u32, v: u32) { self.wr8(a, v); self.wr8(a.wrapping_add(1), v >> 8); }

    #[inline(always)]
    fn srd32(&mut self, a: u32) -> u32 { mread::<u32>(a) }

    #[inline(always)]
    fn swr32(&mut self, a: u32, v: u32) { mwrite::<u32>(a, v); }

    #[inline(always)]
    fn swr8(&mut self, a: u32, v: u32) { mwrite::<u8>(a, v as u8); }

    #[inline(always)]
    fn push(&mut self, v: u32) {
        let sp = self.r[4].wrapping_sub(4);
        self.r[4] = sp;
        self.swr32(sp, v);
    }

    #[inline(always)]
    fn pop(&mut self) -> u32 {
        let v = self.srd32(self.r[4]);
        self.r[4] = self.r[4].wrapping_add(4);
        v
    }

    #[inline(always)]
    fn ret(&mut self, n: u32) {
        let v = self.pop();
        self.r[4] = self.r[4].wrapping_add(n);
        self.last_ret = v;
    }

    #[inline(always)]
    fn rep_movsd(&mut self) {
        let mut n = 0;
        while self.r[1] != 0 {
            let v = self.rd32(self.r[6]);
            self.wr32(self.r[7], v);
            self.r[6] = self.r[6].wrapping_add(4);
            self.r[7] = self.r[7].wrapping_add(4);
            self.r[1] -= 1;
            n += 1;
            if n > 0x10000 { self.bad = true; return; }
        }
    }

    #[inline(always)]
    fn flags(&mut self, kind: u32, size: u32, r: u32, x: u32, y: u32) {
        self.fk = kind;
        self.width = size;
        self.fr = r;
        self.fa = x;
        self.fb = y;
    }

    #[inline(always)]
    fn mask(&self) -> u32 { match self.width { 1 => 0xff, 2 => 0xffff, _ => 0xffff_ffff } }

    #[inline(always)]
    fn sign(&self, v: u32) -> bool { (v >> (self.width * 8 - 1)) & 1 != 0 }

    #[inline(always)]
    fn zf(&self) -> bool { self.fr & self.mask() == 0 }

    #[inline(always)]
    fn sf(&self) -> bool { self.sign(self.fr) }

    #[inline(always)]
    fn of(&self) -> bool {
        let (a, b, r) = (self.fa, self.fb, self.fr);
        match self.fk {
            K_ADD => self.sign(!(a ^ b) & (a ^ r)),
            K_SUB => self.sign((a ^ b) & (a ^ r)),
            _ => false,
        }
    }

    #[inline(always)]
    fn lt(&self) -> bool { self.sf() != self.of() }

    #[inline(always)]
    fn cf(&self) -> bool {
        let m = self.mask();
        match self.fk {
            K_ADD => (self.fr & m) < (self.fa & m),
            K_SUB => (self.fa & m) < (self.fb & m),
            _ => false,
        }
    }

    #[inline(always)]
    fn arith(&mut self, v: f64) -> f64 {
        let bits = v.to_bits();
        let magnitude = bits & (i64::MAX as u64);
        const MIN_NORMAL: u64 = 1 << 52;
        const INFINITY: u64 = 0x7ff0_0000_0000_0000;
        if self.pc24 {
            const F32_LOW: u64 = 0x3810_0000_0000_0000;
            const F32_HIGH: u64 = 0x47ef_ffff_f000_0000;
            self.bad |= (magnitude.wrapping_sub(F32_LOW) >= F32_HIGH - F32_LOW) & (magnitude != 0);
            return (v as f32) as f64;
        }
        let x = bits << 1;
        self.bad |= (x.wrapping_sub(MIN_NORMAL << 1) >= ((INFINITY - MIN_NORMAL) << 1)) & (x != 0);
        v
    }

    #[inline(always)]
    fn fcmp(&mut self, a: f64, b: f64) {
        self.cc = if a > b { 0 } else if a < b { 0x0100 } else if a == b { 0x4000 } else { 0x4500 };
        self.cc_set = true;
    }

    #[inline(always)]
    fn status(&self, depth: u32) -> u16 {
        self.cc | ((((self.top.wrapping_sub(depth)) & 7) as u16) << 11) | self.sw_rest
    }
}


#[inline(never)]
#[cold]
fn slow_wr(m: *mut M, a: u32, v: u32, n: u32) -> bool {
    let m = unsafe { &mut *m };
    if a < NULL_LIMIT || a > m.limit - 4 || m.n >= UNDO || !plain_ram(m.map, a, 4) { return false; }
    let aligned = a & !3;
    let second = (a + n - 1) & !3;
    unsafe { *m.undo.get_unchecked_mut(m.n) = (aligned, mread::<u32>(aligned)); }
    m.n += 1;
    if second != aligned {
        if m.n >= UNDO || second > m.limit - 4 || !plain_ram(m.map, second, 4) { return false; }
        unsafe { *m.undo.get_unchecked_mut(m.n) = (second, mread::<u32>(second)); }
        m.n += 1;
    }
    if n == 4 { mwrite::<u32>(a, v) } else { mwrite::<u8>(a, v as u8) }
    true
}

fn undo(m: &mut M) {
    while m.n > 0 {
        m.n -= 1;
        let (a, v) = unsafe { *m.undo.get_unchecked(m.n) };
        mwrite::<u32>(a, v);
    }
}

include!("gen_terrain.rs");

fn plain_ram(map: u32, address: u32, size: u32) -> bool {
    let mut page = address >> STORE_PAGE_SHIFT;
    let last = (address + size - 1) >> STORE_PAGE_SHIFT;
    while page <= last {
        if mread::<u8>(map + page) != 0 { return false; }
        page += 1;
    }
    true
}

static mut TOTAL: u32 = 0;
static mut REASON: u32 = 0;

#[unsafe(no_mangle)]
pub extern "C" fn reason() -> u32 { unsafe { REASON } }

#[unsafe(no_mangle)]
pub extern "C" fn last_steps() -> u32 { unsafe { TOTAL } }

#[unsafe(no_mangle)]
pub extern "C" fn run(cpu: u32, limit: u32, map: u32, entry: u32, debugger: u32) -> u32 {
    if limit < 0x20000 { unsafe { REASON = 2; } return 0; }
    let esp = mread::<u32>(cpu + GPR + 16);
    if esp < NULL_LIMIT + STACK_BELOW || esp > limit - 0x100 || esp & 3 != 0 { unsafe { REASON = 3; } return 0; }
    if mread::<u32>(cpu + EFLAGS_SYS) & 0x100 != 0 || mread::<u32>(cpu + DF) != 0 { unsafe { REASON = 4; } return 0; }
    let cw = mread::<u16>(cpu + FPU_CW) as u32;
    if cw & 0x0c00 != 0 || cw & 0x3f != 0x3f || cw & 0x0300 == 0x0100 { unsafe { REASON = 0x10000 | cw; } return 0; }
    if mread::<u8>(cpu + FPU_TAG) != 0 { unsafe { REASON = 6; } return 0; }
    let top = mread::<u32>(cpu + FPU_TOP);
    if top > 7 { unsafe { REASON = 7; } return 0; }
    if debugger != 0 && (!(debugger >= NULL_LIMIT && debugger <= limit - 4) || mread::<u32>(debugger) != 0) { unsafe { REASON = 1; } return 0; }
    let lo = esp - STACK_BELOW;
    if !plain_ram(map, lo, STACK_BELOW + ARGSAVE) || esp > limit - ARGSAVE { unsafe { REASON = 8; } return 0; }
    let mut slot = core::mem::MaybeUninit::<S>::uninit();
    let c = unsafe { &mut *slot.as_mut_ptr() };
    let mm = unsafe { &mut *core::ptr::addr_of_mut!(UNDO_LOG).cast::<M>() };
    mm.limit = limit; mm.map = map; mm.n = 0;
    unsafe { core::ptr::copy_nonoverlapping(esp as usize as *const u8, mm.save.as_mut_ptr(), ARGSAVE as usize); }
    c.r = [0; 8]; c.x = [0.0; 16]; c.wm = 0; c.top = top; c.cc = 0;
    c.sw_rest = mread::<u16>(cpu + FPU_SW) & !0x4700 & !0x3800;
    c.cc_set = false; c.pc24 = cw & 0x0300 == 0; c.bad = false; c.fk = 0; c.fr = 0; c.fa = 0; c.fb = 0; c.width = 4;
    c.steps = 0; c.last_ret = 0; c.lo = lo; c.e = esp; c.lim4 = limit - NULL_LIMIT - 4; c.m = mm as *mut M;
    for i in 0..8 { c.r[i] = mread::<u32>(cpu + GPR + 4 * i as u32); }
    match entry {
        0x1008d1b0 => f_1008d1b0(c, 0),
        0x1007fc50 => f_1007fc50(c, 0),
        _ => { c.bad = true; }
    }
    unsafe { TOTAL = TOTAL.wrapping_add(c.steps); }
    if c.bad || c.last_ret == 0 || c.r[4] < esp {
        unsafe { REASON = 100 + c.bad as u32 * 10 + (c.last_ret == 0) as u32; }
        undo(mm);
        unsafe { core::ptr::copy_nonoverlapping(mm.save.as_ptr(), esp as usize as *mut u8, ARGSAVE as usize); }
        return 0;
    }
    for i in 0..8 { mwrite::<u32>(cpu + GPR + 4 * i as u32, c.r[i]); }
    for d in 0..8u32 {
        if c.wm & (1 << d) != 0 {
            let slot = (top.wrapping_sub(1 + d)) & 7;
            mwrite::<f64>(cpu + FPU_ST + 8 * slot, c.x[d as usize]);
        }
    }
    if c.cc_set {
        mwrite::<u16>(cpu + FPU_SW, (mread::<u16>(cpu + FPU_SW) & !0x4700) | c.cc);
    }
    let code = match c.width { 1 => 0, 2 => 1, _ => 2 };
    mwrite::<u32>(cpu + FK, c.fk | (code << 8));
    mwrite::<u32>(cpu + FR, c.fr);
    mwrite::<u32>(cpu + FA, c.fa);
    mwrite::<u32>(cpu + FB, c.fb);
    mwrite::<u32>(cpu + FC, 0);
    c.last_ret
}

static mut UNDO_LOG: core::mem::MaybeUninit<M> = core::mem::MaybeUninit::uninit();
