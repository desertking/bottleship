#![no_std]

use core::arch::wasm32::*;
use core::ptr::{read_unaligned, write_unaligned};

const NULL_LIMIT: u32 = 0x10000;
const BOX_BYTES: u32 = 24;
const MAX_BOXES: u32 = 256;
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
