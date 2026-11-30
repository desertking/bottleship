#![no_std]

use core::ptr::{
    read_unaligned, with_exposed_provenance, with_exposed_provenance_mut, write_unaligned,
};
#[cfg(physx_shape_transform)]
mod shape_transform;
#[cfg(physx_shape_bounds)]
mod shape_bounds;
#[cfg(physx_shape_pair)]
mod shape_pair;

#[cfg(all(physx_shape_transform, physx_shape_bounds))]
#[unsafe(no_mangle)]
pub extern "C" fn shape_transform_bounds(cpu: u32, limit: u32, map: u32, sites: u32) -> u32 {
    let continuation = shape_transform::shape_transform(cpu, limit, map, sites);
    if continuation == 0 {
        return 0;
    }
    let bounds_sites = sites + 4 * core::mem::size_of::<u32>() as u32;
    let result = shape_bounds::shape_bounds(cpu, limit, map, bounds_sites);
    if result == 0 { continuation } else { result }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

fn load<T: Copy>(address: u32) -> T {
    unsafe { read_unaligned(with_exposed_provenance(address as usize)) }
}

fn store(address: u32, value: u32) {
    unsafe { write_unaligned(with_exposed_provenance_mut(address as usize), value) }
}

#[derive(Clone, Copy)]
struct Flags {
    kind: u32,
    result: u32,
    left: u32,
    right: u32,
}

impl Flags {
    fn cmp(left: u32, right: u32) -> Self {
        Self {
            kind: 0x203,
            result: left.wrapping_sub(right),
            left,
            right,
        }
    }

    fn test(value: u32, byte: bool) -> Self {
        Self {
            kind: if byte { 5 } else { 0x205 },
            result: value,
            left: 0,
            right: 0,
        }
    }

    fn apply(self, cpu: u32) {
        store(cpu + 36, self.kind);
        store(cpu + 40, self.result);
        store(cpu + 44, self.left);
        store(cpu + 48, self.right);
        store(cpu + 52, 0);
    }
}

#[derive(Clone, Copy)]
#[repr(C)]
struct Sites {
    index_return: u32,
    filter_return: u32,
    exclusion_return: u32,
    list_length_return: u32,
    list_item_return: u32,
    group_return: u32,
    group_mask_return: u32,
    flags_return: u32,
    actor_return: u32,
    actor_flags_return: u32,
    mode_one_return: u32,
    mode_two_return: u32,
    low_flags_return: u32,
    shape_call: u32,
    loop_head: u32,
    loop_end: u32,
}

struct Guest {
    limit: u32,
    sp: u32,
    occupied: u8,
    scratch: [u32; 8],
}

impl Guest {
    fn read<T: Copy>(&self, base: u32, offset: u32) -> Option<T> {
        let address = base.checked_add(offset)?;
        let end = address.checked_add(core::mem::size_of::<T>() as u32)?;
        if address < 0x10000
            || end > self.limit - 16
            || (address < self.sp + 24 && end > self.sp - 32)
        {
            return None;
        }
        Some(load(address))
    }

    fn push(&mut self, slot: usize, value: u32) {
        self.occupied |= 1 << slot;
        self.scratch[slot] = value;
    }

    fn commit(&self) {
        for slot in 0..self.scratch.len() {
            if self.occupied & (1 << slot) != 0 {
                store(self.sp - 4 * (slot as u32 + 1), self.scratch[slot]);
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Registers {
    eax: u32,
    ecx: u32,
    edx: u32,
    ebx: u32,
    esi: u32,
}

impl Registers {
    fn apply(self, cpu: u32) {
        store(cpu, self.eax);
        store(cpu + 4, self.ecx);
        store(cpu + 8, self.edx);
        store(cpu + 12, self.ebx);
        store(cpu + 24, self.esi);
    }
}

fn filter(
    guest: &mut Guest,
    r: &mut Registers,
    scene: u32,
    sites: Sites,
    ebp: u32,
) -> Option<bool> {
    let index = r.eax;
    let actor_slot = guest
        .read::<u32>(scene, 0x215d0)?
        .checked_add(index.checked_mul(4)?)?;
    r.edx = guest.read(actor_slot, 0)?;
    r.esi = guest.read(r.edx, 8)?;
    r.eax = actor_slot;
    let context: u32 = guest.read(scene, 0x21838)?;
    r.ecx = context;
    guest.push(0, r.esi);
    guest.push(1, sites.filter_return);
    guest.push(2, r.esi);
    if context != 0 {
        if context != r.esi {
            return None;
        }
        guest.push(3, r.ebx);
        return Some(false);
    }

    let mode: u32 = guest.read(scene, 0x48)?;
    if mode == 2 {
        let begin: u32 = guest.read(scene, 0x217bc)?;
        let end: u32 = guest.read(scene, 0x217c0)?;
        let length = ((end.wrapping_sub(begin) as i32) >> 3) as u32;
        if length > 64 {
            return None;
        }
        guest.push(0, r.esi);
        guest.push(1, sites.exclusion_return);
        guest.push(2, r.ebx);
        guest.push(3, ebp);
        guest.push(4, r.esi);
        guest.push(5, scene);
        guest.push(6, sites.list_length_return);
        r.ecx = scene.checked_add(0x217bc)?;
        for item in 0..length {
            let item_address = begin.checked_add(item * 8)?;
            let value = guest.read::<u32>(item_address, 0)?;
            guest.push(6, item);
            guest.push(7, sites.list_item_return);
            r.ecx = item;
            if value == r.esi {
                return Some(false);
            }
        }
    }

    let group = u32::from(guest.read::<u16>(r.esi, 0x158)?);
    let scene_group = u32::from(guest.read::<u16>(scene, 0xc6)?);
    let mask = load::<u32>(guest.sp + 0x18);
    guest.push(0, group);
    guest.push(1, scene_group);
    guest.push(2, sites.group_mask_return);
    r.edx = scene_group;
    r.ecx = mask;
    if scene_group != 0xffff {
        r.ecx = group;
        if group != 0xffff {
            let bits: u32 = guest.read(mask, 0x1b4 + scene_group * 4)?;
            guest.push(3, r.esi);
            if bits & (1 << (group & 31)) == 0 {
                return Some(false);
            }
        }
    }

    r.ecx = r.esi;
    let flags: u32 = guest.read(r.esi, 0x160)?;
    guest.push(0, sites.flags_return);
    if flags & 0x10 != 0 {
        return Some(false);
    }
    r.ecx = guest.read(r.esi, 0x38)?;
    let actor_flags: u32 = guest.read(r.ecx, 0x78)?;
    guest.push(0, sites.actor_flags_return);
    if actor_flags & 1 != 0 {
        return Some(false);
    }
    r.ebx = mode;
    r.ecx = r.esi;
    if mode == 1 {
        guest.push(0, sites.mode_one_return);
        if flags & 0x10000 != 0 {
            return Some(false);
        }
    }
    if mode == 2 {
        guest.push(0, sites.mode_two_return);
        if flags & 0x80000 != 0 {
            return Some(false);
        }
    }
    guest.push(0, sites.low_flags_return);
    if flags & 7 != 0 {
        return Some(false);
    }
    Some(true)
}

#[unsafe(no_mangle)]
pub extern "C" fn actor_filter(cpu: u32, limit: u32, store_map: u32, site_table: u32) -> u32 {
    let sp: u32 = load(cpu + 16);
    if limit < 0x11000
        || sp < 0x10020
        || sp > limit - 48
        || load::<u8>(store_map + ((sp - 32) >> 12)) != 0
        || load::<u8>(store_map + ((sp + 27) >> 12)) != 0
        || load::<u32>(cpu + 364) != 0
        || load::<u32>(cpu + 60) & 0x100 != 0
    {
        return 0;
    }
    let mut guest = Guest {
        limit,
        sp,
        occupied: 0,
        scratch: [0; 8],
    };
    let mut regs = Registers {
        eax: load(cpu),
        ecx: load(cpu + 4),
        edx: load(cpu + 8),
        ebx: load(cpu + 12),
        esi: load(cpu + 24),
    };
    let original_counter: u32 = load(sp + 0x14);
    if regs.eax != original_counter {
        return 0;
    }

    let sites: Sites = load(site_table);
    let scene = load(cpu + 28);
    let Some(count) = guest.read::<u32>(scene, 0x215f8) else {
        return 0;
    };
    if regs.eax >= count {
        return 0;
    }
    let Some(accepted) = filter(&mut guest, &mut regs, scene, sites, load(cpu + 20)) else {
        return 0;
    };
    let mut flags;
    let next;
    if accepted {
        let Some(scene_flag) = guest.read::<u8>(scene, 0x2161c) else {
            return 0;
        };
        let Some(shape_flags) = guest.read::<u32>(regs.esi, 0x160) else {
            return 0;
        };
        if scene_flag != 0 {
            flags = Flags {
                kind: 3,
                result: scene_flag.into(),
                left: scene_flag.into(),
                right: 0,
            };
            regs.eax = 1;
        } else {
            let Some(config) = guest.read::<u32>(scene, 0xb0) else {
                return 0;
            };
            flags = Flags::test(config & 0x20000, false);
            regs.eax = 1;
            if config & 0x20000 == 0 {
                regs.eax = shape_flags & !0xff;
                flags = Flags::test(0, true);
            }
        }
        regs.edx = sp + 0x1c;
        guest.push(0, regs.eax);
        guest.push(1, regs.edx);
        guest.push(2, regs.esi);
        store(cpu + 16, sp - 12);
        next = sites.shape_call;
    } else {
        regs.eax = original_counter.wrapping_add(1);
        store(sp + 0x14, regs.eax);
        flags = Flags::cmp(regs.eax, count);
        next = if regs.eax < count {
            sites.loop_head
        } else {
            sites.loop_end
        };
    }

    guest.commit();
    regs.apply(cpu);
    flags.apply(cpu);
    store(cpu + 32, next);
    next
}
