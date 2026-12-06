#include <stdint.h>
#include <string.h>
#include "offs.h"

typedef uint8_t u8;
typedef uint32_t u32;
typedef int32_t i32;
typedef uint64_t u64;
typedef float f32;

#ifdef V2_NATIVE
#include <math.h>
#define x_pow pow
#define x_log log
#define x_sin sin
#define x_cos cos
#define x_atan2 atan2
#define API
static void ronan_tick(void) {}
static void ronan_process(u32 buf, u32 len) { (void)buf; (void)len; }
static void ronan_noteon(void) {}
static void ronan_noteoff(void) {}
static void ronan_setctl(u32 c, u32 v) { (void)c; (void)v; }
static void ronan_init(void) {}
static void ronan_setsr(u32 sr) { (void)sr; }
#else
#define IMP(n) __attribute__((import_module("env"), import_name(n)))
IMP("pow") double x_pow(double, double);
IMP("log") double x_log(double);
IMP("sin") double x_sin(double);
IMP("cos") double x_cos(double);
IMP("atan2") double x_atan2(double, double);
IMP("ronan_tick") void ronan_tick(void);
IMP("ronan_process") void ronan_process(u32, u32);
IMP("ronan_noteon") void ronan_noteon(void);
IMP("ronan_noteoff") void ronan_noteoff(void);
IMP("ronan_setctl") void ronan_setctl(u32, u32);
IMP("ronan_init") void ronan_init(void);
IMP("ronan_setsr") void ronan_setsr(u32);
#define API __attribute__((visibility("default")))
#endif

#define POLY 32
#define B_MAINDEL 0x0u
#define B_CHANDEL 0x40000u
#define B_VCE 0x80000u
#define B_VCE2 0x80460u
#define B_CHAN 0x808C0u
#define B_AUX1 0x81180u
#define B_AUX2 0x815E0u
#define B_MIX 0x81A40u
#define B_TEMP 0x82300u
#define B_DATA 0x82344u
#define B_TODO (B_DATA + SYN_size)
#define B_OUTPTR (B_TODO + 8u)
#define B_ADDFLG (B_TODO + 16u)
#define D_OBASE 0u
#define D_LIN 4u
#define D_BSIN 8u
#define D_BCOS 12u
#define D_FRAME 16u

#define CTX u8 *G, u8 *S, u8 *D
#define C_ G, S, D
#define SYN (S + B_DATA)

static inline u64 dbits(double x) { u64 u; memcpy(&u, &x, 8); return u; }
static inline double bitsd(u64 u) { double x; memcpy(&x, &u, 8); return x; }
static inline u32 fb(f32 f) { u32 u; memcpy(&u, &f, 4); return u; }
static inline f32 bf(u32 u) { f32 f; memcpy(&f, &u, 4); return f; }

static inline double LF(const u8 *p) { f32 f; memcpy(&f, p, 4); return f; }
static inline void SF(u8 *p, double v) { f32 f = (f32)v; memcpy(p, &f, 4); }
static inline u32 LU(const u8 *p) { u32 u; memcpy(&u, p, 4); return u; }
static inline void SU(u8 *p, u32 v) { memcpy(p, &v, 4); }
static inline i32 LI(const u8 *p) { return (i32)LU(p); }

static u64 round_sig(u64 bits, u32 prec) {
    u64 mag = bits & 0x7fffffffffffffffull;
    u64 ex = mag >> 52;
    if (ex == 0x7ff || mag == 0) return bits;
    u32 sig = ex == 0 ? 64u - (u32)__builtin_clzll(mag) : 53u;
    u32 shift = sig > prec ? sig - prec : 0;
    if (shift == 0) return bits;
    u64 mask = (1ull << shift) - 1;
    u64 half = 1ull << (shift - 1);
    u64 r = (mag + half - 1 + ((mag >> shift) & 1)) & ~mask;
    return (bits & 0x8000000000000000ull) | r;
}

static inline double r24(double x) {
    f32 f = (f32)x;
    double y = f;
    u32 hi = (u32)(dbits(y) >> 32) & 0x7fffffffu;
    if (hi - 0x38100000u >= 0x0fe00000u && (dbits(x) << 1) != 0) return bitsd(round_sig(dbits(x), 24));
    return y;
}

#define R(x) r24(x)
#define P(x) (pc ? r24(x) : (x))
#ifdef V2_ORACLE
#define TP(x) (x)
#define TR(x) (x)
#else
#define TP(x) P(x)
#define TR(x) R(x)
#endif

static inline i32 fist(double x) {
    if (x != x) return (i32)0x80000000u;
    double r = __builtin_rint(x);
    if (r >= 2147483648.0 || r < -2147483648.0) return (i32)0x80000000u;
    return (i32)r;
}

static inline double trunc_(double x) { return __builtin_trunc(x); }

static double scale2(double v, double n) {
    i32 k = (i32)trunc_(n);
    u64 b = dbits(v);
    u64 mag = b & 0x7fffffffffffffffull;
    if (mag == 0 || (mag >> 52) == 0x7ff) return v;
    i32 e = (i32)(mag >> 52);
    if (e == 0) return v * bitsd((u64)(1023 + k) << 52);
    e += k;
    if (e <= 0 || e >= 0x7ff) {
        double p = 1.0;
        i32 kk = k;
        while (kk > 0) { p *= 2.0; kk--; }
        while (kk < 0) { p *= 0.5; kk++; }
        return v * p;
    }
    return bitsd((b & ~(0x7ffull << 52)) | ((u64)e << 52));
}

static double pow2_(double x, int pc) {
    double q = trunc_(TP(x / 1.0));
    double f = TP(x - TP(1.0 * q));
    double y = TP(x_pow(2.0, f) - 1.0);
    y = P(y + 1.0);
    return scale2(y, x);
}

#define K(v) ((double)(v##f))
#define fci12 K(0.083333333333)
#define fc2 K(2.0)
#define fc32bit K(2147483647.0)
#define fci127 K(0.007874015748)
#define fci128 K(0.0078125)
#define fci4 K(0.25)
#define fci2 K(0.5)
#define fcpi_2 K(1.5707963267948966192313216916398)
#define fcpi K(3.1415926535897932384626433832795)
#define fc1p5pi K(4.7123889803846898576939650749193)
#define fc2pi K(6.28318530717958647692528676655901)
#define fc64 K(64.0)
#define fc32 K(32.0)
#define fci16 K(0.0625)
#define fc32768 K(32768.0)
#define fc256 K(256.0)
#define fc10 K(10.0)
#define fci32768 K(0.000030517578125)
#define fc1023 K(1023.0)
#define fcm12 K(-12.0)
#define fcm16 K(-16.0)
#define fci8192 K(0.0110485434560398050687631931578883)
#define fci64 K(0.015625)
#define fc48 K(48.0)
#define fciframe K(0.0078125)
#define fccfframe K(11.0)
#define fcOscPitchOffs K(60.0)
#define fcfmmax K(2.0)
#define fcattackmul K(-0.09375)
#define fcattackadd K(7.0)
#define fcsusmul K(0.0019375)
#define fcgain K(0.6)
#define fcgainh K(0.6)
#define fcmdlfomul K(1973915.486621315192743764172335601)
#define fcsamplesperms K(44.1)
#define fccpdfalloff K(0.9998)
#define fcoscbase K(261.6255653005986346778499935233)
#define fcsrbase K(44100.0)
#define fcboostfreq K(150.0)
#define fcframebase K(128.0)
#define fcsinx3 (-0.16666)
#define fcsinx5 (0.0083143)
#define fcsinx7 (-0.00018542)
#define LN2 0.6931471805599453

static inline double calcfreq(double x, int pc) { return pow2_(P(P(x - 1.0) * fc10), pc); }
static inline double calcfreq2(double x, int pc) { return pow2_(P(P(x - 1.0) * fccfframe), pc); }

static double fastsin(double x) {
    double x2 = R(x * x);
    double t = R(fcsinx7 * x2);
    t = R(t + fcsinx5);
    t = R(t * x2);
    t = R(t + fcsinx3);
    t = R(x2 * t);
    t = R(1.0 + t);
    return R(x * t);
}

static double fastsinrc(double x) {
    double q = trunc_(TR(x / fc2pi));
    x = TR(x - TR(fc2pi * q));
    double mul = -1.0, sub = 3.141592653589793;
    if (!(fcpi_2 < x)) { sub = 0.0; mul = 1.0; }
    if (fc1p5pi < x) { mul = 1.0; sub = fc2pi; }
    double v = R(R(x - sub) * mul);
    return fastsin(v);
}

static void calcNewSampleRate(CTX, u32 sr, int pc) {
    (void)G;
    SU(S + B_TEMP, sr);
    double s = (double)(i32)sr;
    double is = P(1.0 / s);
    double a = P(P(fcoscbase * fc32bit) * is);
    SF(D + D_OBASE, a);
    SF(D + D_LIN, P(fcsrbase * is));
    double w = P(P(is * fc2pi) * fcboostfreq);
    SF(D + D_BCOS, x_cos(w));
    SF(D + D_BSIN, x_sin(w));
    double fl = P(P(P(s * fcframebase) / fcsrbase) + fci2);
    SU(D + D_FRAME, (u32)fist(fl));
}

static void oscInit(u8 *w, u32 seed) {
    SU(w + syWOsc_cnt, 0);
    SU(w + syWOsc_nfl, 0);
    SU(w + syWOsc_nfb, 0);
    SU(w + syWOsc_nseed, seed);
}

static void oscChgPitch(CTX, u8 *w, int pc) {
    (void)G; (void)S;
    double p = LF(w + syWOsc_pitch);
    double t = calcfreq(P(P(p + fc64) * fci128), pc);
    SF(w + syWOsc_nffrq, P(t * LF(D + D_LIN)));
    double n = P(P(P(p + LF(w + syWOsc_note)) - fcOscPitchOffs) * fci12);
    n = P(pow2_(n, pc) * LF(D + D_OBASE));
    SU(w + syWOsc_freq, (u32)fist(n));
}

static void oscSet(CTX, u8 *w, const u8 *v, int pc) {
    SU(w + syWOsc_mode, (u32)fist(LF(v + syVOsc_mode)));
    SU(w + syWOsc_ring, (u32)fist(LF(v + syVOsc_ring)));
    double p = P(LF(v + syVOsc_pitch) - fc64);
    double d = P(P(LF(v + syVOsc_detune) - fc64) * fci128);
    SF(w + syWOsc_pitch, P(p + d));
    oscChgPitch(C_, w, pc);
    double g = P(LF(v + syVOsc_gain) * fci128);
    SF(w + syWOsc_gain, g);
    SF(w + syWOsc_gain4, P(g * fci4));
    double c = P(LF(v + syVOsc_color) * fci128);
    SU(w + syWOsc_brpt, (u32)fist(P(c * fc32bit)) << 1);
    SF(w + syWOsc_nfres, P(1.0 - P(__builtin_sqrt(c))));
}

static inline double ldt(u32 x) { return bf((x >> 9) | 0x3f800000u); }

static void oscRender(CTX, u8 *w, u8 *dst, u32 n) {
    (void)G;
    u32 mode = w[syWOsc_mode] & 7u;
    int ring = w[syWOsc_ring] & 1;
    if (mode == 0 || mode > 5 || n == 0) return;
    if (mode == 1) {
        u32 cnt = LU(w + syWOsc_cnt), fr = LU(w + syWOsc_freq), bp = LU(w + syWOsc_brpt);
        double g = LF(w + syWOsc_gain);
        double f = R(ldt(fr) - 1.0);
        double inv = R(1.0 / f);
        double b = ldt(bp);
        double col = R(b - 1.0);
        double c1 = R(g / col);
        double omc = R(1.0 - col);
        double c2 = -R(g / omc);
        u32 e = ((u32)((cnt - fr) < bp) << 1) | (u32)(cnt < fr);
        for (u32 i = 0; i < n; i++) {
            double p = R(ldt(cnt) - b);
            e = ((e << 1) | (u32)(cnt < bp)) & 7u;
            double y;
            switch (e) {
            case 3: {
                double a = R(R(R(1.0 + p) - f));
                a = R(a * a);
                a = R(a * c2);
                double q = R(p * p);
                q = R(q * c1);
                y = R(a - q);
                y = R(y + g);
                y = R(-y * inv);
                break;
            }
            case 7: {
                double omf = R(1.0 - f);
                double t = R(R(p + p) + omf);
                t = R(omf * t);
                t = R(t * c1);
                t = R(t + g);
                y = R(-t * inv);
                break;
            }
            case 2: {
                double omf = R(1.0 - f);
                double t = R(R(p + p) + omf);
                t = R(omf * t);
                t = R(t * c2);
                t = R(t + g);
                y = R(-t * inv);
                break;
            }
            case 4: {
                double a = R(p * p);
                a = R(a * c2);
                double q = R(p - f);
                q = R(q * q);
                q = R(q * c1);
                y = R(a - q);
                y = R(y * inv);
                break;
            }
            case 1: case 5:
                y = R(R(R(p + p) - f) * c1);
                break;
            default:
                y = R(R(R(p + p) - f) * c2);
                break;
            }
            double out = R(y + g);
            u32 nc = cnt + fr;
            u32 carry = nc < cnt;
            cnt = nc;
            e = (e << 1) | carry;
            u8 *o = dst + 4 * i;
            SF(o, ring ? R(out * LF(o)) : R(out + LF(o)));
        }
        SU(w + syWOsc_cnt, cnt);
        return;
    }
    if (mode == 2) {
        u32 cnt = LU(w + syWOsc_cnt), fr = LU(w + syWOsc_freq), bp = LU(w + syWOsc_brpt);
        double g = LF(w + syWOsc_gain);
        double f = R(ldt(fr) - 1.0);
        double gdf = R(g / f);
        double b = ldt(bp);
        double b2 = R(b + b);
        double b2m2 = R(b2 - 2.0);
        double b2m4 = R(b2 - 4.0);
        double cc212 = R(R(b2m2 * gdf) - g);
        double cc121 = R(R(b2m4 * gdf) + g);
        u32 e = ((u32)((cnt - fr) < bp) << 1) | (u32)(cnt < fr);
        for (u32 i = 0; i < n; i++) {
            double t = ldt(cnt);
            e = ((e << 1) | (u32)(cnt < bp)) & 7u;
            double out;
            switch (e) {
            case 3: out = R(R(R(R(t - 1.0) * 2.0) * gdf) - g); break;
            case 4: out = R(R(R(R(b - t) * 2.0) * gdf) + g); break;
            case 7: out = cc121; break;
            case 2: out = cc212; break;
            case 1: case 5: out = g; break;
            default: out = -g; break;
            }
            u32 nc = cnt + fr;
            u32 carry = nc < cnt;
            cnt = nc;
            e = (e << 1) | carry;
            u8 *o = dst + 4 * i;
            SF(o, ring ? R(out * LF(o)) : R(out + LF(o)));
        }
        SU(w + syWOsc_cnt, cnt);
        return;
    }
    if (mode == 3) {
        u32 cnt = LU(w + syWOsc_cnt), fr = LU(w + syWOsc_freq);
        double g = LF(w + syWOsc_gain);
        for (u32 i = 0; i < n; i++) {
            u32 bx = cnt + 0x40000000u;
            u32 sm = (u32)((i32)bx >> 31);
            bx = ((bx ^ sm) >> 8) | 0x3f800000u;
            cnt += fr;
            double x = bf(bx);
            x = R(x * fcpi);
            x = R(x - fc1p5pi);
            double y = R(fastsin(x) * g);
            u8 *o = dst + 4 * i;
            SF(o, ring ? R(y * LF(o)) : R(y + LF(o)));
        }
        SU(w + syWOsc_cnt, cnt);
        return;
    }
    if (mode == 4) {
        u32 seed = LU(w + syWOsc_nseed);
        double r = LF(w + syWOsc_nfres), f = LF(w + syWOsc_nffrq), l = LF(w + syWOsc_nfl), b = LF(w + syWOsc_nfb);
        double g = LF(w + syWOsc_gain);
        for (u32 i = 0; i < n; i++) {
            seed = seed * 196314165u + 907633515u;
            double nz = bf((seed >> 9) | 0x40000000u);
            nz = R(nz - 1.0); nz = R(nz - 1.0); nz = R(nz - 1.0);
            double bfv = R(b * f);
            double br = R(b * r);
            double h = R(nz - br);
            l = R(l + bfv);
            h = R(h - l);
            b = R(b + R(h * f));
            double out = R(R(h + l) * r);
            out = R(out + b);
            out = R(out * g);
            u8 *o = dst + 4 * i;
            SF(o, ring ? R(out * LF(o)) : R(out + LF(o)));
        }
        SF(w + syWOsc_nfb, b);
        SF(w + syWOsc_nfl, l);
        SU(w + syWOsc_nseed, seed);
        return;
    }
    if (mode == 5) {
        u32 cnt = LU(w + syWOsc_cnt), fr = LU(w + syWOsc_freq);
        double g = LF(w + syWOsc_gain);
        for (u32 i = 0; i < n; i++) {
            u8 *o = dst + 4 * i;
            double v = R(LF(o) * fcfmmax);
            u32 bx = (cnt >> 9) | 0x3f800000u;
            cnt += fr;
            v = R(v + bf(bx));
            v = R(v * fc2pi);
            v = R(fastsinrc(v) * g);
            if (ring) v = R(v * LF(o));
            SF(o, v);
        }
        SU(w + syWOsc_cnt, cnt);
        return;
    }
}

static void envSet(u8 *w, const u8 *v, int pc) {
    SF(w + syWEnv_atd, pow2_(P(P(LF(v + syVEnv_ar) * fcattackmul) + fcattackadd), pc));
    double d = P(1.0 - P(LF(v + syVEnv_dr) * fci128));
    SF(w + syWEnv_dcf, P(1.0 - calcfreq2(d, pc)));
    SF(w + syWEnv_sul, LF(v + syVEnv_sl));
    SF(w + syWEnv_suf, pow2_(P(P(LF(v + syVEnv_sr) - fc64) * fcsusmul), pc));
    double r = P(1.0 - P(LF(v + syVEnv_rr) * fci128));
    SF(w + syWEnv_ref, P(1.0 - calcfreq2(r, pc)));
    SF(w + syWEnv_gain, P(LF(v + syVEnv_vol) * fci128));
}

static inline void setstate(u8 *w, u32 s) { w[syWEnv_state] = (u8)s; }

static void env_rel(u8 *w, u32 gate, int pc);

static void env_runout(u8 *w) {
    if (!(0x39000000u < LU(w + syWEnv_val))) { SU(w + syWEnv_val, 0); SU(w + syWEnv_state, 0); }
}

static void env_atk(u8 *w, u32 gate, int pc) {
    if (!gate) { setstate(w, 4); env_rel(w, gate, pc); return; }
    SF(w + syWEnv_val, P(LF(w + syWEnv_val) + LF(w + syWEnv_atd)));
    if (!(0x43000000u > LU(w + syWEnv_val))) { SU(w + syWEnv_val, 0x43000000u); w[syWEnv_state]++; }
}

static void env_rel(u8 *w, u32 gate, int pc) {
    if (gate) { setstate(w, 1); env_atk(w, gate, pc); return; }
    SF(w + syWEnv_val, P(LF(w + syWEnv_val) * LF(w + syWEnv_ref)));
    env_runout(w);
}

static void envTick(u8 *w, u32 gate, int pc) {
    switch (LU(w + syWEnv_state)) {
    case 0:
        if (gate) { w[syWEnv_state]++; env_atk(w, gate, pc); }
        else SU(w + syWEnv_val, 0);
        break;
    case 1: env_atk(w, gate, pc); break;
    case 2:
        if (!gate) { setstate(w, 4); env_rel(w, gate, pc); break; }
        SF(w + syWEnv_val, P(LF(w + syWEnv_val) * LF(w + syWEnv_dcf)));
        if (LU(w + syWEnv_sul) < LU(w + syWEnv_val)) { env_runout(w); break; }
        SU(w + syWEnv_val, LU(w + syWEnv_sul));
        w[syWEnv_state]++;
        break;
    case 3:
        if (!gate) { w[syWEnv_state]++; env_rel(w, gate, pc); break; }
        SF(w + syWEnv_val, P(LF(w + syWEnv_val) * LF(w + syWEnv_suf)));
        if (!(0x39000000u < LU(w + syWEnv_val))) { SU(w + syWEnv_val, 0); SU(w + syWEnv_state, 0); break; }
        if (!(0x43000000u > LU(w + syWEnv_val))) SU(w + syWEnv_val, 0x43000000u);
        break;
    case 4: env_rel(w, gate, pc); break;
    default: break;
    }
    SF(w + syWEnv_out, P(LF(w + syWEnv_val) * LF(w + syWEnv_gain)));
}

static void fltInit(u8 *w) {
    SU(w + syWFlt_l, 0);
    SU(w + syWFlt_b, 0);
    SU(w + syWFlt_step, 4);
}

static void fltSetV(CTX, u8 *w, double mode, double cutoff, double reso, int pc) {
    (void)G; (void)S;
    SU(w + syWFlt_mode, (u32)fist(mode));
    double fr = calcfreq(P(cutoff * fci128), pc);
    SF(w + syWFlt_res, P(1.0 - P(reso * fci128)));
    SF(w + syWFlt_cfreq, P(fr * LF(D + D_LIN)));
}

static void fltRender(u8 *w, u32 n, const u8 *src, u8 *dst) {
    double r = LF(w + syWFlt_res), f = LF(w + syWFlt_cfreq), l = LF(w + syWFlt_l), b = LF(w + syWFlt_b);
    u32 mode = w[syWFlt_mode] & 7u;
    u32 step = LU(w + syWFlt_step);
    if (mode == 0 || mode > 5) {
        if (src != dst) memmove(dst, src, (size_t)n * 4);
    } else {
        for (u32 k = n; k; k--) {
            double in = LF(src);
            src += step;
            double bfv = R(b * f), br = R(b * r);
            l = R(l + bfv);
            double h = R(in - br);
            h = R(h - l);
            b = R(b + R(h * f));
            bfv = R(b * f); br = R(b * r);
            l = R(l + bfv);
            h = R(in - br);
            h = R(h - l);
            b = R(b + R(h * f));
            double out;
            switch (mode) {
            case 1: out = l; break;
            case 2: out = b; break;
            case 3: out = h; break;
            case 4: out = R(h + l); break;
            default: out = R(R(h + b) + l); break;
            }
            SF(dst, out);
            dst += step;
        }
    }
    SF(w + syWFlt_b, b);
    SF(w + syWFlt_l, l);
}

static void lfoInit(u8 *w, u32 seed) {
    SU(w + syWLFO_cntr, 0);
    SU(w + syWLFO_last, 0);
    SU(w + syWLFO_nseed, seed);
}

static void lfoSet(CTX, u8 *w, const u8 *v, int pc) {
    (void)G; (void)D;
    SU(w + syWLFO_mode, (u32)fist(LF(v + syVLFO_mode)));
    SU(w + syWLFO_fs, (u32)fist(LF(v + syVLFO_sync)));
    SU(w + syWLFO_feg, (u32)fist(LF(v + syVLFO_egmode)));
    double fq = calcfreq(P(LF(v + syVLFO_rate) * fci128), pc);
    SU(w + syWLFO_freq, (u32)fist(P(P(fq * fc32bit) * fci2)));
    SU(w + syWLFO_cph, (u32)fist(P(P(LF(v + syVLFO_phase) * fci128) * fc32bit)) << 1);
    double a = LF(v + syVLFO_amp);
    u32 pol = (u32)fist(LF(v + syVLFO_pol));
    SU(S + B_TEMP, pol);
    double dc = P(-a * fci2);
    if ((pol & 0xffu) != 2) dc = P(dc - dc);
    SF(w + syWLFO_dc, dc);
    if ((pol & 0xffu) == 1) a = -a;
    SF(w + syWLFO_gain, a);
}

static void lfoKeyOn(u8 *w) {
    if (LU(w + syWLFO_fs)) {
        SU(w + syWLFO_cntr, LU(w + syWLFO_cph));
        SU(w + syWLFO_last, 0xffffffffu);
    }
}

static void lfoTick(u8 *w, int pc) {
    u32 c = LU(w + syWLFO_cntr);
    u32 mode = LU(w + syWLFO_mode);
    mode = (mode & ~0xffu) | (mode & 7u);
    double v;
    switch (mode) {
    case 1: { u32 m = (c & 0x80000000u) ? 0xffffffffu : 0; v = P(ldt((c << 1) ^ m) - 1.0); break; }
    case 2: { u32 m = (c & 0x80000000u) ? 0xffffffffu : 0; v = P(ldt(m) - 1.0); break; }
    case 3: {
        v = P(ldt(c) - 1.0);
        v = P(v * fc2pi);
        v = fastsinrc(v);
        v = P(v * fci2);
        v = P(v + fci2);
        break;
    }
    case 4: {
        u32 last = LU(w + syWLFO_last);
        SU(w + syWLFO_last, c);
        if (c < last) SU(w + syWLFO_nseed, LU(w + syWLFO_nseed) * 196314165u + 907633515u);
        v = P(ldt(LU(w + syWLFO_nseed)) - 1.0);
        break;
    }
    default: v = P(ldt(c) - 1.0); break;
    }
    SF(w + syWLFO_out, P(P(v * LF(w + syWLFO_gain)) + LF(w + syWLFO_dc)));
    u32 nc = c + LU(w + syWLFO_freq);
    if (nc < c && LU(w + syWLFO_feg)) nc = 0xffffffffu;
    SU(w + syWLFO_cntr, nc);
}

static void distInit(u8 *w) {
    SU(w + syWDist_dcount, 0);
    SU(w + syWDist_dvall, 0);
    SU(w + syWDist_dvalr, 0);
    SU(w + syWDist_dlp1bl, 0);
    SU(w + syWDist_dlp1br, 0);
    SU(w + syWDist_dlp2bl, 0);
    SU(w + syWDist_dlp2br, 0);
    fltInit(w + syWDist_fw1);
    fltInit(w + syWDist_fw2);
}

static void distSet(CTX, u8 *w, const u8 *v, int pc) {
    SU(w + syWDist_mode, (u32)fist(LF(v + syVDist_mode)));
    double g1 = pow2_(P(P(LF(v + syVDist_ingain) - fc32) * fci16), pc);
    SF(w + syWDist_gain1, g1);
    double p1 = LF(v + syVDist_param1);
    u32 m = w[syWDist_mode] & 15u;
    if (m == 1 || m == 2) {
        double x = P(p1 * fci128);
        if (m == 1) x = P(x / x_atan2(LF(w + syWDist_gain1), 1.0));
        SF(w + syWDist_gain2, x);
        double o = P(P(LF(v + syVDist_param2) - fc64) * fci128);
        o = P(o + o);
        SF(w + syWDist_offs, P(o * LF(w + syWDist_gain1)));
    } else if (m == 3) {
        double x = P(P(p1 * fc256) + 1.0);
        double q = P(fc32768 / x);
        SU(w + syWDist_crush2, (u32)fist(x));
        SF(w + syWDist_crush1, P(q * LF(w + syWDist_gain1)));
        u32 t = (u32)fist(LF(v + syVDist_param2));
        SU(S + B_TEMP, t);
        SU(w + syWDist_crxor, t << 9);
    } else if (m == 4) {
        double x = calcfreq(P(p1 * fci128), pc);
        SU(w + syWDist_dfreq, (u32)fist(P(x * fc32bit)) << 1);
        double a = P(LF(v + syVDist_ingain) * fci127);
        SF(w + syWDist_dlp1c, P(a * a));
        a = P(LF(v + syVDist_param2) * fci127);
        SF(w + syWDist_dlp2c, P(a * a));
    } else if (m >= 5 && m <= 9) {
        i32 fm = (i32)LU(w + syWDist_mode) - 4;
        f32 cut = (f32)p1;
        f32 res = (f32)LF(v + syVDist_param2);
        SF(S + B_TEMP + syVFlt_cutoff, cut);
        SF(S + B_TEMP + syVFlt_reso, res);
        SF(S + B_TEMP + syVFlt_mode, (double)fm);
        fltSetV(C_, w + syWDist_fw1, (double)(f32)fm, cut, res, pc);
        fltSetV(C_, w + syWDist_fw2, (double)(f32)fm, cut, res, pc);
    }
}


static inline double fastatan(double val, u32 hi16) {
    int neg = (hi16 & 0x8000u) != 0;
    u32 ax = (hi16 << 1) & 0xffffu;
    int8_t ah = (int8_t)(ax >> 8);
    int k = ah >= 0x7f;
    double sign = neg ? -1.0 : 1.0;
    double x = R(val * sign);
    double x2 = R(x * x);
    double a = R(x2 * (k ? -1.0 : 0.43157974));
    double b = R(x2 * (k ? 1.0 : 0.05831938));
    a = R(a + (k ? -0.431597974 : 1.0));
    b = R(b + 0.76443945);
    a = R(x * a);
    b = R(x2 * b);
    b = R(b + (k ? 0.05831938 : 1.0));
    double r = R(a / b);
    r = R(r + (k ? 1.5707963267948966192313216916398 : 0.0));
    return R(sign * r);
}

static void distRenderMono(CTX, u8 *w, const u8 *src, u8 *dst, u32 n);

static void distMonoMode(CTX, u8 *w, u32 m, const u8 *src, u8 *dst, u32 n) {
    switch (m) {
    case 1: {
        double g1 = LF(w + syWDist_gain1), off = LF(w + syWDist_offs), g2 = LF(w + syWDist_gain2);
        for (u32 i = 0; i < n; i++) {
            double v = R(R(LF(src) * g1) + off);
            src += 4;
            u32 hb = fb((f32)v) >> 16;
            SF(dst, R(fastatan(v, hb) * g2));
            dst += 4;
        }
        return;
    }
    case 2: {
        double g1 = LF(w + syWDist_gain1), off = LF(w + syWDist_offs), g2 = LF(w + syWDist_gain2);
        for (u32 i = 0; i < n; i++) {
            double v = R(R(LF(src) * g1) + off);
            src += 4;
            if (!(1.0 >= v)) v = 1.0;
            double m2 = -1.0;
            if (!(m2 >= v)) m2 = v;
            SF(dst, R(m2 * g2));
            dst += 4;
        }
        return;
    }
    case 3: {
        double c1 = LF(w + syWDist_crush1);
        i32 c2 = LI(w + syWDist_crush2);
        u32 x = LU(w + syWDist_crxor);
        for (u32 i = 0; i < n; i++) {
            i32 t = fist(R(LF(src) * c1));
            src += 4;
            SU(S + B_TEMP, (u32)t);
            i32 a = (i32)((u32)t * (u32)c2);
            if (0x7fff <= a) a = 0x7fff;
            if (-0x7fff >= a) a = -0x7fff;
            a = (i32)((u32)a ^ x);
            SF(dst, R((double)a * fci32768));
            dst += 4;
        }
        return;
    }
    case 4: {
        u32 a = LU(w + syWDist_dvall), fq = LU(w + syWDist_dfreq), c = LU(w + syWDist_dcount);
        for (u32 i = 0; i < n; i++) {
            u32 nc = c + fq;
            if (nc < c) a = LU(src);
            c = nc;
            src += 4;
            SU(dst, a);
            dst += 4;
        }
        SU(w + syWDist_dcount, c);
        SU(w + syWDist_dvall, a);
        return;
    }
    case 5: case 6: case 7: case 8: case 9:
        fltRender(w + syWDist_fw1, n, src, dst);
        return;
    default:
        if (src != dst) memmove(dst, src, (size_t)n * 4);
        return;
    }
}

static void distRenderMono(CTX, u8 *w, const u8 *src, u8 *dst, u32 n) {
    distMonoMode(C_, w, LU(w + syWDist_mode), src, dst, n);
}

static void distRenderStereo(CTX, u8 *w, const u8 *src, u8 *dst, u32 n) {
    u32 m = LU(w + syWDist_mode);
    if (m <= 3) { distMonoMode(C_, w, m, src, dst, n * 2); return; }
    if (m == 4) {
        u32 a = LU(w + syWDist_dvall), d = LU(w + syWDist_dvalr), c = LU(w + syWDist_dcount);
        u32 fq = LU(w + syWDist_dfreq);
        for (u32 i = 0; i < n; i++) {
            u32 nc = c + fq;
            if (nc < c) { a = LU(src); d = LU(src + 4); }
            c = nc;
            src += 8;
            SU(dst, a); SU(dst + 4, d);
            dst += 8;
        }
        SU(w + syWDist_dcount, c);
        SU(w + syWDist_dvall, a);
        SU(w + syWDist_dvalr, d);
        return;
    }
    if (m >= 5 && m <= 9) {
        SU(w + syWDist_fw1 + syWFlt_step, 8);
        SU(w + syWDist_fw2 + syWFlt_step, 8);
        fltRender(w + syWDist_fw1, n, src, dst);
        fltRender(w + syWDist_fw2, n, src + 4, dst + 4);
        return;
    }
    if (src != dst) memmove(dst, src, (size_t)n * 8);
}

static void v2Init(u8 *w, u32 seed) {
    oscInit(w + syWV2_osc1, seed);
    oscInit(w + syWV2_osc2, seed + 0x1111u);
    oscInit(w + syWV2_osc3, seed + 0x2222u);
    SU(w + syWV2_aenv + syWEnv_state, 0);
    SU(w + syWV2_env2 + syWEnv_state, 0);
    fltInit(w + syWV2_vcf1);
    fltInit(w + syWV2_vcf2);
    lfoInit(w + syWV2_lfo1, seed + 0x3333u);
    lfoInit(w + syWV2_lfo2, seed + 0x4444u);
    distInit(w + syWV2_dist);
}

static void v2Tick(u8 *w, int pc) {
    u32 gate = LU(w + syWV2_gate);
    envTick(w + syWV2_aenv, gate, pc);
    envTick(w + syWV2_env2, gate, pc);
    lfoTick(w + syWV2_lfo1, pc);
    lfoTick(w + syWV2_lfo2, pc);
    double v = P(LF(w + syWV2_aenv + syWEnv_out) * fci128);
    v = P(v - LF(w + syWV2_curvol));
    SF(w + syWV2_volramp, P(v * fciframe));
}

static void v2Render(CTX, u8 *w, u32 n) {
    u8 *vb = S + B_VCE, *vb2 = S + B_VCE2;
    memset(vb, 0, (size_t)n * 4);
    oscRender(C_, w + syWV2_osc1, vb, n);
    oscRender(C_, w + syWV2_osc2, vb, n);
    oscRender(C_, w + syWV2_osc3, vb, n);
    u32 fm = w[syWV2_fmode];
    if (fm == 2) fltRender(w + syWV2_vcf2, n, vb, vb2);
    fltRender(w + syWV2_vcf1, n, vb, vb);
    if (fm == 2) {
        double g1 = LF(w + syWV2_f1gain), g2 = LF(w + syWV2_f2gain);
        for (u32 i = 0; i < n; i++) {
            double a = R(LF(vb2 + 4 * i) * g2);
            double b = R(LF(vb + 4 * i) * g1);
            SF(vb + 4 * i, R(a + b));
        }
    } else if (fm != 0) {
        fltRender(w + syWV2_vcf2, n, vb, vb);
    }
    distRenderMono(C_, w + syWV2_dist, vb, vb, n);
    u8 *ch = S + B_CHAN;
    double cv = LF(w + syWV2_curvol), vr = LF(w + syWV2_volramp), lv = LF(w + syWV2_lvol), rv = LF(w + syWV2_rvol);
    for (u32 i = 0; i < n; i++) {
        double o = R(LF(vb + 4 * i) * cv);
        cv = R(cv + vr);
        double ol = R(o * lv), orr = R(o * rv);
        SF(ch, R(ol + LF(ch)));
        SF(ch + 4, R(orr + LF(ch + 4)));
        ch += 8;
    }
    SF(w + syWV2_curvol, cv);
}

static void v2Set(CTX, u8 *w, const u8 *v, int pc) {
    double x = P(LF(v + syVV2_transp) - fc64);
    SF(w + syWV2_xpose, x);
    x = P(x + (double)LI(w + syWV2_note));
    SF(w + syWV2_osc1 + syWOsc_note, x);
    SF(w + syWV2_osc2 + syWOsc_note, x);
    SF(w + syWV2_osc3 + syWOsc_note, x);
    SU(w + syWV2_fmode, (u32)fist(LF(v + syVV2_routing)));
    SU(w + syWV2_oks, (u32)fist(LF(v + syVV2_oscsync)));
    double p = P(LF(v + syVV2_panning) * fci128);
    SF(w + syWV2_lvol, P(__builtin_sqrt(P(1.0 - p))));
    SF(w + syWV2_rvol, P(__builtin_sqrt(p)));
    double fbv = P(LF(v + syVV2_fltbal) - fc64);
    i32 fi = fist(fbv);
    SU(S + B_TEMP, (u32)fi);
    fbv = P(fbv * fci64);
    if (fi >= 0) {
        SF(w + syWV2_f2gain, 1.0);
        SF(w + syWV2_f1gain, P(1.0 - fbv));
    } else {
        SF(w + syWV2_f2gain, P(fbv + 1.0));
        SF(w + syWV2_f1gain, 1.0);
    }
    oscSet(C_, w + syWV2_osc1, v + syVV2_osc1, pc);
    oscSet(C_, w + syWV2_osc2, v + syVV2_osc2, pc);
    oscSet(C_, w + syWV2_osc3, v + syVV2_osc3, pc);
    envSet(w + syWV2_aenv, v + syVV2_aenv, pc);
    envSet(w + syWV2_env2, v + syVV2_env2, pc);
    fltSetV(C_, w + syWV2_vcf1, LF(v + syVV2_vcf1 + syVFlt_mode), LF(v + syVV2_vcf1 + syVFlt_cutoff), LF(v + syVV2_vcf1 + syVFlt_reso), pc);
    fltSetV(C_, w + syWV2_vcf2, LF(v + syVV2_vcf2 + syVFlt_mode), LF(v + syVV2_vcf2 + syVFlt_cutoff), LF(v + syVV2_vcf2 + syVFlt_reso), pc);
    lfoSet(C_, w + syWV2_lfo1, v + syVV2_lfo1, pc);
    lfoSet(C_, w + syWV2_lfo2, v + syVV2_lfo2, pc);
    distSet(C_, w + syWV2_dist, v + syVV2_dist, pc);
}

static void v2NoteOn(CTX, u8 *w, u32 note, u32 vel, int pc) {
    SU(w + syWV2_note, note);
    double x = P((double)(i32)note + LF(w + syWV2_xpose));
    SF(w + syWV2_osc1 + syWOsc_note, x);
    SF(w + syWV2_osc2 + syWOsc_note, x);
    SF(w + syWV2_osc3 + syWOsc_note, x);
    SU(S + B_TEMP, vel);
    SF(w + syWV2_velo, (double)(i32)vel);
    SU(w + syWV2_gate, 1);
    SU(w + syWV2_aenv + syWEnv_state, 1);
    SU(w + syWV2_env2 + syWEnv_state, 1);
    if (LU(w + syWV2_oks)) {
        SU(w + syWV2_osc1 + syWOsc_cnt, 0);
        SU(w + syWV2_osc2 + syWOsc_cnt, 0);
        SU(w + syWV2_osc3 + syWOsc_cnt, 0);
    }
    oscChgPitch(C_, w + syWV2_osc1, pc);
    oscChgPitch(C_, w + syWV2_osc2, pc);
    oscChgPitch(C_, w + syWV2_osc3, pc);
    lfoKeyOn(w + syWV2_lfo1);
    lfoKeyOn(w + syWV2_lfo2);
}

static inline u32 svtab(u32 i) {
    i &= 3;
    return i < 2 ? syWV2_aenv + syWEnv_out + i * (syWV2_env2 - syWV2_aenv) : syWV2_lfo1 + syWLFO_out + (i - 2) * (syWV2_lfo2 - syWV2_lfo1);
}

static inline const u8 *soundOf(CTX, u32 chan) {
    (void)D;
    u32 pgm = SYN[SYN_chans + 8 * chan];
    u32 pm = LU(SYN + SYN_patchmap);
    return G + pm + LU(G + pm + 4 * pgm);
}

static double modSource(CTX, u32 src, u32 chan, const u8 *w, int pc) {
    (void)G; (void)D;
    if (src == 0) return LF(w + syWV2_velo);
    if (src < 8) { u32 c = SYN[SYN_chans + 8 * chan + src]; SU(S + B_TEMP, c); return (double)c; }
    if (src < 12) return LF(w + svtab(src));
    double n = P((double)LI(w + syWV2_note) - fc48);
    return P(n + n);
}

static inline u32 modClip(double v) {
    u32 e = fb((f32)v);
    if ((i32)e < 0) e = 0;
    if (e > 0x43000000u) e = 0x43000000u;
    return e;
}

static void storeV2Values(CTX, u32 voice, int pc) {
    i32 chan = LI(SYN + SYN_chanmap + 4 * voice);
    if (chan < 0) return;
    const u8 *snd = soundOf(C_, (u32)chan);
    u8 *v = SYN + SYN_voicesv + voice * syVV2_size;
    u8 *w = SYN + SYN_voicesw + voice * syWV2_size;
    for (u32 i = 0; i < v2sound_endvdvals; i++) SF(v + 4 * i, (double)snd[i]);
    u32 mn = snd[v2sound_modnum];
    const u8 *mm = snd + v2sound_modmatrix;
    for (u32 k = 0; k < mn; k++, mm += 3) {
        double s = modSource(C_, mm[v2mod_source], (u32)chan, w, pc);
        double m = P(P((double)mm[v2mod_val] - fc64) * fci128);
        m = P(m + m);
        double x = P(s * m);
        u32 dst = mm[v2mod_dest];
        if (dst >= v2sound_endvdvals) continue;
        SU(v + 4 * dst, modClip(P(x + LF(v + 4 * dst))));
    }
    v2Set(C_, w, v, pc);
}

static void boostSet(CTX, u8 *w, const u8 *v, int pc) {
    (void)G; (void)S;
    double am = LF(v + syVBoost_amount);
    i32 en = fist(am);
    SU(w + syWBoost_ena, (u32)en);
    if (en == 0) return;
    double A = pow2_(P(am * fci128), pc);
    double t = P(P(A * A) + 1.0);
    double u = P(A - 1.0);
    u = P(u * u);
    double beta = P(__builtin_sqrt(P(t - u)));
    double bs = P(beta * LF(D + D_BSIN));
    double Am = P(A - 1.0);
    double Ap = P(1.0 + A);
    double cAp = P(Ap * LF(D + D_BCOS));
    double cAm = P(Am * LF(D + D_BCOS));
    double a0 = P(P(bs + cAm) + Ap);
    double ia0 = P(1.0 / a0);
    double b1 = P(Am - cAp);
    b1 = P(b1 + b1);
    b1 = P(b1 * A);
    SF(w + syWBoost_b1, P(b1 * ia0));
    double a1 = P(cAp + Am);
    a1 = -P(a1 + a1);
    SF(w + syWBoost_a1, P(a1 * ia0));
    double a2 = P(P(cAm + Ap) - bs);
    SF(w + syWBoost_a2, P(a2 * ia0));
    double Dd = P(Ap - cAm);
    double Aia = P(A * ia0);
    SF(w + syWBoost_b0, P(P(Dd + bs) * Aia));
    SF(w + syWBoost_b2, P(Aia * P(Dd - bs)));
}

static void boostChan(u8 *w, u8 *io, u32 n, u32 o) {
    double x1 = LF(w + syWBoost_x1 + o), y1 = LF(w + syWBoost_y1 + o), x2 = LF(w + syWBoost_x2 + o), y2 = LF(w + syWBoost_y2 + o);
    double a1 = LF(w + syWBoost_a1), a2 = LF(w + syWBoost_a2), b0 = LF(w + syWBoost_b0), b1 = LF(w + syWBoost_b1), b2 = LF(w + syWBoost_b2);
    for (u32 i = 0; i < n; i++) {
        double y2a2 = R(y2 * a2);
        double x2b2 = R(x2 * b2);
        double x1b1 = R(x1 * b1);
        double y1a1 = R(y1 * a1);
        double d2 = R(x2b2 - y2a2);
        double d1 = R(x1b1 - y1a1);
        double x0 = LF(io);
        double b0x0 = R(x0 * b0);
        double s = R(d1 + d2);
        double y0 = R(b0x0 + s);
        SF(io, y0);
        io += 8;
        y2 = y1; x2 = x1; y1 = y0; x1 = x0;
    }
    SF(w + syWBoost_y2 + o, y2);
    SF(w + syWBoost_x2 + o, x2);
    SF(w + syWBoost_y1 + o, y1);
    SF(w + syWBoost_x1 + o, x1);
}

static void boostRender(u8 *w, u8 *io, u32 n) {
    if (!(w[syWBoost_ena] & 255)) return;
    boostChan(w, io, n, 0);
    boostChan(w, io + 4, n, 4);
}

static void modDelInit(CTX, u8 *w) {
    SU(w + syWModDel_dbptr, 0);
    SU(w + syWModDel_mcnt, 0);
    u8 *d1 = G + LU(w + syWModDel_db1), *d2 = G + LU(w + syWModDel_db2);
    u32 m = LU(w + syWModDel_dbufmask);
    memset(d2, 0, ((size_t)m + 1) * 4);
    memset(d1, 0, ((size_t)m + 1) * 4);
    (void)S; (void)D;
}

static void modDelSet(CTX, u8 *w, const u8 *v, int pc) {
    (void)G; (void)S;
    double e = P(P(LF(v + syVModDel_amount) - fc64) * fci128);
    e = P(e + e);
    SF(w + syWModDel_effout, e);
    SF(w + syWModDel_dryout, P(1.0 - __builtin_fabs(e)));
    double f = P(P(LF(v + syVModDel_fb) - fc64) * fci128);
    SF(w + syWModDel_fbval, P(f + f));
    double L = P(P((double)LI(w + syWModDel_dbufmask) - fc1023) * fci128);
    SU(w + syWModDel_db1offs, (u32)fist(P(LF(v + syVModDel_llength) * L)));
    SU(w + syWModDel_db2offs, (u32)fist(P(L * LF(v + syVModDel_rlength))));
    double r = calcfreq(P(LF(v + syVModDel_mrate) * fci128), pc);
    SU(w + syWModDel_mfreq, (u32)fist(P(P(r * fcmdlfomul) * LF(D + D_LIN))));
    SU(w + syWModDel_mmaxoffs, (u32)fist(P(P(LF(v + syVModDel_mdepth) * fci128) * fc1023)));
    SU(w + syWModDel_mphase, (u32)fist(P(P(P(LF(v + syVModDel_mphase) - fc64) * fci128) * fc32bit)) << 1);
}

static void modDelBlock(CTX, u8 *w, const u8 *src, u8 *dst, u32 n, int mono, int addto) {
    (void)S; (void)D;
    double fbk = LF(w + syWModDel_fbval);
    double dry = mono ? 0.0 : LF(w + syWModDel_dryout);
    double eff = LF(w + syWModDel_effout);
    u32 pos = LU(w + syWModDel_dbptr);
    u32 mask = LU(w + syWModDel_dbufmask);
    u8 *d1 = G + LU(w + syWModDel_db1), *d2 = G + LU(w + syWModDel_db2);
    u32 mcnt = LU(w + syWModDel_mcnt);
    u32 mph = LU(w + syWModDel_mphase), mmax = LU(w + syWModDel_mmaxoffs);
    u32 o1 = LU(w + syWModDel_db1offs), o2 = LU(w + syWModDel_db2offs), mf = LU(w + syWModDel_mfreq);
    for (u32 i = 0; i < n; i++) {
        double l, r;
        if (mono) { l = r = LF(src); src += 4; }
        else { l = LF(src); r = LF(src + 4); }
        {
            u32 c = mcnt + mph;
            u32 sm = (c & 0x80000000u) ? 0xffffffffu : 0;
            u32 a = (c << 1) ^ sm;
            u64 p = (u64)a * mmax;
            u32 lo = (u32)p, hi = (u32)(p >> 32) + o2;
            u32 bx = (pos - hi - 1) & mask;
            double x = R(fc2 - ldt(lo));
            double in1 = LF(d2 + 4 * bx);
            bx = (bx + 1) & mask;
            double in2 = LF(d2 + 4 * bx);
            double in = R(in1 + R(x * R(in2 - in1)));
            double rn = R(R(r * dry) + R(in * eff));
            SF(d2 + 4 * pos, R(r + R(in * fbk)));
            r = rn;
        }
        {
            u32 c = mcnt;
            u32 sm = (c & 0x80000000u) ? 0xffffffffu : 0;
            u32 a = (c << 1) ^ sm;
            u64 p = (u64)a * mmax;
            u32 lo = (u32)p, hi = (u32)(p >> 32) + o1;
            u32 bx = (pos - hi) & mask;
            double x = R(fc2 - ldt(lo));
            double in1 = LF(d1 + 4 * bx);
            bx = (bx + 1) & mask;
            double in2 = LF(d1 + 4 * bx);
            double in = R(in1 + R(x * R(in2 - in1)));
            double ln = R(R(l * dry) + R(in * eff));
            SF(d1 + 4 * pos, R(l + R(in * fbk)));
            l = ln;
        }
        mcnt += mf;
        pos = (pos + 1) & mask;
        if (addto) {
            SF(dst, R(l + LF(dst)));
            SF(dst + 4, R(r + LF(dst + 4)));
        } else {
            SF(dst, l);
            SF(dst + 4, r);
        }
        dst += 8;
        if (!mono) src += 8;
    }
    SU(w + syWModDel_mcnt, mcnt);
    SU(w + syWModDel_dbptr, pos);
}

static void modDelAux2Main(CTX, u8 *w, u32 n) {
    if (LU(w + syWModDel_effout) == 0) return;
    modDelBlock(C_, w, S + B_AUX2, S + B_MIX, n, 1, 1);
}

static void modDelChan(CTX, u8 *w, u32 n) {
    if (LU(w + syWModDel_effout) == 0) return;
    modDelBlock(C_, w, S + B_CHAN, S + B_CHAN, n, 0, 0);
}

static void compInit(u8 *w) { w[syWComp_mode] = 2; }

static void compSet(CTX, u8 *w, const u8 *v, int pc) {
    (void)G; (void)D;
    i32 t = fist(LF(v + syVComp_mode));
    u32 m = ((u32)t - 1u) & 5u;
    i32 st = fist(LF(v + syVComp_stereo));
    SU(S + B_TEMP, (u32)st);
    m += (u32)st + (u32)st;
    SU(w + syWComp_mode, m);
    if (m != LU(w + syWComp_oldmode)) {
        SU(w + syWComp_oldmode, m);
        SU(w + syWComp_pkval1, 0);
        SU(w + syWComp_pkval2, 0);
        SU(w + syWComp_rmsval1, 0);
        SU(w + syWComp_rmsval2, 0);
        memset(w + syWComp_rmsbuf, 0, 2 * 8192 * 4);
        SF(w + syWComp_curgain1, 1.0);
        SF(w + syWComp_curgain2, 1.0);
    }
    SU(w + syWComp_dblen, (u32)fist(P(LF(v + syVComp_lookahead) * fcsamplesperms)));
    double th = calcfreq(P(LF(v + syVComp_threshold) * fci128), pc);
    th = P(th + th); th = P(th + th); th = P(th + th);
    SF(w + syWComp_invol, P(1.0 / th));
    i32 ag = fist(LF(v + syVComp_autogain));
    SU(S + B_TEMP, (u32)ag);
    double x = ag ? 1.0 : th;
    double og = pow2_(P(P(LF(v + syVComp_outgain) - fc64) * fci16), pc);
    SF(w + syWComp_outvol, P(x * og));
    SF(w + syWComp_ratio, P(LF(v + syVComp_ratio) * fci128));
    SF(w + syWComp_attack, pow2_(P(P(LF(v + syVComp_attack) * fci128) * fcm12), pc));
    SF(w + syWComp_release, pow2_(P(P(LF(v + syVComp_release) * fci128) * fcm16), pc));
}

static inline u32 rmsInc(u32 a) {
    a += 1;
    return (a & 0xffff00ffu) | (((a >> 8) & 0x1fu) << 8);
}

static void compLD(CTX, u8 *w, const u8 *src, u8 *lv, u32 n) {
    (void)G; (void)D;
    double iv = LF(w + syWComp_invol);
    u32 m = w[syWComp_mode] & 3u;
    u8 *rb = w + syWComp_rmsbuf;
    if (m == 0) {
        double pv = LF(w + syWComp_pkval1);
        for (u32 i = 0; i < n; i++) {
            f32 in = (f32)R(R(LF(src) + LF(src + 4)) * fci2);
            f32 np = (f32)R(pv * fccpdfalloff);
            src += 8;
            u32 a = fb(in) & 0x7fffffffu;
            if (a > fb(np)) np = bf(a);
            pv = np;
            double o = R(pv * iv);
            SF(lv, o); SF(lv + 4, o);
            lv += 8;
        }
        SF(S + B_TEMP + 4, pv);
        SF(w + syWComp_pkval1, pv);
    } else if (m == 1) {
        double rv = LF(w + syWComp_rmsval1);
        u32 a = LU(w + syWComp_rmscnt);
        for (u32 i = 0; i < n; i++) {
            rv = R(rv - LF(rb + 4 * a));
            double in = R(R(LF(src) + LF(src + 4)) * fci2);
            src += 8;
            double sq = R(in * in);
            rv = R(rv + sq);
            SF(rb + 4 * a, sq);
            double o = R(R(R(__builtin_sqrt(rv)) * fci8192) * iv);
            a = rmsInc(a);
            SF(lv, o); SF(lv + 4, o);
            lv += 8;
        }
        SU(w + syWComp_rmscnt, a);
        SF(w + syWComp_rmsval1, rv);
    } else if (m == 2) {
        double rp = LF(w + syWComp_pkval2), lp = LF(w + syWComp_pkval1);
        for (u32 i = 0; i < n; i++) {
            f32 tl = (f32)R(lp * fccpdfalloff);
            f32 tr = (f32)R(rp * fccpdfalloff);
            u32 a = LU(src) & 0x7fffffffu;
            if (a > fb(tl)) tl = bf(a);
            a = LU(src + 4) & 0x7fffffffu;
            if (a > fb(tr)) tr = bf(a);
            src += 8;
            rp = tr; lp = tl;
            SF(lv + 4, R(rp * iv));
            SF(lv, R(lp * iv));
            lv += 8;
        }
        SF(w + syWComp_pkval1, lp);
        SF(w + syWComp_pkval2, rp);
    } else {
        double rr = LF(w + syWComp_rmsval2), lr = LF(w + syWComp_rmsval1);
        u32 a = LU(w + syWComp_rmscnt);
        for (u32 i = 0; i < n; i++) {
            lr = R(lr - LF(rb + 8 * a));
            rr = R(rr - LF(rb + 8 * a + 4));
            double l = LF(src);
            double sq = R(l * l);
            lr = R(lr + sq);
            SF(rb + 8 * a, sq);
            SF(lv, R(R(R(__builtin_sqrt(lr)) * fci8192) * iv));
            double r = LF(src + 4);
            sq = R(r * r);
            rr = R(rr + sq);
            SF(rb + 8 * a + 4, sq);
            SF(lv + 4, R(R(R(__builtin_sqrt(rr)) * fci8192) * iv));
            src += 8;
            a = rmsInc(a);
            lv += 8;
        }
        SU(w + syWComp_rmscnt, a);
        SF(w + syWComp_rmsval1, lr);
        SF(w + syWComp_rmsval2, rr);
    }
}

static u32 compChan(u8 *w, u8 *dl, u8 *io, const u8 *lv, u32 n, u32 dx, u8 *gp) {
    double g = LF(gp);
    double iv = LF(w + syWComp_invol), ov = LF(w + syWComp_outvol), ra = LF(w + syWComp_ratio);
    double at = LF(w + syWComp_attack), rl = LF(w + syWComp_release);
    u32 dbl = LU(w + syWComp_dblen);
    for (u32 i = 0; i < n; i++) {
        u32 gbits = fb((f32)g);
        double v = LF(dl + 8 * dx);
        SF(dl + 8 * dx, R(LF(io) * iv));
        v = R(v * ov);
        dx++;
        if (dx > dbl) dx = 0;
        double dg;
        if (LU(lv) < 0x3f800000u) dg = 1.0;
        else dg = R(1.0 / R(1.0 + R(R(LF(lv) - 1.0) * ra)));
        lv += 8;
        double sp = (fb((f32)dg) < gbits) ? at : rl;
        g = R(g + R(sp * R(dg - g)));
        SF(io, R(v * g));
        io += 8;
    }
    SF(gp, g);
    return dx;
}

static void compRender(CTX, u8 *w, u8 *io, u32 n) {
    if (w[syWComp_mode] & 4) return;
    u8 *lv = S + B_VCE;
    compLD(C_, w, io, lv, n);
    u32 dx = LU(w + syWComp_dbcnt);
    u8 *dl = w + syWComp_dbuf;
    compChan(w, dl, io, lv, n, dx, w + syWComp_curgain1);
    u32 nd = compChan(w, dl + 4, io + 4, lv + 4, n, dx, w + syWComp_curgain2);
    SU(S + B_TEMP, nd);
    SU(w + syWComp_dbcnt, nd);
}

static void revGain(u8 *w, u32 c, double t, double d, int pc) {
#ifdef V2_ORACLE
    double e = (x_log(d) / x_log(2.0)) * t;
#else
    double e = P(P(t * x_log(d)) / LN2);
#endif
    SF(w + syWReverb_setup + syCReverb_gainc0 + 4 * c, pow2_(e, pc));
}

static void reverbSet(CTX, u8 *w, const u8 *v, int pc) {
    (void)G; (void)S;
    double t = P(LF(v + syVReverb_revtime) + 1.0);
    t = P(fc64 / t);
    t = P(t * t);
    t = P(t * LF(D + D_LIN));
    revGain(w, 0, t, K(0.966384599), pc);
    revGain(w, 1, t, K(0.958186359), pc);
    revGain(w, 2, t, K(0.953783929), pc);
    revGain(w, 3, t, K(0.950933178), pc);
    revGain(w, 4, t, K(0.994260075), pc);
    revGain(w, 5, t, K(0.998044717), pc);
    SF(w + syWReverb_setup + syCReverb_damp, P(P(LF(v + syVReverb_highcut) * fci128) * LF(D + D_LIN)));
    SF(w + syWReverb_setup + syCReverb_gainin, P(LF(v + syVReverb_vol) * fci128));
    double lc = P(LF(v + syVReverb_lowcut) * fci128);
    lc = P(lc * lc);
    lc = P(lc * lc);
    SF(w + syWReverb_setup + syCReverb_lowcut, P(lc * LF(D + D_LIN)));
}

static inline double comb(u8 *w, u32 posOff, u32 lineOff, u32 lpOff, u32 len, double gain, double in, int sub, double damp) {
    u32 p = LU(w + posOff);
    double dv = R(LF(w + lineOff + 4 * p) * gain);
    double nv = sub ? R(dv - in) : R(dv + in);
    double t = R(nv - LF(w + lpOff));
    t = R(t * damp);
    double out = R(t + LF(w + lpOff));
    SF(w + lpOff, out);
    SF(w + lineOff + 4 * p, out);
    p++;
    if ((p & 0xffffu) == len) p = 0;
    SU(w + posOff, p);
    return out;
}

static inline double allpass(u8 *w, u32 posOff, u32 lineOff, u32 len, double ga, double in) {
    u32 p = LU(w + posOff);
    double dv = LF(w + lineOff + 4 * p);
    double z = R(in + R(dv * ga));
    SF(w + lineOff + 4 * p, z);
    double o = R(dv - R(z * ga));
    p++;
    if ((p & 0xffu) == len) p = 0;
    SU(w + posOff, p);
    return o;
}

static void reverbProcess(CTX, u8 *w, u8 *mix, u32 n) {
    (void)G; (void)D;
    const u8 *src = S + B_AUX1;
    double lc = LF(w + syWReverb_setup + syCReverb_lowcut);
    double damp = LF(w + syWReverb_setup + syCReverb_damp);
    double gi = LF(w + syWReverb_setup + syCReverb_gainin);
    double g0 = LF(w + syWReverb_setup + syCReverb_gainc0), g1 = LF(w + syWReverb_setup + syCReverb_gainc1);
    double g2 = LF(w + syWReverb_setup + syCReverb_gainc2), g3 = LF(w + syWReverb_setup + syCReverb_gainc3);
    double ga0 = LF(w + syWReverb_setup + syCReverb_gaina0), ga1 = LF(w + syWReverb_setup + syCReverb_gaina1);
    for (u32 i = 0; i < n; i++) {
        double in = R(LF(src) * gi);
        src += 4;
        double s = comb(w, syWReverb_poscl0, syWReverb_linecl0, syWReverb_lpfcl0, 1309, g0, in, 0, damp);
        s = R(s + comb(w, syWReverb_poscl1, syWReverb_linecl1, syWReverb_lpfcl1, 1635, g1, in, 1, damp));
        s = R(s + comb(w, syWReverb_poscl2, syWReverb_linecl2, syWReverb_lpfcl2, 1811, g2, in, 0, damp));
        s = R(s + comb(w, syWReverb_poscl3, syWReverb_linecl3, syWReverb_lpfcl3, 1926, g3, in, 1, damp));
        s = allpass(w, syWReverb_posal0, syWReverb_lineal0, 220, ga0, s);
        s = allpass(w, syWReverb_posal1, syWReverb_lineal1, 74, ga1, s);
        double h = LF(w + syWReverb_hpfcl);
        h = R(h + R(R(s - h) * lc));
        SF(w + syWReverb_hpfcl, h);
        SF(mix, R(R(s - h) + LF(mix)));
        s = comb(w, syWReverb_poscr0, syWReverb_linecr0, syWReverb_lpfcr0, 1327, g0, in, 0, damp);
        s = R(s + comb(w, syWReverb_poscr1, syWReverb_linecr1, syWReverb_lpfcr1, 1631, g1, in, 1, damp));
        s = R(s + comb(w, syWReverb_poscr2, syWReverb_linecr2, syWReverb_lpfcr2, 1833, g2, in, 0, damp));
        s = R(s + comb(w, syWReverb_poscr3, syWReverb_linecr3, syWReverb_lpfcr3, 1901, g3, in, 1, damp));
        s = allpass(w, syWReverb_posar0, syWReverb_linear0, 205, ga0, s);
        s = allpass(w, syWReverb_posar1, syWReverb_linear1, 77, ga1, s);
        h = LF(w + syWReverb_hpfcr);
        h = R(h + R(R(s - h) * lc));
        SF(w + syWReverb_hpfcr, h);
        SF(mix + 4, R(R(s - h) + LF(mix + 4)));
        mix += 8;
    }
}

static void chanInit(CTX, u8 *w) {
    distInit(w + syWChan_distw);
    modDelInit(C_, w + syWChan_chrw);
    compInit(w + syWChan_compw);
}

static void chanSet(CTX, u8 *w, const u8 *v, int pc) {
    double cg = P(P(LF(v + syVChan_chanvol) * fci128) * fcgain);
    SF(w + syWChan_chgain, cg);
    SF(w + syWChan_a1gain, P(P(P(LF(v + syVChan_aux1) * fci128) * fcgainh) * cg));
    SF(w + syWChan_a2gain, P(cg * P(P(LF(v + syVChan_aux2) * fci128) * fcgainh)));
    SU(w + syWChan_fxr, (u32)fist(LF(v + syVChan_fxroute)));
    distSet(C_, w + syWChan_distw, v + syVChan_cdist, pc);
    modDelSet(C_, w + syWChan_chrw, v + syVChan_chorus, pc);
    compSet(C_, w + syWChan_compw, v + syVChan_compr, pc);
    boostSet(C_, w + syWChan_boostw, v + syVChan_boost, pc);
}

static void auxAdd(u8 *dst, const u8 *src, double g, u32 n) {
    for (u32 i = 0; i < n; i++) {
        double l = R(LF(src) * g), r = R(LF(src + 4) * g);
        src += 8;
        SF(dst, R(l + LF(dst)));
        SF(dst + 4, R(r + LF(dst + 4)));
        dst += 8;
    }
}

static void monoAdd(u8 *dst, const u8 *src, double g, u32 n) {
    for (u32 i = 0; i < n; i++) {
        double v = R(R(LF(src) + LF(src + 4)) * g);
        src += 8;
        SF(dst, R(v + LF(dst)));
        dst += 4;
    }
}

static void chanProcess(CTX, u8 *w, u32 n) {
    u8 *ch = S + B_CHAN;
    compRender(C_, w + syWChan_compw, ch, n);
    boostRender(w + syWChan_boostw, ch, n);
    if (LU(w + syWChan_fxr) == 0) {
        distRenderStereo(C_, w + syWChan_distw, ch, ch, n);
        modDelChan(C_, w + syWChan_chrw, n);
    } else {
        modDelChan(C_, w + syWChan_chrw, n);
        distRenderStereo(C_, w + syWChan_distw, ch, ch, n);
    }
    if (LU(w + syWChan_a1gain)) monoAdd(S + B_AUX1, ch, LF(w + syWChan_a1gain), n);
    if (LU(w + syWChan_a2gain)) monoAdd(S + B_AUX2, ch, LF(w + syWChan_a2gain), n);
    auxAdd(S + B_MIX, ch, LF(w + syWChan_chgain), n);
}

static void storeChanValues(CTX, u32 chan, int pc) {
    const u8 *snd = soundOf(C_, chan);
    u8 *v = SYN + SYN_chansv + chan * syVChan_size;
    u8 *cw = SYN + SYN_chansw + chan * syWChan_size;
    for (u32 i = v2sound_chan; i < v2sound_endcdvals; i++) SF(v + 4 * (i - v2sound_chan), (double)snd[i]);
    u32 mn = snd[v2sound_modnum];
    const u8 *mm = snd + v2sound_modmatrix;
    for (u32 k = 0; k < mn; k++, mm += 3) {
        u32 dst = mm[v2mod_dest];
        if (dst < v2sound_chan || dst >= v2sound_endcdvals) continue;
        u32 src = mm[v2mod_source];
        double sv;
        if (src == 0) sv = LF(cw + syWV2_velo);
        else if (src < 8) { u32 c = SYN[SYN_chans + 8 * chan + src]; SU(S + B_TEMP, c); sv = (double)c; }
        else continue;
        double m = P(P((double)mm[v2mod_val] - fc64) * fci128);
        m = P(m + m);
        double x = P(sv * m);
        u8 *t = v + 4 * (dst - v2sound_chan);
        SU(t, modClip(P(x + LF(t))));
    }
    chanSet(C_, cw, v, pc);
}

static void synthInitI(CTX, u32 patchmap, u32 sr, int pc, u32 seed) {
    ronan_setsr(sr);
    memset(SYN, 0, SYN_size);
    SU(SYN + SYN_samplerate, sr);
    calcNewSampleRate(C_, sr, pc);
    SU(SYN + SYN_patchmap, patchmap);
    for (u32 i = 0; i < POLY; i++) {
        v2Init(SYN + SYN_voicesw + i * syWV2_size, seed + i * 0x9E3779B9u);
        SU(SYN + SYN_chanmap + 4 * (POLY - 1 - i), 0xffffffffu);
    }
    u32 sbase = (u32)(S - G);
    for (u32 c = 0; c < 16; c++) {
        u8 *w = SYN + SYN_chansw + c * syWChan_size;
        SYN[SYN_chans + 8 * c + 7] = 0x7f;
        u32 a = sbase + B_CHANDEL + (c << 14);
        SU(w + syWChan_chrw + syWModDel_db1, a);
        SU(w + syWChan_chrw + syWModDel_db2, a + 8192);
        SU(w + syWChan_chrw + syWModDel_dbufmask, 2047);
        chanInit(C_, w);
    }
    memset(SYN + SYN_reverb, 0, syWReverb_size);
    u8 *dw = SYN + SYN_delay;
    SU(dw + syWModDel_db1, sbase + B_MAINDEL);
    SU(dw + syWModDel_db2, sbase + B_MAINDEL + 131072);
    SU(dw + syWModDel_dbufmask, 32767);
    modDelInit(C_, dw);
    ronan_init();
    compInit(SYN + SYN_compr);
}

static void renderBlock(CTX, u32 n) {
    SU(S + B_TODO + 4, n);
    memset(S + B_MIX, 0, (size_t)n * 8);
    memset(S + B_AUX1, 0, (size_t)n * 4);
    memset(S + B_AUX2, 0, (size_t)n * 4);
    for (u32 c = 0; c < 16; c++) {
        int any = 0;
        for (u32 v = 0; v < POLY; v++) if (LU(SYN + SYN_chanmap + 4 * v) == c) { any = 1; break; }
        if (!any) continue;
        memset(S + B_CHAN, 0, (size_t)n * 8);
        for (u32 v = 0; v < POLY; v++)
            if (LU(SYN + SYN_chanmap + 4 * v) == c) v2Render(C_, SYN + SYN_voicesw + v * syWV2_size, n);
        if (c == 15) ronan_process((u32)(S - G) + B_CHAN, n);
        chanProcess(C_, SYN + SYN_chansw + c * syWChan_size, n);
    }
    reverbProcess(C_, SYN + SYN_reverb, S + B_MIX, n);
    modDelAux2Main(C_, SYN + SYN_delay, n);
    u8 *io = S + B_MIX;
    u32 hc = LU(SYN + SYN_hcfreq);
    double lf = LF(SYN + SYN_lcfreq), hf = LF(SYN + SYN_hcfreq);
    double lcbl = LF(SYN + SYN_lcbufl), hcbl = LF(SYN + SYN_hcbufl), lcbr = LF(SYN + SYN_lcbufr), hcbr = LF(SYN + SYN_hcbufr);
    for (u32 i = 0; i < n; i++) {
        double ol = R(LF(io) - lcbl);
        lcbl = R(lcbl + R(ol * lf));
        double orr = R(LF(io + 4) - lcbr);
        lcbr = R(lcbr + R(orr * lf));
        if (hc != 0x3f800000u) {
            double dl = R(ol - hcbl), dr = R(orr - hcbr);
            dl = R(dl * hf); dr = R(dr * hf);
            hcbl = R(hcbl + dl);
            hcbr = R(hcbr + dr);
            ol = hcbl; orr = hcbr;
        }
        SF(io, ol);
        SF(io + 4, orr);
        io += 8;
    }
    SF(SYN + SYN_lcbufl, lcbl);
    SF(SYN + SYN_hcbufl, hcbl);
    SF(SYN + SYN_lcbufr, lcbr);
    SF(SYN + SYN_hcbufr, hcbr);
    compRender(C_, SYN + SYN_compr, S + B_MIX, n);
}

static void synthRenderI(CTX, u32 buf, u32 len, u32 buf2, u32 add) {
    u32 todo = len;
    u32 out1 = buf, out2 = buf2;
    SU(S + B_ADDFLG, add);
    while (todo) {
        if (LU(SYN + SYN_tickd) == 0) {
            for (u32 v = 0; v < POLY; v++) {
                if (LI(SYN + SYN_chanmap + 4 * v) < 0) continue;
                u8 *w = SYN + SYN_voicesw + v * syWV2_size;
                storeV2Values(C_, v, 1);
                v2Tick(w, 1);
                if (LU(w + syWV2_aenv + syWEnv_state) == 0) SU(SYN + SYN_chanmap + 4 * v, 0xffffffffu);
            }
            for (u32 c = 0; c < 16; c++) storeChanValues(C_, c, 1);
            ronan_tick();
            u32 fs = LU(D + D_FRAME);
            SU(SYN + SYN_tickd, fs);
            renderBlock(C_, fs);
        }
        u32 tk = LU(SYN + SYN_tickd);
        u32 cnt = tk;
        const u8 *src = S + B_MIX + (LU(D + D_FRAME) - cnt) * 8;
        if (!((i32)todo >= (i32)cnt)) cnt = todo;
        todo -= cnt;
        SU(SYN + SYN_tickd, tk - cnt);
        if (out2) {
            u8 *a = G + out1, *b = G + out2;
            if (add) {
                for (u32 i = 0; i < cnt; i++) {
                    SU(a + 4 * i, LU(a + 4 * i) + LU(src + 8 * i));
                    SU(b + 4 * i, LU(b + 4 * i) + LU(src + 8 * i + 4));
                }
            } else {
                for (u32 i = 0; i < cnt; i++) {
                    SU(a + 4 * i, LU(src + 8 * i));
                    SU(b + 4 * i, LU(src + 8 * i + 4));
                }
            }
            out1 += cnt * 4;
            out2 += cnt * 4;
        } else {
            memmove(G + out1, src, (size_t)cnt * 8);
            out1 += cnt * 8;
        }
    }
    SU(S + B_TODO, 0);
    SU(S + B_OUTPTR, out1);
    SU(S + B_OUTPTR + 4, out2);
}

static void noteOff(CTX, u32 ch, const u8 *e) {
    u32 note = e[0];
    if ((ch & 0xffu) == 15) ronan_noteoff();
    for (u32 v = 0; v < POLY; v++) {
        if (LU(SYN + SYN_chanmap + 4 * v) != ch) continue;
        u8 *w = SYN + SYN_voicesw + v * syWV2_size;
        if (LU(w + syWV2_note) != note) continue;
        if (!(w[syWV2_gate] & 255)) continue;
        SU(w + syWV2_gate, 0);
        return;
    }
}

static void noteOn(CTX, u32 ch, const u8 *e) {
    if (e[1] == 0) { noteOff(C_, ch, e); return; }
    if ((ch & 0xffu) == 15) ronan_noteon();
    const u8 *snd = soundOf(C_, ch);
    u32 cnt = 0;
    for (u32 v = 0; v < POLY; v++) if (LU(SYN + SYN_chanmap + 4 * v) == ch) cnt++;
    i32 sel = -1;
    u32 cur = LU(SYN + SYN_curalloc);
    if ((cnt & 0xffu) >= snd[v2sound_maxpoly]) {
        u32 best = cur;
        for (u32 v = 0; v < POLY; v++) {
            if (LU(SYN + SYN_chanmap + 4 * v) != ch) continue;
            if (LU(SYN + SYN_voicesw + v * syWV2_size + syWV2_gate)) continue;
            u32 ap = LU(SYN + SYN_allocpos + 4 * v);
            if (best <= ap) continue;
            best = ap; sel = (i32)v;
        }
        if (sel < 0) {
            u32 a = cur;
            for (u32 v = 0; v < POLY; v++) {
                if (LU(SYN + SYN_chanmap + 4 * v) != ch) continue;
                u32 ap = LU(SYN + SYN_allocpos + 4 * v);
                if (a <= ap) continue;
                a = ap; sel = (i32)v;
            }
        }
    } else {
        for (u32 v = 0; v < POLY; v++) if (LI(SYN + SYN_chanmap + 4 * v) < 0) { sel = (i32)v; break; }
        if (sel < 0) {
            u32 best = cur;
            for (u32 v = 0; v < POLY; v++) {
                if (LU(SYN + SYN_voicesw + v * syWV2_size + syWV2_gate)) continue;
                u32 ap = LU(SYN + SYN_allocpos + 4 * v);
                if (best <= ap) continue;
                best = ap; sel = (i32)v;
            }
            if (sel < 0) {
                u32 a = cur;
                for (u32 v = 0; v < POLY; v++) {
                    u32 ap = LU(SYN + SYN_allocpos + 4 * v);
                    if (a <= ap) continue;
                    a = ap; sel = (i32)v;
                }
            }
        }
    }
    u32 v = (u32)sel;
    SU(SYN + SYN_chanmap + 4 * v, ch);
    SU(SYN + SYN_allocpos + 4 * v, cur);
    SU(SYN + SYN_curalloc, cur + 1);
    storeV2Values(C_, v, 1);
    v2NoteOn(C_, SYN + SYN_voicesw + v * syWV2_size, e[0], e[1], 1);
}

static u32 midiI(CTX, u32 ptr, u32 seed) {
    const u8 *e = G + ptr;
    u32 guard = 0;
    for (;;) {
        u32 al = e[0];
        if (al & 0x80) {
            if (al == 0xfd) break;
            SU(SYN + SYN_mrstat, al);
            e++;
        }
        u32 st = LU(SYN + SYN_mrstat);
        u32 ch = st & 0x0fu;
        u32 hb = st >> 4;
        if (!(hb & 8)) break;
        const u8 *before = e;
        switch (hb & 7) {
        case 0: noteOff(C_, ch, e); e += 2; break;
        case 1: noteOn(C_, ch, e); e += 2; break;
        case 2: e += 2; break;
        case 3: {
            u32 c = e[0];
            if (c == 0) { e += 2; break; }
            if (c <= 7) {
                SYN[SYN_chans + 8 * ch + c] = e[1];
                if ((ch & 0xffu) == 15) ronan_setctl(c, e[1]);
                e += 2;
                break;
            }
            if (c < 120 || c == 121 || c == 122) { e += 2; break; }
            if (c == 120) {
                for (u32 v = 0; v < POLY; v++) {
                    u8 *cm = SYN + SYN_chanmap - 4 + 4 * v;
                    if (cm[0] != (u8)ch) continue;
                    v2Init(SYN + SYN_voicesw + v * syWV2_size, seed + v * 0x9E3779B9u);
                    SU(cm, 0xffffffffu);
                }
            } else {
                if ((ch & 0xffu) == 15) ronan_noteoff();
                for (u32 v = 0; v < POLY; v++) {
                    if (SYN[SYN_chanmap - 4 + 4 * v] != (u8)ch) continue;
                    SU(SYN + SYN_voicesw + v * syWV2_size + syWV2_gate, 0);
                }
            }
            e += 2;
            break;
        }
        case 4: {
            u8 *c = SYN + SYN_chans + 8 * ch;
            u32 p = e[0] & 0x7fu;
            if (p != c[0]) {
                c[0] = (u8)p;
                for (u32 v = 0; v < POLY; v++)
                    if (LU(SYN + SYN_chanmap + 4 * v) == ch) SU(SYN + SYN_chanmap + 4 * v, 0xffffffffu);
            }
            memset(c + 1, 0, 6);
            e += 1;
            break;
        }
        case 5: e += 1; break;
        case 6: e += 2; break;
        default:
            if (ch == 0x0f) synthInitI(C_, LU(SYN + SYN_patchmap), LU(SYN + SYN_samplerate), 1, seed);
            break;
        }
        if (e == before) { if (++guard > 1000000u) return 1; } else guard = 0;
    }
    return 0;
}

static void setGlobalsI(CTX, u32 ptr, int pc) {
    const u8 *p = G + ptr;
    u8 *d = SYN + SYN_rvbparm;
    for (u32 i = 0; i < (SYN_globalsend - SYN_globalsstart) / 4; i++) SF(d + 4 * i, (double)p[i]);
    reverbSet(C_, SYN + SYN_reverb, SYN + SYN_rvbparm, pc);
    modDelSet(C_, SYN + SYN_delay, SYN + SYN_delparm, pc);
    compSet(C_, SYN + SYN_compr, SYN + SYN_cprparm, pc);
    double l = P(P(LF(SYN + SYN_vlowcut) + 1.0) * fci128);
    SF(SYN + SYN_lcfreq, P(l * l));
    double h = P(P(LF(SYN + SYN_vhighcut) + 1.0) * fci128);
    SF(SYN + SYN_hcfreq, P(h * h));
}

#define GP(base, off) ((u8 *)(uintptr_t)(base) + (off))

API void v2_init(uintptr_t base, u32 bss, u32 dat, u32 patchmap, u32 sr, u32 pc, u32 seed) {
    u8 *G = GP(base, 0);
    synthInitI(G, G + bss, G + dat, patchmap, sr, pc != 0, seed);
}

API void v2_render(uintptr_t base, u32 bss, u32 dat, u32 buf, u32 len, u32 buf2, u32 add) {
    u8 *G = GP(base, 0);
    synthRenderI(G, G + bss, G + dat, buf, len, buf2, add);
}

API u32 v2_midi(uintptr_t base, u32 bss, u32 dat, u32 ptr, u32 seed) {
    u8 *G = GP(base, 0);
    return midiI(G, G + bss, G + dat, ptr, seed);
}

API void v2_setglobals(uintptr_t base, u32 bss, u32 dat, u32 ptr, u32 pc) {
    u8 *G = GP(base, 0);
    setGlobalsI(G, G + bss, G + dat, ptr, pc != 0);
}

#ifdef V2_TESTAPI
API void t_osc_render(uintptr_t base, u32 bss, u32 dat, u32 w, u32 dst, u32 n) { u8 *G = GP(base, 0); oscRender(G, G + bss, G + dat, G + w, G + dst, n); }
API void t_osc_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); oscSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_env_set(uintptr_t base, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); envSet(G + w, G + v, (int)pc); }
API void t_env_tick(uintptr_t base, u32 w, u32 gate, u32 pc) { u8 *G = GP(base, 0); envTick(G + w, gate, (int)pc); }
API void t_flt_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); fltSetV(G, G + bss, G + dat, G + w, LF(G + v), LF(G + v + 4), LF(G + v + 8), (int)pc); }
API void t_flt_render(uintptr_t base, u32 w, u32 n, u32 src, u32 dst) { u8 *G = GP(base, 0); fltRender(G + w, n, G + src, G + dst); }
API void t_lfo_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); lfoSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_lfo_tick(uintptr_t base, u32 w, u32 pc) { u8 *G = GP(base, 0); lfoTick(G + w, (int)pc); }
API void t_lfo_keyon(uintptr_t base, u32 w) { u8 *G = GP(base, 0); lfoKeyOn(G + w); }
API void t_dist_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); distSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_dist_mono(uintptr_t base, u32 bss, u32 dat, u32 w, u32 src, u32 dst, u32 n) { u8 *G = GP(base, 0); distRenderMono(G, G + bss, G + dat, G + w, G + src, G + dst, n); }
API void t_dist_stereo(uintptr_t base, u32 bss, u32 dat, u32 w, u32 src, u32 dst, u32 n) { u8 *G = GP(base, 0); distRenderStereo(G, G + bss, G + dat, G + w, G + src, G + dst, n); }
API void t_v2_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); v2Set(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_v2_tick(uintptr_t base, u32 w, u32 pc) { u8 *G = GP(base, 0); v2Tick(G + w, (int)pc); }
API void t_v2_render(uintptr_t base, u32 bss, u32 dat, u32 w, u32 n) { u8 *G = GP(base, 0); v2Render(G, G + bss, G + dat, G + w, n); }
API void t_v2_noteon(uintptr_t base, u32 bss, u32 dat, u32 w, u32 note, u32 vel, u32 pc) { u8 *G = GP(base, 0); v2NoteOn(G, G + bss, G + dat, G + w, note, vel, (int)pc); }
API void t_boost_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); boostSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_boost_render(uintptr_t base, u32 w, u32 io, u32 n) { u8 *G = GP(base, 0); boostRender(G + w, G + io, n); }
API void t_moddel_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); modDelSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_moddel_chan(uintptr_t base, u32 bss, u32 dat, u32 w, u32 n) { u8 *G = GP(base, 0); modDelChan(G, G + bss, G + dat, G + w, n); }
API void t_moddel_aux2(uintptr_t base, u32 bss, u32 dat, u32 w, u32 n) { u8 *G = GP(base, 0); modDelAux2Main(G, G + bss, G + dat, G + w, n); }
API void t_comp_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); compSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_comp_render(uintptr_t base, u32 bss, u32 dat, u32 w, u32 io, u32 n) { u8 *G = GP(base, 0); compRender(G, G + bss, G + dat, G + w, G + io, n); }
API void t_rev_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); reverbSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_rev_proc(uintptr_t base, u32 bss, u32 dat, u32 w, u32 mix, u32 n) { u8 *G = GP(base, 0); reverbProcess(G, G + bss, G + dat, G + w, G + mix, n); }
API void t_chan_set(uintptr_t base, u32 bss, u32 dat, u32 w, u32 v, u32 pc) { u8 *G = GP(base, 0); chanSet(G, G + bss, G + dat, G + w, G + v, (int)pc); }
API void t_chan_proc(uintptr_t base, u32 bss, u32 dat, u32 w, u32 n) { u8 *G = GP(base, 0); chanProcess(G, G + bss, G + dat, G + w, n); }
API void t_store_v2(uintptr_t base, u32 bss, u32 dat, u32 v, u32 pc) { u8 *G = GP(base, 0); storeV2Values(G, G + bss, G + dat, v, (int)pc); }
API void t_store_chan(uintptr_t base, u32 bss, u32 dat, u32 c, u32 pc) { u8 *G = GP(base, 0); storeChanValues(G, G + bss, G + dat, c, (int)pc); }
API void t_render_block(uintptr_t base, u32 bss, u32 dat, u32 n) { u8 *G = GP(base, 0); renderBlock(G, G + bss, G + dat, n); }
API void t_calc_sr(uintptr_t base, u32 bss, u32 dat, u32 sr, u32 pc) { u8 *G = GP(base, 0); calcNewSampleRate(G, G + bss, G + dat, sr, (int)pc); }
#endif
