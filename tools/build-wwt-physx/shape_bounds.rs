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

#[inline(always)]
fn all_normal_or_zero(values: &[f32]) -> bool {
    let mut bad = 0u32;
    for value in values {
        let bits = value.to_bits();
        let exponent = (bits >> 23) & 0xff;
        bad |= ((exponent == 0xff) | ((exponent == 0) & (bits & 0x7fff_ffff != 0))) as u32;
    }
    bad == 0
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
    shape_bounds_for_pair(cpu, limit, map, sites, 2)
}

pub(super) fn shape_bounds_for_pair(cpu: u32, limit: u32, map: u32, sites: u32, kind: u32) -> u32 {
    let sp: u32 = load(cpu + 16);
    let query: u32 = load(cpu + 24);
    let actor: u32 = load(cpu + 28);
    let top: u32 = load(cpu + 84);
    if limit < 0xc00000
        || sp < if kind == 2 { 0x10024 } else { 0x1003c }
        || sp > limit - 0xe8
        || query < 0x10000
        || query > limit - 32
        || actor < 0x10000
        || actor > limit - 0x18c
        || load::<u8>(map + ((sp - if kind == 2 { 36 } else { 60 }) >> 12)) != 0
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
    let inner_slot = (top + 6) & 7;
    if kind == 1 && (load::<u16>(cpu + 92) & (1 << inner_slot) != 0
        || load::<u32>(cpu + 896 + 4 * inner_slot) != 0)
    {
        return 0;
    }
    let vtable: u32 = load(actor);
    let sites: Sites = load(sites);
    let target = match kind {
        1 => 0xaa6930,
        3 => 0xaa4f70,
        6 => 0xaa1ee0,
        _ => sites.virtual_target,
    };
    let stack_begin = sp - if kind == 2 { 36 } else { 60 };
    let aliases_stack = |base: u32, end: u32| base < sp + 0xe8 && end > stack_begin;
    if vtable < 0x10000
        || vtable > limit - 0x218
        || aliases_stack(actor, actor + 0x18c)
        || aliases_stack(query + 24, query + 32)
        || aliases_stack(vtable + 0x214, vtable + 0x218)
        || load::<u32>(vtable + 0x214) != target
        || load::<u32>(0xb96500) != 0x80000000
    {
        return 0;
    }
    let a: [f32; 3] = load(sp + 0x10);
    let b: [f32; 3] = load(sp + 0x1c);
    let r_first: f32 = load(query + 0x1c);
    let r_second: f32 = load(query + 0x18);
    let radius: f32 = if kind == 1 || kind == 3 { load(actor + 0x17c) } else { 0.0 };
    let mesh_bounds = if kind == 6 {
        let mesh: u32 = load(actor + 0x17c);
        if mesh < 0x10000 || mesh > limit - 0x9c || aliases_stack(mesh + 0x84, mesh + 0x9c) {
            return 0;
        }
        mesh + 0x84
    } else {
        0
    };
    let (shape_lo, shape_hi) = match kind {
        1 => ([-radius; 3], [radius; 3]),
        3 => {
            let half: f32 = load(actor + 0x180);
            ([-radius, -half - radius, -radius], [radius, half + radius, radius])
        }
        6 => (load(mesh_bounds), load(mesh_bounds + 12)),
        _ => {
            let half: [f32; 3] = load(actor + 0x180);
            (half.map(|x| -x), half)
        }
    };
    if !all_normal_or_zero(&a) || !all_normal_or_zero(&b) || !all_normal_or_zero(&shape_lo)
        || !all_normal_or_zero(&shape_hi) || !all_normal_or_zero(&[r_first, r_second])
    {
        return 0;
    }

    let mut lower = [0f32; 3];
    let mut upper = [0f32; 3];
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
        if last > shape_hi[i] {
            overlap = false;
            break;
        }
        last = shape_lo[i];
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
        store(shape_box + off, shape_lo[i].to_bits());
        store(shape_box + 12 + off, shape_hi[i].to_bits());
    }
    let saved_ebp = load::<u32>(cpu + 20);
    match kind {
        1 => {
            for (offset, word) in [
                (60, saved_ebp), (56, 0xaa6977), (52, saved_ebp),
                (48, 0xaa6981), (44, sp - 20), (40, sp - 32),
                (36, (-radius).to_bits()), (32, radius.to_bits()),
                (28, radius.to_bits()), (24, radius.to_bits()),
                (20, (-radius).to_bits()), (16, (-radius).to_bits()),
                (12, (-radius).to_bits()),
            ] {
                store(sp - offset, word);
            }
            pop_shadow(cpu, inner_slot, -radius);
            xmm_scalar(cpu, 1, upper[2]);
        }
        3 => {
            store(sp - 48, saved_ebp);
            store(sp - 44, 0xaa4fda);
            for index in 0..3 {
                store(sp - 40 + index as u32 * 4, shape_lo[index].to_bits());
                store(sp - 28 + index as u32 * 4, shape_hi[index].to_bits());
            }
            store(sp - 16, radius.to_bits());
            store(sp - 12, (-radius).to_bits());
            xmm_scalar(cpu, 1, radius);
            xmm_scalar(cpu, 2, -0.0);
            xmm_scalar(cpu, 3, shape_hi[1]);
        }
        6 => {
            store(sp - 16, 0xaa1ef5);
            store(sp - 12, mesh_bounds);
            xmm_scalar(cpu, 1, upper[2]);
        }
        _ => {
            for (index, word) in shape_lo.into_iter().enumerate() {
                store(sp - 20 + index as u32 * 4, word.to_bits());
            }
            store(sp - 36, saved_ebp);
            store(sp - 32, sites.assign_return);
            store(sp - 28, sp - 20);
            store(sp - 24, actor + 0x180);
            xmm_scalar(cpu, 1, shape_lo[2]);
        }
    }
    store(sp - 8, sites.test_return);
    store(sp - 4, query_box);

    pop_shadow(cpu, slot, shape_hi[2]);
    xmm_scalar(cpu, 0, last);
    let hit = u32::from(overlap);
    store(cpu, (query_box & !0xff) | hit);
    store(cpu + 4, shape_box);
    store(cpu + 8, target);
    Flags::test(hit, true).apply(cpu);
    let next = if overlap { sites.overlap } else { sites.reject };
    store(cpu + 32, next);
    next
}
