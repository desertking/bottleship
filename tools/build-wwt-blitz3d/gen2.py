#!/usr/bin/env python3
import re
import sys

dis_file, out_file, roots = sys.argv[1], sys.argv[2], [int(x, 16) for x in sys.argv[3].split(',')]

ins = {}
order = []
for line in open(dis_file):
    m = re.match(r'^([0-9a-f]{8}):\t[0-9a-f ]+\t(.*)$', line.rstrip('\n'))
    if not m:
        continue
    a = int(m.group(1), 16)
    text = m.group(2).strip()
    ins[a] = text
    order.append(a)
order.sort()
nxt = {order[i]: order[i + 1] for i in range(len(order) - 1)}

R32 = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi']
R16 = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']
R8L = ['al', 'cl', 'dl', 'bl']
R8H = ['ah', 'ch', 'dh', 'bh']


def split_ops(s):
    parts, depth, cur = [], 0, ''
    for ch in s:
        if ch == '[':
            depth += 1
        elif ch == ']':
            depth -= 1
        if ch == ',' and depth == 0:
            parts.append(cur.strip())
            cur = ''
        else:
            cur += ch
    if cur.strip():
        parts.append(cur.strip())
    return parts


def parse(text):
    t = text.split(None, 1)
    mn = t[0]
    ops = split_ops(t[1]) if len(t) > 1 else []
    if mn == 'rep':
        return 'rep ' + ops[0].split()[0], split_ops(ops[0].split(None, 1)[1])
    return mn, ops


def mem_addr(op):
    """Rust-Ausdruck fuer die Adresse eines Speicheroperanden, Groesse."""
    m = re.match(r'^(BYTE|WORD|DWORD|QWORD) PTR (.*)$', op)
    size = {'BYTE': 1, 'WORD': 2, 'DWORD': 4, 'QWORD': 8}[m.group(1)] if m else None
    rest = m.group(2) if m else op
    if rest.startswith('ds:'):
        rest = rest[3:]
        if rest.startswith('['):
            rest = rest[1:-1]
        return f'{int(rest, 16)}u32', size
    assert rest.startswith('[') and rest.endswith(']'), op
    inner = rest[1:-1]
    terms = re.findall(r'[+-]?[^+-]+', inner)
    expr = []
    for tm in terms:
        sign = '-' if tm.startswith('-') else '+'
        tm = tm.lstrip('+-')
        if '*' in tm:
            r, s = tm.split('*')
            e = f'c.r[{R32.index(r)}].wrapping_mul({int(s)})'
        elif tm in R32:
            e = f'c.r[{R32.index(tm)}]'
        else:
            e = f'{int(tm, 16)}u32'
        expr.append((sign, e))
    s = expr[0][1] if expr[0][0] == '+' else f'0u32.wrapping_sub({expr[0][1]})'
    for sign, e in expr[1:]:
        s = f'{s}.wrapping_add({e})' if sign == '+' else f'{s}.wrapping_sub({e})'
    return s, size


def esp_based(op):
    m = re.search(r'\[(.*)\]', op)
    return bool(m) and re.fullmatch(r'esp(\+0x[0-9a-f]+)?', m.group(1)) is not None


def is_mem(op):
    return 'PTR' in op or op.startswith('[') or op.startswith('ds:')


def rd(op, size=None):
    """Lesen eines Ganzzahloperanden -> (expr u32, size)."""
    if op in R32:
        return f'c.r[{R32.index(op)}]', 4
    if op in R16:
        return f'(c.r[{R16.index(op)}] & 0xffff)', 2
    if op in R8L:
        return f'(c.r[{R8L.index(op)}] & 0xff)', 1
    if op in R8H:
        return f'((c.r[{R8H.index(op)}] >> 8) & 0xff)', 1
    if is_mem(op):
        a, s = mem_addr(op)
        s = s or size or 4
        fn = {1: 'rd8', 2: 'rd16', 4: 'rd32'}[s]
        if esp_based(op) and s == 4:
            fn = 'srd32'
        return f'c.{fn}({a})', s
    if re.match(r'^[0-9]+$', op):
        return f'{int(op)}u32', size or 4
    if re.match(r'^-?0x[0-9a-f]+$', op):
        v = int(op, 16) & 0xffffffff
        return f'{v}u32', size or 4
    raise ValueError('Operand ' + op)


def wr(op, val, size=None):
    if op in R32:
        return f'c.r[{R32.index(op)}] = {val};'
    if op in R16:
        i = R16.index(op)
        return f'c.r[{i}] = (c.r[{i}] & 0xffff0000) | (({val}) & 0xffff);'
    if op in R8L:
        i = R8L.index(op)
        return f'c.r[{i}] = (c.r[{i}] & 0xffffff00) | (({val}) & 0xff);'
    if op in R8H:
        i = R8H.index(op)
        return f'c.r[{i}] = (c.r[{i}] & 0xffff00ff) | ((({val}) & 0xff) << 8);'
    if is_mem(op):
        a, s = mem_addr(op)
        s = s or size or 4
        fn = {1: 'wr8', 2: 'wr16', 4: 'wr32'}[s]
        if esp_based(op):
            fn = {1: 'swr8', 2: 'wr16', 4: 'swr32'}[s]
        return f'{{ let a = {a}; c.{fn}(a, {val}); }}'
    raise ValueError('Ziel ' + op)


def sti(op):
    m = re.match(r'^st\((\d)\)$', op)
    if m:
        return int(m.group(1))
    if op == 'st':
        return 0
    return None


def fmem(op):
    a, s = mem_addr(op)
    if s == 8:
        return f'({{ let a = {a}; let lo = c.rd32(a) as u64; let hi = c.rd32(a.wrapping_add(4)) as u64; f64::from_bits((hi << 32) | lo) }})'
    assert s == 4, op
    return f'f32::from_bits(c.srd32({a}))' if esp_based(op) else f'c.rdf32({a})'


D = [0]


def X(i):
    d = D[0] - 1 - i
    if d < 0:
        raise ValueError('x87-Unterlauf')
    return f'c.x[bb + {d}]'


def PUSH(v):
    d = D[0]
    D[0] += 1
    if D[0] > 8:
        raise ValueError('x87-Ueberlauf')
    return f'{{ let v = {v}; c.x[bb + {d}] = v; c.wm |= 1 << (bb + {d}); }}'


def POP():
    D[0] -= 1
    if D[0] < 0:
        raise ValueError('x87-Unterlauf')
    return ''


def SET(i, v):
    d = D[0] - 1 - i
    return f'{{ let v = {v}; c.x[bb + {d}] = v; c.wm |= 1 << (bb + {d}); }}'


def gen_ins(a, mn, ops):
    """Rust-Anweisungen fuer einen Befehl (ohne Kontrollfluss)."""
    L = []
    if mn == 'nop':
        return L
    if mn == 'mov':
        v, s = rd(ops[1], 4 if ops[0] in R32 else None)
        if is_mem(ops[0]):
            _, ds = mem_addr(ops[0])
            v, s = rd(ops[1], ds)
            L.append(wr(ops[0], v, ds))
        else:
            L.append(wr(ops[0], v))
        return L
    if mn == 'movsx':
        v, s = rd(ops[1])
        ext = {1: f'(({v}) as u8 as i8 as i32 as u32)', 2: f'(({v}) as u16 as i16 as i32 as u32)'}[s]
        L.append(wr(ops[0], ext))
        return L
    if mn == 'movzx':
        v, s = rd(ops[1])
        L.append(wr(ops[0], v))
        return L
    if mn == 'lea':
        aexpr, _ = mem_addr(ops[1])
        L.append(wr(ops[0], aexpr))
        return L
    if mn == 'push':
        v, s = rd(ops[0], 4)
        L.append(f'{{ let v = {v}; c.push(v); }}')
        return L
    if mn == 'pop':
        L.append(f'{{ let v = c.pop(); {wr(ops[0], "v")} }}')
        return L
    if mn in ('add', 'sub', 'and', 'or', 'xor', 'cmp', 'test'):
        dst, src = ops
        if is_mem(dst):
            _, size = mem_addr(dst)
        elif dst in R32:
            size = 4
        elif dst in R16:
            size = 2
        else:
            size = 1
        x, _ = rd(dst, size)
        y, _ = rd(src, size)
        mask = {1: '0xff', 2: '0xffff', 4: '0xffffffff'}[size]
        kind = {'add': 'ADD', 'sub': 'SUB', 'cmp': 'SUB', 'and': 'LOGIC', 'or': 'LOGIC', 'xor': 'LOGIC', 'test': 'LOGIC'}[mn]
        expr = {'add': 'x.wrapping_add(y)', 'sub': 'x.wrapping_sub(y)', 'cmp': 'x.wrapping_sub(y)',
                'and': 'x & y', 'test': 'x & y', 'or': 'x | y', 'xor': 'x ^ y'}[mn]
        L.append(f'{{ let x = {x}; let y = {y}; let r = ({expr}) & {mask}; c.flags(K_{kind}, {size}, r, x, y);')
        if mn not in ('cmp', 'test'):
            L.append('  ' + wr(dst, 'r', size))
        L.append('}')
        return L
    if mn in ('inc', 'dec'):
        x, size = rd(ops[0], 4)
        op = 'wrapping_add' if mn == 'inc' else 'wrapping_sub'
        k = 'INC' if mn == 'inc' else 'DEC'
        L.append(f'{{ let x = {x}; let r = x.{op}(1); c.flags(K_{k}, {size}, r, x, 0); {wr(ops[0], "r")} }}')
        return L
    if mn in ('sar', 'shl', 'shr'):
        x, size = rd(ops[0], 4)
        assert size == 4
        if len(ops) == 1:
            n = '1u32'
        else:
            n, _ = rd(ops[1], 1)
        k = mn.upper()
        e = {'sar': '((x as i32) >> n) as u32', 'shl': 'x << n', 'shr': 'x >> n'}[mn]
        L.append(f'{{ let x = {x}; let n = ({n}) & 31; if n != 0 {{ let r = {e}; c.flags(K_{k}, 4, r, x, n); {wr(ops[0], "r")} }} }}')
        return L
    if mn == 'cdq':
        L.append('c.r[2] = if (c.r[0] as i32) < 0 { 0xffffffff } else { 0 };')
        return L
    if mn == 'rep movs':
        L.append('c.rep_movsd();')
        return L
    if mn == 'fld':
        i = sti(ops[0])
        if i is not None:
            L.append(PUSH(X(i)))
        else:
            L.append(PUSH(f'({fmem(ops[0])}) as f64'))
        return L
    if mn == 'fild' and mem_addr(ops[0])[1] == 8:
        a_, s = mem_addr(ops[0])
        L.append(PUSH(f'({{ let a = {a_}; let lo = c.rd32(a) as u64; let hi = c.rd32(a.wrapping_add(4)) as u64; ((hi << 32) | lo) as i64 as f64 }})'))
        return L
    if mn == 'fild':
        a_, s = mem_addr(ops[0])
        assert s == 4
        L.append(PUSH(f'(c.rd32({a_}) as i32 as f64)'))
        return L
    if mn in ('fst', 'fstp'):
        i = sti(ops[0])
        if i is not None:
            L.append(SET(i, X(0)))
        else:
            a_, s = mem_addr(ops[0])
            if s == 8:
                L.append(f'{{ let v = {X(0)}.to_bits(); let a = {a_}; c.wr32(a, v as u32); c.wr32(a.wrapping_add(4), (v >> 32) as u32); }}')
                if mn == 'fstp':
                    POP()
                return L
            assert s == 4, ops
            w = 'swr32' if esp_based(ops[0]) else 'wr32'
            L.append(f'{{ let v = {X(0)}; let a = {a_}; c.{w}(a, (v as f32).to_bits()); }}')
        if mn == 'fstp':
            POP()
        return L
    if mn in ('fadd', 'fsub', 'fmul', 'fdiv', 'fsubr', 'fdivr', 'faddp', 'fsubp', 'fmulp', 'fdivp', 'fsubrp', 'fdivrp'):
        base = {'faddp': 'fadd', 'fsubp': 'fsub', 'fmulp': 'fmul', 'fdivp': 'fdiv', 'fsubrp': 'fsubr', 'fdivrp': 'fdivr'}.get(mn, mn)
        pop = mn.endswith('p')
        opf = {'fadd': 'a + b', 'fsub': 'a - b', 'fmul': 'a * b', 'fdiv': 'a / b', 'fsubr': 'b - a', 'fdivr': 'b / a'}[base]
        if len(ops) == 1 and is_mem(ops[0]):
            L.append(f'{{ let a = {X(0)}; let b_ = ({fmem(ops[0])}) as f64; let b = b_; {SET(0, f"c.arith({opf})")} }}')
        else:
            if len(ops) == 0:
                ops = ['st(1)', 'st']
            d, s_ = sti(ops[0]), sti(ops[1])
            L.append(f'{{ let a = {X(d)}; let b_ = {X(s_)}; let b = b_; {SET(d, f"c.arith({opf})")} }}')
            if pop:
                POP()
        return L
    if mn == 'fchs':
        L.append(SET(0, f'-{X(0)}'))
        return L
    if mn == 'fabs':
        L.append(SET(0, f'fabs({X(0)})'))
        return L
    if mn == 'fsqrt':
        L.append(SET(0, f'c.arith(fsqrt({X(0)}))'))
        return L
    if mn == 'fxch':
        i = sti(ops[0]) if ops else 1
        L.append(f'{{ let a = {X(0)}; let b_ = {X(i)}; {SET(0, "b_")} {SET(i, "a")} }}')
        return L
    if mn in ('fcom', 'fcomp', 'fcompp', 'fucom', 'fucomp', 'fucompp'):
        if mn.endswith('pp'):
            L.append(f'c.fcmp({X(0)}, {X(1)});')
            POP(); POP()
            return L
        if ops and is_mem(ops[0]):
            L.append(f'{{ let v = ({fmem(ops[0])}) as f64; c.fcmp({X(0)}, v); }}')
        else:
            i = sti(ops[0]) if ops else 1
            L.append(f'c.fcmp({X(0)}, {X(i)});')
        if mn.endswith('p'):
            POP()
        return L
    if mn == 'fnstsw':
        assert ops == ['ax']
        L.append(f'{{ let sw = c.status({D[0]} + bb as u32); c.r[0] = (c.r[0] & 0xffff0000) | sw as u32; }}')
        return L
    if mn == 'fldz':
        L.append(PUSH('0.0f64'))
        return L
    if mn == 'fld1':
        L.append(PUSH('1.0f64'))
        return L
    raise ValueError(f'{a:x}: unbekannter Befehl {mn} {ops}')


COND = {
    'je': 'c.zf()', 'jz': 'c.zf()', 'jne': '!c.zf()', 'jnz': '!c.zf()',
    'jge': '!c.lt()', 'jl': 'c.lt()', 'jg': '!c.zf() && !c.lt()', 'jle': 'c.zf() || c.lt()',
    'jae': '!c.cf()', 'jb': 'c.cf()', 'ja': '!c.cf() && !c.zf()', 'jbe': 'c.cf() || c.zf()',
    'js': 'c.sf()', 'jns': '!c.sf()',
}

funcs = {}
work = list(roots)
while work:
    f = work.pop()
    if f in funcs:
        continue
    blocks_seen, todo, body = set(), [f], {}
    calls = set()
    while todo:
        a = todo.pop()
        while a not in body:
            mn, ops = parse(ins[a])
            body[a] = (mn, ops)
            if mn == 'call':
                if re.match(r'^0x[0-9a-f]+$', ops[0]):
                    calls.add(int(ops[0], 16))
                a = nxt[a]
                continue
            if mn == 'ret':
                break
            if mn == 'jmp':
                if re.match(r'^0x[0-9a-f]+$', ops[0]):
                    todo.append(int(ops[0], 16))
                break
            if mn in COND:
                todo.append(int(ops[0], 16))
                a = nxt[a]
                continue
            a = nxt[a]
    funcs[f] = body
    for t in calls:
        work.append(t)


X87_DELTA = {}


def ins_delta(a, mn, ops):
    """Tiefenänderung eines Befehls (ohne call)."""
    D[0] = 4
    try:
        gen_ins(a, mn, ops)
    except ValueError:
        pass
    return D[0] - 4


def analyse(f, stack=()):
    if f in X87_DELTA:
        return X87_DELTA[f]
    if f in stack:
        return 0
    body = funcs[f]
    depth = {f: 0}
    todo = [f]
    ret_depth = set()
    while todo:
        a0 = todo.pop()
        a, d = a0, depth[a0]
        while True:
            mn, ops = body[a]
            if mn == 'call':
                t = ops[0]
                if re.match(r'^0x[0-9a-f]+$', t):
                    d += analyse(int(t, 16), stack + (f,))
            elif mn == 'ret':
                ret_depth.add(d)
                break
            elif mn == 'jmp':
                if re.match(r'^0x[0-9a-f]+$', ops[0]):
                    t = int(ops[0], 16)
                    if t not in depth:
                        depth[t] = d
                        todo.append(t)
                    assert depth[t] == d, (hex(f), hex(a))
                break
            elif mn in COND:
                t = int(ops[0], 16)
                if t not in depth:
                    depth[t] = d
                    todo.append(t)
                assert depth[t] == d, (hex(f), hex(a))
            else:
                d += ins_delta(a, mn, ops)
            a = nxt[a]
            if a in depth:
                assert depth[a] == d, (hex(f), hex(a), depth[a], d)
                break
            depth[a] = d
    assert len(ret_depth) <= 1, (hex(f), ret_depth)
    X87_DELTA[f] = ret_depth.pop() if ret_depth else 0
    funcs_depth[f] = depth
    return X87_DELTA[f]


funcs_depth = {}
for f in sorted(funcs):
    analyse(f)
for f in sorted(funcs):
    if f not in funcs_depth:
        X87_DELTA.pop(f, None)
        analyse(f)

out = []
RECURSIVE = set(int(x, 16) for x in (sys.argv[4].split(',') if len(sys.argv) > 4 else []))
for f, body in sorted(funcs.items()):
    depth = funcs_depth[f]
    leaders = {f}
    for a in sorted(body):
        mn, ops = body[a]
        if mn in COND or mn == 'jmp':
            if re.match(r'^0x[0-9a-f]+$', ops[0]):
                leaders.add(int(ops[0], 16))
            if a in nxt and nxt[a] in body:
                leaders.add(nxt[a])
    if f in RECURSIVE or f in roots:
        out.append(f'#[inline(never)]\nfn f_{f:08x}(c0: &mut S, bb: usize) {{ let mut cs = *c0; b_{f:08x}(&mut cs, bb); *c0 = cs; }}')
        out.append(f'#[inline(always)]\nfn b_{f:08x}(c: &mut S, bb: usize) {{')
    else:
        out.append(f'#[inline(always)]\nfn f_{f:08x}(c: &mut S, bb: usize) {{')
    out.append('    if c.enter() { return; }')
    lead = sorted(leaders)
    assert lead[0] == f
    has_back = any((body[a][0] in COND or body[a][0] == 'jmp') and re.match(r'^0x[0-9a-f]+$', body[a][1][0]) and int(body[a][1][0], 16) <= a for a in body)
    if has_back:
        out.append(f'    let mut pc: u32 = 0x{f:08x};')
        out.append('    loop {')
        out.append('        match pc {')
    else:
        for la in reversed(lead[1:]):
            out.append(f"    'l{la:08x}: {{")
    for k, la in enumerate(lead):
        if has_back:
            out.append(f'            0x{la:08x} => {{')
        elif k:
            out.append(f'    }} // 0x{la:08x}')
        a = la
        D[0] = depth[la]
        while True:
            mn, ops = body[a]
            if mn == 'call':
                t = ops[0]
                if re.match(r'^0x[0-9a-f]+$', t):
                    tt = int(t, 16)
                    if tt in RECURSIVE:
                        out.append(f'                c.push(0x{nxt[a]:08x}); {{ let mut t = *c; f_{tt:08x}(&mut t, bb + {D[0]}); *c = t; }} if c.bad {{ return; }}')
                    else:
                        out.append(f'                c.push(0x{nxt[a]:08x}); f_{tt:08x}(c, bb + {D[0]}); if c.bad {{ return; }}')
                    D[0] += X87_DELTA[int(t, 16)]
                else:
                    out.append('                c.bad = true; return;')
                    break
            elif mn == 'ret':
                n = int(ops[0], 16) if ops else 0
                out.append(f'                c.ret({n}); return;')
                break
            elif mn == 'jmp':
                if re.match(r'^0x[0-9a-f]+$', ops[0]):
                    t = int(ops[0], 16)
                    if has_back:
                        back = ' if c.back() { return; }' if t <= a else ''
                        out.append(f'               {back} pc = 0x{t:08x}; continue;')
                    else:
                        out.append(f"                break 'l{t:08x};")
                else:
                    out.append('                c.bad = true; return;')
                break
            elif mn in COND:
                t = int(ops[0], 16)
                if has_back:
                    back = ' if c.back() { return; }' if t <= a else ''
                    out.append(f'                if {COND[mn]} {{{back} pc = 0x{t:08x}; continue; }}')
                else:
                    out.append(f"                if {COND[mn]} {{ break 'l{t:08x}; }}")
            else:
                for st in gen_ins(a, mn, ops):
                    if st:
                        out.append('                ' + st)
            a = nxt[a]
            if a in leaders or a not in body:
                if has_back:
                    out.append(f'                pc = 0x{a:08x}; continue;')
                elif a not in body:
                    out.append('                c.bad = true; return;')
                break
        if has_back:
            out.append('            }')
    if has_back:
        out.append('            _ => { c.bad = true; return; }')
        out.append('        }')
        out.append('    }')
    out.append('    c.bad = true;')
    out.append('}')
    out.append('')

open(out_file, 'w').write('\n'.join(out))
ranges = []
for f, body in sorted(funcs.items()):
    lo = min(body); hi = max(body)
    ranges.append((lo, nxt[hi]))
import json
json.dump({'roots': [hex(r) for r in roots], 'ranges': [[hex(a), hex(b)] for a, b in ranges]}, open(out_file + '.sig.json', 'w'))
print('Funktionen:', ', '.join(f'{f:08x}:{X87_DELTA[f]:+d}' for f in sorted(funcs)), file=sys.stderr)
