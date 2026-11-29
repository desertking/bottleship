#include "x87.c"
#ifdef WWT_FAST_ABI11
#include "wwt-x87-atan.h"
#endif

static uint32_t eval_status;

uint64_t x87_eval(uint32_t op, uint32_t cw, uint64_t a_lo, uint32_t a_hi, uint64_t b_lo, uint32_t b_hi)
{
    const extFloat80_t a = {a_lo, a_hi}, b = {b_lo, b_hi};
    extFloat80_t result = {0, 0};
    static const uint8_t rounding[] = {0, 2, 3, 1};
    static const uint8_t precision[] = {32, 80, 64, 80};
    uint8_t rc = rounding[(cw >> 10) & 3];
    softfloat_roundingMode = rc;
    extF80_roundingPrecision = precision[(cw >> 8) & 3];
    softfloat_exceptionFlags = 0;
    switch (op & 255) {
    case 0: extF80M_add(&a, &b, &result); break;
    case 1: extF80M_sub(&a, &b, &result); break;
    case 2: extF80M_mul(&a, &b, &result); break;
    case 3: extF80M_div(&a, &b, &result); break;
    case 4:
#ifdef WWT_FAST_ABI11
        if (wwt_fast_atan2(&a, &b, &result)) break;
#endif
        x87_fpatan(&a, &b, &result);
        break;
    case 5:
    case 6: {
        bool (*less)(const extFloat80_t *, const extFloat80_t *) =
            (op == 5) ? extF80M_lt : extF80M_lt_quiet;
        if (less(&a, &b)) result.signif = 0x100;
        else if (less(&b, &a)) result.signif = 0;
        else if (extF80M_eq(&a, &b)) result.signif = 0x4000;
        else result.signif = 0x4500;
        break;
    }
    case 7: {
        const uint32_t size = (op >> 8) & 15;
        if (op & 0x1000) rc = softfloat_round_minMag;
        if (size == 8) result.signif = extF80M_to_i64(&a, rc, true);
        else {
            const int32_t value = extF80M_to_i32(&a, rc, true);
            if (size == 2 && (value < INT16_MIN || value > INT16_MAX)) {
                softfloat_exceptionFlags |= softfloat_flag_invalid;
                result.signif = (uint16_t)INT16_MIN;
            } else result.signif = (uint32_t)value;
        }
        break;
    }
    case 8: result.signif = extF80M_to_f32(&a).v; break;
    case 9: result.signif = extF80M_to_f64(&a).v; break;
    case 10: extF80M_sqrt(&a, &result); break;
    case 11: extF80M_roundToInt(&a, rc, true, &result); break;
    case 12: i64_to_extF80M((int64_t)a_lo, &result); break;
    }
    const uint32_t flags = softfloat_exceptionFlags;
    uint32_t status = ((flags >> 4) & 1) | ((flags >> 1) & 4) | ((flags << 1) & 8)
        | ((flags << 3) & 16) | ((flags << 5) & 32);
    eval_status = result.signExp | status << 16;
    return result.signif;
}

uint32_t x87_result(void) { return eval_status; }
