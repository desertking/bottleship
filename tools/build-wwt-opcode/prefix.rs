#![no_std]

use core::arch::wasm32::*;
use core::ptr::{read_unaligned, write_unaligned};

const NULL_LIMIT: u32 = 0x10000;
const BOX_BYTES: u32 = 24;
const MAX_BOXES: u32 = 1 << 20;
const STORE_PAGE_SHIFT: u32 = 12;

const EFLAGS_SYS: u32 = 60;
const FPU_TOP: u32 = 84;
const FPU_TAG: u32 = 92;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

#[inline]
fn read<T: Copy>(address: u32) -> T {
    unsafe { read_unaligned(core::ptr::with_exposed_provenance(address as usize)) }
}

#[inline]
fn write<T>(address: u32, value: T) {
    unsafe {
        write_unaligned(
            core::ptr::with_exposed_provenance_mut(address as usize),
            value,
        )
    }
}

fn inside(address: u32, bytes: u32, limit: u32) -> bool {
    address >= NULL_LIMIT && address <= limit - bytes
}

fn separate(first: u32, first_size: u32, second: u32, second_size: u32) -> bool {
    first + first_size <= second || second + second_size <= first
}

fn plain_ram(map: u32, address: u32, size: u32) -> bool {
    read::<u8>(map + (address >> STORE_PAGE_SHIFT)) == 0
        && read::<u8>(map + ((address + size - 1) >> STORE_PAGE_SHIFT)) == 0
}

fn box_address(base: u32, index: u32, limit: u32) -> Option<u32> {
    let delta = index.checked_mul(BOX_BYTES)?;
    let address = base.checked_add(delta)?;
    inside(address, BOX_BYTES, limit).then_some(address)
}

#[target_feature(enable = "simd128")]
fn load_bounds(address: u32) -> (v128, v128) {
    unsafe {
        let start = core::ptr::with_exposed_provenance::<v128>(address as usize);
        let tail = core::ptr::with_exposed_provenance::<v128>((address + 8) as usize);
        (v128_load(start), v128_load(tail))
    }
}

#[target_feature(enable = "simd128")]
fn supported(values: v128) -> bool {
    // All values consumed by the ordinary tail must remain finite and normal
    // or signed zero. This also keeps sticky x87 exception bits unchanged.
    let magnitude = v128_and(values, i32x4_splat(i32::MAX));
    let zero = i32x4_eq(magnitude, i32x4_splat(0));
    let normal = u32x4_lt(
        i32x4_sub(magnitude, i32x4_splat(0x0080_0000)),
        i32x4_splat(0x7f00_0000),
    );
    i32x4_all_true(v128_or(zero, normal))
}

/// Implements the prefix of the verified i386 ComputeGlobalBox routine.
/// The caller resumes the original code at its loop header for the final box.
/// A zero result means no guest state was written.
#[unsafe(no_mangle)]
#[target_feature(enable = "simd128")]
pub extern "C" fn prefix(cpu: u32, limit: u32, map: u32, loop_header: u32) -> u32 {
    let stack = read::<u32>(cpu + 16);
    if limit < 0x20000
        || stack < NULL_LIMIT + 64
        || !inside(stack, 16, limit)
        || !plain_ram(map, stack - 64, 80)
    {
        return 0;
    }
    let count = read::<u32>(stack + 8);
    if !(4..=MAX_BOXES).contains(&count) {
        return 0;
    }
    let this = read::<u32>(cpu + 4);
    if !inside(this, 0x4c, limit) || read::<u32>(cpu + EFLAGS_SYS) & 0x100 != 0 {
        return 0;
    }
    let indices = read::<u32>(stack + 4);
    let output = read::<u32>(stack + 12);
    let boxes = read::<u32>(this + 0x48);
    if !inside(indices, 4 * count, limit)
        || !inside(output, BOX_BYTES, limit)
        || !plain_ram(map, output, BOX_BYTES)
        || !separate(output, BOX_BYTES, this, 0x4c)
        || !separate(output, BOX_BYTES, indices, 4 * count)
        || !separate(stack - 64, 80, this, 0x4c)
        || !separate(stack - 64, 80, indices, 4 * count)
        || !separate(stack - 64, 80, output, BOX_BYTES)
    {
        return 0;
    }

    let top = read::<u32>(cpu + FPU_TOP);
    if top > 7 || read::<u8>(cpu + FPU_TAG) & (1 << ((top + 7) & 7)) != 0 {
        return 0;
    }

    let mut lower = i32x4_splat(0);
    let mut upper = i32x4_splat(0);
    for i in 0..count {
        let Some(address) = box_address(boxes, read::<u32>(indices + i * 4), limit) else {
            return 0;
        };
        if !separate(address, BOX_BYTES, output, BOX_BYTES)
            || !separate(address, BOX_BYTES, stack - 64, 80)
        {
            return 0;
        }
        let (low, high) = load_bounds(address);
        if !supported(low) || !supported(high) {
            return 0;
        }
        if i == 0 {
            lower = low;
            upper = high;
        } else if i < count - 1 {
            lower = v128_bitselect(low, lower, f32x4_le(low, lower));
            upper = v128_bitselect(high, upper, f32x4_ge(high, upper));
        }
    }

    unsafe {
        let start = core::ptr::with_exposed_provenance_mut::<v128>(output as usize);
        let tail = core::ptr::with_exposed_provenance_mut::<v128>((output + 8) as usize);
        v128_store(start, lower);
        v128_store(
            tail,
            i32x4_replace_lane::<0>(upper, i32x4_extract_lane::<2>(lower)),
        );
    }
    write(stack - 4, read::<u32>(cpu + 12));
    write(stack - 8, read::<u32>(cpu + 20));
    write(stack - 12, read::<u32>(cpu + 24));
    write(stack - 16, read::<u32>(cpu + 28));
    write(cpu + 12, count);
    write(cpu + 16, stack - 16);
    write(cpu + 20, this);
    write(cpu + 24, output);
    write(cpu + 28, count - 1);
    loop_header
}

const FPU_CW: u32 = 88;
const MAX_PRIMITIVES: u32 = 1 << 20;

/// x87 result rounding of the relaxed translator: PC=24 keeps 24 significant
/// bits of a normal binary64 value, other precisions keep binary64.
fn x87_round(value: f64, pc24: bool) -> Option<f64> {
    let bits = value.to_bits();
    let magnitude = bits & i64::MAX as u64;
    const MIN_NORMAL: u64 = 1 << 52;
    const INFINITY: u64 = 0x7ff0_0000_0000_0000;
    if magnitude == 0 {
        return Some(value);
    }
    if magnitude.wrapping_sub(MIN_NORMAL) > INFINITY - MIN_NORMAL - 1 {
        return None;
    }
    if !pc24 {
        return Some(value);
    }
    const SHIFT: u64 = 53 - 24;
    let rounded = (bits + ((bits >> SHIFT) & 1) + ((1 << (SHIFT - 1)) - 1)) & (u64::MAX << SHIFT);
    ((rounded & i64::MAX as u64) < INFINITY).then_some(f64::from_bits(rounded))
}

fn finite_input(value: f32) -> bool {
    let magnitude = value.to_bits() & 0x7fff_ffff;
    magnitude == 0 || magnitude.wrapping_sub(0x0080_0000) < 0x7f00_0000
}

/// The centre (max + min) * half of one axis, as the verified leaf routines
/// compute it with FLD/FADD/FMUL on binary32 memory operands.
fn centre(address: u32, axis: u32, half: f32, pc24: bool) -> Option<f64> {
    let high = read::<f32>(address + 0xc + axis * 4);
    let low = read::<f32>(address + axis * 4);
    if !finite_input(high) || !finite_input(low) {
        return None;
    }
    let sum = x87_round(high as f64 + low as f64, pc24)?;
    x87_round(sum * half as f64, pc24)
}

/// Implements Opcode::AABBTreeNode::Split up to its last loop iteration for
/// builders whose GetSplittingValue slots are the verified leaf routines.
/// The guest resumes at the loop header and executes the final iteration.
#[unsafe(no_mangle)]
pub extern "C" fn split(
    cpu: u32, limit: u32, map: u32, loop_header: u32,
    centre_fn: u32, value_fn: u32, half_address: u32, entry: u32,
) -> u32 {
    let esp = read::<u32>(cpu + 16);
    let node = read::<u32>(cpu + 4);
    if limit < 0x20000
        || esp < NULL_LIMIT + 64
        || !inside(esp - 48, 64, limit)
        || !plain_ram(map, esp - 48, 64)
        || !inside(node, 0x28, limit)
        || !inside(half_address, 4, limit)
        || read::<u32>(cpu + EFLAGS_SYS) & 0x100 != 0
    {
        return 0;
    }
    let axis = read::<u32>(esp + 4);
    let builder = read::<u32>(esp + 8);
    if axis > 2 || !inside(builder, 0x4c, limit) {
        return 0;
    }
    let vtable = read::<u32>(builder);
    if !inside(vtable, 16, limit)
        || read::<u32>(vtable + 8) != centre_fn
        || read::<u32>(vtable + 12) != value_fn
    {
        return 0;
    }
    let count = read::<u32>(node + 0x24);
    let primitives = read::<u32>(node + 0x20);
    let boxes = read::<u32>(builder + 0x48);
    if !(2..=MAX_PRIMITIVES).contains(&count)
        || !inside(primitives, 4 * count, limit)
        || !plain_ram(map, primitives, 4 * count)
        || !separate(primitives, 4 * count, esp - 48, 64)
    {
        return 0;
    }
    let cw = read::<u16>(cpu + FPU_CW) as u32;
    if cw & 0x0c00 != 0 {
        return 0;
    }
    let pc24 = cw & 0x0300 == 0;
    let top = read::<u32>(cpu + FPU_TOP);
    if top > 7 || read::<u8>(cpu + FPU_TAG) & (1 << ((top + 7) & 7)) != 0 {
        return 0;
    }
    let half = read::<f32>(half_address);
    if !finite_input(half) {
        return 0;
    }
    let Some(node_centre) = centre(node, axis, half, pc24) else { return 0; };
    let split_value = node_centre as f32;
    if !finite_input(split_value) {
        return 0;
    }
    let split_value = split_value as f64;

    // Validate every box first so a fallback leaves no guest writes.
    for i in 0..count - 1 {
        let index = read::<u32>(primitives + 4 * i);
        let Some(offset) = index.checked_mul(BOX_BYTES) else { return 0; };
        let Some(address) = boxes.checked_add(offset) else { return 0; };
        if !inside(address, BOX_BYTES, limit) || centre(address, axis, half, pc24).is_none() {
            return 0;
        }
    }

    let mut positive = 0u32;
    let mut last = 0u32;
    for i in 0..count - 1 {
        let index = read::<u32>(primitives + 4 * i);
        let address = boxes + index * BOX_BYTES;
        let value = centre(address, axis, half, pc24).unwrap_or(0.0);
        if value > split_value {
            let a = read::<u32>(primitives + 4 * positive);
            write(primitives + 4 * i, a);
            write(primitives + 4 * positive, index);
            positive += 1;
        }
        last = index;
    }

    // Guest frame as after the prologue, the first virtual call and the
    // pushes of the previous loop iteration.
    let frame = esp - 16;
    write(esp - 4, read::<u32>(cpu + 12));
    write(esp - 8, read::<u32>(cpu + 20));
    write(esp - 12, read::<u32>(cpu + 24));
    write(esp - 16, read::<u32>(cpu + 28));
    write(frame - 16, primitives);
    write(frame - 20, entry + 0x22);
    write(frame - 4, axis);
    write(frame - 8, last);
    write(frame - 12, entry + 0x46);
    write(esp + 8, node_centre as f32);
    write(cpu + 12, positive);
    write(cpu + 16, frame);
    write(cpu + 20, builder);
    write(cpu + 24, node);
    write(cpu + 28, count - 1);
    loop_header
}

const FPU_ST: u32 = 96;
const FPU_I64_VALID: u32 = 576;
const FPU_EXT_HI: u32 = 896;

/// Relaxed x87 register file as the translator stores it: binary64 slots,
/// a tag bit per occupied slot and an exact-integer shadow per slot.
struct X87 {
    top: u32,
    slot: [f64; 8],
    tag: u8,
    exact: u8,
    shadow: [Option<i64>; 8],
    touched: u8,
    pc24: bool,
}

impl X87 {
    fn phys(&self, i: u32) -> usize {
        ((self.top + i) & 7) as usize
    }
    fn get(&self, i: u32) -> f64 {
        self.slot[self.phys(i)]
    }
    fn set(&mut self, i: u32, value: f64) {
        let p = self.phys(i);
        self.slot[p] = value;
        self.exact &= !(1 << p);
        self.touched |= 1 << p;
    }
    fn push(&mut self, value: f64) {
        self.top = (self.top + 7) & 7;
        self.tag |= 1 << self.top;
        self.set(0, value);
    }
    fn pop(&mut self) {
        self.tag &= !(1 << self.top);
        self.top = (self.top + 1) & 7;
    }
    fn fstp(&mut self, i: u32) {
        let value = self.get(0);
        let p = self.phys(0);
        let q = self.phys(i);
        if p != q {
            self.set(i, value);
            if self.exact & (1 << p) != 0 {
                self.exact |= 1 << q;
                self.shadow[q] = self.shadow[p];
            }
        }
        self.pop();
    }
    fn fxch(&mut self, i: u32) {
        let (p, q) = (self.phys(0), self.phys(i));
        self.slot.swap(p, q);
        self.shadow.swap(p, q);
        let (ep, eq) = (self.exact >> p & 1, self.exact >> q & 1);
        self.exact = self.exact & !(1 << p) & !(1 << q) | eq << p | ep << q;
        self.touched |= 1 << p | 1 << q;
    }
    fn round(&self, value: f64) -> Option<f64> {
        x87_round(value, self.pc24)
    }
}

/// Stack frame of Subdivide from the callee locals of GetSplittingValues
/// up to the first argument, as 32-bit words.
const FRAME_LOW: u32 = 24;
const FRAME_WORDS: usize = 23;

struct Frame {
    base: u32,
    words: [u32; FRAME_WORDS],
}

impl Frame {
    fn index(&self, address: u32) -> usize {
        ((address - self.base) / 4) as usize
    }
    fn get(&self, address: u32) -> u32 {
        let i = self.index(address) % FRAME_WORDS;
        self.words[i]
    }
    fn set(&mut self, address: u32, value: u32) {
        let i = self.index(address) % FRAME_WORDS;
        self.words[i] = value;
    }
    fn getf(&self, address: u32) -> f32 {
        f32::from_bits(self.get(address))
    }
    fn setf(&mut self, address: u32, value: f64) {
        self.set(address, (value as f32).to_bits());
    }
}

/// The values GetSplittingValues stores: (min + max) * half per axis.
fn centre3(address: u32, half: f32, pc24: bool) -> Option<[f32; 3]> {
    let v = |k: u32| read::<f32>(address + 4 * k) as f64;
    let h = half as f64;
    Some([
        x87_round(x87_round(v(0) + v(3), pc24)? * h, pc24)? as f32,
        x87_round(x87_round(v(4) + v(1), pc24)? * h, pc24)? as f32,
        x87_round(x87_round(v(5) + v(2), pc24)? * h, pc24)? as f32,
    ])
}


/// GetSplittingValues of the AABB builder: the box centre written to `out`.
fn splitting_values(x: &mut X87, f: &mut Frame, body: u32, boxes: u32, index: u32, half: f32, out: u32, ret: u32) -> Option<()> {
    let b = boxes + index * BOX_BYTES;
    let v = |k: u32| read::<f32>(b + 4 * k) as f64;
    f.set(body - 4, out);
    f.set(body - 8, index);
    f.set(body - 12, ret);
    let locals = body - 24;
    x.push(v(0));
    x.set(0, x.round(x.get(0) + v(3))?);
    x.push(v(4));
    x.set(0, x.round(x.get(0) + v(1))?);
    x.push(v(5));
    x.set(0, x.round(x.get(0) + v(2))?);
    x.push(half as f64);
    x.set(3, x.round(x.get(3) * x.get(0))?);
    x.fxch(3);
    f.setf(locals, x.get(0));
    x.pop();
    x.fxch(1);
    x.set(0, x.round(x.get(0) * x.get(2))?);
    f.setf(locals + 4, x.get(0));
    x.pop();
    x.set(1, x.round(x.get(1) * x.get(0))?);
    x.pop();
    f.setf(locals + 8, x.get(0));
    x.pop();
    for k in 0..3 {
        f.set(out + 4 * k, f.get(locals + 4 * k));
    }
    Some(())
}

/// Opcode::AABBTreeNode::Subdivide with SPLIT_SPLATTER_POINTS up to the last
/// iteration of the variance loop. The guest resumes at that loop's header.
#[unsafe(no_mangle)]
pub extern "C" fn subdivide(
    cpu: u32, limit: u32, map: u32, entry: u32,
    validate_fn: u32, values_fn: u32, half_address: u32,
) -> u32 {
    run_subdivide(cpu, limit, map, entry, validate_fn, values_fn, half_address).unwrap_or(0)
}

fn run_subdivide(cpu: u32, limit: u32, map: u32, entry: u32, validate_fn: u32, values_fn: u32, half_address: u32) -> Option<u32> {
    let esp0 = read::<u32>(cpu + 16);
    let node = read::<u32>(cpu + 4);
    let check = |ok: bool| ok.then_some(());
    check(limit >= 0x20000 && esp0 >= NULL_LIMIT + 0x100 && inside(esp0, 8, limit))?;
    let body = esp0 - 0x2c - 16;
    let low = body - FRAME_LOW;
    check(plain_ram(map, low, 4 * FRAME_WORDS as u32) && read::<u32>(cpu + EFLAGS_SYS) & 0x100 == 0)?;
    check(inside(node, 0x28, limit) && separate(node, 0x28, low, 4 * FRAME_WORDS as u32))?;
    let builder = read::<u32>(esp0 + 4);
    check(inside(builder, 0x4c, limit) && separate(builder, 0x4c, low, 4 * FRAME_WORDS as u32))?;
    let vtable = read::<u32>(builder);
    check(inside(vtable, 0x18, limit))?;
    check(read::<u32>(vtable + 0x10) == values_fn && read::<u32>(vtable + 0x14) == validate_fn)?;
    let count = read::<u32>(node + 0x24);
    let primitives = read::<u32>(node + 0x20);
    check((2..=MAX_PRIMITIVES).contains(&count))?;
    check(count > read::<u32>(builder + 4))?;
    check(read::<u32>(builder + 8) & 3 == 2)?;
    check(inside(primitives, 4 * count, limit) && separate(primitives, 4 * count, low, 4 * FRAME_WORDS as u32))?;
    check(inside(half_address, 4, limit))?;
    let half = read::<f32>(half_address);
    check(finite_input(half))?;
    let boxes = read::<u32>(builder + 0x48);
    let cw = read::<u16>(cpu + FPU_CW) as u32;
    check(cw & 0x0c00 == 0)?;
    let top0 = read::<u32>(cpu + FPU_TOP);
    check(top0 <= 7)?;
    let tag0 = read::<u8>(cpu + FPU_TAG);
    let mut x = X87 {
        top: top0,
        slot: [0.0; 8],
        tag: tag0,
        exact: read::<u8>(cpu + FPU_I64_VALID),
        shadow: [None; 8],
        touched: 0,
        pc24: cw & 0x0300 == 0,
    };
    for k in 1..=6 {
        check(tag0 & (1 << ((top0 + 8 - k) & 7)) == 0)?;
    }
    for p in 0..8 {
        x.slot[p] = read::<f64>(cpu + FPU_ST + 8 * p as u32);
    }

    let mut f = Frame { base: low, words: [0; FRAME_WORDS] };
    for (i, word) in f.words.iter_mut().enumerate() {
        *word = read::<u32>(low + 4 * i as u32);
    }
    let esp_a = esp0 - 0x2c;
    f.set(esp_a - 4, read::<u32>(cpu + 12));
    f.set(esp_a - 8, read::<u32>(cpu + 24));
    f.set(esp_a - 12, read::<u32>(cpu + 20));
    f.set(esp0 + 4, node + 0x24);
    f.set(body, node);
    f.set(body - 4, count);
    f.set(body - 8, primitives);
    f.set(body - 12, entry + 0x38);
    f.set(body, read::<u32>(cpu + 28));

    x.push(0.0);
    x.push(x.get(0));
    f.setf(body + 0x18, x.get(0));
    x.push(x.get(1));
    f.setf(body + 0x1c, x.get(0));
    x.push(x.get(2));
    f.setf(body + 0x20, x.get(0));
    x.fstp(3);
    x.fstp(1);
    // All but the last iteration only change the sums; the last one also
    // leaves the register file and the callee frame as the guest does.
    let pc24 = x.pc24;
    let mut sums = [0f32; 3];
    let mut registers = [0f64; 3];
    let frame_bytes = 4 * FRAME_WORDS as u32;
    for i in 0..count {
        let b = box_address(boxes, read::<u32>(primitives + 4 * i), limit)?;
        check(separate(b, BOX_BYTES, low, frame_bytes))?;
    }
    for i in 0..count - 1 {
        let c = centre3(boxes + read::<u32>(primitives + 4 * i) * BOX_BYTES, half, pc24)?;
        for k in 0..3 {
            registers[k] = x87_round(c[k] as f64 + sums[k] as f64, pc24)?;
            sums[k] = registers[k] as f32;
        }
    }
    for k in 0..3 {
        f.set(body + 0x18 + 4 * k as u32, sums[k].to_bits());
    }
    x.pop();
    x.pop();
    for k in 0..3 {
        x.push(registers[k]);
    }
    for i in count - 1..count {
        x.fstp(2);
        x.fstp(0);
        x.fstp(0);
        let index = read::<u32>(primitives + 4 * i);
        splitting_values(&mut x, &mut f, body, boxes, index, half, body + 0x24, entry + 0x128)?;
        for k in 0..3 {
            x.push(f.getf(body + 0x24 + 4 * k) as f64);
            x.set(0, x.round(x.get(0) + f.getf(body + 0x18 + 4 * k) as f64)?);
            f.setf(body + 0x18 + 4 * k, x.get(0));
        }
    }
    x.push(0.0);
    x.fxch(3);
    x.fxch(2);
    x.fxch(1);
    x.push(count as f64);
    let p = x.phys(0);
    x.exact |= 1 << p;
    x.shadow[p] = Some(count as i64);
    x.push(1.0);
    x.set(1, x.round(x.get(0) / x.get(1))?);
    x.pop();
    x.push(x.get(0));
    x.set(4, x.round(x.get(4) * x.get(0))?);
    x.pop();
    x.fxch(3);
    f.setf(body + 0x18, x.get(0));
    x.pop();
    x.push(x.get(2));
    x.set(2, x.round(x.get(2) * x.get(0))?);
    x.pop();
    x.fxch(1);
    f.setf(body + 0x1c, x.get(0));
    x.pop();
    x.set(1, x.round(x.get(1) * x.get(0))?);
    x.pop();
    f.setf(body + 0x20, x.get(0));
    x.pop();
    x.push(x.get(0));
    f.setf(body + 0x24, x.get(0));
    x.push(x.get(1));
    f.setf(body + 0x28, x.get(0));
    x.fxch(2);
    f.setf(body + 0x2c, x.get(0));
    x.fstp(0);
    x.fstp(0);
    let means = [f.getf(body + 0x18) as f64, f.getf(body + 0x1c) as f64, f.getf(body + 0x20) as f64];
    let mut first = 0;
    if count >= 3 {
        let mut variance = [0f32; 3];
        for j in 0..count - 2 {
            let c = centre3(boxes + read::<u32>(primitives + 4 * j) * BOX_BYTES, half, pc24)?;
            for k in 0..3 {
                let d = x87_round(c[k] as f64 - means[k], pc24)?;
                let d = x87_round(d * d, pc24)?;
                registers[k] = x87_round(d + variance[k] as f64, pc24)?;
                variance[k] = registers[k] as f32;
            }
        }
        for k in 0..3 {
            f.set(body + 0x24 + 4 * k as u32, variance[k].to_bits());
        }
        x.pop();
        for k in 0..3 {
            x.push(registers[k]);
        }
        first = count - 2;
    }
    let mut last = 0;
    for j in first..count - 1 {
        if j > 0 {
            x.fstp(0);
            x.fstp(1);
        }
        x.fstp(0);
        last = read::<u32>(primitives + 4 * j);
        splitting_values(&mut x, &mut f, body, boxes, last, half, body + 0x30, entry + 0x1c1)?;
        for k in 0..3 {
            x.push(f.getf(body + 0x30 + 4 * k) as f64);
            x.set(0, x.round(x.get(0) - f.getf(body + 0x18 + 4 * k) as f64)?);
            x.set(0, x.round(x.get(0) * x.get(0))?);
            x.set(0, x.round(x.get(0) + f.getf(body + 0x24 + 4 * k) as f64)?);
            f.setf(body + 0x24 + 4 * k, x.get(0));
        }
    }
    let _ = last;

    for (i, word) in f.words.iter().enumerate() {
        write(low + 4 * i as u32, *word);
    }
    for p in 0..8u32 {
        if x.touched & (1 << p) != 0 {
            write(cpu + FPU_ST + 8 * p, x.slot[p as usize]);
            write(cpu + FPU_EXT_HI + 4 * p, 0u32);
        }
    }
    write(cpu + FPU_TOP, x.top);
    write(cpu + FPU_TAG, x.tag);
    write(cpu + FPU_I64_VALID, x.exact);
    write(cpu, body + 0x30);
    write(cpu + 4, f.get(body - 20));
    write(cpu + 8, f.get(body - 16));
    write(cpu + 12, builder);
    write(cpu + 16, body);
    write(cpu + 20, primitives + 4 * count);
    write(cpu + 24, node);
    write(cpu + 28, primitives + 4 * (count - 1));
    Some(entry + 0x1a7)
}
