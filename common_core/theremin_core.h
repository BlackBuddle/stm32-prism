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
#define CORE_SERVO_WAVE_MIN_US  620.0f  /* ~10:30 max upward lift (20 us safety margin above 600 us clamp) */
#define CORE_SERVO_WAVE_MAX_US  1950.0f /* ~6:00 straight-down idle (eliminates wasted travel toward 5:00) */
#define CORE_SERVO_INVERT       1U      /* 1U: SG90 horns mounted inverted (idle=1950 us DOWN, wave=620 us UP) */
#define CORE_SERVO_FLIP_LR      1U      /* 1U: physical SRV1..6 mounted right-to-left vs CH1..6 */
#define CORE_SERVO_DEADBAND_US  18.0f   /* 1.8 deg hysteresis: eliminates SG90 potentiometer chatter */
#define CORE_MAX_SLEW_US        35.0f   /* 3.5 deg / 20 ms */
#define CORE_TWO_HAND_MIN_W     25.0f   /* Legacy compatibility constant */
#define CORE_TWO_HAND_PERSIST   4U      /* Legacy compatibility constant */

/* 1-Hand 2D Continuous Theremin & Spike-Gate Constants (50 Hz step) */
#define CORE_DT_S               0.020f
#define CORE_SPIKE_JUMP_MM      110.0f
#define CORE_MISS_BRIDGE_FRAMES 5U      /* 100 ms = bridges ~5 full 21 ms TDM scans */
#define CORE_COAST_MAX_FRAMES   3U      /* 60 ms dead-zone coasting during horizontal sweep */
#define CORE_X_MAX_STEP         0.14f   /* Max 7 sensors/s horizontal slew cap */
#define CORE_X_DEADBAND         0.045f  /* Steady-hand micro-jitter lock */
#define CORE_ONE_EURO_MIN_FC_X  1.0f
#define CORE_ONE_EURO_BETA_X    0.15f
#define CORE_ONE_EURO_MIN_FC_Z  1.2f
#define CORE_ONE_EURO_BETA_Z    0.002f
#define CORE_ONE_EURO_D_FC      1.0f
#define CORE_BIN_HYST           0.18f

/* /theory-forge 2D Huber-MAP Gauss-Newton Multilateration Constants
 * Measured physical HC-SR04 array (T_i -> R_{i+1}: 50, 60, 60, 50, 55 mm; internal T-R = 26 mm)
 * Module center-to-center steps: {76, 86, 86, 76, 81} mm -> total span 405 mm
 */
#define CORE_SENSOR_TR_MM       26.0f
#define CORE_SENSOR_X0_MM       0.0f
#define CORE_SENSOR_X1_MM       76.0f
#define CORE_SENSOR_X2_MM       162.0f
#define CORE_SENSOR_X3_MM       248.0f
#define CORE_SENSOR_X4_MM       324.0f
#define CORE_SENSOR_X5_MM       405.0f
#define CORE_ARRAY_SPAN_MM      405.0f
#define CORE_SENSOR_SPACING_MM   81.0f     /* Mean spacing across 405 mm span */
#define CORE_PALM_HALF_W_MM      30.0f     /* Balanced for 5 cm rod (25 mm) & 7 cm palm (35 mm) */
#define CORE_CONE_TAN            0.267949f /* tan(15 deg) */
#define CORE_MAP_HUBER_DELTA     18.0f
#define CORE_MAP_FAR_CLUSTER_MM  260.0f    /* Above this depth, strictly <=3 contiguous ch (no a+3 pair) */
#define CORE_MAP_REL_SIGMA_MM    30.0f
#define CORE_MAP_NEIGHBOR_GATE_MM 85.0f
#define CORE_MAP_GN_GATE_MM      45.0f
#define CORE_MAP_NEG_CONE_MIN_MM 48.0f
#define CORE_MAP_NEG_CONE_MAX_MM 76.0f

typedef struct {
    float         h_min_mm;
    float         h_max_mm;
    float         init_servo_us;
    scale_mode_t  scale_mode;
    wave_preset_t wave_preset;
    int8_t        octave_shift;         /* -1, 0, +1 */
    bool          enable_c3_lead_guard; /* Retained for config compatibility */
} theremin_cfg_t;

typedef struct {
    bool  active;
    float x_pos;     /* Peak-local +/-1 quadratic centroid in [0.0, 5.0] */
    float d_min_mm;  /* Filtered vertical hand height z_filt (mm) */
    float weight;    /* Sum of quadratic proximity weights (h_max - d_j)^2 */
} hand_cluster_t;

typedef struct {
    bool  initialized;
    float x_prev;
    float dx_prev;
} one_euro_t;

typedef struct {
    theremin_cfg_t cfg;

    /* Fast spike-gated per-channel filter state + 3-tap median ring */
    float   prev_raw_mm[CORE_N_CH];
    float   filt_mm[CORE_N_CH];
    float   jump_val_mm[CORE_N_CH];
    float   med_buf[CORE_N_CH][3];
    uint8_t med_idx[CORE_N_CH];
    uint8_t med_cnt[CORE_N_CH];
    uint8_t valid_streak[CORE_N_CH];
    uint8_t miss_streak[CORE_N_CH];
    uint8_t jump_pending[CORE_N_CH];

    /* 1-Euro adaptive low-pass filters on horizontal X and vertical Z */
    one_euro_t euro_x;
    one_euro_t euro_z;

    /* 2D Huber-MAP Gauss-Newton kinematic state (mm & mm/s) */
    bool    map_init;
    float   map_x_mm;
    float   map_z_mm;
    float   map_vx_mms;
    float   map_vz_mms;
    uint8_t map_empty_streak[CORE_N_CH];
    uint8_t coast_frames;

    /* Scale quantizer state */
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
    uint8_t        active_hands;           /* 0 or 1 (1-Hand Primary) */
    hand_cluster_t hand[2];                /* hand[0]=primary 2D hand */
    int8_t         lead_bin;               /* -1 when silent, 0..10 when active */
    int8_t         bass_bin;               /* -1 in 1-hand mode */
    uint16_t       voices_hz[3];           /* 0 Hz = muted (CCR=0) */
    uint16_t       voices_duty_pm[3];      /* PWM duty in permille [0, 500] (500 = 50.0% max) */
    char           note_name[4];           /* e.g. "GLD", "C4 ", "---" */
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
