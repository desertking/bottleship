use super::{Flags, load, store};

type Vec3 = [f32; 3];
type Matrix = [f32; 12];

#[repr(C)]
#[derive(Clone, Copy)]
struct Sites {
    subtract_return: u32,
    rotate_return: u32,
    third_point_return: u32,
    continuation: u32,
}

fn difference(point: Vec3, m: &Matrix) -> Vec3 {
    [point[0] - m[9], point[1] - m[10], point[2] - m[11]]
}

fn rotate([x, y, z]: Vec3, m: &Matrix) -> (Vec3, [f32; 6]) {
    let x_first = x * m[0];
    let x_last = m[6] * z;
    let rx = (m[3] * y + x_last) + x_first;
    let ry = (m[1] * x + m[4] * y) + m[7] * z;
    let rz = (m[2] * x + m[5] * y) + m[8] * z;
    ([rx, ry, rz], [x_first, ry, rz, z, x_last, rx])
}

fn put_vec(address: u32, v: Vec3) {
    for (i, value) in v.into_iter().enumerate() {
        store(address + i as u32 * 4, value.to_bits());
    }
}

#[inline(always)]
fn all_ordinary(values: &[f32]) -> bool {
    let mut bad = 0u32;
    for value in values {
        let magnitude = value.to_bits() & 0x7fff_ffff;
        bad |= ((magnitude != 0) & ((magnitude < 0x0080_0000) | (magnitude > 1e15f32.to_bits()))) as u32;
    }
    bad == 0
}

#[unsafe(no_mangle)]
pub extern "C" fn shape_transform(cpu: u32, limit: u32, store_map: u32, site_table: u32) -> u32 {
    let sp: u32 = load(cpu + 16);
    let query: u32 = load(cpu + 24);
    if limit < 0x11000
        || sp < 0x1002c
        || sp > limit - 0xe0
        || query < 0x10000
        || query > limit - 0x58
        || (query < sp + 0xd0 && query + 0x3c > sp - 44)
        || load::<u8>(store_map + ((sp - 44) >> 12)) != 0
        || load::<u8>(store_map + ((sp + 0x4b) >> 12)) != 0
        || load::<u32>(cpu + 352) & !0x3f != 0x1f80
        || load::<u32>(cpu + 364) != 0
        || load::<u32>(cpu + 60) & 0x100 != 0
    {
        return 0;
    }
    let first: Matrix = load(sp + 0xa0);
    let second: Matrix = load(sp + 0x70);
    let point_a = load::<Vec3>(query);
    let point_b = load::<Vec3>(query + 0xc);
    let point_c = load::<Vec3>(query + 0x24);
    let direction = load::<Vec3>(query + 0x30);
    if !all_ordinary(&first) || !all_ordinary(&second) || !all_ordinary(&point_a)
        || !all_ordinary(&point_b) || !all_ordinary(&point_c) || !all_ordinary(&direction)
    {
        return 0;
    }
    let [a, b, c] = [
        difference(point_a, &first),
        difference(point_b, &second),
        difference(point_c, &second),
    ];
    let (p1, _) = rotate(a, &first);
    let (p2, _) = rotate(b, &second);
    let (p3, _) = rotate(c, &second);
    let (pv, xmm) = rotate(direction, &second);
    let sites: Sites = load(site_table);
    for (i, value) in [
        sites.subtract_return,
        sites.rotate_return,
        sp - 24,
        sp + 0x34,
        query,
        c[0].to_bits(),
        c[1].to_bits(),
        c[2].to_bits(),
        sites.continuation,
        query + 0x30,
        sp + 0x40,
    ]
    .into_iter()
    .enumerate()
    {
        store(sp - 44 + i as u32 * 4, value);
    }
    put_vec(sp + 0x10, p1);
    put_vec(sp + 0x1c, p2);
    put_vec(sp + 0x34, p3);
    put_vec(sp + 0x40, pv);
    store(cpu, sp + 0x40);
    store(cpu + 4, sp + 0x70);
    store(cpu + 8, sp + 0x94);
    store(cpu + 20, query + 0x24);
    store(cpu + 32, sites.continuation);
    Flags {
        kind: 0x201,
        result: sp - 12,
        left: sp - 24,
        right: 12,
    }
    .apply(cpu);
    for (i, value) in xmm.into_iter().enumerate() {
        let xmm_base = cpu + 224 + i as u32 * 16;
        store(xmm_base, value.to_bits());
        for rest in [4, 8, 12] {
            store(xmm_base + rest, 0);
        }
    }
    sites.continuation
}
