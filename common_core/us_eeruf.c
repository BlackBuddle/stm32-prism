#include "us_eeruf.h"

#include <stddef.h>

static const uint8_t kStaggerMs[US_EERUF_STAGGER_P] = { 7U, 11U, 15U, 9U, 13U };

static bool is_valid_mm(uint16_t d)
{
    return (d >= US_EERUF_MIN_MM) && (d <= US_EERUF_MAX_MM);
}

static uint16_t u16_abs_diff(uint16_t a, uint16_t b)
{
    return (a >= b) ? (uint16_t)(a - b) : (uint16_t)(b - a);
}

static uint16_t u16_median3(uint16_t a, uint16_t b, uint16_t c)
{
    uint16_t tmp;
    if (a > b) { tmp = a; a = b; b = tmp; }
    if (b > c) { tmp = b; b = c; c = tmp; }
    if (a > b) { tmp = a; a = b; b = tmp; }
    return b;
}

void us_eeruf_init(us_eeruf_ctx_t *ctx)
{
    uint8_t i;
    if (ctx == NULL) {
        return;
    }
    for (i = 0U; i < US_EERUF_NUM_CH; ++i) {
        ctx->hist0[i] = US_EERUF_EMPTY_MM;
        ctx->hist1[i] = US_EERUF_EMPTY_MM;
        ctx->hist2[i] = US_EERUF_EMPTY_MM;
        ctx->out_mm[i] = US_EERUF_EMPTY_MM;
        ctx->no_rise_elapsed_ms[i] = 0U;
        ctx->no_rise_streak[i] = 0U;
        ctx->verified[i] = 0U;
    }
    ctx->stagger_idx = 0U;
    ctx->reserved = 0U;
}

uint16_t us_eeruf_pulse_us_to_mm(uint16_t pulse_us)
{
    uint32_t d = ((uint32_t)pulse_us * 343UL) / 2000UL;
    if (d >= (uint32_t)US_EERUF_MIN_MM && d <= (uint32_t)US_EERUF_MAX_MM) {
        return (uint16_t)d;
    }
    return US_EERUF_EMPTY_MM;
}

uint8_t us_eeruf_next_slot_ms(us_eeruf_ctx_t *ctx)
{
    uint8_t idx;
    uint8_t delay_ms;

    if (ctx == NULL) {
        return US_EERUF_NOMINAL_SLOT_MS;
    }
    idx = (ctx->stagger_idx < US_EERUF_STAGGER_P) ? ctx->stagger_idx : 0U;
    delay_ms = kStaggerMs[idx];
    ctx->stagger_idx = (uint8_t)((idx + 1U) % US_EERUF_STAGGER_P);
    return delay_ms;
}

uint16_t us_eeruf_step_channel(us_eeruf_ctx_t *ctx,
                               uint8_t ch,
                               uint8_t ev,
                               uint16_t pulse_us,
                               uint16_t cycle_dt_ms)
{
    uint16_t raw;
    uint16_t h0;
    uint16_t h1;
    uint16_t h2;
    bool v1;
    bool v2;
    bool m01;
    bool m02;
    bool m12;

    /* Safe Baseline Fallback guard on invalid context, channel, or event */
    if (ctx == NULL || ch >= US_EERUF_NUM_CH || ev > (uint8_t)US_EERUF_EV_NO_RISE) {
        return US_EERUF_EMPTY_MM;
    }

    if (ev == (uint8_t)US_EERUF_EV_NO_RISE) {
        uint16_t streak = (uint16_t)ctx->no_rise_streak[ch] + 1U;
        uint32_t elapsed = (uint32_t)ctx->no_rise_elapsed_ms[ch] + (uint32_t)cycle_dt_ms;
        bool fail_closed;

        if (streak > 255U) {
            streak = 255U;
        }
        ctx->no_rise_streak[ch] = (uint8_t)streak;

        if (elapsed > (uint32_t)US_EERUF_ELAPSED_CAP_MS) {
            elapsed = (uint32_t)US_EERUF_ELAPSED_CAP_MS;
        }
        ctx->no_rise_elapsed_ms[ch] = (uint16_t)elapsed;

        fail_closed = (ctx->no_rise_streak[ch] > US_EERUF_NO_RISE_MAX_STREAK)
                   || (ctx->no_rise_elapsed_ms[ch] >= US_EERUF_NO_RISE_FAIL_MS);
        if (fail_closed) {
            ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
            ctx->verified[ch] = 0U;
            ctx->hist0[ch] = US_EERUF_EMPTY_MM;
            ctx->hist1[ch] = US_EERUF_EMPTY_MM;
            ctx->hist2[ch] = US_EERUF_EMPTY_MM;
        } else if (ctx->verified[ch] == 0U) {
            ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
        }
        return ctx->out_mm[ch];
    }

    /* Any rising edge (EV_OPEN_AIR or EV_ECHO) resets no_rise counters */
    ctx->no_rise_streak[ch] = 0U;
    ctx->no_rise_elapsed_ms[ch] = 0U;

    if (ev == (uint8_t)US_EERUF_EV_OPEN_AIR) {
        ctx->hist2[ch] = US_EERUF_EMPTY_MM;
        ctx->hist1[ch] = US_EERUF_EMPTY_MM;
        ctx->hist0[ch] = US_EERUF_EMPTY_MM;
        ctx->verified[ch] = 0U;
        ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
        return US_EERUF_EMPTY_MM;
    }

    /* EV_ECHO */
    raw = us_eeruf_pulse_us_to_mm(pulse_us);
    if (!is_valid_mm(raw)) {
        ctx->hist2[ch] = US_EERUF_EMPTY_MM;
        ctx->hist1[ch] = US_EERUF_EMPTY_MM;
        ctx->hist0[ch] = US_EERUF_EMPTY_MM;
        ctx->verified[ch] = 0U;
        ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
        return US_EERUF_EMPTY_MM;
    }

    /* Shift 3-sample echo ring */
    h2 = ctx->hist1[ch];
    h1 = ctx->hist0[ch];
    h0 = raw;
    ctx->hist2[ch] = h2;
    ctx->hist1[ch] = h1;
    ctx->hist0[ch] = h0;

    v1 = is_valid_mm(h1);
    v2 = is_valid_mm(h2);

    /* 3-state confidence (0=empty, 1=tentative 2-ping silent, 2=locked 3-ping active) */
    if (ctx->verified[ch] == 0U) {
        if (v1 && (u16_abs_diff(h0, h1) <= US_EERUF_TOL_ENTER_MM)) {
            ctx->verified[ch] = 1U;
        }
        ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
        return US_EERUF_EMPTY_MM;
    }

    m01 = v1 && (u16_abs_diff(h0, h1) <= US_EERUF_TOL_ADJ_MM);
    m02 = v2 && (u16_abs_diff(h0, h2) <= US_EERUF_TOL_SKIP_MM);
    m12 = v1 && v2 && (u16_abs_diff(h1, h2) <= US_EERUF_TOL_ADJ_MM);

    if (ctx->verified[ch] == 1U) {
        if (m01 || m02) {
            ctx->verified[ch] = 2U;
            ctx->out_mm[ch] = u16_median3(h0, h1, h2);
        } else {
            ctx->verified[ch] = 0U;
            ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
        }
        return ctx->out_mm[ch];
    }

    /* verified == 2 (locked hand): survives 1-of-3 first-arrival masking & EMI via median3 */
    if (m01 || m02 || m12) {
        if (m01 || m02) {
            ctx->verified[ch] = 2U;
        } else {
            ctx->verified[ch] = 1U;
        }
        ctx->out_mm[ch] = u16_median3(h0, h1, h2);
    } else {
        ctx->verified[ch] = 0U;
        ctx->out_mm[ch] = US_EERUF_EMPTY_MM;
    }

    return ctx->out_mm[ch];
}

uint16_t us_eeruf_get_dist_mm(const us_eeruf_ctx_t *ctx, uint8_t ch)
{
    if (ctx == NULL || ch >= US_EERUF_NUM_CH) {
        return US_EERUF_EMPTY_MM;
    }
    return ctx->out_mm[ch];
}
