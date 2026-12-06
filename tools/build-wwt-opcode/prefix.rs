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
    let this = read::<u32>(cpu + 4);
    if limit < 0x20000
        || !inside(this, 0x4c, limit)
        || stack < NULL_LIMIT + 64
        || !inside(stack, 16, limit)
        || !plain_ram(map, stack - 64, 80)
        || read::<u32>(cpu + EFLAGS_SYS) & 0x100 != 0
    {
        return 0;
    }
    let indices = read::<u32>(stack + 4);
    let count = read::<u32>(stack + 8);
    let output = read::<u32>(stack + 12);
    let boxes = read::<u32>(this + 0x48);
    if !(4..=MAX_BOXES).contains(&count)
        || !inside(indices, 4 * count, limit)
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
