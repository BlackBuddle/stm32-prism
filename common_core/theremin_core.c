#include "theremin_core.h"

#include <math.h>
#include <string.h>

/* C Major Pentatonic (15 notes: C4..A6) */
static const uint16_t kPentaHz[] = {
    262U, 294U, 330U, 392U, 440U,
    523U, 587U, 659U, 784U, 880U,
    1047U, 1175U, 1319U, 1568U, 1760U
};
static const char kPentaName[][4] = {
    "C4 ", "D4 ", "E4 ", "G4 ", "A4 ",
    "C5 ", "D5 ", "E5 ", "G5 ", "A5 ",
    "C6 ", "D6 ", "E6 ", "G6 ", "A6 "
};

/* C Major Diatonic (15 notes: C4..C6) */
static const uint16_t kMajorHz[] = {
    262U, 294U, 330U, 349U, 392U, 440U, 494U,
    523U, 587U, 659U, 698U, 784U, 880U, 988U,
    1047U
};
static const char kMajorName[][4] = {
    "C4 ", "D4 ", "E4 ", "F4 ", "G4 ", "A4 ", "B4 ",
    "C5 ", "D5 ", "E5 ", "F5 ", "G5 ", "A5 ", "B5 ",
    "C6 "
};

/* Measured physical HC-SR04 module center X coordinates (mm) */
static const float kSensorXMm[CORE_N_CH] = {
    CORE_SENSOR_X0_MM,
    CORE_SENSOR_X1_MM,
    CORE_SENSOR_X2_MM,
    CORE_SENSOR_X3_MM,
    CORE_SENSOR_X4_MM,
    CORE_SENSOR_X5_MM
};

static float median3f(float a, float b, float c)
{
    if (a > b) {
        float t = a; a = b; b = t;
    }
    if (b > c) {
        float t = b; b = c; c = t;
    }
    if (a > b) {
        b = a;
    }
    return b;
}

static float clampf(float v, float lo, float hi)
{
    if (!isfinite(v)) {
        return lo;
    }
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

float core_clamp_servo_us(float pulse_us)
{
    if (!isfinite(pulse_us)) {
        return CORE_SERVO_MID_US;
    }
    if (pulse_us < CORE_SERVO_MIN_US) {
        return CORE_SERVO_MIN_US;
    }
    if (pulse_us > CORE_SERVO_MAX_US) {
        return CORE_SERVO_MAX_US;
    }
    return pulse_us;
}

static uint16_t apply_octave(uint16_t hz, int8_t octave_shift)
{
    uint32_t f = (uint32_t)hz;
    if (f == 0U) {
        return 0U;
    }
    if (octave_shift > 0) {
        f <<= 1U;
    } else if (octave_shift < 0) {
        f >>= 1U;
    }
    if (f < 65U) {
        f = 65U;
    } else if (f > 3520U) {
        f = 3520U;
    }
    return (uint16_t)f;
}

static int8_t clamp_bin(int32_t b, int32_t max_idx)
{
    if (b < 0) {
        return 0;
    }
    if (b > max_idx) {
        return (int8_t)max_idx;
    }
    return (int8_t)b;
}

static int8_t schmitt_quantize_bin(float bin_pos, int8_t cur_bin)
{
    const float hyst_thresh = 0.5f + CORE_BIN_HYST;
    int32_t raw_bin = (int32_t)rintf(bin_pos);
    if (raw_bin < 0) {
        raw_bin = 0;
    } else if (raw_bin > 10) {
        raw_bin = 10;
    }
    if (cur_bin < 0 || fabsf(bin_pos - (float)cur_bin) > hyst_thresh) {
        return (int8_t)raw_bin;
    }
    return cur_bin;
}

theremin_cfg_t theremin_default_cfg(void)
{
    theremin_cfg_t cfg;
    cfg.h_min_mm = CORE_H_MIN_MM;
    cfg.h_max_mm = CORE_H_MAX_DEFAULT_MM;
    cfg.init_servo_us = CORE_SERVO_MID_US;
    cfg.scale_mode = SCALE_MODE_CHROMATIC_GLIDE;
    cfg.wave_preset = WAVE_PRESET_STANDARD;
    cfg.octave_shift = 0;
    cfg.enable_c3_lead_guard = true;
    return cfg;
}

void theremin_core_init(theremin_state_t *st, const theremin_cfg_t *cfg)
{
    uint32_t i;
    float init_us;

    if (st == NULL) {
        return;
    }
    memset(st, 0, sizeof(*st));
    st->cfg = (cfg != NULL) ? *cfg : theremin_default_cfg();
    if (!isfinite(st->cfg.h_min_mm) || st->cfg.h_min_mm < 20.0f) {
        st->cfg.h_min_mm = CORE_H_MIN_MM;
    }
    if (!isfinite(st->cfg.h_max_mm) || st->cfg.h_max_mm <= st->cfg.h_min_mm + 50.0f) {
        st->cfg.h_max_mm = CORE_H_MAX_DEFAULT_MM;
    }

    init_us = core_clamp_servo_us(st->cfg.init_servo_us);
    st->cur_bin = -1;
    st->bass_bin = -1;
    st->cal_min_mm = CORE_EMPTY_MM;
    st->euro_x.initialized = false;
    st->euro_z.initialized = false;
    st->map_init = false;
    st->map_x_mm = 0.5f * CORE_ARRAY_SPAN_MM;
    st->map_z_mm = 200.0f;
    st->map_vx_mms = 0.0f;
    st->map_vz_mms = 0.0f;
    st->coast_frames = 0U;

    for (i = 0U; i < CORE_N_CH; ++i) {
        st->map_empty_streak[i] = 0U;
        st->prev_raw_mm[i] = CORE_EMPTY_MM;
        st->filt_mm[i] = CORE_EMPTY_MM;
        st->jump_val_mm[i] = CORE_EMPTY_MM;
        st->med_buf[i][0] = CORE_EMPTY_MM;
        st->med_buf[i][1] = CORE_EMPTY_MM;
        st->med_buf[i][2] = CORE_EMPTY_MM;
        st->med_idx[i] = 0U;
        st->med_cnt[i] = 0U;
        st->valid_streak[i] = 0U;
        st->miss_streak[i] = 0U;
        st->jump_pending[i] = 0U;
        st->eta[i] = 0.0f;
        st->vel[i] = 0.0f;
        st->cur_servo_us[i] = init_us;
    }
}

void theremin_core_set_mode(theremin_state_t *st,
                            scale_mode_t scale_mode,
                            wave_preset_t wave_preset,
                            int8_t octave_shift)
{
    if (st == NULL) {
        return;
    }
    if (scale_mode < SCALE_MODE_COUNT) {
        st->cfg.scale_mode = scale_mode;
    }
    if (wave_preset < WAVE_PRESET_COUNT) {
        st->cfg.wave_preset = wave_preset;
    }
    if (octave_shift < -1) {
        octave_shift = -1;
    } else if (octave_shift > 1) {
        octave_shift = 1;
    }
    st->cfg.octave_shift = octave_shift;
}

void theremin_core_set_ceiling_mm(theremin_state_t *st, float ceiling_mm)
{
    float h_max;
    if (st == NULL || !isfinite(ceiling_mm)) {
        return;
    }
    h_max = ceiling_mm - 100.0f;
    if (h_max < 220.0f) {
        h_max = 220.0f;
    } else if (h_max > CORE_H_MAX_DEFAULT_MM) {
        h_max = CORE_H_MAX_DEFAULT_MM;
    }
    st->cfg.h_max_mm = h_max;
}

void theremin_core_start_ceiling_cal(theremin_state_t *st, uint16_t num_frames)
{
    if (st == NULL) {
        return;
    }
    st->cal_active = true;
    st->cal_frames_left = (num_frames == 0U) ? 75U : num_frames;
    st->cal_min_mm = CORE_EMPTY_MM;
}

static uint16_t exp_duty_pm(float level)
{
    float pm;
    if (!isfinite(level) || level <= 0.0f) {
        return 0U;
    }
    if (level > 1.0f) {
        level = 1.0f;
    }
    pm = 150.0f * powf(500.0f / 150.0f, level); /* 15.0% .. 50.0% max passive-buzzer SPL */
    if (!isfinite(pm) || pm < 150.0f) {
        return 150U;
    }
    if (pm > 500.0f) {
        return 500U;
    }
    return (uint16_t)rintf(pm);
}

static void get_wave_params(wave_preset_t preset, float *cw2, float *gamma, float *kappa)
{
    switch (preset) {
    case WAVE_PRESET_CALM:
        *cw2 = 0.25f * 0.25f;
        *gamma = 0.48f;
        *kappa = 0.28f;
        break;
    case WAVE_PRESET_RESONANT:
        *cw2 = 0.42f * 0.42f; /* Courant-safe: 0.42 <= 0.50 */
        *gamma = 0.26f;
        *kappa = 0.40f;
        break;
    case WAVE_PRESET_STANDARD:
    default:
        *cw2 = 0.34f * 0.34f; /* Smooth critically-damped ocean wave */
        *gamma = 0.42f;
        *kappa = 0.38f;
        break;
    }
}

void theremin_core_step(theremin_state_t *st,
                        const float raw_mm[CORE_N_CH],
                        bool armed,
                        theremin_out_t *out)
{
    uint32_t i;
    float h_min;
    float h_max;
    float inv_span;
    int32_t i_peak = -1;
    float d_peak = CORE_EMPTY_MM;
    float prev_e[CORE_N_CH];
    float cw2, gamma, kappa;

    if (st == NULL || raw_mm == NULL || out == NULL) {
        return;
    }

    memset(out, 0, sizeof(*out));
    out->lead_bin = -1;
    out->bass_bin = -1;
    memcpy(out->note_name, "---", 4U);

    h_min = st->cfg.h_min_mm;
    h_max = st->cfg.h_max_mm;
    inv_span = 1.0f / (((h_max < 400.0f ? h_max : 400.0f) > h_min + 20.0f)
                       ? ((h_max < 400.0f ? h_max : 400.0f) - h_min)
                       : 20.0f);

    /* 0. Optional Auto-Ceiling Calibration Window */
    if (st->cal_active) {
        for (i = 0U; i < CORE_N_CH; ++i) {
            float d = raw_mm[i];
            if (isfinite(d) && d >= 180.0f && d < st->cal_min_mm) {
                st->cal_min_mm = d;
            }
        }
        if (st->cal_frames_left > 0U) {
            st->cal_frames_left--;
        }
        if (st->cal_frames_left == 0U) {
            st->cal_active = false;
            theremin_core_set_ceiling_mm(st, st->cal_min_mm);
            out->cal_done_pulse = true;
            h_max = st->cfg.h_max_mm;
            inv_span = 1.0f / (((h_max < 400.0f ? h_max : 400.0f) > h_min + 20.0f)
                               ? ((h_max < 400.0f ? h_max : 400.0f) - h_min)
                               : 20.0f);
        }
    }

    /* 1. Spike-Gated + 3-Tap Median + EMA Per-Channel Filter (160 ms 2-scan dropout bridge) */
    for (i = 0U; i < CORE_N_CH; ++i) {
        float d_raw = raw_mm[i];
        bool is_valid = isfinite(d_raw) && (d_raw >= h_min) && (d_raw < h_max);

        if (st->filt_mm[i] >= h_max) {
            /* Currently EMPTY: require 2 consistent valid frames to reject isolated 1-sample glitches */
            if (is_valid) {
                if (st->valid_streak[i] >= 1U &&
                    fabsf(d_raw - st->prev_raw_mm[i]) <= CORE_SPIKE_JUMP_MM) {
                    st->valid_streak[i] = 2U;
                    st->filt_mm[i] = d_raw;
                    st->med_buf[i][0] = d_raw;
                    st->med_buf[i][1] = d_raw;
                    st->med_buf[i][2] = d_raw;
                    st->med_idx[i] = 0U;
                    st->med_cnt[i] = 3U;
                    st->miss_streak[i] = 0U;
                    st->jump_pending[i] = 0U;
                } else {
                    st->valid_streak[i] = 1U;
                    st->filt_mm[i] = CORE_EMPTY_MM;
                }
                st->prev_raw_mm[i] = d_raw;
            } else {
                st->valid_streak[i] = 0U;
                st->miss_streak[i] = 0U;
                st->jump_pending[i] = 0U;
                st->med_cnt[i] = 0U;
                st->filt_mm[i] = CORE_EMPTY_MM;
                st->prev_raw_mm[i] = CORE_EMPTY_MM;
            }
        } else {
            /* Currently ACTIVE: 3-tap median + EMA on accepted readings, 160 ms dropout bridge */
            if (is_valid) {
                bool accept = false;
                st->miss_streak[i] = 0U;
                if (fabsf(d_raw - st->filt_mm[i]) <= CORE_SPIKE_JUMP_MM) {
                    st->jump_pending[i] = 0U;
                    accept = true;
                } else if (st->jump_pending[i] != 0U &&
                           fabsf(d_raw - st->jump_val_mm[i]) <= CORE_SPIKE_JUMP_MM) {
                    st->jump_pending[i] = 0U;
                    accept = true;
                } else {
                    st->jump_pending[i] = 1U;
                    st->jump_val_mm[i] = d_raw;
                }
                if (accept) {
                    float d_med;
                    st->med_buf[i][st->med_idx[i]] = d_raw;
                    st->med_idx[i] = (uint8_t)((st->med_idx[i] + 1U) % 3U);
                    if (st->med_cnt[i] < 3U) {
                        st->med_cnt[i]++;
                    }
                    d_med = (st->med_cnt[i] >= 3U)
                                ? median3f(st->med_buf[i][0], st->med_buf[i][1], st->med_buf[i][2])
                                : d_raw;
                    st->filt_mm[i] = 0.45f * d_med + 0.55f * st->filt_mm[i];
                }
                st->prev_raw_mm[i] = d_raw;
            } else {
                st->jump_pending[i] = 0U;
                st->miss_streak[i]++;
                if (st->miss_streak[i] >= CORE_MISS_BRIDGE_FRAMES) {
                    st->filt_mm[i] = CORE_EMPTY_MM;
                    st->valid_streak[i] = 0U;
                    st->miss_streak[i] = 0U;
                    st->med_cnt[i] = 0U;
                    st->prev_raw_mm[i] = CORE_EMPTY_MM;
                }
            }
        }

        if (st->filt_mm[i] < h_max && st->filt_mm[i] < d_peak) {
            d_peak = st->filt_mm[i];
            i_peak = (int32_t)i;
        }
    }

    /* 2. /theory-forge Far-Distance Bistatic-Gated 2D Huber-MAP Gauss-Newton + Safe Fallback */
    for (i = 0U; i < CORE_N_CH; ++i) {
        if (st->filt_mm[i] < h_max) {
            st->map_empty_streak[i] = 0U;
        } else if (st->map_empty_streak[i] < 20U) {
            st->map_empty_streak[i]++;
        }
    }

    {
        bool usable[CORE_N_CH];
        bool any_usable = false;
        bool any_live = false;
        bool has_ref = st->map_init && isfinite(st->map_x_mm) && isfinite(st->map_z_mm);
        float x_ref = has_ref ? clampf(st->map_x_mm + st->map_vx_mms * CORE_DT_S, 0.0f, CORE_ARRAY_SPAN_MM) : 0.0f;

        for (i = 0U; i < CORE_N_CH; ++i) {
            usable[i] = (st->filt_mm[i] < h_max);
            if (usable[i]) {
                any_usable = true;
                if (st->miss_streak[i] == 0U) {
                    any_live = true;
                }
            }
        }

        i_peak = -1;
        d_peak = CORE_EMPTY_MM;

        if (any_usable) {
            uint32_t a;
            float best_sc = 1e9f;

            /* 2a. Distance-first gapped 2-TX far-pair (a, a+3) bistatic shadow masking */
            for (a = 0U; a < 3U; ++a) {
                uint32_t b = a + 3U;
                if (usable[a] && usable[b] && (!usable[a + 1U] || !usable[a + 2U])) {
                    float da = st->filt_mm[a] + ((any_live && st->miss_streak[a] > 0U) ? (8.0f * (float)st->miss_streak[a]) : 0.0f);
                    float db = st->filt_mm[b] + ((any_live && st->miss_streak[b] > 0U) ? (8.0f * (float)st->miss_streak[b]) : 0.0f);
                    if (db > (da + 8.0f)) {
                        usable[b] = false;
                    } else if (da > (db + 8.0f)) {
                        usable[a] = false;
                    } else if (has_ref) {
                        if (fabsf(kSensorXMm[a] - x_ref) <= fabsf(kSensorXMm[b] - x_ref)) {
                            usable[b] = false;
                        } else {
                            usable[a] = false;
                        }
                    } else {
                        if (da <= db) {
                            usable[b] = false;
                        } else {
                            usable[a] = false;
                        }
                    }
                }
            }

            /* 2b. Bounded continuity-anchored peak selection + live neighbor support */
            for (i = 0U; i < CORE_N_CH; ++i) {
                float miss_pen;
                float spat_pen;
                float nb_bonus;
                float sc;
                bool has_nb;

                if (!usable[i]) {
                    continue;
                }
                miss_pen = (any_live && st->miss_streak[i] > 0U) ? (8.0f * (float)st->miss_streak[i]) : 0.0f;
                if (has_ref) {
                    float rn = (kSensorXMm[i] - x_ref) / 120.0f;
                    float sp_raw = 38.0f * rn * rn;
                    spat_pen = (sp_raw > 42.0f) ? 42.0f : sp_raw;
                } else {
                    spat_pen = 0.0f;
                }
                has_nb = ((i > 0U && usable[i - 1U] && st->miss_streak[i - 1U] == 0U &&
                           fabsf(st->filt_mm[i - 1U] - st->filt_mm[i]) <= 45.0f) ||
                          (i < (CORE_N_CH - 1U) && usable[i + 1U] && st->miss_streak[i + 1U] == 0U &&
                           fabsf(st->filt_mm[i + 1U] - st->filt_mm[i]) <= 45.0f));
                nb_bonus = has_nb ? -10.0f : 0.0f;
                sc = st->filt_mm[i] + miss_pen + spat_pen + nb_bonus;
                if (sc < best_sc) {
                    best_sc = sc;
                    i_peak = (int32_t)i;
                }
            }
        }

        if (i_peak >= 0) {
            bool in_cl[CORE_N_CH] = { false, false, false, false, false, false };
            float w_sum = 0.0f;
            float x_num = 0.0f;
            float z_num = 0.0f;

            d_peak = st->filt_mm[i_peak];
            st->coast_frames = 0U;

            /* 2c. Contiguous unimodal local cluster (<=3 at far z >= 260 mm; symmetric 4-ch plateau at < 260 mm) */
            in_cl[i_peak] = true;
            if (i_peak > 0 && usable[i_peak - 1] && st->filt_mm[i_peak - 1] <= (d_peak + CORE_MAP_NEIGHBOR_GATE_MM)) {
                in_cl[i_peak - 1] = true;
                if (d_peak < CORE_MAP_FAR_CLUSTER_MM && i_peak >= 2 &&
                    st->filt_mm[i_peak - 1] <= (d_peak + 8.0f) &&
                    usable[i_peak - 2] &&
                    st->filt_mm[i_peak - 2] >= (st->filt_mm[i_peak - 1] - 2.0f) &&
                    st->filt_mm[i_peak - 2] <= (d_peak + CORE_MAP_GN_GATE_MM)) {
                    in_cl[i_peak - 2] = true;
                }
            }
            if (i_peak < (int32_t)(CORE_N_CH - 1U) && usable[i_peak + 1] &&
                st->filt_mm[i_peak + 1] <= (d_peak + CORE_MAP_NEIGHBOR_GATE_MM)) {
                in_cl[i_peak + 1] = true;
                if (d_peak < CORE_MAP_FAR_CLUSTER_MM && i_peak <= 3 &&
                    st->filt_mm[i_peak + 1] <= (d_peak + 8.0f) &&
                    usable[i_peak + 2] &&
                    st->filt_mm[i_peak + 2] >= (st->filt_mm[i_peak + 1] - 2.0f) &&
                    st->filt_mm[i_peak + 2] <= (d_peak + CORE_MAP_GN_GATE_MM)) {
                    in_cl[i_peak + 2] = true;
                }
            }

            /* 2d. Z-invariant relative-proximity centroid + mild miss_streak confidence decay */
            for (i = 0U; i < CORE_N_CH; ++i) {
                if (in_cl[i]) {
                    float dj = st->filt_mm[i];
                    float dd = (dj > d_peak) ? (dj - d_peak) : 0.0f;
                    float ratio = dd / CORE_MAP_REL_SIGMA_MM;
                    float w_rel = 1.0f / (1.0f + ratio * ratio);
                    float w_miss = any_live ? (1.0f / (1.0f + 0.6f * (float)st->miss_streak[i])) : 1.0f;
                    float wj = w_rel * w_miss;
                    w_sum += wj;
                    x_num += kSensorXMm[i] * wj;
                    z_num += dj * wj;
                }
            }

            if (w_sum > 1e-6f) {
                const float x_span_mm = CORE_ARRAY_SPAN_MM;
                const float inv_var_d = 1.0f / (8.0f * 8.0f);
                const float inv_var_px = 1.0f / (22.0f * 22.0f);
                const float inv_var_pz = 1.0f / (18.0f * 18.0f);
                const float inv_var_fb = 1.0f / (28.0f * 28.0f);
                const float inv_var_neg = 1.0f / (28.0f * 28.0f);
                float x_fb_mm = clampf(x_num / w_sum, 0.0f, x_span_mm);
                float z_fb_mm = clampf(z_num / w_sum, h_min, h_max);
                float xk, zk;

                if (!has_ref) {
                    st->map_x_mm = x_fb_mm;
                    st->map_z_mm = z_fb_mm;
                    st->map_vx_mms = 0.0f;
                    st->map_vz_mms = 0.0f;
                    st->map_init = true;
                    xk = x_fb_mm;
                    zk = z_fb_mm;
                } else {
                    float x_pred = x_ref;
                    float z_pred = clampf(st->map_z_mm + st->map_vz_mms * CORE_DT_S, h_min, h_max);
                    bool solver_ok = true;
                    uint32_t iter;

                    xk = x_pred;
                    zk = z_pred;
                    for (iter = 0U; iter < 2U; ++iter) {
                        float h00 = inv_var_px + inv_var_fb;
                        float h01 = 0.0f;
                        float h11 = inv_var_pz;
                        float g0 = inv_var_px * (xk - x_pred) + inv_var_fb * (xk - x_fb_mm);
                        float g1 = inv_var_pz * (zk - z_pred);
                        float r_emp;
                        float det;
                        int32_t nb_idx[2];
                        uint32_t k;

                        for (i = 0U; i < CORE_N_CH; ++i) {
                            if (in_cl[i] && st->filt_mm[i] <= (d_peak + CORE_MAP_GN_GATE_MM)) {
                                float dm = st->filt_mm[i];
                                float w_miss = any_live ? (1.0f / (1.0f + 0.6f * (float)st->miss_streak[i])) : 1.0f;
                                float xi = kSensorXMm[i];
                                float diff = xk - xi;
                                float ad = fabsf(diff);
                                float r_hat, jx, jz, res, ares, wt_h, wt;
                                if (ad <= CORE_PALM_HALF_W_MM) {
                                    r_hat = zk;
                                    jx = 0.0f;
                                } else {
                                    float dx_eff = ad - CORE_PALM_HALF_W_MM;
                                    r_hat = sqrtf(dx_eff * dx_eff + zk * zk);
                                    jx = (dx_eff / r_hat) * ((diff > 0.0f) ? 1.0f : -1.0f);
                                }
                                jz = zk / r_hat;
                                res = r_hat - dm;
                                ares = fabsf(res);
                                wt_h = (ares <= CORE_MAP_HUBER_DELTA)
                                           ? inv_var_d
                                           : (inv_var_d * CORE_MAP_HUBER_DELTA / ares);
                                wt = wt_h * w_miss;
                                h00 += wt * jx * jx;
                                h01 += wt * jx * jz;
                                h11 += wt * jz * jz;
                                g0 += wt * jx * res;
                                g1 += wt * jz * res;
                            }
                        }

                        /* Negative-information empty-cone boundary on confirmed-empty immediate neighbors */
                        r_emp = clampf(zk * 0.20f + 22.0f, CORE_MAP_NEG_CONE_MIN_MM, CORE_MAP_NEG_CONE_MAX_MM);
                        nb_idx[0] = i_peak - 1;
                        nb_idx[1] = i_peak + 1;
                        for (k = 0U; k < 2U; ++k) {
                            int32_t nb = nb_idx[k];
                            if (nb >= 0 && nb < (int32_t)CORE_N_CH && !in_cl[nb] && st->map_empty_streak[nb] >= 4U) {
                                float sgn = (kSensorXMm[i_peak] > kSensorXMm[nb]) ? 1.0f : -1.0f;
                                float signed_dist = (xk - kSensorXMm[nb]) * sgn;
                                if (signed_dist < r_emp) {
                                    float res_neg = signed_dist - r_emp;
                                    h00 += inv_var_neg;
                                    g0 += inv_var_neg * res_neg * sgn;
                                }
                            }
                        }

                        det = h00 * h11 - h01 * h01;
                        if (!isfinite(det) || det <= 1e-12f) {
                            solver_ok = false;
                            break;
                        }
                        {
                            float inv_det = 1.0f / det;
                            float sx = clampf(-(h11 * g0 - h01 * g1) * inv_det, -32.0f, 32.0f);
                            float sz = clampf(-(-h01 * g0 + h00 * g1) * inv_det, -35.0f, 35.0f);
                            xk = clampf(xk + sx, 0.0f, x_span_mm);
                            zk = clampf(zk + sz, h_min, h_max);
                        }
                    }

                    /* Safe Baseline Fallback circuit-breaker on any numerical anomaly */
                    if (!solver_ok || !isfinite(xk) || !isfinite(zk)) {
                        xk = x_fb_mm;
                        zk = z_fb_mm;
                        st->map_init = false;
                        st->map_vx_mms = 0.0f;
                        st->map_vz_mms = 0.0f;
                    } else {
                        float nx_v = 0.65f * st->map_vx_mms + 0.35f * ((xk - st->map_x_mm) / CORE_DT_S);
                        float nz_v = 0.65f * st->map_vz_mms + 0.35f * ((zk - st->map_z_mm) / CORE_DT_S);
                        st->map_vx_mms = clampf(nx_v, -600.0f, 600.0f);
                        st->map_vz_mms = clampf(nz_v, -600.0f, 600.0f);
                        st->map_x_mm = xk;
                        st->map_z_mm = zk;
                    }
                }

                {
                    float x_sens = clampf((xk / CORE_ARRAY_SPAN_MM) * 5.0f, 0.0f, 5.0f);
                    float x_prev = st->euro_x.x_prev;
                    bool x_was_init = st->euro_x.initialized;
                    float x_out = (x_was_init && fabsf(x_sens - x_prev) < CORE_X_DEADBAND) ? x_prev : x_sens;
                    st->euro_x.x_prev = x_out;
                    st->euro_x.initialized = true;
                    st->euro_z.x_prev = zk;
                    st->euro_z.initialized = true;

                    out->active_hands = 1U;
                    out->hand[0].active = true;
                    out->hand[0].x_pos = x_out;
                    out->hand[0].d_min_mm = zk;
                    out->hand[0].weight = w_sum;
                }
            }
        } else if (armed && st->map_init && fabsf(st->map_vx_mms) > 90.0f &&
                   st->coast_frames < CORE_COAST_MAX_FRAMES) {
            float x_sens;
            st->map_x_mm = clampf(st->map_x_mm + st->map_vx_mms * CORE_DT_S, 0.0f, CORE_ARRAY_SPAN_MM);
            st->map_vx_mms *= 0.85f;
            st->coast_frames++;
            x_sens = clampf((st->map_x_mm / CORE_ARRAY_SPAN_MM) * 5.0f, 0.0f, 5.0f);
            st->euro_x.x_prev = x_sens;
            st->euro_x.initialized = true;
            st->euro_z.x_prev = st->map_z_mm;
            st->euro_z.initialized = true;

            out->active_hands = 1U;
            out->hand[0].active = true;
            out->hand[0].x_pos = x_sens;
            out->hand[0].d_min_mm = st->map_z_mm;
            out->hand[0].weight = 100.0f;
        }
    }

    /* 3. Horizontal X -> Pitch Mapping (Fail-Closed mute when !armed or hand absent) */
    if (!armed || out->active_hands == 0U) {
        if (out->active_hands == 0U || !armed) {
            st->euro_x.initialized = false;
            st->euro_z.initialized = false;
            st->map_init = false;
            st->map_vx_mms = 0.0f;
            st->map_vz_mms = 0.0f;
            st->coast_frames = 0U;
        }
        st->cur_bin = -1;
        st->bass_bin = -1;
        out->lead_bin = -1;
        out->bass_bin = -1;
        out->voices_hz[0] = 0U;
        out->voices_hz[1] = 0U;
        out->voices_hz[2] = 0U;
        out->voices_duty_pm[0] = 0U;
        out->voices_duty_pm[1] = 0U;
        out->voices_duty_pm[2] = 0U;
        memcpy(out->note_name, "---", 4U);
    } else {
        float x_norm = clampf(out->hand[0].x_pos * 0.2f, 0.0f, 1.0f);
        float z_norm = clampf((out->hand[0].d_min_mm - h_min) * inv_span, 0.0f, 1.0f);
        out->bass_bin = -1;
        st->bass_bin = -1;

        /* Hand-height-coupled 3-buzzer staged exponential PWM duty crescendo (hand UP -> louder) */
        out->voices_duty_pm[0] = exp_duty_pm(z_norm);
        out->voices_duty_pm[1] = (z_norm > 0.25f) ? exp_duty_pm((z_norm - 0.25f) / 0.75f) : 0U;
        out->voices_duty_pm[2] = (z_norm > 0.55f) ? exp_duty_pm((z_norm - 0.55f) / 0.45f) : 0U;

        if (st->cfg.scale_mode == SCALE_MODE_CHROMATIC_GLIDE) {
            /* Continuous 2.5-octave pure unison theremin glide: G3 (196 Hz) .. C#6 (1109 Hz)
             * -> with STM1 +1 octave shift: 392 Hz .. 2217 Hz in loud resonant sweet spot */
            float f_lead = 196.0f * powf(2.0f, x_norm * 2.5f);
            uint16_t f_out;
            if (!isfinite(f_lead) || f_lead < 130.0f) {
                f_lead = 196.0f;
            } else if (f_lead > 2093.0f) {
                f_lead = 2093.0f;
            }
            st->cur_bin = clamp_bin((int32_t)rintf(x_norm * 10.0f), 10);
            out->lead_bin = st->cur_bin;
            f_out = apply_octave((uint16_t)rintf(f_lead), st->cfg.octave_shift);
            out->voices_hz[0] = f_out;
            out->voices_hz[1] = f_out;
            out->voices_hz[2] = f_out;
            memcpy(out->note_name, "GLD", 4U);
        } else {
            const uint16_t *tbl = (st->cfg.scale_mode == SCALE_MODE_C_MAJOR) ? kMajorHz : kPentaHz;
            const char (*names)[4] = (st->cfg.scale_mode == SCALE_MODE_C_MAJOR) ? kMajorName : kPentaName;
            float bin_pos = x_norm * 10.0f;
            int8_t b0;
            uint16_t f_out;

            st->cur_bin = schmitt_quantize_bin(bin_pos, st->cur_bin);
            out->lead_bin = st->cur_bin;
            b0 = clamp_bin((int32_t)st->cur_bin, 10);

            f_out = apply_octave(tbl[b0], st->cfg.octave_shift);
            out->voices_hz[0] = f_out;
            out->voices_hz[1] = f_out;
            out->voices_hz[2] = f_out;
            memcpy(out->note_name, names[b0], 4U);
        }
    }

    /* 4. Direct Hand-Height Z -> 1D Damped Coupled Wave (hand UP -> wave UP, calm when absent) */
    get_wave_params(st->cfg.wave_preset, &cw2, &gamma, &kappa);
    for (i = 0U; i < CORE_N_CH; ++i) {
        prev_e[i] = st->eta[i];
    }

    /* Loop A: Update logical wave eta[0..5] in left-to-right ultrasonic order */
    {
        float wave_hi = (h_max < 340.0f) ? h_max : 340.0f;
        float inv_wave_span = 1.0f / ((wave_hi > h_min + 20.0f) ? (wave_hi - h_min) : 20.0f);

        for (i = 0U; i < CORE_N_CH; ++i) {
            if (!armed) {
                st->vel[i] *= 0.5f;
                st->eta[i] *= 0.85f;
            } else {
                float fi = st->filt_mm[i];
                float u_ch = 0.0f;
                float ec = prev_e[i];
                float left = (i > 0U) ? prev_e[i - 1U] : ec;
                float right = (i < (CORE_N_CH - 1U)) ? prev_e[i + 1U] : ec;
                float acc;
                float nv;
                float ne;

                if (fi < h_max) {
                    float h_norm = clampf((fi - h_min) * inv_wave_span, 0.0f, 1.0f);
                    u_ch = 0.15f + 0.85f * h_norm;
                }

                acc = cw2 * (left - 2.0f * ec + right) - gamma * st->vel[i] + kappa * (u_ch - ec);
                nv = st->vel[i] + acc;
                ne = ec + nv;

                /* NaN / Inf safe circuit-breaker */
                if (!isfinite(nv) || !isfinite(ne)) {
                    nv = 0.0f;
                    ne = 0.5f;
                }
                if (ne < 0.0f) {
                    ne = 0.0f;
                } else if (ne > 1.0f) {
                    ne = 1.0f;
                }
                st->vel[i] = nv;
                st->eta[i] = ne;
            }
            out->eta[i] = st->eta[i];
        }
    }

    /* Loop B: Map logical wave to physical servos (full-lift gain + optional LR mirror) */
    for (i = 0U; i < CORE_N_CH; ++i) {
        float target_us;
        float delta;
        float ns;

        if (!armed) {
            /* Fail-closed: smoothly slew all 6 servos to 1500 us (90 deg) */
            target_us = CORE_SERVO_MID_US;
        } else {
            uint32_t src = (CORE_SERVO_FLIP_LR == 1U) ? (CORE_N_CH - 1U - i) : i;
            float drive = clampf(st->eta[src] * 1.38f, 0.0f, 1.0f);
            /* Map wave drive [0, 1] into SG90 full-lift window [750, 2250] us */
#if (CORE_SERVO_INVERT == 1U)
            target_us = CORE_SERVO_WAVE_MAX_US - drive * (CORE_SERVO_WAVE_MAX_US - CORE_SERVO_WAVE_MIN_US);
#else
            target_us = CORE_SERVO_WAVE_MIN_US + drive * (CORE_SERVO_WAVE_MAX_US - CORE_SERVO_WAVE_MIN_US);
#endif
        }

        delta = target_us - st->cur_servo_us[i];
        if (armed && fabsf(delta) < CORE_SERVO_DEADBAND_US) {
            delta = 0.0f;
        } else if (delta > CORE_MAX_SLEW_US) {
            delta = CORE_MAX_SLEW_US;
        } else if (delta < -CORE_MAX_SLEW_US) {
            delta = -CORE_MAX_SLEW_US;
        }
        ns = core_clamp_servo_us(st->cur_servo_us[i] + delta);
        st->cur_servo_us[i] = ns;
        out->servo_us[i] = ns;
        out->servo_u16[i] = (uint16_t)rintf(ns);
    }
}

static uint32_t ecg_hash32(uint32_t x)
{
    x = (x + 1U) * 0x9E3779B9U;
    x ^= x >> 16U;
    x *= 0x85EBCA6BU;
    x ^= x >> 13U;
    x *= 0xC2B2AE35U;
    x ^= x >> 16U;
    return x;
}

static uint8_t ecg_beat_col(uint32_t pass, uint32_t slot, uint32_t phase)
{
    uint32_t beat_uid = pass * 3U + slot;
    uint32_t h = ecg_hash32(beat_uid);
    uint32_t r_peak = 4U + (h & 3U);
    uint32_t s_dip  = (h >> 2U) & 1U;
    uint32_t p_bump = (h >> 3U) & 1U;
    uint32_t t_bump = (h >> 4U) & 1U;

    if (pass > 0U) {
        uint32_t prev_r = 4U + (ecg_hash32((pass - 1U) * 3U + slot) & 3U);
        if (r_peak == prev_r) {
            r_peak = 4U + ((r_peak - 4U + 1U + ((h >> 5U) % 3U)) & 3U);
        }
    }

    switch (phase) {
    case 1U: /* P wave */
        return p_bump ? 0x08U : 0x04U;
    case 2U: /* Q dip (row 1) */
        return 0x02U;
    case 3U: /* R peak (center-left of 8x8 panel, row 2..r_peak) */
        return (uint8_t)(((1U << (r_peak + 1U)) - 1U) & ~0x03U);
    case 4U: /* S dip (center-right of 8x8 panel, row 0 or row 1) */
        if (s_dip == 0U) {
            return (r_peak >= 6U) ? 0x0FU : 0x07U;
        }
        return (r_peak >= 6U) ? 0x0EU : 0x06U;
    case 6U: /* T wave */
        return (r_peak >= 5U || t_bump) ? 0x08U : 0x04U;
    default: /* Isoelectric baseline (row 2: cols 0, 5, 7) */
        return 0x04U;
    }
}

void theremin_render_dot24x8(const theremin_out_t *out,
                             link_state_t link_state,
                             uint32_t tick_ms,
                             bool diag_mode,
                             uint8_t out_cols[24])
{
    uint32_t col;

    if (out_cols == NULL) {
        return;
    }
    memset(out_cols, 0, 24U);

    if (diag_mode) {
        /* Sweeping column + horizontal bar self-test pattern */
        uint32_t active_col = (tick_ms / 80U) % 24U;
        uint8_t row_bit = (uint8_t)(1U << ((tick_ms / 240U) % 8U));
        for (col = 0U; col < 24U; ++col) {
            out_cols[col] = (col == active_col) ? 0xFFU : row_bit;
        }
        return;
    }

    if (link_state == LINK_STATE_SAFE_HOLD) {
        /* Blinking X-bar warning pattern at 4 Hz */
        bool on = ((tick_ms / 250U) & 1U) != 0U;
        for (col = 0U; col < 24U; ++col) {
            out_cols[col] = on ? ((col & 1U) ? 0xAAU : 0x55U) : 0x00U;
        }
        return;
    }

    if (link_state != LINK_STATE_BOUND_RUN || out == NULL) {
        /* Hospital bedside ECG monitor: glowing vertical scanline (0xFF) + 1-col dark lead gap
         * sweeps right at 75 ms/col, refreshing each 8x8 panel's centered beat with random amplitude. */
        uint32_t step       = tick_ms / 75U;
        uint32_t sweep_pass = step / 24U;
        uint32_t head       = step % 24U;
        uint32_t erase_col  = (head + 1U) % 24U;

        for (col = 0U; col < 24U; ++col) {
            if (col == head) {
                out_cols[col] = 0xFFU;
            } else if (col == erase_col) {
                out_cols[col] = 0x00U;
            } else if (col < head) {
                out_cols[col] = ecg_beat_col(sweep_pass, col / 8U, col % 8U);
            } else if (sweep_pass > 0U) {
                out_cols[col] = ecg_beat_col(sweep_pass - 1U, col / 8U, col % 8U);
            } else {
                out_cols[col] = 0x00U;
            }
        }
        return;
    }

    /* BOUND_RUN: Smoothstep-interpolated 24-col ocean wave (full 5..45 cm range across row 0..7) */
    for (col = 0U; col < 24U; ++col) {
        float pos = ((float)col * 5.0f) / 23.0f;
        uint32_t idx0 = (uint32_t)pos;
        uint32_t idx1 = (idx0 < 5U) ? (idx0 + 1U) : 5U;
        float frac = pos - (float)idx0;
        float sfrac = frac * frac * (3.0f - 2.0f * frac);
        float h = out->eta[idx0] * (1.0f - sfrac) + out->eta[idx1] * sfrac;
        float t = (h - 0.04f) / 0.92f;
        float shaped;
        int32_t rows;
        uint8_t mask = 0U;
        int32_t r;

        if (t < 0.0f) {
            t = 0.0f;
        } else if (t > 1.0f) {
            t = 1.0f;
        }
        shaped = t * t * (3.0f - 2.0f * t);
        if (t > 0.06f) {
            float t_rad = (float)(tick_ms % 6283U) * 0.009f;
            float ripple = 0.09f * sinf((float)col * 0.52f - t_rad) * t;
            shaped += ripple;
        }
        if (shaped < 0.0f) {
            shaped = 0.0f;
        } else if (shaped > 1.0f) {
            shaped = 1.0f;
        }
        rows = (int32_t)rintf(shaped * 7.0f);
        if (rows < 0) {
            rows = 0;
        } else if (rows > 7) {
            rows = 7;
        }
        for (r = 0; r <= rows; ++r) {
            mask |= (uint8_t)(1U << (uint32_t)r);
        }
        out_cols[col] = mask;
    }
}
