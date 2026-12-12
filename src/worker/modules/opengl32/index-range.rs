#![no_std]

// Build with rustc --edition 2021 --target wasm32-unknown-unknown --crate-type cdylib --crate-name index_range
// -C opt-level=3 -C panic=abort -C strip=debuginfo
// -C target-feature=+simd128,+atomics,+bulk-memory,+mutable-globals
// -C link-arg=--import-memory -C link-arg=--shared-memory
// -C link-arg=--max-memory=2147483648 -C link-arg=--global-base=0 -C link-arg=-zstack-size=0
// index-range.rs -o index-range.wasm

use core::arch::wasm32::*;
use core::panic::PanicInfo;

#[panic_handler]
fn panic(_: &PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn range_u32(address: u32, count: u32) -> u64 {
    let source = address as *const u32;
    let mut lo = u32x4_splat(u32::MAX);
    let mut hi = u32x4_splat(0);
    let mut i = 0;
    while i + 4 <= count {
        let lanes = v128_load(source.add(i as usize).cast());
        lo = u32x4_min(lo, lanes);
        hi = u32x4_max(hi, lanes);
        i += 4;
    }
    let mut min = u32x4_extract_lane::<0>(lo)
        .min(u32x4_extract_lane::<1>(lo))
        .min(u32x4_extract_lane::<2>(lo))
        .min(u32x4_extract_lane::<3>(lo));
    let mut max = u32x4_extract_lane::<0>(hi)
        .max(u32x4_extract_lane::<1>(hi))
        .max(u32x4_extract_lane::<2>(hi))
        .max(u32x4_extract_lane::<3>(hi));
    while i < count {
        let index = source.add(i as usize).read();
        min = min.min(index);
        max = max.max(index);
        i += 1;
    }
    ((max as u64) << 32) | min as u64
}
