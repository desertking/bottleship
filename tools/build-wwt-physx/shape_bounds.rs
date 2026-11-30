use super::{Flags, load, store};
use core::ptr::{with_exposed_provenance_mut, write_unaligned};

#[repr(C)]
#[derive(Clone, Copy)]
struct Sites {
    virtual_target: u32,
    assign_return: u32,
    test_return: u32,
    reject: u32,
    overlap: u32,
}

fn normal_or_zero(x: f32) -> bool {
    x.is_normal() || x == 0.0
}

pub(super) fn pop_shadow(cpu: u32, slot: u32, value: f32) {
    let bit = 1u8 << slot;
    unsafe {
        write_unaligned(with_exposed_provenance_mut((cpu + 96 + 8 * slot) as usize), f64::from(value));
        let tag = load::<u16>(cpu + 92) & !u16::from(bit);
        write_unaligned(with_exposed_provenance_mut((cpu + 92) as usize), tag);
        let int_valid = load::<u8>(cpu + 576) & !bit;
        write_unaligned(with_exposed_provenance_mut((cpu + 576) as usize), int_valid);
    }
}

fn xmm_scalar(cpu: u32, index: u32, value: f32) {
    let offset = cpu + 224 + index * 16;
    store(offset, value.to_bits());
    for word in 1..4 {
        store(offset + word * 4, 0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn shape_bounds(cpu: u32, limit: u32, map: u32, sites: u32) -> u32 {
    let sp: u32 = load(cpu + 16);
    let query: u32 = load(cpu + 24);
    let actor: u32 = load(cpu + 28);
    let top: u32 = load(cpu + 84);
    if limit < 0xc00000
        || sp < 0x10024
        || sp > limit - 0xe8
        || query < 0x10000
        || query > limit - 32
        || actor < 0x10000
        || actor > limit - 0x18c
        || load::<u8>(map + ((sp - 36) >> 12)) != 0
        || load::<u8>(map + ((sp + 0xe7) >> 12)) != 0
        || load::<u8>(map + (sp >> 12)) != 0
        || load::<u32>(cpu + 352) != 0x1f80
        || load::<u32>(cpu + 364) != 0
        || load::<u32>(cpu + 60) & 0x100 != 0
        || top > 7
    {
        return 0;
    }
    let slot = (top + 7) & 7;
    if load::<u32>(cpu + 896 + 4 * slot) != 0 {
        return 0;
    }
    let vtable: u32 = load(actor);
    let sites: Sites = load(sites);
    let aliases_stack = |base: u32, end: u32| base < sp + 0xe8 && end > sp - 36;
    if vtable < 0x10000
        || vtable > limit - 0x218
        || aliases_stack(actor, actor + 0x18c)
        || aliases_stack(query + 24, query + 32)
        || aliases_stack(vtable + 0x214, vtable + 0x218)
        || load::<u32>(vtable + 0x214) != sites.virtual_target
        || load::<u32>(0xb96500) != 0x80000000
    {
        return 0;
    }
    let a: [f32; 3] = load(sp + 0x10);
    let b: [f32; 3] = load(sp + 0x1c);
    let r_first: f32 = load(query + 0x1c);
    let r_second: f32 = load(query + 0x18);
    let half: [f32; 3] = load(actor + 0x180);
    if !a.into_iter().chain(b).chain(half).chain([r_first, r_second]).all(normal_or_zero) {
        return 0;
    }

    let mut lower = [0f32; 3];
    let mut upper = [0f32; 3];
    let negative = half.map(|x| -x);
    for i in 0..3 {
        let (lo, hi) = if b[i] > a[i] { (a[i], b[i]) } else { (b[i], a[i]) };
        lower[i] = (lo - r_first) - r_second;
        upper[i] = (hi + r_first) + r_second;
        if !normal_or_zero(lower[i]) || !normal_or_zero(upper[i]) {
            return 0;
        }
    }
    let mut last = 0.0;
    let mut overlap = true;
    for i in 0..3 {
        last = lower[i];
        if last > half[i] {
            overlap = false;
            break;
        }
        last = negative[i];
        if last > upper[i] {
            overlap = false;
            break;
        }
    }

    let query_box = sp + 0x58;
    let shape_box = sp + 0xd0;
    for i in 0..3 {
        let off = i as u32 * 4;
        store(query_box + off, lower[i].to_bits());
        store(query_box + 12 + off, upper[i].to_bits());
        store(shape_box + off, negative[i].to_bits());
        store(shape_box + 12 + off, half[i].to_bits());
        store(sp - 20 + off, negative[i].to_bits());
    }
    store(sp - 36, load(cpu + 20));
    store(sp - 32, sites.assign_return);
    store(sp - 28, sp - 20);
    store(sp - 24, actor + 0x180);
    store(sp - 8, sites.test_return);
    store(sp - 4, query_box);

    pop_shadow(cpu, slot, half[2]);
    xmm_scalar(cpu, 0, last);
    xmm_scalar(cpu, 1, negative[2]);
    let hit = u32::from(overlap);
    store(cpu, (query_box & !0xff) | hit);
    store(cpu + 4, shape_box);
    store(cpu + 8, sites.virtual_target);
    Flags::test(hit, true).apply(cpu);
    let next = if overlap { sites.overlap } else { sites.reject };
    store(cpu + 32, next);
    next
}
