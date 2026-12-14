const CF = 1, PF = 4, AF = 16, ZF = 64, SF = 128, DF = 1024, OF = 2048;
const ARITH = CF | PF | AF | ZF | SF | OF;
const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
    let bits = 0;
    for (let v = i; v; v >>= 1) bits ^= v & 1;
    PARITY[i] = bits ? 0 : PF;
}
const MASK = [0xff, 0xffff, 0, 0xffffffff];

function round24(x: number): number {
    const a = Math.abs(x);
    if (a === 0 || a === Infinity || a !== a) return x;
    if (a >= 1.1754943508222875e-38 && a <= 3.4028234663852886e38) return Math.fround(x);
    const scale = Math.pow(2, Math.floor(Math.log2(a)));
    return Math.fround(x / scale) * scale;
}

const SPLIT = 134217729;

function productError(a: number, b: number, p: number): number {
    const ca = SPLIT * a, ah = ca - (ca - a), al = a - ah;
    const cb = SPLIT * b, bh = cb - (cb - b), bl = b - bh;
    return ((ah * bh - p) + ah * bl + al * bh) + al * bl;
}

function sumError(a: number, b: number, s: number): number {
    const bb = s - a;
    return (a - (s - bb)) + (b - bb);
}

const BITS = new DataView(new ArrayBuffer(8));

function lowestBit(x: number): number {
    BITS.setFloat64(0, x);
    const hi = BITS.getUint32(0), lo = BITS.getUint32(4);
    const exponent = (hi >>> 20) & 0x7ff;
    const mantissaHi = (hi & 0xfffff) | (exponent ? 0x100000 : 0);
    const trailing = lo ? 31 - Math.clz32(lo & -lo) : 32 + (31 - Math.clz32(mantissaHi & -mantissaHi));
    return (exponent || 1) - 1075 + trailing;
}

function fitsExtended(value: number, error: number): boolean {
    if (error === 0) return true;
    if (value === 0) return true;
    return Math.floor(Math.log2(Math.abs(value))) - lowestBit(error) < 64;
}

function fine(x: number): boolean {
    return x === 0 || (Number.isFinite(x) && Math.abs(x) >= 2.2250738585072014e-308);
}

function roundEven(x: number): number {
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
}
const SIGN = [0x80, 0x8000, 0, 0x80000000];

export const InterpStop = { Budget: 1, Translated: 2, Unsupported: 3, Hot: 4, Special: 5, Return: 6 } as const;
export type InterpStop = (typeof InterpStop)[keyof typeof InterpStop];

export interface InterpHost {
    readonly words: Uint32Array;
    readonly bytes: Uint8Array;
    readonly view: DataView;
    readonly guestLimit: number;
    readonly nullLimit: number;
    readonly storeMap: number;
    readonly stopAddress: number;
    readonly yieldAddress: number;
    readonly cpuLayout: Record<string, number>;
    readonly cpuSize: number;
    lookup(address: number): number;
    boundary(address: number): boolean;
    call?: (slot: number, cpu: number) => number;
    eflags?: (cpu: number) => number;
    canExecute?: (address: number) => boolean;
}

export interface InterpResult {
    eip: number;
    executed: number;
    stop: InterpStop;
}

const SCRATCH = new DataView(new ArrayBuffer(8));

function nan32(b: number): boolean {
    return (b & 0x7fffffff) > 0x7f800000;
}

function nan64(lo: number, hi: number): boolean {
    const h = hi & 0x7fffffff;
    return h > 0x7ff00000 || (h === 0x7ff00000 && lo !== 0);
}

function f32(b: number): number {
    SCRATCH.setUint32(0, b, true);
    return SCRATCH.getFloat32(0, true);
}

function b32(x: number): number {
    SCRATCH.setFloat32(0, x, true);
    return SCRATCH.getUint32(0, true);
}

function f64(lo: number, hi: number): number {
    SCRATCH.setUint32(0, lo, true);
    SCRATCH.setUint32(4, hi, true);
    return SCRATCH.getFloat64(0, true);
}

function truncInt(x: number): number {
    if (x !== x) return 0x80000000;
    const v = Math.trunc(x);
    return v < -2147483648 || v > 2147483647 ? 0x80000000 : v >>> 0;
}

const SSE_OPS = new Uint8Array(256);
for (const op of [0x18, 0x2b, 0xae, 0xe7, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x28, 0x29, 0x2a, 0x2c, 0x2d, 0x2e, 0x2f,
    0x51, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x6e, 0x6f, 0x7e, 0x7f,
    0xc2, 0xc6, 0xd6, 0xdb, 0xdf, 0xeb, 0xef]) SSE_OPS[op] = 1;

const LOOP_LIMIT = 24;

export class WwtInterpreter {
    private regs = 0;
    private fl = 0;
    private eip = 0;
    private next = 0;
    private prefix = 0;
    private seg = 0;
    private modrm = 0;
    private ea = 0;
    private regField = 0;
    private eaReg = -1;
    private codePage = -1;
    private readonly visits = new Map<number, number>();
    instructions = 0;
    runs = 0;
    stops = [0, 0, 0, 0, 0, 0, 0];
    private undoAddress: number[] = [];
    private undoSize: number[] = [];
    private undoLow: number[] = [];
    private undoHigh: number[] = [];
    private undoCount = 0;
    private undoBlocks: { address: number; bytes: Uint8Array }[] = [];
    private undoBytes = 0;
    private cpuCopy = new Uint8Array(0);
    private returned = false;
    private callReturn = -1;
    calls = 0;
    lastRolledBack = false;
    failAt = -1;

    constructor(private readonly host: InterpHost) {}

    run(cpu: number, eip: number, flags: number, budget: number): InterpResult {
        const h = this.host;
        const A = h.cpuLayout;
        this.regs = (cpu + A.GPR) >>> 2;
        this.fl = flags;
        this.eip = eip >>> 0;
        this.codePage = -1;
        this.visits.clear();
        this.undoCount = 0;
        this.undoBlocks.length = 0;
        this.undoBytes = 0;
        this.lastRolledBack = false;
        if (this.cpuCopy.length !== h.cpuSize) this.cpuCopy = new Uint8Array(h.cpuSize);
        this.cpuCopy.set(h.bytes.subarray(cpu, cpu + h.cpuSize));
        const entryStack = h.words[this.regs + 4];
        let committed = false;
        let executed = 0;
        let stop: InterpStop = InterpStop.Budget;
        for (;;) {
            const at = this.eip;
            if (executed && (at === h.stopAddress || at === h.yieldAddress)) { stop = InterpStop.Special; break; }
            if (executed >= budget) { stop = InterpStop.Budget; break; }
            this.returned = false;
            this.callReturn = -1;
            if (!this.step()) { this.failAt = at; stop = InterpStop.Unsupported; break; }
            executed++;
            const target = this.eip;
            if (target !== this.next) {
                if (this.returned && h.words[this.regs + 4] - entryStack > 0 && h.words[this.regs + 4] - entryStack < 0x10000) {
                    stop = InterpStop.Return; break;
                }
                if (target === h.stopAddress || target === h.yieldAddress) { stop = InterpStop.Special; break; }
                const slot = h.lookup(target);
                if (slot) {
                    if (this.callReturn < 0 || !h.call || !h.eflags) { stop = InterpStop.Translated; break; }
                    this.commit(cpu);
                    committed = true;
                    this.calls++;
                    const next = h.call(slot, cpu) >>> 0;
                    this.fl = h.eflags(cpu);
                    this.eip = next;
                    this.codePage = -1;
                    if (next !== this.callReturn) { stop = InterpStop.Translated; break; }
                    continue;
                }
                const seen = (this.visits.get(target) ?? 0) + 1;
                this.visits.set(target, seen);
                if (seen > LOOP_LIMIT) { stop = InterpStop.Hot; break; }
            }
        }
        if (!committed && stop !== InterpStop.Translated && stop !== InterpStop.Return && stop !== InterpStop.Special) {
            this.rollback(cpu);
            this.lastRolledBack = executed > 0;
            this.stops[stop]++;
            return { eip: eip >>> 0, executed: 0, stop };
        }
        this.commit(cpu);
        this.instructions += executed;
        this.runs++;
        this.stops[stop]++;
        return { eip: this.eip, executed, stop };
    }

    private commit(cpu: number): void {
        const W = this.host.words, A = this.host.cpuLayout;
        W[(cpu + A.EIP) >>> 2] = this.eip;
        W[(cpu + A.FK) >>> 2] = 0;
        W[(cpu + A.FR) >>> 2] = this.fl & ARITH;
        W[(cpu + A.DF) >>> 2] = (this.fl >>> 10) & 1;
    }

    private rollback(cpu: number): void {
        const h = this.host, v = h.view;
        for (let j = this.undoCount - 1; j >= 0; j--) {
            const a = this.undoAddress[j], size = this.undoSize[j];
            if (size === 8) { v.setUint32(a, this.undoLow[j], true); v.setUint32(a + 4, this.undoHigh[j], true); }
            else if (size === 4) v.setUint32(a, this.undoLow[j], true);
            else if (size === 2) v.setUint16(a, this.undoLow[j], true);
            else if (size === 1) h.bytes[a] = this.undoLow[j];
            else h.bytes.set(this.undoBlocks[this.undoLow[j]].bytes, a);
        }
        h.bytes.set(this.cpuCopy, cpu);
    }

    private log(address: number, size: number): void {
        const v = this.host.view;
        const n = this.undoCount++;
        this.undoAddress[n] = address;
        this.undoSize[n] = size;
        this.undoLow[n] = size >= 4 ? v.getUint32(address, true) : size === 2 ? v.getUint16(address, true) : this.host.bytes[address];
        this.undoHigh[n] = size === 8 ? v.getUint32(address + 4, true) : 0;
    }

    private logBlock(address: number, size: number): boolean {
        if (this.undoBytes + size > 1 << 16) return false;
        this.undoBytes += size;
        const n = this.undoCount++;
        this.undoAddress[n] = address;
        this.undoSize[n] = 0;
        this.undoLow[n] = this.undoBlocks.length;
        this.undoBlocks.push({ address, bytes: this.host.bytes.slice(address, address + size) });
        return true;
    }

    private codeOk(address: number, length: number): boolean {
        const h = this.host;
        if (address < h.nullLimit || address + length > h.guestLimit) return false;
        const page = address >>> 12;
        const last = (address + length - 1) >>> 12;
        if (page !== this.codePage) {
            if (h.canExecute && !h.canExecute(address)) return false;
            this.codePage = page;
        }
        if (last !== page) {
            if (h.canExecute && !h.canExecute(last << 12)) return false;
        }
        return true;
    }

    private readable(address: number, size: number): boolean {
        const h = this.host;
        return address >= h.nullLimit && address + size <= h.guestLimit && address + size > address;
    }

    private writable(address: number, size: number): boolean {
        const h = this.host;
        if (!this.readable(address, size)) return false;
        const map = h.bytes;
        const last = (address + size - 1) >>> 12;
        for (let page = address >>> 12; page <= last; page++) {
            if (map[h.storeMap + page]) return false;
        }
        return true;
    }

    private fetch8(): number {
        return this.host.bytes[this.next++];
    }

    private fetch16(): number {
        const v = this.host.view.getUint16(this.next, true);
        this.next += 2;
        return v;
    }

    private fetch32(): number {
        const v = this.host.view.getUint32(this.next, true);
        this.next += 4;
        return v;
    }

    private reg(i: number, w: number): number {
        const W = this.host.words;
        if (w === 3) return W[this.regs + i];
        if (w === 1) return W[this.regs + i] & 0xffff;
        return i < 4 ? W[this.regs + i] & 0xff : (W[this.regs + i - 4] >>> 8) & 0xff;
    }

    private setReg(i: number, w: number, v: number): void {
        const W = this.host.words;
        if (w === 3) W[this.regs + i] = v;
        else if (w === 1) W[this.regs + i] = (W[this.regs + i] & 0xffff0000) | (v & 0xffff);
        else if (i < 4) W[this.regs + i] = (W[this.regs + i] & 0xffffff00) | (v & 0xff);
        else W[this.regs + i - 4] = (W[this.regs + i - 4] & 0xffff00ff) | ((v & 0xff) << 8);
    }

    private load(address: number, w: number): number {
        const v = this.host.view;
        return w === 3 ? v.getUint32(address, true) : w === 1 ? v.getUint16(address, true) : this.host.bytes[address];
    }

    private store(address: number, w: number, value: number, logged = true): void {
        const v = this.host.view;
        if (logged) this.log(address, w === 3 ? 4 : w === 1 ? 2 : 1);
        if (w === 3) v.setUint32(address, value, true);
        else if (w === 1) v.setUint16(address, value, true);
        else this.host.bytes[address] = value;
    }

    private decodeModrm(): boolean {
        const m = this.fetch8();
        this.modrm = m;
        this.regField = (m >>> 3) & 7;
        const mod = m >>> 6;
        const rm = m & 7;
        if (mod === 3) { this.eaReg = rm; return true; }
        this.eaReg = -1;
        if (this.prefix & 0x67) return false;
        const W = this.host.words;
        let ea = 0;
        if (rm === 4) {
            const sib = this.fetch8();
            const scale = sib >>> 6, index = (sib >>> 3) & 7, base = sib & 7;
            if (base === 5 && mod === 0) ea = this.fetch32();
            else ea = W[this.regs + base];
            if (index !== 4) ea = (ea + (W[this.regs + index] << scale)) >>> 0;
        } else if (rm === 5 && mod === 0) {
            ea = this.fetch32();
        } else {
            ea = W[this.regs + rm];
        }
        if (mod === 1) ea = (ea + ((this.fetch8() << 24) >> 24)) >>> 0;
        else if (mod === 2) ea = (ea + this.fetch32()) >>> 0;
        this.ea = (ea + this.seg) >>> 0;
        return true;
    }

    private readRm(w: number): number | undefined {
        if (this.eaReg >= 0) return this.reg(this.eaReg, w);
        const size = w === 3 ? 4 : w === 1 ? 2 : 1;
        if (!this.readable(this.ea, size)) return undefined;
        return this.load(this.ea, w);
    }

    private rmWritable(w: number): boolean {
        if (this.eaReg >= 0) return true;
        return this.writable(this.ea, w === 3 ? 4 : w === 1 ? 2 : 1);
    }

    private writeRm(w: number, v: number): void {
        if (this.eaReg >= 0) this.setReg(this.eaReg, w, v);
        else this.store(this.ea, w, v);
    }

    private szp(r: number, w: number): number {
        const m = MASK[w];
        r &= m;
        return (r === 0 ? ZF : 0) | (r & SIGN[w] ? SF : 0) | PARITY[r & 0xff];
    }

    private alu(op: number, a: number, b: number, w: number): number {
        const m = MASK[w], s = SIGN[w];
        a = (a & m) >>> 0; b = (b & m) >>> 0;
        let r: number, f: number;
        switch (op) {
            case 0: {
                r = (a + b) >>> 0;
                const rr = w === 3 ? r : r & m;
                f = this.szp(rr, w) | ((a ^ b ^ rr) & 0x10 ? AF : 0) | ((~(a ^ b) & (a ^ rr) & s) ? OF : 0);
                if (w === 3 ? r < a : (a + b) > m) f |= CF;
                r = rr; break;
            }
            case 2: {
                const c = this.fl & CF ? 1 : 0;
                const full = a + b + c;
                r = (w === 3 ? full >>> 0 : full & m) >>> 0;
                f = this.szp(r, w) | ((a ^ b ^ r) & 0x10 ? AF : 0) | ((~(a ^ b) & (a ^ r) & s) ? OF : 0) | (full > m ? CF : 0);
                break;
            }
            case 3: {
                const c = this.fl & CF ? 1 : 0;
                r = ((a - b - c) & m) >>> 0;
                f = this.szp(r, w) | ((a ^ b ^ r) & 0x10 ? AF : 0) | (((a ^ b) & (a ^ r) & s) ? OF : 0) | (a < b + c ? CF : 0);
                break;
            }
            case 5: case 7: {
                r = ((a - b) & m) >>> 0;
                f = this.szp(r, w) | ((a ^ b ^ r) & 0x10 ? AF : 0) | (((a ^ b) & (a ^ r) & s) ? OF : 0) | (a < b ? CF : 0);
                break;
            }
            case 1: r = ((a | b) & m) >>> 0; f = this.szp(r, w); break;
            case 4: r = ((a & b) & m) >>> 0; f = this.szp(r, w); break;
            default: r = ((a ^ b) & m) >>> 0; f = this.szp(r, w); break;
        }
        this.fl = (this.fl & ~ARITH) | f;
        return r;
    }

    private incdec(a: number, w: number, dec: boolean): number {
        const m = MASK[w], s = SIGN[w];
        a = (a & m) >>> 0;
        const r = ((dec ? a - 1 : a + 1) & m) >>> 0;
        let f = this.szp(r, w) | ((a ^ r) & 0x10 ? AF : 0);
        if (dec ? a === s : r === s) f |= OF;
        this.fl = (this.fl & ~(ARITH & ~CF)) | f;
        return r;
    }

    private cond(cc: number): boolean {
        const f = this.fl;
        let r: boolean;
        switch (cc >>> 1) {
            case 0: r = !!(f & OF); break;
            case 1: r = !!(f & CF); break;
            case 2: r = !!(f & ZF); break;
            case 3: r = !!(f & (CF | ZF)); break;
            case 4: r = !!(f & SF); break;
            case 5: r = !!(f & PF); break;
            case 6: r = !(f & SF) !== !(f & OF); break;
            default: r = !!(f & ZF) || (!(f & SF) !== !(f & OF)); break;
        }
        return cc & 1 ? !r : r;
    }

    private push(v: number, w: number): boolean {
        const W = this.host.words;
        const size = w === 3 ? 4 : 2;
        const sp = (W[this.regs + 4] - size) >>> 0;
        if (!this.writable(sp, size)) return false;
        this.store(sp, w, v);
        W[this.regs + 4] = sp;
        return true;
    }

    private shift(op: number, a: number, count: number, w: number): number | undefined {
        const m = MASK[w], s = SIGN[w], bits = w === 3 ? 32 : w === 1 ? 16 : 8;
        count &= 31;
        a = (a & m) >>> 0;
        if (count === 0) return a;
        let r: number, f = this.fl;
        switch (op) {
            case 0: {
                const c = count % bits;
                r = c ? (((a << c) | (a >>> (bits - c))) & m) >>> 0 : a;
                f = (f & ~(CF | OF)) | (r & 1 ? CF : 0);
                if (count === 1) f |= ((r & s ? 1 : 0) ^ (r & 1)) ? OF : 0;
                this.fl = f; return r;
            }
            case 1: {
                const c = count % bits;
                r = c ? (((a >>> c) | (a << (bits - c))) & m) >>> 0 : a;
                f = (f & ~(CF | OF)) | (r & s ? CF : 0);
                if (count === 1) f |= (((r >>> (bits - 1)) ^ (r >>> (bits - 2))) & 1) ? OF : 0;
                this.fl = f; return r;
            }
            case 4: case 6: {
                if (count > bits) return undefined;
                const wide = count === 32 ? 0 : (a << count) >>> 0;
                r = (wide & m) >>> 0;
                const cf = count <= bits ? ((a >>> (bits - count)) & 1) : 0;
                f = (f & ~ARITH) | this.szp(r, w) | (cf ? CF : 0);
                if (count === 1) f |= ((r & s ? 1 : 0) ^ cf) ? OF : 0;
                this.fl = f; return r;
            }
            case 5: {
                if (count > bits) return undefined;
                r = count === 32 ? 0 : (a >>> count) >>> 0;
                const cf = (a >>> (count - 1)) & 1;
                f = (f & ~ARITH) | this.szp(r, w) | (cf ? CF : 0);
                if (count === 1) f |= a & s ? OF : 0;
                this.fl = f; return r;
            }
            case 7: {
                const sa = w === 3 ? a | 0 : w === 1 ? (a << 16) >> 16 : (a << 24) >> 24;
                const c = Math.min(count, bits - 1);
                r = ((sa >> c) & m) >>> 0;
                const cf = count >= bits ? (sa < 0 ? 1 : 0) : (sa >> (count - 1)) & 1;
                f = (f & ~ARITH) | this.szp(r, w) | (cf ? CF : 0);
                this.fl = f; return r;
            }
            default: return undefined;
        }
    }

    private step(): boolean {
        const h = this.host;
        const W = h.words;
        const start = this.eip;
        if (!this.codeOk(start, 16) || h.boundary(start)) return false;
        this.next = start;
        this.prefix = 0;
        this.seg = 0;
        let w = 3;
        let rep = 0;
        let op = this.fetch8();
        for (let n = 0; ; n++) {
            if (n > 4) return false;
            if (op === 0x66) { w = 1; this.prefix |= 0x100; }
            else if (op === 0x67) this.prefix |= 0x67;
            else if (op === 0xf3 || op === 0xf2) rep = op;
            else if (op === 0x64) this.seg = W[(this.regs << 2) - this.host.cpuLayout.GPR + this.host.cpuLayout.FS_BASE >>> 2];
            else if (op === 0x65) this.seg = W[(this.regs << 2) - this.host.cpuLayout.GPR + this.host.cpuLayout.GS_BASE >>> 2];
            else if (op === 0x2e || op === 0x3e || op === 0x26 || op === 0x36 || op === 0xf0) { }
            else break;
            op = this.fetch8();
        }
        if (this.prefix & 0x67) return false;
        if (op < 0x40 && (op & 7) < 6) {
            const aluOp = [0, 1, 2, 3, 4, 5, 6, 7][op >>> 3];
            const kind = op & 7;
            const width = kind & 1 ? w : 0;
            let a: number, b: number;
            if (kind < 4) {
                if (!this.decodeModrm()) return false;
                const rmv = this.readRm(width);
                if (rmv === undefined) return false;
                if (kind < 2) {
                    a = rmv; b = this.reg(this.regField, width);
                    if (aluOp !== 7 && !this.rmWritable(width)) return false;
                    const r = this.alu(aluOp, a, b, width);
                    if (aluOp !== 7) this.writeRm(width, r);
                } else {
                    a = this.reg(this.regField, width); b = rmv;
                    const r = this.alu(aluOp, a, b, width);
                    if (aluOp !== 7) this.setReg(this.regField, width, r);
                }
            } else {
                a = this.reg(0, width);
                b = width === 0 ? this.fetch8() : width === 1 ? this.fetch16() : this.fetch32();
                const r = this.alu(aluOp, a, b, width);
                if (aluOp !== 7) this.setReg(0, width, r);
            }
            this.eip = this.next;
            return true;
        }
        if (op >= 0x40 && op <= 0x4f) {
            const i = op & 7;
            this.setReg(i, w, this.incdec(this.reg(i, w), w, op >= 0x48));
            this.eip = this.next; return true;
        }
        if (op >= 0x50 && op <= 0x57) {
            if (!this.push(this.reg(op & 7, w), w)) return false;
            this.eip = this.next; return true;
        }
        if (op >= 0x58 && op <= 0x5f) {
            const size = w === 3 ? 4 : 2;
            const sp = W[this.regs + 4];
            if (!this.readable(sp, size)) return false;
            const v = this.load(sp, w);
            W[this.regs + 4] = (sp + size) >>> 0;
            this.setReg(op & 7, w, v);
            this.eip = this.next; return true;
        }
        if (op >= 0x70 && op <= 0x7f) {
            const d = (this.fetch8() << 24) >> 24;
            this.eip = this.cond(op & 15) ? (this.next + d) >>> 0 : this.next;
            return true;
        }
        if (op >= 0x90 && op <= 0x97) {
            if (op !== 0x90 || rep) {
                if (op === 0x90) return false;
                const i = op & 7, t = this.reg(0, w);
                this.setReg(0, w, this.reg(i, w)); this.setReg(i, w, t);
            }
            this.eip = this.next; return true;
        }
        if (op >= 0xb0 && op <= 0xb7) { this.setReg(op & 7, 0, this.fetch8()); this.eip = this.next; return true; }
        if (op >= 0xb8 && op <= 0xbf) { this.setReg(op & 7, w, w === 3 ? this.fetch32() : this.fetch16()); this.eip = this.next; return true; }
        switch (op) {
            case 0x68: if (!this.push(w === 3 ? this.fetch32() : this.fetch16(), w)) return false; this.eip = this.next; return true;
            case 0x6a: if (!this.push(((this.fetch8() << 24) >> 24) >>> 0, w)) return false; this.eip = this.next; return true;
            case 0x69: case 0x6b: {
                if (!this.decodeModrm()) return false;
                const a = this.readRm(w); if (a === undefined) return false;
                const imm = op === 0x6b ? (this.fetch8() << 24) >> 24 : w === 3 ? this.fetch32() | 0 : (this.fetch16() << 16) >> 16;
                this.imul(this.regField, a, imm, w);
                this.eip = this.next; return true;
            }
            case 0x80: case 0x81: case 0x83: {
                const width = op === 0x80 ? 0 : w;
                if (!this.decodeModrm()) return false;
                const a = this.readRm(width); if (a === undefined) return false;
                const b = op === 0x81 ? (width === 3 ? this.fetch32() : this.fetch16()) : ((this.fetch8() << 24) >> 24) >>> 0;
                const aluOp = this.regField;
                if (aluOp !== 7 && !this.rmWritable(width)) return false;
                const r = this.alu(aluOp, a, b, width);
                if (aluOp !== 7) this.writeRm(width, r);
                this.eip = this.next; return true;
            }
            case 0x84: case 0x85: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm()) return false;
                const a = this.readRm(width); if (a === undefined) return false;
                this.alu(4, a, this.reg(this.regField, width), width);
                this.eip = this.next; return true;
            }
            case 0x86: case 0x87: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm()) return false;
                const a = this.readRm(width); if (a === undefined || !this.rmWritable(width)) return false;
                this.writeRm(width, this.reg(this.regField, width));
                this.setReg(this.regField, width, a);
                this.eip = this.next; return true;
            }
            case 0x88: case 0x89: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm() || !this.rmWritable(width)) return false;
                this.writeRm(width, this.reg(this.regField, width));
                this.eip = this.next; return true;
            }
            case 0x8a: case 0x8b: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm()) return false;
                const a = this.readRm(width); if (a === undefined) return false;
                this.setReg(this.regField, width, a);
                this.eip = this.next; return true;
            }
            case 0x8d: {
                if (this.seg) return false;
                if (!this.decodeModrm() || this.eaReg >= 0) return false;
                this.setReg(this.regField, w, this.ea);
                this.eip = this.next; return true;
            }
            case 0x8f: {
                if (!this.decodeModrm() || this.regField !== 0 || w !== 3) return false;
                const sp = W[this.regs + 4];
                if (!this.readable(sp, 4)) return false;
                if (this.eaReg < 0 && ((this.modrm & 7) === 4)) return false;
                if (!this.rmWritable(3)) return false;
                const v = this.load(sp, 3);
                W[this.regs + 4] = (sp + 4) >>> 0;
                this.writeRm(3, v);
                this.eip = this.next; return true;
            }
            case 0x98: if (w === 3) W[this.regs] = (W[this.regs] << 16) >> 16; else this.setReg(0, 1, (W[this.regs] << 24 >> 24) & 0xffff); this.eip = this.next; return true;
            case 0x99: if (w !== 3) return false; W[this.regs + 2] = (W[this.regs] | 0) < 0 ? 0xffffffff : 0; this.eip = this.next; return true;
            case 0x9e: this.fl = (this.fl & ~(SF | ZF | AF | PF | CF)) | (((W[this.regs] >>> 8) & 0xff) & (SF | ZF | AF | PF | CF)); this.eip = this.next; return true;
            case 0x9f: this.setReg(4, 0, (this.fl & (SF | ZF | AF | PF | CF)) | 2); this.eip = this.next; return true;
            case 0xa0: case 0xa1: case 0xa2: case 0xa3: {
                const width = op & 1 ? w : 0;
                const size = width === 3 ? 4 : width === 1 ? 2 : 1;
                const addr = (this.fetch32() + this.seg) >>> 0;
                if (op < 0xa2) {
                    if (!this.readable(addr, size)) return false;
                    this.setReg(0, width, this.load(addr, width));
                } else {
                    if (!this.writable(addr, size)) return false;
                    this.store(addr, width, this.reg(0, width));
                }
                this.eip = this.next; return true;
            }
            case 0xa4: case 0xa5: case 0xaa: case 0xab: return this.string(op, op & 1 ? w : 0, rep);
            case 0xa8: case 0xa9: {
                const width = op & 1 ? w : 0;
                const b = width === 0 ? this.fetch8() : width === 1 ? this.fetch16() : this.fetch32();
                this.alu(4, this.reg(0, width), b, width);
                this.eip = this.next; return true;
            }
            case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm()) return false;
                const a = this.readRm(width); if (a === undefined || !this.rmWritable(width)) return false;
                const count = op <= 0xc1 ? this.fetch8() : op <= 0xd1 ? 1 : W[this.regs + 1] & 0xff;
                const r = this.shift(this.regField, a, count, width);
                if (r === undefined) return false;
                this.writeRm(width, r);
                this.eip = this.next; return true;
            }
            case 0xc2: case 0xc3: {
                if (w !== 3) return false;
                const n = op === 0xc2 ? this.fetch16() : 0;
                const sp = W[this.regs + 4];
                if (!this.readable(sp, 4)) return false;
                this.eip = this.load(sp, 3);
                W[this.regs + 4] = (sp + 4 + n) >>> 0;
                this.returned = true;
                return true;
            }
            case 0xc6: case 0xc7: {
                const width = op & 1 ? w : 0;
                if (!this.decodeModrm() || this.regField !== 0) return false;
                const v = width === 0 ? this.fetch8() : width === 1 ? this.fetch16() : this.fetch32();
                if (!this.rmWritable(width)) return false;
                this.writeRm(width, v);
                this.eip = this.next; return true;
            }
            case 0xc9: {
                if (w !== 3) return false;
                const bp = W[this.regs + 5];
                if (!this.readable(bp, 4)) return false;
                W[this.regs + 5] = this.load(bp, 3);
                W[this.regs + 4] = (bp + 4) >>> 0;
                this.eip = this.next; return true;
            }
            case 0xe8: {
                if (w !== 3) return false;
                const d = this.fetch32();
                if (!this.push(this.next, 3)) return false;
                this.callReturn = this.next;
                this.eip = (this.next + d) >>> 0;
                return true;
            }
            case 0xe9: if (w !== 3) return false; { const d = this.fetch32(); this.eip = (this.next + d) >>> 0; } return true;
            case 0xeb: { const d = (this.fetch8() << 24) >> 24; this.eip = (this.next + d) >>> 0; } return true;
            case 0xf5: this.fl ^= CF; this.eip = this.next; return true;
            case 0xf8: this.fl &= ~CF; this.eip = this.next; return true;
            case 0xf9: this.fl |= CF; this.eip = this.next; return true;
            case 0xfc: this.fl &= ~DF; this.eip = this.next; return true;
            case 0xfd: this.fl |= DF; this.eip = this.next; return true;
            case 0xf6: case 0xf7: return this.group3(op & 1 ? w : 0);
            case 0xfe: case 0xff: return this.group45(op, op & 1 ? w : 0);
            case 0x0f: return this.twoByte(w, rep);
            case 0x9b: this.eip = this.next; return true;
            case 0xd8: case 0xd9: case 0xda: case 0xdb: case 0xdc: case 0xdd: case 0xde: case 0xdf:
                return w === 3 && this.x87(op);
            default: return false;
        }
    }

    private fpuWord(offset: number): number {
        return this.host.words[((this.regs << 2) - this.host.cpuLayout.GPR + offset) >>> 2];
    }

    private fpuAt(offset: number): number {
        return (this.regs << 2) - this.host.cpuLayout.GPR + offset;
    }

    private fpuRead(i: number): number | undefined {
        const A = this.host.cpuLayout, b = this.host.bytes, v = this.host.view;
        const top = this.fpuWord(A.FPU_TOP) & 7;
        const phys = (top + i) & 7;
        if (!(b[this.fpuAt(A.FPU_TAG)] & (1 << phys))) return undefined;
        if (b[this.fpuAt(A.FPU_I64_VALID)] & (1 << phys)) return undefined;
        if (v.getUint32(this.fpuAt(A.FPU_EXT_HI) + phys * 4, true)) return undefined;
        const x = v.getFloat64(this.fpuAt(A.FPU_ST) + phys * 8, true);
        return fine(x) ? x : undefined;
    }

    private fpuWrite(i: number, value: number): void {
        const A = this.host.cpuLayout, b = this.host.bytes, v = this.host.view;
        const phys = ((this.fpuWord(A.FPU_TOP) & 7) + i) & 7;
        v.setFloat64(this.fpuAt(A.FPU_ST) + phys * 8, value, true);
        v.setUint32(this.fpuAt(A.FPU_EXT_HI) + phys * 4, 0, true);
        b[this.fpuAt(A.FPU_I64_VALID)] &= ~(1 << phys);
        b[this.fpuAt(A.FPU_TAG)] |= 1 << phys;
    }

    private fpuFreeBelow(): boolean {
        const A = this.host.cpuLayout;
        const phys = ((this.fpuWord(A.FPU_TOP) & 7) + 7) & 7;
        return !(this.host.bytes[this.fpuAt(A.FPU_TAG)] & (1 << phys));
    }

    private fpuPush(value: number): void {
        const A = this.host.cpuLayout, W = this.host.words;
        const at = this.fpuAt(A.FPU_TOP) >>> 2;
        W[at] = (W[at] + 7) & 7;
        this.fpuWrite(0, value);
    }

    private fpuPop(): void {
        const A = this.host.cpuLayout, W = this.host.words;
        const at = this.fpuAt(A.FPU_TOP) >>> 2;
        const phys = W[at] & 7;
        this.host.bytes[this.fpuAt(A.FPU_TAG)] &= ~(1 << phys);
        W[at] = (phys + 1) & 7;
    }

    private fpuCompare(a: number, b: number): void {
        const A = this.host.cpuLayout, v = this.host.view;
        const at = this.fpuAt(A.FPU_SW);
        const c = a !== a || b !== b ? 0x4500 : a < b ? 0x0100 : a === b ? 0x4000 : 0;
        v.setUint16(at, (v.getUint16(at, true) & ~0x4700) | c, true);
    }

    private x87(op: number): boolean {
        const A = this.host.cpuLayout, v = this.host.view;
        const cw = v.getUint16(this.fpuAt(A.FPU_CW), true);
        if ((cw & 0x3f) !== 0x3f || (cw & 0xc00)) return false;
        const pc24 = (cw & 0x300) === 0;
        const pc64 = (cw & 0x300) === 0x300;
        let inexact = false;
        let invalid = false;
        const round = (x: number, error: number): number => {
            if (!Number.isFinite(x) || (x !== 0 && Math.abs(x) < 2.2250738585072014e-308)) invalid = true;
            const r = pc24 ? round24(x) : x;
            if (r !== x || error === Infinity || (error !== 0 && (!pc64 || !fitsExtended(x, error)))) inexact = true;
            return r;
        };
        if (!this.decodeModrm()) return false;
        const r = this.regField;
        const mem = this.eaReg < 0;
        const arith = (k: number, a: number, b: number): number => {
            if (!Number.isFinite(a) || !Number.isFinite(b)) { invalid = true; return 0; }
            switch (k) {
                case 0: { const r = a + b; return round(r, sumError(a, b, r)); }
                case 1: { const r = a * b; return round(r, productError(a, b, r)); }
                case 4: { const r = a - b; return round(r, sumError(a, -b, r)); }
                case 5: { const r = b - a; return round(r, sumError(b, -a, r)); }
                case 6: { if (b === 0) { invalid = true; return 0; } const r = a / b; return round(r, r * b === a && productError(r, b, r * b) === 0 ? 0 : Infinity); }
                default: { if (a === 0) { invalid = true; return 0; } const r = b / a; return round(r, r * a === b && productError(r, a, r * a) === 0 ? 0 : Infinity); }
            }
        };
        const commit = (): boolean => {
            if (invalid) return false;
            if (inexact) {
                const at = this.fpuAt(A.FPU_SW);
                v.setUint16(at, v.getUint16(at, true) | 0x20, true);
            }
            this.eip = this.next;
            return true;
        };
        if (op === 0xd8 || op === 0xdc) {
            const st0 = this.fpuRead(0); if (st0 === undefined) return false;
            if (mem) {
                const size = op === 0xd8 ? 4 : 8;
                if (!this.readable(this.ea, size)) return false;
                const src = size === 4 ? v.getFloat32(this.ea, true) : v.getFloat64(this.ea, true);
                if (!fine(src)) return false;
                if (r === 2 || r === 3) { this.fpuCompare(st0, src); if (r === 3) this.fpuPop(); }
                else { const x = arith(r, st0, src); if (invalid) return false; this.fpuWrite(0, x); }
            } else {
                const i = this.modrm & 7;
                const sti = this.fpuRead(i); if (sti === undefined) return false;
                if (r === 2 || r === 3) {
                    if (op === 0xdc) return false;
                    this.fpuCompare(st0, sti); if (r === 3) this.fpuPop();
                } else {
                    const x = op === 0xd8 ? arith(r, st0, sti) : arith(r ^ (r >= 4 ? 1 : 0), sti, st0);
                    if (invalid) return false;
                    this.fpuWrite(op === 0xd8 ? 0 : i, x);
                }
            }
            return commit();
        }
        if ((op === 0xda || op === 0xde) && mem) {
            const st0 = this.fpuRead(0); if (st0 === undefined) return false;
            const size = op === 0xda ? 4 : 2;
            if (!this.readable(this.ea, size)) return false;
            const src = size === 4 ? v.getInt32(this.ea, true) : v.getInt16(this.ea, true);
            if (r === 2 || r === 3) { this.fpuCompare(st0, src); if (r === 3) this.fpuPop(); }
            else { const x = arith(r, st0, src); if (invalid) return false; this.fpuWrite(0, x); }
            return commit();
        }
        if (op === 0xde) {
            const i = this.modrm & 7;
            const st0 = this.fpuRead(0); if (st0 === undefined) return false;
            if (r === 3) {
                if (i !== 1) return false;
                const st1 = this.fpuRead(1); if (st1 === undefined) return false;
                this.fpuCompare(st0, st1); this.fpuPop(); this.fpuPop();
                this.eip = this.next; return true;
            }
            if (r === 2) return false;
            const sti = this.fpuRead(i); if (sti === undefined) return false;
            const x = arith(r ^ (r >= 4 ? 1 : 0), sti, st0);
            if (invalid) return false;
            this.fpuWrite(i, x);
            this.fpuPop();
            return commit();
        }
        if (op === 0xd9) {
            if (mem) {
                if (r === 0) {
                    if (!this.readable(this.ea, 4) || !this.fpuFreeBelow()) return false;
                    const x = v.getFloat32(this.ea, true);
                    if (!fine(x)) return false;
                    this.fpuPush(x);
                } else if (r === 2 || r === 3) {
                    const st0 = this.fpuRead(0); if (st0 === undefined || !this.writable(this.ea, 4)) return false;
                    const x = Math.fround(st0);
                    if (!fine(x)) return false;
                    this.log(this.ea, 4); v.setFloat32(this.ea, x, true);
                    if (x !== st0) inexact = true;
                    if (r === 3) this.fpuPop();
                    return commit();
                } else if (r === 5) {
                    if (!this.readable(this.ea, 2)) return false;
                    v.setUint16(this.fpuAt(A.FPU_CW), v.getUint16(this.ea, true), true);
                } else if (r === 7) {
                    if (!this.writable(this.ea, 2)) return false;
                    this.log(this.ea, 2); v.setUint16(this.ea, cw, true);
                } else return false;
                this.eip = this.next; return true;
            }
            const m = this.modrm;
            if (m >= 0xc0 && m <= 0xc7) {
                const sti = this.fpuRead(m & 7); if (sti === undefined || !this.fpuFreeBelow()) return false;
                this.fpuPush(sti);
            } else if (m >= 0xc8 && m <= 0xcf) {
                const st0 = this.fpuRead(0), sti = this.fpuRead(m & 7);
                if (st0 === undefined || sti === undefined) return false;
                this.fpuWrite(0, sti); this.fpuWrite(m & 7, st0);
            } else if (m === 0xe0 || m === 0xe1 || m === 0xfa) {
                const st0 = this.fpuRead(0); if (st0 === undefined) return false;
                if (m === 0xfa) {
                    if (st0 < 0) return false;
                    const q = Math.sqrt(st0);
                    const x = round(q, q * q === st0 && productError(q, q, q * q) === 0 ? 0 : Infinity);
                    if (invalid) return false;
                    this.fpuWrite(0, x);
                    return commit();
                }
                this.fpuWrite(0, m === 0xe0 ? -st0 : Math.abs(st0));
            } else if (m === 0xe8 || m === 0xee) {
                if (!this.fpuFreeBelow()) return false;
                this.fpuPush(m === 0xe8 ? 1 : 0);
            } else if (m === 0xe4) {
                const st0 = this.fpuRead(0); if (st0 === undefined) return false;
                this.fpuCompare(st0, 0);
            } else return false;
            this.eip = this.next; return true;
        }
        if (op === 0xdd) {
            if (mem) {
                if (r === 0) {
                    if (!this.readable(this.ea, 8) || !this.fpuFreeBelow()) return false;
                    const x = v.getFloat64(this.ea, true);
                    if (!fine(x)) return false;
                    this.fpuPush(x);
                } else if (r === 2 || r === 3) {
                    const st0 = this.fpuRead(0); if (st0 === undefined || !this.writable(this.ea, 8)) return false;
                    this.log(this.ea, 8); v.setFloat64(this.ea, st0, true);
                    if (r === 3) this.fpuPop();
                } else if (r === 7) {
                    if (!this.writable(this.ea, 2)) return false;
                    this.log(this.ea, 2); v.setUint16(this.ea, (v.getUint16(this.fpuAt(A.FPU_SW), true) & ~0x3800) | ((this.fpuWord(A.FPU_TOP) & 7) << 11), true);
                } else return false;
                this.eip = this.next; return true;
            }
            const m = this.modrm, i = m & 7;
            const st0 = this.fpuRead(0); if (st0 === undefined) return false;
            if (m >= 0xd0 && m <= 0xdf) {
                this.fpuWrite(i, st0);
                if (m >= 0xd8) this.fpuPop();
            } else if (m >= 0xe0 && m <= 0xef) {
                const sti = this.fpuRead(i); if (sti === undefined) return false;
                this.fpuCompare(st0, sti);
                if (m >= 0xe8) this.fpuPop();
            } else return false;
            this.eip = this.next; return true;
        }
        if (op === 0xda) {
            if (this.modrm !== 0xe9) return false;
            const st0 = this.fpuRead(0), st1 = this.fpuRead(1);
            if (st0 === undefined || st1 === undefined) return false;
            this.fpuCompare(st0, st1); this.fpuPop(); this.fpuPop();
            this.eip = this.next; return true;
        }
        if (op === 0xdb) {
            if (!mem) return false;
            if (r === 0) {
                if (!this.readable(this.ea, 4) || !this.fpuFreeBelow()) return false;
                this.fpuPush(v.getInt32(this.ea, true));
            } else if (r === 2 || r === 3) {
                const st0 = this.fpuRead(0); if (st0 === undefined || !this.writable(this.ea, 4)) return false;
                const n = roundEven(st0);
                if (!(n >= -2147483648 && n <= 2147483647)) return false;
                this.log(this.ea, 4); v.setInt32(this.ea, n, true);
                if (n !== st0) inexact = true;
                if (r === 3) this.fpuPop();
                return commit();
            } else return false;
            this.eip = this.next; return true;
        }
        if (op === 0xdf) {
            if (!mem) {
                if (this.modrm !== 0xe0) return false;
                this.setReg(0, 1, (v.getUint16(this.fpuAt(A.FPU_SW), true) & ~0x3800) | ((this.fpuWord(A.FPU_TOP) & 7) << 11));
                this.eip = this.next; return true;
            }
            if (r === 0) {
                if (!this.readable(this.ea, 2) || !this.fpuFreeBelow()) return false;
                this.fpuPush(v.getInt16(this.ea, true));
                this.eip = this.next; return true;
            }
            return false;
        }
        return false;
    }

    private imul(dst: number, a: number, b: number, w: number): void {
        const sa = w === 3 ? a | 0 : (a << 16) >> 16;
        const full = BigInt(sa) * BigInt(b);
        const r = w === 3 ? Number(BigInt.asIntN(32, full)) : Number(BigInt.asIntN(16, full));
        const over = BigInt(r) !== full;
        this.fl = (this.fl & ~ARITH) | (over ? CF | OF : 0) | this.szp(r >>> 0, w);
        this.setReg(dst, w, r >>> 0);
    }

    private group3(w: number): boolean {
        const W = this.host.words;
        if (!this.decodeModrm()) return false;
        const sub = this.regField;
        const a = this.readRm(w); if (a === undefined) return false;
        switch (sub) {
            case 0: case 1: {
                const b = w === 0 ? this.fetch8() : w === 1 ? this.fetch16() : this.fetch32();
                this.alu(4, a, b, w); break;
            }
            case 2: if (!this.rmWritable(w)) return false; this.writeRm(w, ~a & MASK[w]); break;
            case 3: {
                if (!this.rmWritable(w)) return false;
                const r = this.alu(5, 0, a, w);
                this.fl = (this.fl & ~CF) | (a & MASK[w] ? CF : 0);
                this.writeRm(w, r); break;
            }
            case 4: case 5: {
                if (w !== 3) return false;
                const x = W[this.regs];
                const full = sub === 4 ? BigInt(x) * BigInt(a) : BigInt(x | 0) * BigInt(a | 0);
                const lo = Number(BigInt.asUintN(32, full)), hi = Number(BigInt.asUintN(32, full >> 32n));
                W[this.regs] = lo; W[this.regs + 2] = hi;
                const over = sub === 4 ? hi !== 0 : BigInt.asIntN(32, full) !== full;
                this.fl = (this.fl & ~ARITH) | (over ? CF | OF : 0) | this.szp(lo, 3);
                break;
            }
            case 6: case 7: {
                if (w !== 3 || a === 0) return false;
                const lo = W[this.regs], hi = W[this.regs + 2];
                if (sub === 6) {
                    const n = (BigInt(hi) << 32n) | BigInt(lo);
                    const q = n / BigInt(a);
                    if (q > 0xffffffffn) return false;
                    W[this.regs] = Number(q); W[this.regs + 2] = Number(n % BigInt(a));
                } else {
                    const n = BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt(lo));
                    const d = BigInt(a | 0);
                    const q = n / d;
                    if (q > 0x7fffffffn || q < -0x80000000n) return false;
                    W[this.regs] = Number(BigInt.asUintN(32, q)); W[this.regs + 2] = Number(BigInt.asUintN(32, n % d));
                }
                break;
            }
        }
        this.eip = this.next; return true;
    }

    private group45(op: number, w: number): boolean {
        if (!this.decodeModrm()) return false;
        const sub = this.regField;
        if (op === 0xfe && sub > 1) return false;
        if (sub === 0 || sub === 1) {
            const a = this.readRm(w); if (a === undefined || !this.rmWritable(w)) return false;
            this.writeRm(w, this.incdec(a, w, sub === 1));
            this.eip = this.next; return true;
        }
        if (w !== 3) return false;
        const t = this.readRm(3); if (t === undefined) return false;
        if (sub === 2) { if (!this.push(this.next, 3)) return false; this.callReturn = this.next; this.eip = t; return true; }
        if (sub === 4) { this.eip = t; return true; }
        if (sub === 6) { if (!this.push(t, 3)) return false; this.eip = this.next; return true; }
        return false;
    }

    private string(op: number, w: number, rep: number): boolean {
        const W = this.host.words;
        const size = w === 3 ? 4 : w === 1 ? 2 : 1;
        const step = this.fl & DF ? -size : size;
        if (this.seg) return false;
        let count = rep ? W[this.regs + 1] : 1;
        if (count > 0x100000) return false;
        let si = W[this.regs + 6], di = W[this.regs + 7];
        const move = op <= 0xa5;
        if (count) {
            const lowD = step > 0 ? di : di - (count - 1) * size;
            if (!this.writable(lowD >>> 0, count * size) || lowD < 0) return false;
            if (move) {
                const lowS = step > 0 ? si : si - (count - 1) * size;
                if (lowS < 0 || !this.readable(lowS >>> 0, count * size)) return false;
            }
        }
        if (count && !this.logBlock(step > 0 ? di : (di - (count - 1) * size) >>> 0, count * size)) return false;
        const value = this.reg(0, w);
        while (count) {
            this.store(di, w, move ? this.load(si, w) : value, false);
            di = (di + step) >>> 0;
            if (move) si = (si + step) >>> 0;
            count--;
        }
        W[this.regs + 7] = di;
        if (move) W[this.regs + 6] = si;
        if (rep) W[this.regs + 1] = 0;
        this.eip = this.next; return true;
    }

    private twoByte(w: number, rep: number): boolean {
        const W = this.host.words;
        const op = this.fetch8();
        if (SSE_OPS[op]) return this.sse(op, rep === 0xf3 ? 2 : rep === 0xf2 ? 3 : this.prefix & 0x100 ? 1 : 0, rep !== 0 && (this.prefix & 0x100) !== 0);
        if (op >= 0x80 && op <= 0x8f) {
            if (w !== 3) return false;
            const d = this.fetch32();
            this.eip = this.cond(op & 15) ? (this.next + d) >>> 0 : this.next;
            return true;
        }
        if (op >= 0x90 && op <= 0x9f) {
            if (!this.decodeModrm() || !this.rmWritable(0)) return false;
            this.writeRm(0, this.cond(op & 15) ? 1 : 0);
            this.eip = this.next; return true;
        }
        if (op >= 0x40 && op <= 0x4f) {
            if (!this.decodeModrm()) return false;
            const v = this.readRm(w); if (v === undefined) return false;
            if (this.cond(op & 15)) this.setReg(this.regField, w, v);
            else if (w === 3) this.setReg(this.regField, 3, this.reg(this.regField, 3));
            this.eip = this.next; return true;
        }
        if (op >= 0xc8 && op <= 0xcf) {
            if (w !== 3) return false;
            const i = op & 7, v = W[this.regs + i];
            W[this.regs + i] = ((v >>> 24) | ((v >>> 8) & 0xff00) | ((v << 8) & 0xff0000) | (v << 24)) >>> 0;
            this.eip = this.next; return true;
        }
        switch (op) {
            case 0xb6: case 0xb7: case 0xbe: case 0xbf: {
                const src = op & 1 ? 1 : 0;
                if (!this.decodeModrm()) return false;
                const v = this.readRm(src); if (v === undefined) return false;
                let r = v;
                if (op >= 0xbe) r = src ? (v << 16) >> 16 : (v << 24) >> 24;
                this.setReg(this.regField, w, (r & MASK[w]) >>> 0);
                this.eip = this.next; return true;
            }
            case 0xaf: {
                if (!this.decodeModrm()) return false;
                const a = this.readRm(w); if (a === undefined) return false;
                const b = this.reg(this.regField, w);
                this.imul(this.regField, a, w === 3 ? b | 0 : (b << 16) >> 16, w);
                this.eip = this.next; return true;
            }
            case 0x1f: if (!this.decodeModrm()) return false; this.eip = this.next; return true;
            case 0xa3: {
                if (!this.decodeModrm() || this.eaReg < 0 || w !== 3) return false;
                const bit = this.reg(this.regField, 3) & 31;
                this.fl = (this.fl & ~CF) | ((this.reg(this.eaReg, 3) >>> bit) & 1 ? CF : 0);
                this.eip = this.next; return true;
            }
            default: return false;
        }
    }

    private readonly src = new Uint32Array(4);
    private readonly dst = new Uint32Array(4);
    private rlo = 0;
    private rhi = 0;

    private xmm(i: number): number {
        return (((this.regs << 2) - this.host.cpuLayout.GPR + this.host.cpuLayout.XMM) >>> 2) + i * 4;
    }

    private roundingNearest(): boolean {
        const A = this.host.cpuLayout;
        return ((this.host.words[((this.regs << 2) - A.GPR + A.MXCSR) >>> 2] >>> 13) & 3) === 0;
    }

    private readSource(size: number, aligned: boolean): boolean {
        const W = this.host.words, s = this.src;
        if (this.eaReg >= 0) {
            const x = this.xmm(this.eaReg);
            s[0] = W[x]; s[1] = W[x + 1]; s[2] = W[x + 2]; s[3] = W[x + 3];
            return true;
        }
        if (aligned && (this.ea & 15)) return false;
        if (!this.readable(this.ea, size)) return false;
        const v = this.host.view;
        for (let i = 0; i < 4; i++) s[i] = i * 4 < size ? v.getUint32(this.ea + i * 4, true) : 0;
        return true;
    }

    private storeWords(words: number, aligned: boolean, from: Uint32Array, offset = 0): boolean {
        if (aligned && (this.ea & 15)) return false;
        const size = words * 4;
        if (!this.writable(this.ea, size)) return false;
        const v = this.host.view;
        for (let i = 0; i < words; i += 2) {
            if (i + 1 < words) {
                this.log(this.ea + i * 4, 8);
                v.setUint32(this.ea + i * 4, from[offset + i], true);
                v.setUint32(this.ea + i * 4 + 4, from[offset + i + 1], true);
            } else {
                this.log(this.ea + i * 4, 4);
                v.setUint32(this.ea + i * 4, from[offset + i], true);
            }
        }
        return true;
    }

    private arith32(op: number, a: number, b: number): number {
        if (op === 0x5d || op === 0x5f) {
            if (nan32(a) || nan32(b)) return b;
            const x = f32(a), y = f32(b);
            return (op === 0x5d ? x < y : x > y) ? a : b;
        }
        if (op === 0x51) {
            if (nan32(b)) return (b | 0x400000) >>> 0;
            const y = f32(b);
            return y < 0 ? 0xffc00000 : b32(Math.sqrt(y));
        }
        if (nan32(a)) return (a | 0x400000) >>> 0;
        if (nan32(b)) return (b | 0x400000) >>> 0;
        const x = f32(a), y = f32(b);
        const r = Math.fround(op === 0x58 ? x + y : op === 0x59 ? x * y : op === 0x5c ? x - y : x / y);
        return r !== r ? 0xffc00000 : b32(r);
    }

    private arith64(op: number, alo: number, ahi: number, blo: number, bhi: number): void {
        if (op === 0x5d || op === 0x5f) {
            if (nan64(alo, ahi) || nan64(blo, bhi)) { this.rlo = blo; this.rhi = bhi; return; }
            const x = f64(alo, ahi), y = f64(blo, bhi);
            if (op === 0x5d ? x < y : x > y) { this.rlo = alo; this.rhi = ahi; } else { this.rlo = blo; this.rhi = bhi; }
            return;
        }
        if (op === 0x51) {
            if (nan64(blo, bhi)) { this.rlo = blo; this.rhi = (bhi | 0x80000) >>> 0; return; }
            const y = f64(blo, bhi);
            if (y < 0) { this.rlo = 0; this.rhi = 0xfff80000; return; }
            this.setDouble(Math.sqrt(y));
            return;
        }
        if (nan64(alo, ahi)) { this.rlo = alo; this.rhi = (ahi | 0x80000) >>> 0; return; }
        if (nan64(blo, bhi)) { this.rlo = blo; this.rhi = (bhi | 0x80000) >>> 0; return; }
        const x = f64(alo, ahi), y = f64(blo, bhi);
        const r = op === 0x58 ? x + y : op === 0x59 ? x * y : op === 0x5c ? x - y : x / y;
        if (r !== r) { this.rlo = 0; this.rhi = 0xfff80000; return; }
        this.setDouble(r);
    }

    private setDouble(x: number): void {
        SCRATCH.setFloat64(0, x, true);
        this.rlo = SCRATCH.getUint32(0, true);
        this.rhi = SCRATCH.getUint32(4, true);
    }

    private toSingle(lo: number, hi: number): number {
        if (nan64(lo, hi)) return ((hi & 0x80000000) | 0x7fc00000 | ((hi & 0xfffff) << 3) | (lo >>> 29)) >>> 0;
        return b32(f64(lo, hi));
    }

    private toDouble(a: number): void {
        if (nan32(a)) {
            this.rhi = ((a & 0x80000000) | 0x7ff80000 | ((a & 0x7fffff) >>> 3)) >>> 0;
            this.rlo = ((a & 7) << 29) >>> 0;
            return;
        }
        this.setDouble(f32(a));
    }

    private compare(pred: number, x: number, y: number, unordered: boolean): boolean {
        switch (pred & 7) {
            case 0: return x === y;
            case 1: return x < y;
            case 2: return x <= y;
            case 3: return unordered;
            case 4: return !(x === y);
            case 5: return !(x < y);
            case 6: return !(x <= y);
            default: return !unordered;
        }
    }

    private sse(op: number, p: number, conflict: boolean): boolean {
        if (conflict || !this.decodeModrm()) return false;
        const W = this.host.words, s = this.src, d = this.dst;
        const r = this.xmm(this.regField);
        const mem = this.eaReg < 0;
        const ok = () => { this.eip = this.next; return true; };
        switch (op) {
            case 0x10: case 0x11: case 0x28: case 0x29: {
                const aligned = op >= 0x28;
                if (aligned && p >= 2) return false;
                const width = p === 2 ? 1 : p === 3 ? 2 : 4;
                if (op & 1) {
                    for (let i = 0; i < 4; i++) d[i] = W[r + i];
                    if (mem) return this.storeWords(width, aligned, d) && ok();
                    const x = this.xmm(this.eaReg);
                    for (let i = 0; i < width; i++) W[x + i] = d[i];
                    return ok();
                }
                if (!this.readSource(width * 4, aligned)) return false;
                if (mem || width === 4) for (let i = 0; i < 4; i++) W[r + i] = s[i];
                else for (let i = 0; i < width; i++) W[r + i] = s[i];
                return ok();
            }
            case 0x12: case 0x13: case 0x16: case 0x17: {
                if (p >= 2) return false;
                const high = op >= 0x16;
                if (op & 1) {
                    if (!mem) return false;
                    return this.storeWords(2, false, W as unknown as Uint32Array, r + (high ? 2 : 0)) && ok();
                }
                if (!mem) {
                    if (p) return false;
                    const x = this.xmm(this.eaReg);
                    if (high) { W[r + 2] = W[x]; W[r + 3] = W[x + 1]; }
                    else { W[r] = W[x + 2]; W[r + 1] = W[x + 3]; }
                    return ok();
                }
                if (!this.readSource(8, false)) return false;
                const at = high ? 2 : 0;
                W[r + at] = s[0]; W[r + at + 1] = s[1];
                return ok();
            }
            case 0x14: case 0x15: {
                if (p >= 2 || !this.readSource(16, true)) return false;
                for (let i = 0; i < 4; i++) d[i] = W[r + i];
                if (p === 1) {
                    const at = op === 0x15 ? 2 : 0;
                    W[r] = d[at]; W[r + 1] = d[at + 1]; W[r + 2] = s[at]; W[r + 3] = s[at + 1];
                } else {
                    const at = op === 0x15 ? 2 : 0;
                    W[r] = d[at]; W[r + 1] = s[at]; W[r + 2] = d[at + 1]; W[r + 3] = s[at + 1];
                }
                return ok();
            }
            case 0xc6: {
                if (p >= 2 || !this.readSource(16, true)) return false;
                const imm = this.fetch8();
                for (let i = 0; i < 4; i++) d[i] = W[r + i];
                if (p === 1) {
                    const a = (imm & 1) * 2, b = ((imm >>> 1) & 1) * 2;
                    W[r] = d[a]; W[r + 1] = d[a + 1]; W[r + 2] = s[b]; W[r + 3] = s[b + 1];
                } else {
                    W[r] = d[imm & 3]; W[r + 1] = d[(imm >>> 2) & 3]; W[r + 2] = s[(imm >>> 4) & 3]; W[r + 3] = s[(imm >>> 6) & 3];
                }
                return ok();
            }
            case 0x54: case 0x55: case 0x56: case 0x57: case 0xdb: case 0xdf: case 0xeb: case 0xef: {
                if (op >= 0xdb ? p !== 1 : p >= 2) return false;
                if (!this.readSource(16, true)) return false;
                const kind = op === 0x54 || op === 0xdb ? 0 : op === 0x55 || op === 0xdf ? 1 : op === 0x56 || op === 0xeb ? 2 : 3;
                for (let i = 0; i < 4; i++) {
                    const a = W[r + i], b = s[i];
                    W[r + i] = (kind === 0 ? a & b : kind === 1 ? ~a & b : kind === 2 ? a | b : a ^ b) >>> 0;
                }
                return ok();
            }
            case 0x51: case 0x58: case 0x59: case 0x5c: case 0x5d: case 0x5e: case 0x5f: {
                if (op !== 0x5d && op !== 0x5f && !this.roundingNearest()) return false;
                const scalar = p >= 2, double = p === 1 || p === 3;
                if (!this.readSource(scalar ? (double ? 8 : 4) : 16, !scalar)) return false;
                if (double) {
                    for (let i = 0; i < (scalar ? 2 : 4); i += 2) {
                        this.arith64(op, W[r + i], W[r + i + 1], s[i], s[i + 1]);
                        W[r + i] = this.rlo; W[r + i + 1] = this.rhi;
                    }
                } else {
                    for (let i = 0; i < (scalar ? 1 : 4); i++) W[r + i] = this.arith32(op, W[r + i], s[i]);
                }
                return ok();
            }
            case 0xc2: {
                const scalar = p >= 2, double = p === 1 || p === 3;
                if (!this.readSource(scalar ? (double ? 8 : 4) : 16, !scalar)) return false;
                const pred = this.fetch8();
                if (pred > 7) return false;
                if (double) {
                    for (let i = 0; i < (scalar ? 2 : 4); i += 2) {
                        const un = nan64(W[r + i], W[r + i + 1]) || nan64(s[i], s[i + 1]);
                        const m = this.compare(pred, f64(W[r + i], W[r + i + 1]), f64(s[i], s[i + 1]), un) ? 0xffffffff : 0;
                        W[r + i] = m; W[r + i + 1] = m;
                    }
                } else {
                    for (let i = 0; i < (scalar ? 1 : 4); i++) {
                        const un = nan32(W[r + i]) || nan32(s[i]);
                        W[r + i] = this.compare(pred, f32(W[r + i]), f32(s[i]), un) ? 0xffffffff : 0;
                    }
                }
                return ok();
            }
            case 0x5a: {
                if (p === 0) {
                    if (!this.readSource(8, false)) return false;
                    const a = s[0], b = s[1];
                    this.toDouble(a); W[r] = this.rlo; W[r + 1] = this.rhi;
                    this.toDouble(b); W[r + 2] = this.rlo; W[r + 3] = this.rhi;
                    return ok();
                }
                if (!this.roundingNearest()) return false;
                if (p === 1) {
                    if (!this.readSource(16, true)) return false;
                    W[r] = this.toSingle(s[0], s[1]); W[r + 1] = this.toSingle(s[2], s[3]); W[r + 2] = 0; W[r + 3] = 0;
                    return ok();
                }
                if (p === 2) {
                    if (!this.readSource(4, false)) return false;
                    this.toDouble(s[0]); W[r] = this.rlo; W[r + 1] = this.rhi;
                    return ok();
                }
                if (!this.readSource(8, false)) return false;
                W[r] = this.toSingle(s[0], s[1]);
                return ok();
            }
            case 0x5b: {
                if (p === 3 || !this.readSource(16, true)) return false;
                if (p !== 2 && !this.roundingNearest()) return false;
                for (let i = 0; i < 4; i++) {
                    if (p === 0) W[r + i] = b32(s[i] | 0);
                    else if (nan32(s[i])) W[r + i] = 0x80000000;
                    else W[r + i] = truncInt(p === 2 ? f32(s[i]) : roundEven(f32(s[i])));
                }
                return ok();
            }
            case 0x2a: {
                if (p < 2) return false;
                const v = this.readRm(3); if (v === undefined) return false;
                if (p === 2) {
                    if (!this.roundingNearest()) return false;
                    W[r] = b32(v | 0);
                } else {
                    this.setDouble(v | 0); W[r] = this.rlo; W[r + 1] = this.rhi;
                }
                return ok();
            }
            case 0x2c: case 0x2d: {
                if (p < 2) return false;
                if (op === 0x2d && !this.roundingNearest()) return false;
                if (!this.readSource(p === 3 ? 8 : 4, false)) return false;
                const x = p === 3 ? (nan64(s[0], s[1]) ? NaN : f64(s[0], s[1])) : (nan32(s[0]) ? NaN : f32(s[0]));
                W[this.regs + this.regField] = truncInt(op === 0x2c ? x : x === x ? roundEven(x) : x);
                return ok();
            }
            case 0x2e: case 0x2f: {
                if (p >= 2) return false;
                if (!this.readSource(p ? 8 : 4, false)) return false;
                let un: boolean, x: number, y: number;
                if (p) { un = nan64(W[r], W[r + 1]) || nan64(s[0], s[1]); x = f64(W[r], W[r + 1]); y = f64(s[0], s[1]); }
                else { un = nan32(W[r]) || nan32(s[0]); x = f32(W[r]); y = f32(s[0]); }
                const f = un ? ZF | PF | CF : x < y ? CF : x === y ? ZF : 0;
                this.fl = (this.fl & ~ARITH) | f;
                return ok();
            }
            case 0x6e: {
                if (p !== 1) return false;
                const v = this.readRm(3); if (v === undefined) return false;
                W[r] = v; W[r + 1] = 0; W[r + 2] = 0; W[r + 3] = 0;
                return ok();
            }
            case 0x7e: {
                if (p === 1) {
                    if (!this.rmWritable(3)) return false;
                    this.writeRm(3, W[r]);
                    return ok();
                }
                if (p !== 2 || !this.readSource(8, false)) return false;
                W[r] = s[0]; W[r + 1] = s[1]; W[r + 2] = 0; W[r + 3] = 0;
                return ok();
            }
            case 0xd6: {
                if (p !== 1) return false;
                if (mem) return this.storeWords(2, false, W as unknown as Uint32Array, r) && ok();
                const x = this.xmm(this.eaReg);
                W[x] = W[r]; W[x + 1] = W[r + 1]; W[x + 2] = 0; W[x + 3] = 0;
                return ok();
            }
            case 0x6f: case 0x7f: {
                if (p !== 1 && p !== 2) return false;
                const aligned = p === 1;
                if (op === 0x7f) {
                    for (let i = 0; i < 4; i++) d[i] = W[r + i];
                    if (mem) return this.storeWords(4, aligned, d) && ok();
                    const x = this.xmm(this.eaReg);
                    for (let i = 0; i < 4; i++) W[x + i] = d[i];
                    return ok();
                }
                if (!this.readSource(16, aligned)) return false;
                for (let i = 0; i < 4; i++) W[r + i] = s[i];
                return ok();
            }
            case 0x18: return this.regField < 4 && mem && ok();
            case 0xae: return !mem && this.regField >= 5 && p === 0 && ok();
            case 0x2b: case 0xe7: {
                if (!mem || (op === 0x2b ? p >= 2 : p !== 1)) return false;
                for (let i = 0; i < 4; i++) d[i] = W[r + i];
                return this.storeWords(4, true, d) && ok();
            }
            default: return false;
        }
    }
}
