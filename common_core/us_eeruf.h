#ifndef COMMON_CORE_US_EERUF_H_
#define COMMON_CORE_US_EERUF_H_

#include <stdbool.h>
#include <stdint.h>

#include "pkt_protocol.h"

/* ============================================================================
 * Pure C99 Coprime Staggered-PRI EERUF TDM Ultrasonic Filter (C2_eeruf_p5_30hz_2of3)
 * - Zero HAL/CMSIS, zero floating-point, zero stdlib I/O, O(1) static RAM (74 B <= 256 B)
 * - Coprime P=5 stagger table: {7, 11, 15, 9, 13} ms (gcd(5,3)=1, 30.3 Hz full-array)
 * - 3-state confidence 2-of-3 coincidence + median3 + verified-only no_rise hold
 * - Fail-Closed disconnect <= 120 ms (streak > 2 or elapsed >= 110 ms -> 600 mm)
 * ============================================================================ */

#define US_EERUF_NUM_CH              6U
#define US_EERUF_STAGGER_P           5U
#define US_EERUF_NOMINAL_SLOT_MS     11U

#define US_EERUF_MIN_MM              PKT_SENSOR_MIN_MM            /* 50U */
#define US_EERUF_MAX_MM              PKT_SENSOR_MAX_ENCODABLE_MM  /* 560U */
#define US_EERUF_EMPTY_MM            PKT_SENSOR_EMPTY_MM          /* 600U */

#define US_EERUF_TOL_ENTER_MM        24U
#define US_EERUF_TOL_ADJ_MM          40U
#define US_EERUF_TOL_SKIP_MM         50U

#define US_EERUF_NO_RISE_MAX_STREAK  2U
#define US_EERUF_NO_RISE_FAIL_MS     110U
#define US_EERUF_ELAPSED_CAP_MS      60000U

typedef enum {
    US_EERUF_EV_ECHO     = 0U,
    US_EERUF_EV_OPEN_AIR = 1U,
    US_EERUF_EV_NO_RISE  = 2U
} us_eeruf_event_t;

typedef struct {
    uint16_t hist0[US_EERUF_NUM_CH];
    uint16_t hist1[US_EERUF_NUM_CH];
    uint16_t hist2[US_EERUF_NUM_CH];
    uint16_t out_mm[US_EERUF_NUM_CH];
    uint16_t no_rise_elapsed_ms[US_EERUF_NUM_CH];
    uint8_t  no_rise_streak[US_EERUF_NUM_CH];
    uint8_t  verified[US_EERUF_NUM_CH];
    uint8_t  stagger_idx;
    uint8_t  reserved;
} us_eeruf_ctx_t;

void     us_eeruf_init(us_eeruf_ctx_t *ctx);
uint16_t us_eeruf_pulse_us_to_mm(uint16_t pulse_us);
uint8_t  us_eeruf_next_slot_ms(us_eeruf_ctx_t *ctx);
uint16_t us_eeruf_step_channel(us_eeruf_ctx_t *ctx,
                               uint8_t ch,
                               uint8_t ev,
                               uint16_t pulse_us,
                               uint16_t cycle_dt_ms);
uint16_t us_eeruf_get_dist_mm(const us_eeruf_ctx_t *ctx, uint8_t ch);

#endif /* COMMON_CORE_US_EERUF_H_ */
