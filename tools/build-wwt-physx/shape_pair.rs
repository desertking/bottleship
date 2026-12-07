use super::{Flags, load, shape_bounds::{pop_shadow, shape_bounds_for_pair}, shape_transform::shape_transform, store};
use core::ptr::{with_exposed_provenance_mut, write_unaligned};

const SHAPE_ENTRY: u32 = 0xae11b0;
const FILTER_ENTRY: u32 = 0xacaef0;
const TRANSFORM_ENTRY: u32 = 0xae1247;
const QUERY_RETURN: u32 = 0xacafca;
const NEXT_ACTOR: u32 = 0xacafcd;

fn disjoint_range(address: u32, length: u32, limit: u32, stack: u32) -> bool {
    address >= 0x10000
        && address <= limit - length
        && (address >= stack + 0xf8 || address + length <= stack - 0x80)
}

fn normal_or_zero(value: f32) -> bool {
    value.is_normal() || value == 0.0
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

fn prepare(cpu: u32, limit: u32, map: u32, clear_extended: bool, mode: u32) -> Option<(u32, u32)> {
    let entry_sp: u32 = load(cpu + 16);
    if limit < 0xc00000
        || entry_sp < 0x10168
        || entry_sp > limit - 16
        || load::<u32>(cpu + 60) & 0x500 != 0
        || load::<u32>(cpu + 352) != 0x1f80
        || load::<u32>(cpu + 364) != 0
    {
        return None;
    }
    let sp = entry_sp - 0xe8;
    if load::<u8>(map + ((sp - 0x80) >> 12)) != 0
        || load::<u8>(map + ((entry_sp + 15) >> 12)) != 0
        || load::<u32>(entry_sp) != QUERY_RETURN
    {
        return None;
    }
    let actor: u32 = load(entry_sp + 4);
    let query: u32 = load(entry_sp + 8);
    if !disjoint_range(actor, 0x18c, limit, sp) || !disjoint_range(query, 0x48, limit, sp) {
        return None;
    }
    let vtable: u32 = load(actor);
    if !disjoint_range(vtable, 0x218, limit, sp)
        || load::<u32>(vtable + 4) != 0xa81bd0
    {
        return None;
    }
    let owner: u32 = load(actor + 0x138);
    let kind: u32 = load(actor + 0x150);
    let target: u32 = load(vtable + 0x214);
    let mut second = actor + 0x40;
    let mut generation_return = 0;
    match (kind, target) {
        (2, 0xaa5870) if owner == 0 => {}
        (6, 0xaa1ee0) if mode & 2 != 0 && owner == 0 => {}
        (1, 0xaa6930) | (3, 0xaa4f70) if mode & 1 != 0 && owner != 0 => {
            if !disjoint_range(owner, 0x17c, limit, sp) {
                return None;
            }
            let generation = load::<u32>(owner + 0x178);
            if generation != load::<u32>(actor + 0x3c) {
                return None;
            }
            generation_return = 0xa320e8;
            if load::<u8>(entry_sp + 12) == 0 {
                if generation != load::<u32>(actor + 0x70) {
                    return None;
                }
                second = actor + 0x74;
                generation_return = 0xa821d8;
            }
        }
        _ => return None,
    }
    let pose: [f32; 12] = load(actor + 0x40);
    let second_pose: [f32; 12] = load(second);
    let top: u32 = load(cpu + 84);
    if top > 7 {
        return None;
    }
    let slot = (top + 7) & 7;
    let inner_slot = (top + 6) & 7;
    if load::<u16>(cpu + 92) & ((1 << slot) | (1 << inner_slot)) != 0 {
        return None;
    }
    let question: [u32; 18] = load(query);
    if !all_normal_or_zero(&pose) || !all_normal_or_zero(&second_pose)
        || ![question[6], question[7], question[15]]
            .map(f32::from_bits)
            .into_iter()
            .all(normal_or_zero)
    {
        return None;
    }

    let saved_ebp = load::<u32>(cpu + 20);
    let saved_esi = load::<u32>(cpu + 24);
    store(sp + 12, load(cpu + 12));
    store(sp + 8, saved_ebp);
    store(sp + 4, saved_esi);
    store(sp, load(cpu + 28));

    store(sp - 0x78, saved_esi);
    store(sp - 0x7c, actor);
    if generation_return != 0 {
        store(sp - 0x80, generation_return);
    }
    for (offset, word) in [
        (4, query),
        (8, TRANSFORM_ENTRY),
        (12, saved_esi),
        (16, actor),
        (20, query + 0x30),
        (24, 0xade5b4),
        (28, saved_ebp),
    ] {
        store(sp - offset, word);
    }
    for (i, word) in pose.into_iter().enumerate() {
        store(sp + 0xa0 + i as u32 * 4, second_pose[i].to_bits());
        store(sp + 0x70 + i as u32 * 4, word.to_bits());
    }
    for (i, word) in question.into_iter().enumerate() {
        let target = sp + 0x10 + i as u32 * 4;
        if i == 8 {
            unsafe {
                write_unaligned(with_exposed_provenance_mut(target as usize), word as u8);
            }
        } else {
            store(target, word);
        }
    }
    if clear_extended {
        store(cpu + 896 + 4 * slot, 0);
        store(cpu + 896 + 4 * inner_slot, 0);
    }
    pop_shadow(cpu, inner_slot, 1.0);
    pop_shadow(cpu, slot, f32::from_bits(question[15]));
    store(cpu + 224, pose[6].to_bits());
    store(cpu + 228, pose[7].to_bits());
    store(cpu + 232, 0);
    store(cpu + 236, 0);
    store(cpu, sp + 0x10);
    store(cpu + 4, question[16]);
    store(cpu + 8, question[17]);
    store(cpu + 12, kind);
    store(cpu + 16, sp);
    store(cpu + 24, query);
    store(cpu + 28, actor);
    store(cpu + 32, TRANSFORM_ENTRY);
    Flags::test(kind, false).apply(cpu);
    Some((sp, kind))
}

#[unsafe(no_mangle)]
pub extern "C" fn shape_pair(cpu: u32, limit: u32, map: u32, sites: u32) -> u32 {
    let clear_extended = load::<u32>(sites + 36) != 0;
    let mode = load::<u32>(sites + 40);
    let Some((sp, kind)) = prepare(cpu, limit, map, clear_extended, mode) else {
        return 0;
    };
    if shape_transform(cpu, limit, map, sites) == 0 {
        return TRANSFORM_ENTRY;
    }
    let next = shape_bounds_for_pair(cpu, limit, map, sites + 16, kind);
    if next != 0 {
        let counter = match kind {
            1 => Some(44),
            3 => Some(48),
            6 => Some(52),
            _ => None,
        };
        if let Some(offset) = counter {
            let address = sites + offset;
            store(address, load::<u32>(address).wrapping_add(1));
        }
    }
    match next {
        0 => 0xae128f,
        0xae1317 => {
            store(cpu, load::<u32>(cpu) & !0xff);
            store(cpu + 12, load(sp + 12));
            store(cpu + 16, sp + 0xf8);
            store(cpu + 20, load(sp + 8));
            store(cpu + 24, load(sp + 4));
            store(cpu + 28, load(sp));
            Flags {
                kind: 0x201,
                result: sp + 0xf8,
                left: sp + 0xec,
                right: 12,
            }
            .apply(cpu);
            store(cpu + 32, NEXT_ACTOR);
            NEXT_ACTOR
        }
        continuation => continuation,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn actor_shape_scan(cpu: u32, limit: u32, map: u32, sites: u32) -> u32 {
    let shape_sites = sites + 16 * core::mem::size_of::<u32>() as u32;
    let mut continuation = 0;
    for _ in 0..8 {
        match super::actor_filter(cpu, limit, map, sites) {
            0 => return continuation,
            FILTER_ENTRY => continuation = FILTER_ENTRY,
            0xacafc5 => {
                let sp = load::<u32>(cpu + 16) - 4;
                store(sp, QUERY_RETURN);
                store(cpu + 16, sp);
                store(cpu + 32, SHAPE_ENTRY);
                match shape_pair(cpu, limit, map, shape_sites) {
                    0 => return SHAPE_ENTRY,
                    NEXT_ACTOR => {
                        let sp: u32 = load(cpu + 16);
                        let scene: u32 = load(cpu + 28);
                        if scene < 0x10000
                            || scene > limit - 0x215fc
                            || load::<u8>(map + ((sp + 0x14) >> 12)) != 0
                            || load::<u8>(map + ((sp + 0x17) >> 12)) != 0
                        {
                            return NEXT_ACTOR;
                        }
                        let index = load::<u32>(sp + 0x14).wrapping_add(1);
                        let count = load::<u32>(scene + 0x215f8);
                        store(sp + 0x14, index);
                        store(cpu, index);
                        Flags::cmp(index, count).apply(cpu);
                        continuation = if index < count {
                            FILTER_ENTRY
                        } else {
                            0xacafe2
                        };
                        store(cpu + 32, continuation);
                        if continuation != FILTER_ENTRY {
                            return continuation;
                        }
                    }
                    next => return next,
                }
            }
            next => return next,
        }
    }
    continuation
}

#[unsafe(no_mangle)]
pub extern "C" fn actor_query_next(cpu: u32, limit: u32, map: u32, _: u32) -> u32 {
    let sp: u32 = load(cpu + 16);
    let scene: u32 = load(cpu + 28);
    let Some(list) = scene.checked_add(0x21624) else {
        return 0;
    };
    if limit < 0xc00000
        || sp < 0x10008
        || sp > limit - 0xf8
        || !disjoint_range(list, 8, limit, sp)
        || load::<u32>(cpu + 24) != list
        || load::<u32>(cpu + 364) != 0
        || load::<u32>(cpu + 60) & 0x100 != 0
        || load::<u8>(map + ((sp - 8) >> 12)) != 0
        || load::<u8>(map + ((sp + 0x13) >> 12)) != 0
    {
        return 0;
    }
    let begin: u32 = load(list);
    let end: u32 = load(list + 4);
    let Some(size) = end.checked_sub(begin) else {
        return 0;
    };
    if end > limit || size > i32::MAX as u32 {
        return 0;
    }
    let count = size >> 7;
    let mut index: u32 = load(cpu + 12);
    let mut continuation = 0;
    for _ in 0..8 {
        if index >= count {
            break;
        }
        let object = begin + index * 128;
        if !disjoint_range(object, 0x40, limit, sp) {
            break;
        }
        let flags = load::<u32>(object + 0x3c);
        store(sp - 4, index);
        store(sp - 8, 0xacae8c);
        store(cpu + 4, list);
        store(cpu + 20, object);
        if flags & 0x403 == 0 {
            store(cpu, flags);
            Flags::test(0, true).apply(cpu);
            continuation = 0xacaea4;
            break;
        }
        index += 1;
        store(cpu, count);
        store(cpu + 12, index);
        store(sp + 0x10, index);
        store(sp - 4, 0xacb151);
        Flags::cmp(index, count).apply(cpu);
        continuation = if index < count { 0xacae84 } else { 0xacb159 };
        if index == count {
            break;
        }
    }
    if continuation != 0 {
        store(cpu + 32, continuation);
    }
    continuation
}
