#include "theremin_core.h"

#include <math.h>
#include <string.h>

/* C Major Pentatonic (15 notes: C4..G6) */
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

static float median3f(float a, float b, float c)
{
    float tmp;
    if (a > b) { tmp = a; a = b; b = tmp; }
    if (b > c) { tmp = b; b = c; c = tmp; }
    if (a > b) { tmp = a; a = b; b = tmp; }
    return b;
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

static int8_t schmitt_quantize(float prox_mm, int8_t cur_bin)
{
    const float hyst_thresh = 0.5f * CORE_SCALE_STEP_MM + CORE_HYST_MM;
    int32_t raw_bin = (int32_t)rintf(prox_mm / CORE_SCALE_STEP_MM);
    if (raw_bin < 0) {
        raw_bin = 0;
    } else if (raw_bin > 10) {
        raw_bin = 10;
    }
    if (cur_bin < 0 || fabsf(prox_mm - ((float)cur_bin * CORE_SCALE_STEP_MM)) > hyst_thresh) {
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
    cfg.scale_mode = SCALE_MODE_PENTATONIC;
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

    for (i = 0U; i < CORE_N_CH; ++i) {
        st->hist[i][0] = CORE_EMPTY_MM;
        st->hist[i][1] = CORE_EMPTY_MM;
        st->hist[i][2] = CORE_EMPTY_MM;
        st->onset_cnt[i] = 0U;
        st->filt_mm[i] = CORE_EMPTY_MM;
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

static void get_wave_params(wave_preset_t preset, float *cw2, float *gamma, float *kappa)
{
    switch (preset) {
    case WAVE_PRESET_CALM:
        *cw2 = 0.28f * 0.28f;
        *gamma = 0.30f;
        *kappa = 0.28f;
        break;
    case WAVE_PRESET_RESONANT:
        *cw2 = 0.45f * 0.45f; /* Courant-safe: 0.45 <= 0.50 */
        *gamma = 0.14f;
        *kappa = 0.38f;
        break;
    case WAVE_PRESET_STANDARD:
    default:
        *cw2 = 0.38f * 0.38f; /* /theory-forge locked optimum */
        *gamma = 0.22f;
        *kappa = 0.35f;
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
    hand_cluster_t clusters[3];
    uint8_t raw_clusters = 0U;
    bool in_cl = false;
    float cl_min = CORE_EMPTY_MM;
    float cl_w_sum = 0.0f;
    float cl_x_sum = 0.0f;
    float lead_d = CORE_EMPTY_MM;
    float bass_d = CORE_EMPTY_MM;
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
    inv_span = 1.0f / (h_max - h_min);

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
            inv_span = 1.0f / (h_max - h_min);
        }
    }

    /* 1. 3-Tap Rolling Median + 2-Frame Onset Persistence Gate */
    for (i = 0U; i < CORE_N_CH; ++i) {
        float d_in = raw_mm[i];
        float m;
        if (!isfinite(d_in) || d_in < 0.0f || d_in > CORE_EMPTY_MM) {
            d_in = CORE_EMPTY_MM;
        }
        st->hist[i][0] = st->hist[i][1];
        st->hist[i][1] = st->hist[i][2];
        st->hist[i][2] = d_in;
        m = median3f(st->hist[i][0], st->hist[i][1], st->hist[i][2]);

        if (m >= h_min && m < h_max) {
            if (st->onset_cnt[i] < 2U) {
                st->onset_cnt[i]++;
            }
            if (st->onset_cnt[i] >= 2U) {
                st->filt_mm[i] = m;
            } else {
                st->filt_mm[i] = CORE_EMPTY_MM;
            }
        } else {
            st->onset_cnt[i] = 0U;
            st->filt_mm[i] = CORE_EMPTY_MM;
        }
    }

    /* 2. Connected-Component 1-2 Hand Cluster Extraction */
    memset(clusters, 0, sizeof(clusters));
    for (i = 0U; i < CORE_N_CH; ++i) {
        float fi = st->filt_mm[i];
        if (fi < h_max) {
            float w = h_max - fi;
            if (!in_cl) {
                in_cl = true;
                cl_min = fi;
                cl_w_sum = w;
                cl_x_sum = (float)i * w;
            } else {
                if (fi < cl_min) {
                    cl_min = fi;
                }
                cl_w_sum += w;
                cl_x_sum += (float)i * w;
            }
        } else if (in_cl) {
            if (raw_clusters < 3U) {
                clusters[raw_clusters].active = true;
                clusters[raw_clusters].d_min_mm = cl_min;
                clusters[raw_clusters].weight = cl_w_sum;
                clusters[raw_clusters].x_pos = (cl_w_sum > 1e-3f) ? (cl_x_sum / cl_w_sum) : 0.0f;
                raw_clusters++;
            }
            in_cl = false;
        }
    }
    if (in_cl && raw_clusters < 3U) {
        clusters[raw_clusters].active = true;
        clusters[raw_clusters].d_min_mm = cl_min;
        clusters[raw_clusters].weight = cl_w_sum;
        clusters[raw_clusters].x_pos = (cl_w_sum > 1e-3f) ? (cl_x_sum / cl_w_sum) : 0.0f;
        raw_clusters++;
    }

    /* 3. C3 Lead-Cluster Hijack Guard & 2-Hand Persistence Gate */
    if (!st->cfg.enable_c3_lead_guard) {
        /* Legacy golden-parity mode: rightmost cluster is lead_d */
        out->active_hands = raw_clusters;
        if (raw_clusters > 0U) {
            lead_d = clusters[raw_clusters - 1U].d_min_mm;
            out->hand[0] = clusters[0];
            if (raw_clusters >= 2U) {
                out->hand[1] = clusters[raw_clusters - 1U];
                bass_d = clusters[0].d_min_mm;
            }
        }
    } else {
        if (raw_clusters == 0U) {
            st->two_hand_persist = 0U;
            out->active_hands = 0U;
        } else if (raw_clusters == 1U) {
            st->two_hand_persist = 0U;
            out->active_hands = 1U;
            out->hand[0] = clusters[0];
            lead_d = clusters[0].d_min_mm;
        } else {
            /* Pick top-2 clusters by proximity weight W_k */
            uint8_t best_k = 0U;
            uint8_t second_k = 1U;
            if (clusters[1].weight > clusters[0].weight) {
                best_k = 1U;
                second_k = 0U;
            }
            if (raw_clusters == 3U) {
                if (clusters[2].weight > clusters[best_k].weight) {
                    second_k = best_k;
                    best_k = 2U;
                } else if (clusters[2].weight > clusters[second_k].weight) {
                    second_k = 2U;
                }
            }

            if (clusters[second_k].weight >= CORE_TWO_HAND_MIN_W) {
                if (st->two_hand_persist < CORE_TWO_HAND_PERSIST) {
                    st->two_hand_persist++;
                }
            } else {
                st->two_hand_persist = 0U;
            }

            if (st->two_hand_persist >= CORE_TWO_HAND_PERSIST) {
                uint8_t left_k = (clusters[best_k].x_pos <= clusters[second_k].x_pos) ? best_k : second_k;
                uint8_t right_k = (left_k == best_k) ? second_k : best_k;
                out->active_hands = 2U;
                out->hand[0] = clusters[left_k];
                out->hand[1] = clusters[right_k];
                bass_d = clusters[left_k].d_min_mm;
                lead_d = clusters[right_k].d_min_mm;
            } else {
                /* Lock onto heaviest/closest cluster -> immune to 1-2 frame outer ghosts */
                out->active_hands = 1U;
                out->hand[0] = clusters[best_k];
                lead_d = clusters[best_k].d_min_mm;
            }
        }
    }

    /* 4. Schmitt-Trigger Quantizer & 3-Voice Chord Allocator (Fail-Closed when !armed) */
    if (!armed || out->active_hands == 0U) {
        st->cur_bin = -1;
        st->bass_bin = -1;
        out->lead_bin = -1;
        out->bass_bin = -1;
        out->voices_hz[0] = 0U;
        out->voices_hz[1] = 0U;
        out->voices_hz[2] = 0U;
        memcpy(out->note_name, "---", 4U);
    } else {
        float prox_lead = h_max - lead_d;
        st->cur_bin = schmitt_quantize(prox_lead, st->cur_bin);
        out->lead_bin = st->cur_bin;

        if (st->cfg.scale_mode == SCALE_MODE_CHROMATIC_GLIDE) {
            float f_lead = 261.63f * powf(2.0f, prox_lead / 200.0f);
            if (!isfinite(f_lead) || f_lead < 130.0f) {
                f_lead = 261.63f;
            } else if (f_lead > 2093.0f) {
                f_lead = 2093.0f;
            }
            if (out->active_hands == 1U) {
                out->voices_hz[0] = apply_octave((uint16_t)rintf(f_lead), st->cfg.octave_shift);
                out->voices_hz[1] = apply_octave((uint16_t)rintf(f_lead * 1.25f), st->cfg.octave_shift);
                out->voices_hz[2] = apply_octave((uint16_t)rintf(f_lead * 1.50f), st->cfg.octave_shift);
            } else {
                float prox_bass = h_max - bass_d;
                float f_bass = 130.81f * powf(2.0f, prox_bass / 200.0f);
                st->bass_bin = schmitt_quantize(prox_bass, st->bass_bin);
                out->bass_bin = st->bass_bin;
                out->voices_hz[0] = apply_octave((uint16_t)rintf(f_bass), st->cfg.octave_shift);
                out->voices_hz[1] = apply_octave((uint16_t)rintf(f_bass * 1.50f), st->cfg.octave_shift);
                out->voices_hz[2] = apply_octave((uint16_t)rintf(f_lead), st->cfg.octave_shift);
            }
            memcpy(out->note_name, "GLD", 4U);
        } else {
            const uint16_t *tbl = (st->cfg.scale_mode == SCALE_MODE_C_MAJOR) ? kMajorHz : kPentaHz;
            const char (*names)[4] = (st->cfg.scale_mode == SCALE_MODE_C_MAJOR) ? kMajorName : kPentaName;
            int8_t b0 = clamp_bin((int32_t)st->cur_bin, 10);

            if (out->active_hands == 1U) {
                /* 1-hand: auto 3-voice diatonic/pentatonic triad */
                out->voices_hz[0] = apply_octave(tbl[b0], st->cfg.octave_shift);
                out->voices_hz[1] = apply_octave(tbl[b0 + 2], st->cfg.octave_shift);
                out->voices_hz[2] = apply_octave(tbl[b0 + 4], st->cfg.octave_shift);
            } else {
                /* 2-hand: Left = Bass Root + 5th (1 octave down), Right = Lead Melody */
                float prox_bass = h_max - bass_d;
                int8_t bb;
                st->bass_bin = schmitt_quantize(prox_bass, st->bass_bin);
                out->bass_bin = st->bass_bin;
                bb = clamp_bin((int32_t)st->bass_bin, 10);
                out->voices_hz[0] = apply_octave((uint16_t)(tbl[bb] / 2U), st->cfg.octave_shift);
                out->voices_hz[1] = apply_octave((uint16_t)(tbl[bb + 4] / 2U), st->cfg.octave_shift);
                out->voices_hz[2] = apply_octave(tbl[b0], st->cfg.octave_shift);
            }
            memcpy(out->note_name, names[b0], 4U);
        }
    }

    /* 5. Discrete 1D Damped Coupled Wave + 3.5 deg/20 ms Slew Limiter + [600, 2400] Clamp */
    get_wave_params(st->cfg.wave_preset, &cw2, &gamma, &kappa);
    for (i = 0U; i < CORE_N_CH; ++i) {
        prev_e[i] = st->eta[i];
    }

    for (i = 0U; i < CORE_N_CH; ++i) {
        float target_us;
        float delta;
        float ns;

        if (!armed) {
            /* Fail-closed: decay wave and smoothly slew all 6 servos to 1500 us (90 deg) */
            st->vel[i] *= 0.5f;
            st->eta[i] *= 0.85f;
            target_us = CORE_SERVO_MID_US;
        } else {
            float fi = st->filt_mm[i];
            float u_ch = (fi < h_max) ? ((h_max - fi) * inv_span) : 0.0f;
            float ec = prev_e[i];
            float left = (i > 0U) ? prev_e[i - 1U] : ec;
            float right = (i < (CORE_N_CH - 1U)) ? prev_e[i + 1U] : ec;
            float acc = cw2 * (left - 2.0f * ec + right) - gamma * st->vel[i] + kappa * (u_ch - ec);
            float nv = st->vel[i] + acc;
            float ne = ec + nv;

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
            target_us = CORE_SERVO_MIN_US + ne * (CORE_SERVO_MAX_US - CORE_SERVO_MIN_US);
        }

        delta = target_us - st->cur_servo_us[i];
        if (delta > CORE_MAX_SLEW_US) {
            delta = CORE_MAX_SLEW_US;
        } else if (delta < -CORE_MAX_SLEW_US) {
            delta = -CORE_MAX_SLEW_US;
        }
        ns = core_clamp_servo_us(st->cur_servo_us[i] + delta);
        st->cur_servo_us[i] = ns;
        out->eta[i] = st->eta[i];
        out->servo_us[i] = ns;
        out->servo_u16[i] = (uint16_t)rintf(ns);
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
        /* Gentle scanning sonar dot while waiting for READY / BIND_GRANT */
        uint32_t pos = (tick_ms / 60U) % 46U;
        uint32_t c = (pos < 24U) ? pos : (46U - pos);
        if (c < 24U) {
            out_cols[c] = 0x18U;
            if (c > 0U) {
                out_cols[c - 1U] |= 0x08U;
            }
            if (c < 23U) {
                out_cols[c + 1U] |= 0x08U;
            }
        }
        return;
    }

    /* BOUND_RUN: Smoothstep-interpolated 24-col ocean wave (clean row-0 valleys, dynamic S-curve crests to row 7) */
    for (col = 0U; col < 24U; ++col) {
        float pos = ((float)col * 5.0f) / 23.0f;
        uint32_t idx0 = (uint32_t)pos;
        uint32_t idx1 = (idx0 < 5U) ? (idx0 + 1U) : 5U;
        float frac = pos - (float)idx0;
        float sfrac = frac * frac * (3.0f - 2.0f * frac);
        float h = out->eta[idx0] * (1.0f - sfrac) + out->eta[idx1] * sfrac;
        float t = (h - 0.07f) / 0.50f;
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
