#[inline(always)]
fn f_1000c440(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[0] = c.r[1];
                { let x = c.r[1]; let y = c.r[1]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[1] = r;
                }
                { let a = c.r[0]; c.wr32(a, c.r[1]); }
                { let a = c.r[0].wrapping_add(4u32); c.wr32(a, c.r[1]); }
                { let a = c.r[0].wrapping_add(8u32); c.wr32(a, c.r[1]); }
                c.ret(0); return;
    c.bad = true;
}

#[inline(always)]
fn f_1000d3c0(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[2] = c.srd32(c.r[4].wrapping_add(8u32));
                c.r[0] = c.r[1];
                c.r[1] = c.srd32(c.r[4].wrapping_add(4u32));
                { let a = c.r[0]; c.wr32(a, c.r[1]); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(12u32));
                { let a = c.r[0].wrapping_add(4u32); c.wr32(a, c.r[2]); }
                { let a = c.r[0].wrapping_add(8u32); c.wr32(a, c.r[1]); }
                c.ret(12); return;
    c.bad = true;
}

#[inline(always)]
fn f_1000d9b0(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(8u32));
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_10010900(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[0] = c.srd32(c.r[4].wrapping_add(8u32));
                { let v = (c.rdf32(c.r[1].wrapping_add(32u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(28u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(24u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (c.rdf32(c.r[0])) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let a = c.x[bb + 3]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_10010d40(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[0] = c.srd32(c.r[4].wrapping_add(8u32));
                { let v = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[0])) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_10010d70(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let x = c.r[4]; let y = 12u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                c.r[0] = c.srd32(c.r[4].wrapping_add(20u32));
                { let v = (c.rdf32(c.r[1].wrapping_add(24u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[0])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(0u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[1].wrapping_add(28u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(4u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[1].wrapping_add(32u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                c.r[0] = c.srd32(c.r[4].wrapping_add(16u32));
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(44u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(4u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(40u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(0u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[1].wrapping_add(36u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                { let x = c.r[4]; let y = 12u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_100192b0(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_100192e0(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let v = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[0])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.ret(4); return;
    c.bad = true;
}

#[inline(always)]
fn f_10019300(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[0] = c.srd32(c.r[4].wrapping_add(8u32));
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[0])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a - b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[0].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                c.r[0] = c.srd32(c.r[4].wrapping_add(4u32));
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_1001a110(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = c.x[bb + 2]; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 1]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 0]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.arith(fsqrt(c.x[bb + 3])); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let v = c.x[bb + 3]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.ret(0); return;
    c.bad = true;
}

#[inline(always)]
fn f_1003c640(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l1003c654: {
    'l1003c64a: {
                c.r[1] = c.rd32(269685376u32);
                { let x = c.r[1]; let y = c.r[1]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                if c.zf() { break 'l1003c654; }
    } // 0x1003c64a
                c.r[2] = c.srd32(c.r[4].wrapping_add(4u32));
                c.r[0] = c.rd32(c.r[1]);
                { let v = c.r[2]; c.push(v); }
                c.bad = true; return;
    } // 0x1003c654
                c.ret(4); return;
    c.bad = true;
}

#[inline(always)]
fn f_1005dd50(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(8u32));
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = c.x[bb + 2]; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 1]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 0]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.arith(fsqrt(c.x[bb + 3])); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let v = c.x[bb + 3]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(0u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(0u32)))) as f64; let b = b_; { let v = c.arith(a / b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(0u32)))) as f64; let b = b_; { let v = c.arith(a / b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(0u32)))) as f64; let b = b_; { let v = c.arith(a / b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.pop(); c.r[1] = v; }
                c.ret(4); return;
    c.bad = true;
}

#[inline(always)]
fn f_10063910(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let x = c.r[4]; let y = 12u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(16u32));
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(0u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(4u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(4u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(0u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[1])) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[0]; c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                { let x = c.r[4]; let y = 12u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(8); return;
    c.bad = true;
}

#[inline(always)]
fn f_1007d520(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l1007d600: {
    'l1007d5f7: {
    'l1007d5ca: {
    'l1007d5bf: {
    'l1007d53a: {
    'l1007d531: {
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = c.r[4]; let y = 16u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                { let v = (c.rdf32(c.r[1])) as f64; c.fcmp(c.x[bb + 0], v); }
                { let v = c.r[6]; c.push(v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007d53a; }
    } // 0x1007d531
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[6] = v; }
                { let x = c.r[4]; let y = 16u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(12); return;
    } // 0x1007d53a
                c.r[2] = c.srd32(c.r[4].wrapping_add(24u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[2].wrapping_add(12u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.r[6] = c.srd32(c.r[4].wrapping_add(32u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = c.r[7]; c.push(v); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[2].wrapping_add(16u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                c.r[0] = c.r[6];
                c.r[7] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(8u32); c.swr32(a, c.r[7]); }
                { let v = c.x[bb + 1]; let a = c.r[4].wrapping_add(12u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.r[7] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[2].wrapping_add(20u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let v = c.x[bb + 1]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[2])) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(12u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.r[4].wrapping_add(12u32); c.swr32(a, c.r[7]); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = c.pop(); c.r[7] = v; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(12u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.r[4].wrapping_add(12u32); c.swr32(a, c.r[0]); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 1]; { let v = b_; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } { let v = a; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[6])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[2].wrapping_add(16u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(12u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[2].wrapping_add(20u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(4u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[2].wrapping_add(12u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007d5ca; }
    } // 0x1007d5bf
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[6] = v; }
                { let x = c.r[4]; let y = 16u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(12); return;
    } // 0x1007d5ca
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(8u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(4u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[2])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(12u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(269503396u32)) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = -c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                c.fcmp(c.x[bb + 2], c.x[bb + 1]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007d600; }
    } // 0x1007d5f7
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[6] = v; }
                { let x = c.r[4]; let y = 16u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(12); return;
    } // 0x1007d600
                c.r[2] = c.srd32(c.r[4].wrapping_add(28u32));
                { let a = c.r[1]; c.wr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[6]);
                { let x = c.r[1]; let y = 4u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[1] = r;
                }
                { let a = c.r[1]; c.wr32(a, c.r[0]); }
                c.r[2] = c.rd32(c.r[6].wrapping_add(4u32));
                { let a = c.r[1].wrapping_add(4u32); c.wr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[6].wrapping_add(8u32));
                { let a = c.r[1].wrapping_add(8u32); c.wr32(a, c.r[0]); }
                c.r[0] = (c.r[0] & 0xffffff00) | ((1u32) & 0xff);
                { let v = c.pop(); c.r[6] = v; }
                { let x = c.r[4]; let y = 16u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(12); return;
    c.bad = true;
}

#[inline(never)]
fn f_1007d8e0(c0: &mut S, bb: usize) { let mut cs = *c0; b_1007d8e0(&mut cs, bb); *c0 = cs; }
#[inline(always)]
fn b_1007d8e0(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l1007dcb3: {
    'l1007dca4: {
    'l1007dc90: {
    'l1007dc6f: {
    'l1007dc50: {
    'l1007dc31: {
    'l1007da09: {
    'l1007d9fa: {
    'l1007d9b4: {
    'l1007d9a3: {
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                { let v = c.r[3]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.r[6] = c.srd32(c.r[4].wrapping_add(172u32));
                { let v = c.r[7]; c.push(v); }
                c.r[7] = c.srd32(c.r[4].wrapping_add(184u32));
                c.r[0] = c.r[4].wrapping_add(40u32);
                { let v = c.r[0]; c.push(v); }
                { let a = c.r[4].wrapping_add(40u32); c.swr32(a, c.r[1]); }
                { let v = c.r[6]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(148u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[7];
                { let a = c.r[4].wrapping_add(32u32); c.swr32(a, 0u32); }
                { let a = c.r[4].wrapping_add(36u32); c.swr32(a, 0u32); }
                { let a = c.r[4].wrapping_add(40u32); c.swr32(a, 0u32); }
                c.push(0x1007d929); f_1000d9b0(c, bb + 0); if c.bad { return; }
                c.r[5] = c.srd32(c.r[4].wrapping_add(184u32));
                { let v = c.r[0]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(112u32);
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(144u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[5];
                c.push(0x1007d946); f_1000d9b0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007d94d); f_10019300(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007d954); f_1005dd50(c, bb + 0); if c.bad { return; }
                c.r[1] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(20u32); c.swr32(a, c.r[1]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(24u32); c.swr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let v = c.r[6]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(24u32);
                { let a = c.r[4].wrapping_add(32u32); c.swr32(a, c.r[0]); }
                c.push(0x1007d972); f_100192e0(c, bb + 0); if c.bad { return; }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(168u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(24u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                c.r[3] = c.r[1].wrapping_add(12u32);
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[3])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007d9b4; }
    } // 0x1007d9a3
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(20); return;
    } // 0x1007d9b4
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(172u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(24u32);
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(36u32); c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007d9c9); f_100192e0(c, bb + 0); if c.bad { return; }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.r[1] = c.srd32(c.r[4].wrapping_add(36u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(24u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[3])) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a / b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(52u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[1])) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007da09; }
    } // 0x1007d9fa
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(20); return;
    } // 0x1007da09
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[2] = c.r[4].wrapping_add(128u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6])) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(44u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(48u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(112u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[6];
                { let a = c.r[4].wrapping_add(68u32); c.swr32(a, 0u32); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(56u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.r[4].wrapping_add(72u32); c.swr32(a, 0u32); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.r[4].wrapping_add(76u32); c.swr32(a, 0u32); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(60u32); c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007da5a); f_1000d9b0(c, bb + 0); if c.bad { return; }
                { let v = c.r[0]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(148u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(52u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(168u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[5];
                c.push(0x1007da77); f_1000d9b0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007da7e); f_10019300(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007da85); f_1005dd50(c, bb + 0); if c.bad { return; }
                c.r[2] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(56u32); c.swr32(a, c.r[2]); }
                c.r[1] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(60u32); c.swr32(a, c.r[1]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(8u32));
                c.r[0] = c.r[4].wrapping_add(40u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(60u32);
                { let a = c.r[4].wrapping_add(68u32); c.swr32(a, c.r[2]); }
                c.push(0x1007daa7); f_100192e0(c, bb + 0); if c.bad { return; }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(68u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(52u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007dad7); f_1000d3c0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[4].wrapping_add(72u32);
                c.push(0x1007dae0); f_1000c440(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[4].wrapping_add(152u32);
                { let v = c.r[1]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(44u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(136u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[5];
                c.push(0x1007dafc); f_1000d9b0(c, bb + 0); if c.bad { return; }
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(112u32);
                { let v = c.r[1]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(52u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(156u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007db16); f_1000d9b0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007db1d); f_10019300(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007db24); f_1005dd50(c, bb + 0); if c.bad { return; }
                c.r[1] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(72u32); c.swr32(a, c.r[1]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(4u32));
                c.r[1] = c.r[4].wrapping_add(40u32);
                { let a = c.r[4].wrapping_add(76u32); c.swr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(76u32);
                { let a = c.r[4].wrapping_add(84u32); c.swr32(a, c.r[0]); }
                c.push(0x1007db46); f_100192e0(c, bb + 0); if c.bad { return; }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(84u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(52u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7])) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007db75); f_1000d3c0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[4].wrapping_add(88u32);
                c.push(0x1007db7e); f_1000c440(c, bb + 0); if c.bad { return; }
                c.r[2] = c.r[4].wrapping_add(152u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(44u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(136u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007db9a); f_1000d9b0(c, bb + 0); if c.bad { return; }
                { let v = c.r[0]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(112u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(52u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(156u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[6];
                c.push(0x1007dbb4); f_1000d9b0(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007dbbb); f_10019300(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007dbc2); f_1005dd50(c, bb + 0); if c.bad { return; }
                c.r[2] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(88u32); c.swr32(a, c.r[2]); }
                c.r[1] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(92u32); c.swr32(a, c.r[1]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(8u32));
                c.r[0] = c.r[4].wrapping_add(40u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(92u32);
                { let a = c.r[4].wrapping_add(100u32); c.swr32(a, c.r[2]); }
                c.push(0x1007dbe4); f_100192e0(c, bb + 0); if c.bad { return; }
                { let v = -c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(52u32));
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(100u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(156u32);
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[3];
                c.push(0x1007dbfe); f_100192b0(c, bb + 0); if c.bad { return; }
                c.r[3] = c.srd32(c.r[4].wrapping_add(168u32));
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(120u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[3];
                c.push(0x1007dc12); f_10010d40(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[4].wrapping_add(116u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(60u32);
                c.push(0x1007dc20); f_100192e0(c, bb + 0); if c.bad { return; }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(68u32)))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007dc90; }
    } // 0x1007dc31
                c.r[2] = c.r[4].wrapping_add(116u32);
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(76u32);
                c.push(0x1007dc3f); f_100192e0(c, bb + 0); if c.bad { return; }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(84u32)))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007dc90; }
    } // 0x1007dc50
                c.r[0] = c.r[4].wrapping_add(116u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(92u32);
                c.push(0x1007dc5e); f_100192e0(c, bb + 0); if c.bad { return; }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(100u32)))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007dc90; }
    } // 0x1007dc6f
                c.r[2] = c.srd32(c.r[4].wrapping_add(52u32));
                c.r[1] = c.r[4].wrapping_add(20u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(40u32));
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                c.push(0x1007dc83); f_1007d520(c, bb + 0); if c.bad { return; }
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(20); return;
    } // 0x1007dc90
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(172u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007dcb3; }
    } // 0x1007dca4
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(20); return;
    } // 0x1007dcb3
                c.r[0] = c.srd32(c.r[4].wrapping_add(36u32));
                c.r[1] = c.srd32(c.r[4].wrapping_add(172u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(100u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(36u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                { let v = c.r[7]; c.push(v); }
                c.push(0x1007dcd2); { let mut t = *c; f_1007dd40(&mut t, bb + 0); *c = t; } if c.bad { return; }
                c.r[1] = c.srd32(c.r[4].wrapping_add(36u32));
                { let v = c.r[1]; c.push(v); }
                c.r[2] = (c.r[2] & 0xffffff00) | (((c.r[0] & 0xff)) & 0xff);
                c.r[0] = c.srd32(c.r[4].wrapping_add(176u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(68u32);
                { let v = c.r[1]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(36u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                { let a = c.r[4].wrapping_add(47u32); c.swr8(a, (c.r[2] & 0xff)); }
                c.push(0x1007dcf7); { let mut t = *c; f_1007dd40(&mut t, bb + 0); *c = t; } if c.bad { return; }
                c.r[1] = c.srd32(c.r[4].wrapping_add(36u32));
                c.r[2] = c.srd32(c.r[4].wrapping_add(172u32));
                { let x = c.r[3]; let y = c.r[3]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[3] = r;
                }
                c.r[3] = (c.r[3] & 0xffffff00) | ((c.rd8(c.r[4].wrapping_add(19u32))) & 0xff);
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(80u32);
                c.r[2] = c.r[4].wrapping_add(28u32);
                { let x = c.r[3]; let y = c.r[0]; let r = (x | y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[3] = r;
                }
                c.r[0] = c.srd32(c.r[4].wrapping_add(176u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[7]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                c.push(0x1007dd25); { let mut t = *c; f_1007dd40(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = c.r[3]; let y = c.r[0]; let r = (x | y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[3] = r;
                }
                c.r[0] = (c.r[0] & 0xffffff00) | (((c.r[3] & 0xff)) & 0xff);
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 148u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(20); return;
    c.bad = true;
}

#[inline(never)]
fn f_1007dd40(c0: &mut S, bb: usize) { let mut cs = *c0; b_1007dd40(&mut cs, bb); *c0 = cs; }
#[inline(always)]
fn b_1007dd40(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l1007e2e9: {
    'l1007e2c2: {
    'l1007e2b3: {
    'l1007e29f: {
    'l1007e299: {
    'l1007e26c: {
    'l1007e259: {
    'l1007e1fe: {
    'l1007e1ef: {
    'l1007e1c2: {
    'l1007e1b2: {
    'l1007e1a1: {
    'l1007e192: {
    'l1007e11b: {
    'l1007e10c: {
    'l1007e0f8: {
    'l1007e0f4: {
    'l1007e0e8: {
    'l1007e0bb: {
    'l1007e0a8: {
    'l1007e04f: {
    'l1007e040: {
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                { let v = c.r[3]; c.push(v); }
                c.r[3] = c.srd32(c.r[4].wrapping_add(196u32));
                { let v = c.r[5]; c.push(v); }
                c.r[5] = c.srd32(c.r[4].wrapping_add(204u32));
                { let v = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[6]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.r[7]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(20u32);
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(20u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(24u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(28u32); c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007dd7e); f_1001a110(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a / b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                c.r[0] = c.srd32(c.r[4].wrapping_add(220u32));
                c.r[1] = c.rd32(c.r[0]);
                c.r[2] = c.rd32(c.r[0].wrapping_add(4u32));
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(144u32); c.swr32(a, c.r[1]); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(216u32));
                { let a = c.r[4].wrapping_add(152u32); c.swr32(a, c.r[0]); }
                { let a = c.r[4].wrapping_add(148u32); c.swr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1]);
                c.r[0] = c.rd32(c.r[1].wrapping_add(4u32));
                c.r[1] = c.rd32(c.r[1].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(176u32); c.swr32(a, c.r[1]); }
                c.r[1] = c.rd32(269684304u32);
                { let a = c.r[4].wrapping_add(172u32); c.swr32(a, c.r[0]); }
                c.r[0] = c.r[1];
                { let x = c.r[0]; let y = 63u32; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[0] = r;
                }
                { let x = c.r[1]; let r = x.wrapping_add(1); c.flags(K_INC, 4, r, x, 0); c.r[1] = r; }
                { let a = 269684304u32; c.wr32(a, c.r[1]); }
                { let a = c.r[4].wrapping_add(168u32); c.swr32(a, c.r[2]); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(168u32));
                c.r[2] = c.r[0].wrapping_add(c.r[0].wrapping_mul(8));
                c.r[0] = c.srd32(c.r[4].wrapping_add(144u32));
                c.r[6] = c.r[2].wrapping_mul(4).wrapping_add(269706848u32);
                c.r[2] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[7] = c.r[4].wrapping_add(96u32);
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(24u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a / b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; let a = c.r[4].wrapping_add(72u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.r[6].wrapping_add(8u32); c.wr32(a, c.r[1]); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a / b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                c.r[1] = c.srd32(c.r[4].wrapping_add(172u32));
                { let a = c.r[6]; c.wr32(a, c.r[0]); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(72u32));
                { let a = c.r[6].wrapping_add(20u32); c.wr32(a, c.r[1]); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(176u32));
                { let a = c.r[6].wrapping_add(12u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.srd32(c.r[4].wrapping_add(152u32));
                { let a = c.r[6].wrapping_add(16u32); c.wr32(a, c.r[0]); }
                { let a = c.r[6].wrapping_add(32u32); c.wr32(a, c.r[1]); }
                { let a = c.r[6].wrapping_add(24u32); c.wr32(a, c.r[2]); }
                c.r[1] = 9u32;
                { let v = c.x[bb + 2]; let a = c.r[4].wrapping_add(76u32); c.swr32(a, (v as f32).to_bits()); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(76u32));
                { let v = c.x[bb + 1]; let a = c.r[6].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let a = c.r[6].wrapping_add(28u32); c.wr32(a, c.r[0]); }
                c.rep_movsd();
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[6] = c.srd32(c.r[4].wrapping_add(224u32));
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[6])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(32u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007de81); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(128u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[1]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(24u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(132u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(132u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(68u32);
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007def3); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (c.rdf32(c.r[6].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[1]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[6].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (c.rdf32(c.r[6])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(80u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[6].wrapping_add(12u32))) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007df19); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(76u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[1]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(80u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(80u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(32u32);
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[3])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007df42); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(128u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[1]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(24u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(128u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(116u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(132u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(192u32);
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007dfb7); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(188u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[1]; c.push(v); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(68u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(192u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(68u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                { let v = c.r[1]; c.push(v); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(192u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[1] = c.r[4].wrapping_add(32u32);
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(68u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4]; c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1007dfed); f_1000d3c0(c, bb + 0); if c.bad { return; }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(60u32));
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.r[2] = c.srd32(c.r[4].wrapping_add(56u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(64u32));
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.r[4].wrapping_add(36u32); c.swr32(a, c.r[0]); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(24u32));
                { let a = c.r[4].wrapping_add(48u32); c.swr32(a, c.r[0]); }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.r[4].wrapping_add(32u32); c.swr32(a, c.r[2]); }
                c.r[2] = c.srd32(c.r[4].wrapping_add(20u32));
                { let a = c.r[4].wrapping_add(40u32); c.swr32(a, c.r[1]); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(28u32));
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let a = c.r[4].wrapping_add(44u32); c.swr32(a, c.r[2]); }
                { let a = c.r[4].wrapping_add(52u32); c.swr32(a, c.r[1]); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 64u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e04f; }
    } // 0x1007e040
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e04f
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(28u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(64u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(20u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(56u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(228u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(228u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = c.x[bb + 1]; let a = c.r[4].wrapping_add(80u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(64u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(64u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(56u32)))) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(56u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(80u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(269503400u32)) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a - b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(2 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e0bb; }
    } // 0x1007e0a8
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e0bb
                { let v = c.arith(fsqrt(c.x[bb + 1])); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 0]; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(b - a); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 2]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a / b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 3]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = -c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a / b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e0f4; }
    } // 0x1007e0e8
                c.r[2] = c.srd32(c.r[4].wrapping_add(16u32));
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.r[4].wrapping_add(16u32); c.swr32(a, c.r[2]); }
                break 'l1007e0f8;
    } // 0x1007e0f4
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
    } // 0x1007e0f8
                c.r[0] = c.srd32(c.r[4].wrapping_add(232u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[0])) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007e11b; }
    } // 0x1007e10c
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e11b
                c.r[7] = c.srd32(c.r[4].wrapping_add(16u32));
                { let v = c.r[7]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(72u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(52u32);
                c.push(0x1007e12e); f_100192b0(c, bb + 0); if c.bad { return; }
                { let v = c.r[0]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(88u32);
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(40u32);
                c.push(0x1007e13d); f_10010d40(c, bb + 0); if c.bad { return; }
                { let v = (c.rdf32(c.r[3])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.r[4].wrapping_add(132u32); c.swr32(a, 0u32); }
                { let v = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.r[4].wrapping_add(136u32); c.swr32(a, 0u32); }
                { let a = c.x[bb + 1]; let b_ = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.r[4].wrapping_add(140u32); c.swr32(a, 0u32); }
                { let v = (c.rdf32(c.r[3].wrapping_add(8u32))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 2]; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 1]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 0]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 4]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a * b); c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); } }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a + b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.arith(fsqrt(c.x[bb + 3])); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let v = c.x[bb + 3]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(88u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e1a1; }
    } // 0x1007e192
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e1a1
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(88u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007e1c2; }
    } // 0x1007e1b2
                c.r[0] = c.srd32(c.r[4].wrapping_add(88u32));
                { let a = c.r[4].wrapping_add(136u32); c.swr32(a, c.r[0]); }
                break 'l1007e2e9;
    } // 0x1007e1c2
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(48u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(48u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(52u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(52u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(44u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(44u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 64u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e1fe; }
    } // 0x1007e1ef
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e1fe
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(48u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(52u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(44u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; let b = b_; { let v = c.arith(a * b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(36u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(40u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(32u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 3]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(80u32)))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = (c.rdf32(269503400u32)) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a - b); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } }
                { let v = (c.rdf32(269501576u32)) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(2 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e26c; }
    } // 0x1007e259
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e26c
                { let v = c.arith(fsqrt(c.x[bb + 1])); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a + b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let v = c.x[bb + 0]; c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(b - a); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 2]; c.x[bb + 4] = v; c.wm |= 1 << (bb + 4); }
                { let a = c.x[bb + 3]; let b_ = c.x[bb + 4]; let b = b_; { let v = c.arith(a / b); c.x[bb + 3] = v; c.wm |= 1 << (bb + 3); } }
                { let v = c.x[bb + 3]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = -c.x[bb + 2]; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 1]; let b = b_; { let v = c.arith(a - b); c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } }
                { let a = c.x[bb + 2]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 2] = v; c.wm |= 1 << (bb + 2); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let a = c.x[bb + 0]; let b_ = c.x[bb + 2]; let b = b_; { let v = c.arith(a / b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 1]; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1007e29f; }
    } // 0x1007e299
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(16u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x1007e29f
                c.r[1] = c.srd32(c.r[4].wrapping_add(232u32));
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(16u32); c.swr32(a, (v as f32).to_bits()); }
                { let v = (c.rdf32(c.r[1])) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1007e2c2; }
    } // 0x1007e2b3
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    } // 0x1007e2c2
                c.r[7] = c.srd32(c.r[4].wrapping_add(16u32));
                { let v = c.r[7]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(72u32);
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(40u32);
                c.push(0x1007e2d5); f_10063910(c, bb + 0); if c.bad { return; }
                c.r[1] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(84u32); c.swr32(a, c.r[1]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(88u32); c.swr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(92u32); c.swr32(a, c.r[0]); }
    } // 0x1007e2e9
                c.r[1] = c.r[4].wrapping_add(68u32);
                { let v = c.r[1]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(136u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(28u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(96u32);
                c.push(0x1007e304); f_1000d9b0(c, bb + 0); if c.bad { return; }
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(200u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(108u32);
                c.push(0x1007e316); f_1007e340(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007e31d); f_10010900(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007e324); f_1005dd50(c, bb + 0); if c.bad { return; }
                c.r[1] = c.srd32(c.r[4].wrapping_add(232u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[7]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.push(0x1007e333); f_1007d520(c, bb + 0); if c.bad { return; }
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 188u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(28); return;
    c.bad = true;
}

#[inline(always)]
fn f_1007e340(c: &mut S, bb: usize) {
    if c.enter() { return; }
                c.r[2] = c.rd32(269684304u32);
                c.r[0] = c.r[2];
                { let x = c.r[0]; let y = 63u32; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[0] = r;
                }
                { let x = c.r[2]; let r = x.wrapping_add(1); c.flags(K_INC, 4, r, x, 0); c.r[2] = r; }
                { let a = 269684304u32; c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1]);
                c.r[0] = c.r[0].wrapping_add(c.r[0].wrapping_mul(8));
                c.r[0] = c.r[0].wrapping_mul(4).wrapping_add(269706848u32);
                { let a = c.r[0]; c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(12u32));
                { let a = c.r[0].wrapping_add(4u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(24u32));
                { let a = c.r[0].wrapping_add(8u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(4u32));
                { let a = c.r[0].wrapping_add(12u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(16u32));
                { let a = c.r[0].wrapping_add(16u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(28u32));
                { let a = c.r[0].wrapping_add(20u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(8u32));
                { let a = c.r[0].wrapping_add(24u32); c.wr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[1].wrapping_add(20u32));
                { let a = c.r[0].wrapping_add(28u32); c.wr32(a, c.r[2]); }
                c.r[1] = c.rd32(c.r[1].wrapping_add(32u32));
                { let a = c.r[0].wrapping_add(32u32); c.wr32(a, c.r[1]); }
                c.ret(0); return;
    c.bad = true;
}

#[inline(never)]
fn f_1007fc50(c0: &mut S, bb: usize) { let mut cs = *c0; b_1007fc50(&mut cs, bb); *c0 = cs; }
#[inline(always)]
fn b_1007fc50(c: &mut S, bb: usize) {
    if c.enter() { return; }
    let mut pc: u32 = 0x1007fc50;
    loop {
        match pc {
            0x1007fc50 => {
                { let x = c.r[4]; let y = 116u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                { let v = c.r[3]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                c.r[5] = c.srd32(c.r[4].wrapping_add(148u32));
                { let v = c.r[6]; c.push(v); }
                c.r[6] = c.srd32(c.r[4].wrapping_add(132u32));
                { let v = (c.rdf32(c.r[6].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.r[7]; c.push(v); }
                { let v = (c.rdf32(c.r[5].wrapping_add(12u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                c.r[7] = c.r[1];
                { let a = c.r[4].wrapping_add(32u32); c.swr32(a, c.r[7]); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fc7d; continue; }
                pc = 0x1007fc78; continue;
            }
            0x1007fc78 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fc80; continue;
            }
            0x1007fc7d => {
                { let v = (c.rdf32(c.r[5].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fc80; continue;
            }
            0x1007fc80 => {
                { let v = (c.rdf32(c.r[6])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fc90; continue; }
                pc = 0x1007fc8c; continue;
            }
            0x1007fc8c => {
                { let v = (c.rdf32(c.r[6])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fc93; continue;
            }
            0x1007fc90 => {
                { let v = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fc93; continue;
            }
            0x1007fc93 => {
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fd0e; continue; }
                pc = 0x1007fca0; continue;
            }
            0x1007fca0 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[5].wrapping_add(16u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fcb2; continue; }
                pc = 0x1007fcad; continue;
            }
            0x1007fcad => {
                { let v = (c.rdf32(c.r[6].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fcb5; continue;
            }
            0x1007fcb2 => {
                { let v = (c.rdf32(c.r[5].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fcb5; continue;
            }
            0x1007fcb5 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fcc7; continue; }
                pc = 0x1007fcc2; continue;
            }
            0x1007fcc2 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fcca; continue;
            }
            0x1007fcc7 => {
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fcca; continue;
            }
            0x1007fcca => {
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fd0e; continue; }
                pc = 0x1007fcd7; continue;
            }
            0x1007fcd7 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[5].wrapping_add(20u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fce9; continue; }
                pc = 0x1007fce4; continue;
            }
            0x1007fce4 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fcec; continue;
            }
            0x1007fce9 => {
                { let v = (c.rdf32(c.r[5].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                pc = 0x1007fcec; continue;
            }
            0x1007fcec => {
                { let v = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fcfe; continue; }
                pc = 0x1007fcf9; continue;
            }
            0x1007fcf9 => {
                { let v = (c.rdf32(c.r[6].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fd01; continue;
            }
            0x1007fcfe => {
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                pc = 0x1007fd01; continue;
            }
            0x1007fd01 => {
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fd1a; continue; }
                pc = 0x1007fd0e; continue;
            }
            0x1007fd0e => {
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 116u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(24); return;
            }
            0x1007fd1a => {
                c.r[0] = c.rd32(c.r[5].wrapping_add(36u32));
                { let x = c.r[0]; let y = c.r[0]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                { let a = c.r[4].wrapping_add(19u32); c.swr8(a, 0u32); }
                if c.zf() { pc = 0x1007fd33; continue; }
                pc = 0x1007fd26; continue;
            }
            0x1007fd26 => {
                c.r[1] = c.rd32(c.r[5].wrapping_add(40u32));
                { let x = c.r[1]; let y = c.r[0]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[1] = r;
                }
                { let x = c.r[1]; let y = 4294967292u32; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                if !c.zf() { pc = 0x1007fda2; continue; }
                pc = 0x1007fd33; continue;
            }
            0x1007fd33 => {
                c.r[0] = c.rd32(c.r[5].wrapping_add(24u32));
                { let x = c.r[0]; let y = c.r[0]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                c.r[3] = c.srd32(c.r[4].wrapping_add(152u32));
                if c.zf() { pc = 0x1007fd67; continue; }
                pc = 0x1007fd41; continue;
            }
            0x1007fd41 => {
                c.r[2] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[1] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(148u32));
                { let v = c.r[3]; c.push(v); }
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007fd63); { let mut t = *c; f_1007fc50(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let a = c.r[4].wrapping_add(19u32); c.swr8(a, (c.r[0] & 0xff)); }
                pc = 0x1007fd67; continue;
            }
            0x1007fd67 => {
                c.r[5] = c.rd32(c.r[5].wrapping_add(28u32));
                { let x = c.r[5]; let y = c.r[5]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                if c.zf() { pc = 0x1007fd94; continue; }
                pc = 0x1007fd6e; continue;
            }
            0x1007fd6e => {
                c.r[2] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[0] = c.srd32(c.r[4].wrapping_add(144u32));
                c.r[1] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007fd90); { let mut t = *c; f_1007fc50(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let x = c.rd8(c.r[4].wrapping_add(19u32)); let y = (c.r[0] & 0xff); let r = (x | y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  { let a = c.r[4].wrapping_add(19u32); c.swr8(a, r); }
                }
                pc = 0x1007fd94; continue;
            }
            0x1007fd94 => {
                c.r[0] = (c.r[0] & 0xffffff00) | ((c.rd8(c.r[4].wrapping_add(19u32))) & 0xff);
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 116u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(24); return;
            }
            0x1007fda2 => {
                c.r[1] = c.rd32(c.r[5].wrapping_add(36u32));
                { let x = c.r[1]; let y = c.r[1]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                if !c.zf() { pc = 0x1007fdad; continue; }
                pc = 0x1007fda9; continue;
            }
            0x1007fda9 => {
                { let x = c.r[0]; let y = c.r[0]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[0] = r;
                }
                pc = 0x1007fdb5; continue;
            }
            0x1007fdad => {
                c.r[0] = c.rd32(c.r[5].wrapping_add(40u32));
                { let x = c.r[0]; let y = c.r[1]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[0] = r;
                }
                { let x = c.r[0]; let n = (2u32) & 31; if n != 0 { let r = ((x as i32) >> n) as u32; c.flags(K_SAR, 4, r, x, n); c.r[0] = r; } }
                pc = 0x1007fdb5; continue;
            }
            0x1007fdb5 => {
                { let a = c.r[4].wrapping_add(24u32); c.swr32(a, c.r[0]); }
                { let a = c.r[4].wrapping_add(28u32); c.swr32(a, 0u32); }
                { let v = ({ let a = c.r[4].wrapping_add(24u32); let lo = c.rd32(a) as u64; let hi = c.rd32(a.wrapping_add(4)) as u64; ((hi << 32) | lo) as i64 as f64 }); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = c.r[0]; let y = c.r[0]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[0] = r;
                }
                { let a = c.r[4].wrapping_add(20u32); c.swr32(a, c.r[0]); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(269702924u32)) as f64; let b = b_; { let v = c.arith(a + b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = 269702924u32; c.wr32(a, (v as f32).to_bits()); }
                pc = 0x1007fdd7; continue;
            }
            0x1007fdd7 => {
                c.r[1] = c.rd32(c.r[5].wrapping_add(36u32));
                { let x = c.r[1]; let y = c.r[1]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                }
                if c.zf() { if c.back() { return; } pc = 0x1007fd94; continue; }
                pc = 0x1007fdde; continue;
            }
            0x1007fdde => {
                c.r[2] = c.rd32(c.r[5].wrapping_add(40u32));
                { let x = c.r[2]; let y = c.r[1]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[2] = r;
                }
                { let x = c.r[2]; let n = (2u32) & 31; if n != 0 { let r = ((x as i32) >> n) as u32; c.flags(K_SAR, 4, r, x, n); c.r[2] = r; } }
                { let x = c.r[0]; let y = c.r[2]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                }
                if !c.cf() { if c.back() { return; } pc = 0x1007fd94; continue; }
                pc = 0x1007fdea; continue;
            }
            0x1007fdea => {
                c.r[0] = c.rd32(c.r[1].wrapping_add(c.r[0].wrapping_mul(4)));
                c.r[2] = c.r[0].wrapping_add(c.r[0].wrapping_mul(4));
                c.r[0] = c.rd32(c.r[7].wrapping_add(20u32));
                c.r[1] = c.rd32(c.r[0].wrapping_add(c.r[2].wrapping_mul(4)).wrapping_add(4u32));
                c.r[6] = c.r[0].wrapping_add(c.r[2].wrapping_mul(4));
                c.r[0] = c.rd32(c.r[7].wrapping_add(4u32));
                c.r[1] = c.r[1].wrapping_add(c.r[1].wrapping_mul(2));
                c.r[3] = c.r[0].wrapping_add(c.r[1].wrapping_mul(4));
                c.r[1] = c.rd32(c.r[6].wrapping_add(8u32));
                c.r[2] = c.r[1].wrapping_add(c.r[1].wrapping_mul(2));
                c.r[1] = c.rd32(c.r[6].wrapping_add(12u32));
                c.r[7] = c.r[0].wrapping_add(c.r[2].wrapping_mul(4));
                c.r[1] = c.r[1].wrapping_add(c.r[1].wrapping_mul(2));
                c.r[1] = c.r[0].wrapping_add(c.r[1].wrapping_mul(4));
                c.r[2] = c.r[3];
                c.r[0] = c.rd32(c.r[2]);
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[0]); }
                c.r[0] = c.rd32(c.r[2].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(112u32); c.swr32(a, c.r[0]); }
                c.r[2] = c.rd32(c.r[2].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(116u32); c.swr32(a, c.r[2]); }
                c.r[0] = c.r[3];
                c.r[2] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(120u32); c.swr32(a, c.r[2]); }
                c.r[2] = c.rd32(c.r[0].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(124u32); c.swr32(a, c.r[2]); }
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(128u32); c.swr32(a, c.r[0]); }
                { let v = (c.rdf32(c.r[7])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let a = c.r[4].wrapping_add(24u32); c.swr32(a, c.r[1]); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fe5b; continue; }
                pc = 0x1007fe55; continue;
            }
            0x1007fe55 => {
                c.r[2] = c.rd32(c.r[7]);
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[2]); }
                pc = 0x1007fe5b; continue;
            }
            0x1007fe5b => {
                { let v = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fe70; continue; }
                pc = 0x1007fe69; continue;
            }
            0x1007fe69 => {
                c.r[0] = c.rd32(c.r[7].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(112u32); c.swr32(a, c.r[0]); }
                pc = 0x1007fe70; continue;
            }
            0x1007fe70 => {
                { let v = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(116u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fe85; continue; }
                pc = 0x1007fe7e; continue;
            }
            0x1007fe7e => {
                c.r[2] = c.rd32(c.r[7].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(116u32); c.swr32(a, c.r[2]); }
                pc = 0x1007fe85; continue;
            }
            0x1007fe85 => {
                { let v = (c.rdf32(c.r[7])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fe98; continue; }
                pc = 0x1007fe92; continue;
            }
            0x1007fe92 => {
                c.r[0] = c.rd32(c.r[7]);
                { let a = c.r[4].wrapping_add(120u32); c.swr32(a, c.r[0]); }
                pc = 0x1007fe98; continue;
            }
            0x1007fe98 => {
                { let v = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(124u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fead; continue; }
                pc = 0x1007fea6; continue;
            }
            0x1007fea6 => {
                c.r[2] = c.rd32(c.r[7].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(124u32); c.swr32(a, c.r[2]); }
                pc = 0x1007fead; continue;
            }
            0x1007fead => {
                { let v = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(128u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007fec8; continue; }
                pc = 0x1007febe; continue;
            }
            0x1007febe => {
                c.r[0] = c.rd32(c.r[7].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(128u32); c.swr32(a, c.r[0]); }
                pc = 0x1007fec8; continue;
            }
            0x1007fec8 => {
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fedb; continue; }
                pc = 0x1007fed5; continue;
            }
            0x1007fed5 => {
                c.r[2] = c.rd32(c.r[1]);
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[2]); }
                pc = 0x1007fedb; continue;
            }
            0x1007fedb => {
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007fef0; continue; }
                pc = 0x1007fee9; continue;
            }
            0x1007fee9 => {
                c.r[0] = c.rd32(c.r[1].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(112u32); c.swr32(a, c.r[0]); }
                pc = 0x1007fef0; continue;
            }
            0x1007fef0 => {
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(116u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1007ff05; continue; }
                pc = 0x1007fefe; continue;
            }
            0x1007fefe => {
                c.r[2] = c.rd32(c.r[1].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(116u32); c.swr32(a, c.r[2]); }
                pc = 0x1007ff05; continue;
            }
            0x1007ff05 => {
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(120u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007ff18; continue; }
                pc = 0x1007ff12; continue;
            }
            0x1007ff12 => {
                c.r[0] = c.rd32(c.r[1]);
                { let a = c.r[4].wrapping_add(120u32); c.swr32(a, c.r[0]); }
                pc = 0x1007ff18; continue;
            }
            0x1007ff18 => {
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(124u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007ff2d; continue; }
                pc = 0x1007ff26; continue;
            }
            0x1007ff26 => {
                c.r[2] = c.rd32(c.r[1].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(124u32); c.swr32(a, c.r[2]); }
                pc = 0x1007ff2d; continue;
            }
            0x1007ff2d => {
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(128u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { pc = 0x1007ff48; continue; }
                pc = 0x1007ff3e; continue;
            }
            0x1007ff3e => {
                c.r[0] = c.rd32(c.r[1].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(128u32); c.swr32(a, c.r[0]); }
                pc = 0x1007ff48; continue;
            }
            0x1007ff48 => {
                c.r[1] = c.srd32(c.r[4].wrapping_add(136u32));
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(112u32);
                c.push(0x1007ff59); f_10080020(c, bb + 0); if c.bad { return; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x1008000c; continue; }
                pc = 0x1007ff61; continue;
            }
            0x1007ff61 => {
                c.r[1] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[0] = c.srd32(c.r[4].wrapping_add(24u32));
                c.r[5] = c.r[1].wrapping_add(36u32);
                { let v = c.r[5]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(40u32);
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[0]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(84u32);
                { let v = c.r[2]; c.push(v); }
                c.push(0x1007ff80); f_10010900(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007ff87); f_10010d40(c, bb + 0); if c.bad { return; }
                { let v = c.r[5]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(52u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[7]; c.push(v); }
                c.r[7] = c.srd32(c.r[4].wrapping_add(160u32));
                c.r[1] = c.r[4].wrapping_add(96u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007ffa1); f_10010900(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007ffa8); f_10010d40(c, bb + 0); if c.bad { return; }
                { let v = c.r[5]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(64u32);
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(108u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007ffbb); f_10010900(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1007ffc2); f_10010d40(c, bb + 0); if c.bad { return; }
                c.r[7] = c.srd32(c.r[4].wrapping_add(152u32));
                c.r[1] = c.r[4].wrapping_add(36u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[2] = c.r[4].wrapping_add(52u32);
                { let v = c.r[2]; c.push(v); }
                c.r[2] = c.srd32(c.r[4].wrapping_add(148u32));
                c.r[0] = c.r[4].wrapping_add(68u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[7];
                c.push(0x1007ffef); { let mut t = *c; f_1007d8e0(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { pc = 0x10080005; continue; }
                pc = 0x1007fff3; continue;
            }
            0x1007fff3 => {
                c.r[0] = c.rd32(c.r[6]);
                { let a = c.r[7].wrapping_add(16u32); c.wr32(a, c.r[0]); }
                c.r[1] = (c.r[1] & 0xffff0000) | ((c.rd16(c.r[6].wrapping_add(16u32))) & 0xffff);
                { let a = c.r[7].wrapping_add(20u32); c.wr16(a, (c.r[1] & 0xffff)); }
                { let a = c.r[4].wrapping_add(19u32); c.swr8(a, 1u32); }
                pc = 0x10080005; continue;
            }
            0x10080005 => {
                c.r[5] = c.srd32(c.r[4].wrapping_add(156u32));
                pc = 0x1008000c; continue;
            }
            0x1008000c => {
                c.r[0] = c.srd32(c.r[4].wrapping_add(20u32));
                c.r[7] = c.srd32(c.r[4].wrapping_add(32u32));
                { let x = c.r[0]; let r = x.wrapping_add(1); c.flags(K_INC, 4, r, x, 0); c.r[0] = r; }
                { let a = c.r[4].wrapping_add(20u32); c.swr32(a, c.r[0]); }
                if c.back() { return; } pc = 0x1007fdd7; continue;
            }
            _ => { c.bad = true; return; }
        }
    }
    c.bad = true;
}

#[inline(always)]
fn f_10080020(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l100800cd: {
    'l100800c5: {
    'l100800b8: {
    'l100800b5: {
    'l100800b0: {
    'l100800a3: {
    'l100800a0: {
    'l1008009b: {
    'l1008008e: {
    'l10080081: {
    'l1008007e: {
    'l10080079: {
    'l1008006c: {
    'l10080069: {
    'l10080064: {
    'l10080057: {
    'l1008004a: {
    'l10080048: {
    'l10080044: {
    'l10080039: {
    'l10080036: {
    'l10080031: {
                c.r[2] = c.srd32(c.r[4].wrapping_add(4u32));
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[2].wrapping_add(12u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l10080036; }
    } // 0x10080031
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l10080039;
    } // 0x10080036
                { let v = (c.rdf32(c.r[2].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x10080039
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[2])) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l10080048; }
    } // 0x10080044
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l1008004a;
    } // 0x10080048
                { let v = (c.rdf32(c.r[2])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x1008004a
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l100800cd; }
    } // 0x10080057
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[2].wrapping_add(16u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l10080069; }
    } // 0x10080064
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l1008006c;
    } // 0x10080069
                { let v = (c.rdf32(c.r[2].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x1008006c
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008007e; }
    } // 0x10080079
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l10080081;
    } // 0x1008007e
                { let v = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x10080081
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l100800cd; }
    } // 0x1008008e
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[2].wrapping_add(20u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l100800a0; }
    } // 0x1008009b
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l100800a3;
    } // 0x100800a0
                { let v = (c.rdf32(c.r[2].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x100800a3
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l100800b5; }
    } // 0x100800b0
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l100800b8;
    } // 0x100800b5
                { let v = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x100800b8
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l100800cd; }
    } // 0x100800c5
                c.r[0] = 1u32;
                c.ret(4); return;
    } // 0x100800cd
                { let x = c.r[0]; let y = c.r[0]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[0] = r;
                }
                c.ret(4); return;
    c.bad = true;
}

#[inline(always)]
fn f_1008ca40(c: &mut S, bb: usize) {
    if c.enter() { return; }
                { let v = c.r[1]; c.push(v); }
                { let v = c.r[3]; c.push(v); }
                c.r[0] = c.r[1];
                c.r[1] = c.srd32(c.r[4].wrapping_add(16u32));
                { let v = c.r[6]; c.push(v); }
                { let a = c.r[0].wrapping_add(2u32); c.wr16(a, (c.r[1] & 0xffff)); }
                { let v = c.r[7]; c.push(v); }
                c.r[7] = c.srd32(c.r[4].wrapping_add(20u32));
                { let a = c.r[0]; c.wr16(a, (c.r[7] & 0xffff)); }
                c.r[6] = c.rd32(269715068u32);
                c.r[2] = c.rd32(c.r[6].wrapping_add(20u32));
                c.r[3] = c.r[2];
                { let x = c.r[3]; let y = c.r[1]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[3] = r;
                }
                c.r[1] = c.rd32(c.r[6].wrapping_add(16u32));
                { let x = c.r[3]; let n = ((c.r[1] & 0xff)) & 31; if n != 0 { let r = x << n; c.flags(K_SHL, 4, r, x, n); c.r[3] = r; } }
                c.r[1] = c.rd32(c.r[6]);
                { let x = c.r[2]; let y = c.r[7]; let r = (x & y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[2] = r;
                }
                { let v = c.pop(); c.r[7] = v; }
                { let x = c.r[3]; let y = c.r[2]; let r = (x | y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[3] = r;
                }
                { let x = c.r[2]; let y = c.r[2]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[2] = r;
                }
                c.r[2] = (c.r[2] & 0xffffff00) | ((c.rd8(c.r[3].wrapping_add(c.r[1].wrapping_mul(1)))) & 0xff);
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let a = c.r[4].wrapping_add(0u32); c.swr32(a, c.r[2]); }
                { let v = (c.rd32(c.r[4].wrapping_add(0u32)) as i32 as f64); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(269501628u32)) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = (c.rd32(c.r[4].wrapping_add(8u32)) as i32 as f64); c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = c.x[bb + 1]; let a = c.r[0].wrapping_add(4u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(8u32); c.wr32(a, (v as f32).to_bits()); }
                { let v = (c.rd32(c.r[4].wrapping_add(12u32)) as i32 as f64); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = c.x[bb + 0]; let a = c.r[0].wrapping_add(12u32); c.wr32(a, (v as f32).to_bits()); }
                c.r[1] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[0].wrapping_add(16u32); c.wr32(a, c.r[1]); }
                { let v = c.pop(); c.r[1] = v; }
                c.ret(8); return;
    c.bad = true;
}

#[inline(never)]
fn f_1008d1b0(c0: &mut S, bb: usize) { let mut cs = *c0; b_1008d1b0(&mut cs, bb); *c0 = cs; }
#[inline(always)]
fn b_1008d1b0(c: &mut S, bb: usize) {
    if c.enter() { return; }
    'l1008d628: {
    'l1008d5b9: {
    'l1008d5ac: {
    'l1008d5a9: {
    'l1008d5a3: {
    'l1008d595: {
    'l1008d592: {
    'l1008d58c: {
    'l1008d57e: {
    'l1008d56d: {
    'l1008d56a: {
    'l1008d564: {
    'l1008d556: {
    'l1008d553: {
    'l1008d54d: {
    'l1008d53f: {
    'l1008d52e: {
    'l1008d52c: {
    'l1008d526: {
    'l1008d519: {
    'l1008d516: {
    'l1008d510: {
    'l1008d4fb: {
    'l1008d4eb: {
    'l1008d4d4: {
    'l1008d4bd: {
    'l1008d4a7: {
    'l1008d490: {
    'l1008d479: {
    'l1008d464: {
    'l1008d449: {
    'l1008d432: {
    'l1008d41c: {
    'l1008d35f: {
    'l1008d321: {
    'l1008d30f: {
    'l1008d2ff: {
    'l1008d2f8: {
    'l1008d2ea: {
    'l1008d2e3: {
    'l1008d2d5: {
    'l1008d2cf: {
    'l1008d2c2: {
    'l1008d2bb: {
    'l1008d2ad: {
    'l1008d2a6: {
    'l1008d298: {
    'l1008d292: {
    'l1008d27a: {
    'l1008d273: {
    'l1008d265: {
    'l1008d25e: {
    'l1008d250: {
    'l1008d249: {
    'l1008d23b: {
    'l1008d234: {
    'l1008d226: {
    'l1008d21f: {
    'l1008d211: {
    'l1008d20a: {
                { let x = c.r[4]; let y = 100u32; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[4] = r;
                }
                c.r[0] = c.srd32(c.r[4].wrapping_add(124u32));
                c.r[2] = c.r[0].wrapping_add(4u32);
                { let v = c.r[3]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[6]; c.push(v); }
                c.r[0] = c.r[2];
                c.r[6] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(88u32); c.swr32(a, c.r[6]); }
                c.r[6] = c.rd32(c.r[0].wrapping_add(4u32));
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(96u32); c.swr32(a, c.r[0]); }
                { let a = c.r[4].wrapping_add(92u32); c.swr32(a, c.r[6]); }
                c.r[0] = c.r[2];
                c.r[6] = c.rd32(c.r[0]);
                { let a = c.r[4].wrapping_add(100u32); c.swr32(a, c.r[6]); }
                c.r[6] = c.rd32(c.r[0].wrapping_add(4u32));
                c.r[0] = c.rd32(c.r[0].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[0]); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = (c.rdf32(c.r[0].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[5] = c.r[0].wrapping_add(4u32);
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(88u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let v = c.r[7]; c.push(v); }
                { let a = c.r[4].wrapping_add(16u32); c.swr32(a, c.r[1]); }
                { let a = c.r[4].wrapping_add(20u32); c.swr32(a, c.r[2]); }
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[6]); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d211; }
    } // 0x1008d20a
                c.r[0] = c.rd32(c.r[5].wrapping_add(0u32));
                { let a = c.r[4].wrapping_add(92u32); c.swr32(a, c.r[0]); }
    } // 0x1008d211
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(96u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d226; }
    } // 0x1008d21f
                c.r[0] = c.rd32(c.r[5].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(96u32); c.swr32(a, c.r[0]); }
    } // 0x1008d226
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(100u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d23b; }
    } // 0x1008d234
                c.r[0] = c.rd32(c.r[5].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(100u32); c.swr32(a, c.r[0]); }
    } // 0x1008d23b
                { let v = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(104u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d250; }
    } // 0x1008d249
                c.r[0] = c.rd32(c.r[5].wrapping_add(0u32));
                { let a = c.r[4].wrapping_add(104u32); c.swr32(a, c.r[0]); }
    } // 0x1008d250
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d265; }
    } // 0x1008d25e
                c.r[0] = c.rd32(c.r[5].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[0]); }
    } // 0x1008d265
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d27a; }
    } // 0x1008d273
                c.r[0] = c.rd32(c.r[5].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(112u32); c.swr32(a, c.r[0]); }
    } // 0x1008d27a
                c.r[3] = c.srd32(c.r[4].wrapping_add(148u32));
                { let v = (c.rdf32(c.r[3].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                c.r[7] = c.r[3].wrapping_add(4u32);
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(92u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d298; }
    } // 0x1008d292
                c.r[0] = c.rd32(c.r[7]);
                { let a = c.r[4].wrapping_add(92u32); c.swr32(a, c.r[0]); }
    } // 0x1008d298
                { let v = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(96u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d2ad; }
    } // 0x1008d2a6
                c.r[0] = c.rd32(c.r[7].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(96u32); c.swr32(a, c.r[0]); }
    } // 0x1008d2ad
                { let v = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(100u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d2c2; }
    } // 0x1008d2bb
                c.r[0] = c.rd32(c.r[7].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(100u32); c.swr32(a, c.r[0]); }
    } // 0x1008d2c2
                { let v = (c.rdf32(c.r[7])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(104u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d2d5; }
    } // 0x1008d2cf
                c.r[0] = c.rd32(c.r[7]);
                { let a = c.r[4].wrapping_add(104u32); c.swr32(a, c.r[0]); }
    } // 0x1008d2d5
                { let v = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d2ea; }
    } // 0x1008d2e3
                c.r[0] = c.rd32(c.r[7].wrapping_add(4u32));
                { let a = c.r[4].wrapping_add(108u32); c.swr32(a, c.r[0]); }
    } // 0x1008d2ea
                { let v = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d2ff; }
    } // 0x1008d2f8
                c.r[0] = c.rd32(c.r[7].wrapping_add(8u32));
                { let a = c.r[4].wrapping_add(112u32); c.swr32(a, c.r[0]); }
    } // 0x1008d2ff
                c.r[0] = c.srd32(c.r[4].wrapping_add(136u32));
                { let x = c.r[0]; let y = c.rd32(c.r[1].wrapping_add(24u32)); let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                }
                if !c.lt() { break 'l1008d41c; }
    } // 0x1008d30f
                c.r[1] = c.rd32(c.r[1].wrapping_add(4u32));
                c.r[6] = c.r[0].wrapping_add(c.r[0].wrapping_mul(1));
                c.r[0] = c.r[1].wrapping_add(c.r[6].wrapping_mul(1));
                { let x = c.rd8(c.r[0]); let y = 0u32; let r = (x.wrapping_sub(y)) & 0xff; c.flags(K_SUB, 1, r, x, y);
                }
                if c.zf() { break 'l1008d41c; }
    } // 0x1008d321
                c.r[7] = c.srd32(c.r[4].wrapping_add(152u32));
                { let x = c.r[2]; let y = c.r[2]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[2] = r;
                }
                { let a = c.r[4].wrapping_add(96u32); c.swr32(a, 0u32); }
                c.r[2] = (c.r[2] & 0xffffff00) | ((c.rd8(c.r[0].wrapping_add(1u32))) & 0xff);
                { let v = c.r[7]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(96u32);
                { let a = c.r[4].wrapping_add(152u32); c.swr32(a, c.r[2]); }
                { let v = (c.rd32(c.r[4].wrapping_add(152u32)) as i32 as f64); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(269501628u32)) as f64; let b = b_; { let v = c.arith(a * b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = c.x[bb + 0]; let a = c.r[4].wrapping_add(112u32); c.swr32(a, (v as f32).to_bits()); }
                c.push(0x1008d357); f_10080020(c, bb + 0); if c.bad { return; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d628; }
    } // 0x1008d35f
                c.r[5] = c.srd32(c.r[4].wrapping_add(144u32));
                c.r[1] = ((c.rd16(c.r[3].wrapping_add(2u32))) as u16 as i16 as i32 as u32);
                c.r[0] = ((c.rd16(c.r[5].wrapping_add(2u32))) as u16 as i16 as i32 as u32);
                { let x = c.r[0]; let y = c.r[1]; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[0] = r;
                }
                c.r[2] = if (c.r[0] as i32) < 0 { 0xffffffff } else { 0 };
                { let x = c.r[0]; let y = c.r[2]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[0] = r;
                }
                c.r[2] = ((c.rd16(c.r[3])) as u16 as i16 as i32 as u32);
                { let x = c.r[0]; let n = (1u32) & 31; if n != 0 { let r = ((x as i32) >> n) as u32; c.flags(K_SAR, 4, r, x, n); c.r[0] = r; } }
                { let v = c.r[0]; c.push(v); }
                c.r[0] = ((c.rd16(c.r[5].wrapping_add(0u32))) as u16 as i16 as i32 as u32);
                { let x = c.r[0]; let y = c.r[2]; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[0] = r;
                }
                c.r[2] = if (c.r[0] as i32) < 0 { 0xffffffff } else { 0 };
                { let x = c.r[0]; let y = c.r[2]; let r = (x.wrapping_sub(y)) & 0xffffffff; c.flags(K_SUB, 4, r, x, y);
                  c.r[0] = r;
                }
                { let x = c.r[0]; let n = (1u32) & 31; if n != 0 { let r = ((x as i32) >> n) as u32; c.flags(K_SAR, 4, r, x, n); c.r[0] = r; } }
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(80u32);
                c.push(0x1008d38e); f_1008ca40(c, bb + 0); if c.bad { return; }
                c.r[0] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[7]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                c.r[5] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(140u32));
                c.r[1] = c.r[4].wrapping_add(84u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(140u32));
                c.r[2] = c.r[6].wrapping_add(1u32);
                { let v = c.r[2]; c.push(v); }
                c.r[2] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(48u32));
                { let v = c.r[2]; c.push(v); }
                c.push(0x1008d3ca); { let mut t = *c; f_1008d1b0(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let v = c.r[7]; c.push(v); }
                c.r[2] = (c.r[2] & 0xffffff00) | (((c.r[0] & 0xff)) & 0xff);
                c.r[0] = c.srd32(c.r[4].wrapping_add(144u32));
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(136u32));
                { let v = c.r[3]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(84u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(140u32));
                { let v = c.r[6]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(148u32));
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(48u32));
                { let v = c.r[0]; c.push(v); }
                { let a = c.r[4].wrapping_add(176u32); c.swr8(a, (c.r[2] & 0xff)); }
                c.push(0x1008d405); { let mut t = *c; f_1008d1b0(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let x = c.r[1]; let y = c.r[1]; let r = (x ^ y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[1] = r;
                }
                c.r[1] = (c.r[1] & 0xffffff00) | ((c.rd8(c.r[4].wrapping_add(140u32))) & 0xff);
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[1]; let y = c.r[0]; let r = (x | y) & 0xffffffff; c.flags(K_LOGIC, 4, r, x, y);
                  c.r[1] = r;
                }
                c.r[0] = (c.r[0] & 0xffffff00) | (((c.r[1] & 0xff)) & 0xff);
                { let x = c.r[4]; let y = 100u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(36); return;
    } // 0x1008d41c
                { let v = (c.rdf32(c.r[2])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d464; }
    } // 0x1008d432
                { let v = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d464; }
    } // 0x1008d449
                { let v = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d4eb; }
    } // 0x1008d464
                { let v = (c.rdf32(c.r[2])) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d4a7; }
    } // 0x1008d479
                { let v = (c.rdf32(c.r[2].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d4a7; }
    } // 0x1008d490
                { let v = (c.rdf32(c.r[2].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d4eb; }
    } // 0x1008d4a7
                { let v = (c.rdf32(c.r[5].wrapping_add(0u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7])) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d4fb; }
    } // 0x1008d4bd
                { let v = (c.rdf32(c.r[5].wrapping_add(4u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(4u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d4fb; }
    } // 0x1008d4d4
                { let v = (c.rdf32(c.r[5].wrapping_add(8u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let a = c.x[bb + 0]; let b_ = (c.rdf32(c.r[7].wrapping_add(8u32))) as f64; let b = b_; { let v = c.arith(a - b); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                { let v = fabs(c.x[bb + 0]); c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(269503588u32)) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d4fb; }
    } // 0x1008d4eb
                c.r[1] = c.rd32(269681844u32);
                { let v = 269578028u32; c.push(v); }
                c.push(0x1008d4fb); f_1003c640(c, bb + 0); if c.bad { return; }
    } // 0x1008d4fb
                c.r[1] = c.srd32(c.r[4].wrapping_add(152u32));
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(104u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d516; }
    } // 0x1008d510
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(104u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l1008d519;
    } // 0x1008d516
                { let v = (c.rdf32(c.r[1].wrapping_add(12u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x1008d519
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(92u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[1])) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d52c; }
    } // 0x1008d526
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(92u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l1008d52e;
    } // 0x1008d52c
                { let v = (c.rdf32(c.r[1])) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x1008d52e
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d628; }
    } // 0x1008d53f
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d553; }
    } // 0x1008d54d
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(108u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l1008d556;
    } // 0x1008d553
                { let v = (c.rdf32(c.r[1].wrapping_add(16u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x1008d556
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(96u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d56a; }
    } // 0x1008d564
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(96u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l1008d56d;
    } // 0x1008d56a
                { let v = (c.rdf32(c.r[1].wrapping_add(4u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x1008d56d
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d628; }
    } // 0x1008d57e
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.fcmp(c.x[bb + 0], v); }
                { let sw = c.status(0 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if c.zf() { break 'l1008d592; }
    } // 0x1008d58c
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(112u32)))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                break 'l1008d595;
    } // 0x1008d592
                { let v = (c.rdf32(c.r[1].wrapping_add(20u32))) as f64; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
    } // 0x1008d595
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(100u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.fcmp(c.x[bb + 1], v); }
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 65u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d5a9; }
    } // 0x1008d5a3
                { let v = (f32::from_bits(c.srd32(c.r[4].wrapping_add(100u32)))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
                break 'l1008d5ac;
    } // 0x1008d5a9
                { let v = (c.rdf32(c.r[1].wrapping_add(8u32))) as f64; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); }
    } // 0x1008d5ac
                { let a = c.x[bb + 1]; let b_ = c.x[bb + 0]; { let v = b_; c.x[bb + 1] = v; c.wm |= 1 << (bb + 1); } { let v = a; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); } }
                c.fcmp(c.x[bb + 1], c.x[bb + 0]);
                { let sw = c.status(1 + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }
                { let v = c.x[bb + 0]; c.x[bb + 0] = v; c.wm |= 1 << (bb + 0); }
                { let x = ((c.r[0] >> 8) & 0xff); let y = 1u32; let r = (x & y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                }
                if !c.zf() { break 'l1008d628; }
    } // 0x1008d5b9
                c.r[6] = c.srd32(c.r[4].wrapping_add(132u32));
                c.r[2] = c.r[6].wrapping_add(36u32);
                { let v = c.r[2]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(28u32);
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[5]; c.push(v); }
                c.r[1] = c.r[4].wrapping_add(48u32);
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.r[6];
                c.push(0x1008d5d6); f_10010900(c, bb + 0); if c.bad { return; }
                c.r[1] = c.r[0];
                c.push(0x1008d5dd); f_10010d40(c, bb + 0); if c.bad { return; }
                c.r[2] = c.r[4].wrapping_add(24u32);
                { let v = c.r[2]; c.push(v); }
                { let v = c.r[7]; c.push(v); }
                c.r[0] = c.r[4].wrapping_add(56u32);
                { let v = c.r[0]; c.push(v); }
                c.r[1] = c.r[6];
                c.push(0x1008d5ef); f_10010d70(c, bb + 0); if c.bad { return; }
                c.r[1] = c.srd32(c.r[4].wrapping_add(24u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                c.r[2] = c.r[4].wrapping_add(72u32);
                { let v = c.r[2]; c.push(v); }
                c.r[1] = c.r[6];
                c.push(0x1008d601); f_10010d70(c, bb + 0); if c.bad { return; }
                c.r[1] = c.srd32(c.r[4].wrapping_add(128u32));
                { let v = c.r[0]; c.push(v); }
                c.r[0] = c.srd32(c.r[4].wrapping_add(136u32));
                { let v = c.r[0]; c.push(v); }
                { let v = c.r[1]; c.push(v); }
                c.r[1] = c.srd32(c.r[4].wrapping_add(148u32));
                c.push(0x1008d61e); { let mut t = *c; f_1007d8e0(&mut t, bb + 0); *c = t; } if c.bad { return; }
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 100u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(36); return;
    } // 0x1008d628
                { let v = c.pop(); c.r[7] = v; }
                { let v = c.pop(); c.r[6] = v; }
                { let v = c.pop(); c.r[5] = v; }
                { let x = (c.r[0] & 0xff); let y = (c.r[0] & 0xff); let r = (x ^ y) & 0xff; c.flags(K_LOGIC, 1, r, x, y);
                  c.r[0] = (c.r[0] & 0xffffff00) | ((r) & 0xff);
                }
                { let v = c.pop(); c.r[3] = v; }
                { let x = c.r[4]; let y = 100u32; let r = (x.wrapping_add(y)) & 0xffffffff; c.flags(K_ADD, 4, r, x, y);
                  c.r[4] = r;
                }
                c.ret(36); return;
    c.bad = true;
}
