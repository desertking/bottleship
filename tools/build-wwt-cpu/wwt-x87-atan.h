// Binary128 constants, rounded to nearest from atan(k/16) and
// (-1)^n/(2*n+1), computed at 100 decimal digits before encoding.
static const float128_t atan_sixteenths[] = {
    {{UINT64_C(0x0000000000000000), UINT64_C(0x0000000000000000)}},
    {{UINT64_C(0x9c6d964f25b81c5c), UINT64_C(0x3ffaff55bb72cfde)}},
    {{UINT64_C(0xdc65912f313e7d11), UINT64_C(0x3ffbfd5ba9aac2f6)}},
    {{UINT64_C(0x2268f6169f103939), UINT64_C(0x3ffc7b97b4bce5b0)}},
    {{UINT64_C(0xd62adb8f3debef44), UINT64_C(0x3ffcf5b75f92c80d)}},
    {{UINT64_C(0xbcd38b576931a4f6), UINT64_C(0x3ffd362773707ebc)}},
    {{UINT64_C(0x08e715464245b9fd), UINT64_C(0x3ffd6f61941e4def)}},
    {{UINT64_C(0xcb6c84f92bd2003d), UINT64_C(0x3ffda64eec3cc23f)}},
    {{UINT64_C(0xf68adfc88bd97875), UINT64_C(0x3ffddac670561bb4)}},
    {{UINT64_C(0xfc5496d41396c34a), UINT64_C(0x3ffe0657e94db30c)}},
    {{UINT64_C(0x3f36b906bc2ccb88), UINT64_C(0x3ffe1e00babdefeb)}},
    {{UINT64_C(0xb440844df1c440a0), UINT64_C(0x3ffe345f01cce37b)}},
    {{UINT64_C(0x12483350fe548afb), UINT64_C(0x3ffe4978fa3269ee)}},
    {{UINT64_C(0x810028e4bc5e7ca4), UINT64_C(0x3ffe5d58987169b1)}},
    {{UINT64_C(0x3ce7965b4aa42149), UINT64_C(0x3ffe700a7c578463)}},
    {{UINT64_C(0xcc8113bac588dd26), UINT64_C(0x3ffe819d0b7158a4)}},
    {{UINT64_C(0x8469898cc51701b8), UINT64_C(0x3ffe921fb54442d1)}},
};

static const float128_t atan_coefficients[] = {
    {{UINT64_C(0x5555555555555555), UINT64_C(0xbffd555555555555)}},
    {{UINT64_C(0x999999999999999a), UINT64_C(0x3ffc999999999999)}},
    {{UINT64_C(0x2492492492492492), UINT64_C(0xbffc249249249249)}},
    {{UINT64_C(0xc71c71c71c71c71c), UINT64_C(0x3ffbc71c71c71c71)}},
    {{UINT64_C(0x5d1745d1745d1746), UINT64_C(0xbffb745d1745d174)}},
    {{UINT64_C(0x3b13b13b13b13b14), UINT64_C(0x3ffb3b13b13b13b1)}},
    {{UINT64_C(0x1111111111111111), UINT64_C(0xbffb111111111111)}},
    {{UINT64_C(0xe1e1e1e1e1e1e1e2), UINT64_C(0x3ffae1e1e1e1e1e1)}},
    {{UINT64_C(0x86bca1af286bca1b), UINT64_C(0xbffaaf286bca1af2)}},
    {{UINT64_C(0x8618618618618618), UINT64_C(0x3ffa861861861861)}},
};

static bool wwt_fast_atan2(const extFloat80_t *y, const extFloat80_t *x, extFloat80_t *result)
{
    const uint16_t x_exp = x->signExp & 0x7fff, y_exp = y->signExp & 0x7fff;
    if (!x_exp || !y_exp || x_exp == 0x7fff || y_exp == 0x7fff
        || !(x->signif >> 63) || !(y->signif >> 63)) {
        return false;
    }
    // Keep the original evaluation for very small ratios and those near
    // the binary128 subnormal range.
    if (x_exp > y_exp + 39 || y_exp > x_exp + 39) return false;

    const uint_fast8_t rc = softfloat_roundingMode;
    const uint_fast8_t flags = softfloat_exceptionFlags;
    softfloat_roundingMode = softfloat_round_near_even;

    float128_t a, b, ratio;
    extF80M_to_f128M(y, &a);
    extF80M_to_f128M(x, &b);
    a.v[1] &= UINT64_C(0x7fffffffffffffff);
    b.v[1] &= UINT64_C(0x7fffffffffffffff);
    const bool swap = f128M_lt(&b, &a);
    f128M_div(swap ? &b : &a, swap ? &a : &b, &ratio);

    // Reduce to |r| <= 1/32 using atan(t) = atan(c) +
    // atan((t-c)/(1+t*c)), where c is the nearest multiple of 1/16.
    float128_t scaled = ratio;
    scaled.v[1] += UINT64_C(4) << 48;
    const uint_fast32_t index = f128M_to_ui32(&scaled, softfloat_round_near_even, false);
    float128_t residual = ratio;
    if (index) {
        float128_t center, numerator, denominator;
        ui32_to_f128M(index, &center);
        center.v[1] -= UINT64_C(4) << 48;
        f128M_sub(&ratio, &center, &numerator);
        f128M_mul(&ratio, &center, &denominator);
        f128M_add(&denominator, &one, &denominator);
        f128M_div(&numerator, &denominator, &residual);
    }

    float128_t angle = atan_sixteenths[index];
    if (residual.v[0] || (residual.v[1] & UINT64_C(0x7fffffffffffffff))) {
        float128_t square;
        f128M_mul(&residual, &residual, &square);
        float128_t polynomial = atan_coefficients[9];
        for (int term = 8; term >= 0; term--) {
            f128M_mul(&polynomial, &square, &polynomial);
            f128M_add(&polynomial, &atan_coefficients[term], &polynomial);
        }
        f128M_mul(&polynomial, &square, &polynomial);
        f128M_add(&polynomial, &one, &polynomial);
        f128M_mul(&polynomial, &residual, &polynomial);
        f128M_add(&angle, &polynomial, &angle);
    }
    if (swap) f128M_sub(&half_pi, &angle, &angle);
    if (x->signExp >> 15) f128M_sub(&pi, &angle, &angle);
    if (y->signExp >> 15) angle.v[1] |= UINT64_C(0x8000000000000000);

    softfloat_roundingMode = rc;
    softfloat_exceptionFlags = flags;

    // The degree-21 series has relative truncation error below 2^-110
    // at |r| <= 1/32. The original series and both binary128 evaluations
    // stay within 2^20 binary128 ulps of the resulting angle: each power,
    // division and sum rounds once, terms decrease in magnitude, and the
    // quadrant subtractions remove at most half their left operand.
    // Near a directed-rounding or ties-to-even boundary, use the original
    // evaluation to preserve the rounded F80 result and precision flag.
    const uint64_t midpoint = UINT64_C(1) << 48;
    const uint64_t fraction = angle.v[0] & (2 * midpoint - 1);
    const uint64_t margin = UINT64_C(1) << 20;
    if (fraction <= margin || fraction >= 2 * midpoint - margin
        || (fraction >= midpoint - margin && fraction <= midpoint + margin)) {
        return false;
    }
    f128M_to_extF80M(&angle, result);
    return true;
}
