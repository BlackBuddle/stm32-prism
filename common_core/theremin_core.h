#ifndef COMMON_CORE_THEREMIN_CORE_H_
#define COMMON_CORE_THEREMIN_CORE_H_

#include <stdbool.h>
#include <stdint.h>

#include "pkt_protocol.h"

#define CORE_N_CH               6U
#define CORE_H_MIN_MM           50.0f
#define CORE_H_MAX_DEFAULT_MM   450.0f
#define CORE_EMPTY_MM           600.0f
#define CORE_SCALE_STEP_MM      40.0f
#define CORE_HYST_MM            8.0f
#define CORE_SERVO_MIN_US       600.0f
#define CORE_SERVO_MID_US       1500.0f
#define CORE_SERVO_MAX_US       2400.0f
#define CORE_MAX_SLEW_US        35.0f   /* 3.5 deg / 20 ms */
#define CORE_TWO_HAND_MIN_W     25.0f   /* Secondary cluster min proximity weight (mm) */
#define CORE_TWO_HAND_PERSIST   4U      /* Frames (80 ms) required to confirm 2-hand split */

typedef struct {
    float         h_min_mm;
    float         h_max_mm;
    float         init_servo_us;
    scale_mode_t  scale_mode;
    wave_preset_t wave_preset;
    int8_t        octave_shift;         /* -1, 0, +1 */
    bool          enable_c3_lead_guard; /* true in production; false for legacy golden parity */
} theremin_cfg_t;

typedef struct {
    bool  active;
    float x_pos;     /* Barycentric channel index in [0.0, 5.0] */
    float d_min_mm;  /* Closest distance in cluster */
    float weight;    /* Sum of (h_max_mm - d_i) across cluster */
} hand_cluster_t;

typedef struct {
    theremin_cfg_t cfg;

    /* 3-tap median + 2-frame onset state */
    float   hist[CORE_N_CH][3];
    uint8_t onset_cnt[CORE_N_CH];
    float   filt_mm[CORE_N_CH];

    /* C3 lead-cluster & 2-hand persistence state */
    uint8_t two_hand_persist;
    int8_t  cur_bin;
    int8_t  bass_bin;

    /* 1D damped coupled wave state */
    float eta[CORE_N_CH];
    float vel[CORE_N_CH];
    float cur_servo_us[CORE_N_CH];

    /* Auto-ceiling calibration state */
    bool     cal_active;
    uint16_t cal_frames_left;
    float    cal_min_mm;
} theremin_state_t;

typedef struct {
    uint8_t        active_hands;           /* 0, 1, or 2 */
    hand_cluster_t hand[2];                /* hand[0]=primary/left, hand[1]=right when 2 hands */
    int8_t         lead_bin;               /* -1 when silent */
    int8_t         bass_bin;               /* -1 when 0/1 hand */
    uint16_t       voices_hz[3];           /* 0 Hz = muted (CCR=0) */
    char           note_name[4];           /* e.g. "C4 ", "A5 ", "---" */
    float          servo_us[CORE_N_CH];    /* Clamped [600, 2400] us */
    uint16_t       servo_u16[CORE_N_CH];   /* Rounded integer us */
    float          eta[CORE_N_CH];         /* Wave displacement [0.0, 1.0] */
    bool           cal_done_pulse;
} theremin_out_t;

theremin_cfg_t theremin_default_cfg(void);
void theremin_core_init(theremin_state_t *st, const theremin_cfg_t *cfg);
void theremin_core_set_mode(theremin_state_t *st,
                            scale_mode_t scale_mode,
                            wave_preset_t wave_preset,
                            int8_t octave_shift);
void theremin_core_set_ceiling_mm(theremin_state_t *st, float ceiling_mm);
void theremin_core_start_ceiling_cal(theremin_state_t *st, uint16_t num_frames);

/* Pure deterministic 20 ms frame step; when armed==false, fail-closed mute + slew to 1500 us */
void theremin_core_step(theremin_state_t *st,
                        const float raw_mm[CORE_N_CH],
                        bool armed,
                        theremin_out_t *out);

/* Render 24x8 dot matrix (cols[0..23], bit0=bottom row 0, bit7=top row 7) */
void theremin_render_dot24x8(const theremin_out_t *out,
                             link_state_t link_state,
                             uint32_t tick_ms,
                             bool diag_mode,
                             uint8_t out_cols[24]);

float core_clamp_servo_us(float pulse_us);

#endif /* COMMON_CORE_THEREMIN_CORE_H_ */
