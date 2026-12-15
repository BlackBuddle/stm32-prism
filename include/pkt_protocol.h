#ifndef INCLUDE_PKT_PROTOCOL_H_
#define INCLUDE_PKT_PROTOCOL_H_

#include <stdint.h>
#include <stdbool.h>

/* ============================================================================
 * 14-Byte Dual-QoS Binary Packet Protocol (460,800 bps 8N1)
 * Wire Layout (14 Bytes Total, Little-Endian):
 *   [0]     SOF0        = 0xAA
 *   [1]     SOF1        = 0x55
 *   [2]     type_qos    = (qos << 7) | (type & 0x7F)
 *   [3]     seq         = rolling 0..255
 *   [4]     session_id  = 0 (unbound) or 1..254 (active binding session)
 *   [5..11] payload[7]  = 56 bits (e.g., 6 x 9-bit channels + 2 flag bits)
 *   [12..13] crc16_le   = CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over [0..11]
 *
 * Serialization Time @ 460,800 bps (10 bits/byte): 140 / 460800 = 0.304 ms (1-hop),
 * 0.608 ms (2-hop STM2-I -> STM1 -> STM2-O).
 * ============================================================================ */

#define PKT_SOF_0                   0xAAU
#define PKT_SOF_1                   0x55U
#define PKT_FRAME_SIZE              14U
#define PKT_PAYLOAD_SIZE            7U
#define PKT_HEADER_SIZE             5U
#define PKT_CRC_SIZE                2U

#define PKT_HEARTBEAT_PERIOD_MS     100U
#define PKT_WATCHDOG_TIMEOUT_MS     300U
#define PKT_CTRL_RETRY_MS           15U
#define PKT_CTRL_MAX_RETRIES        3U
#define PKT_LONG_PRESS_MS           1500U

/* 9-bit sensor & servo payload encoding constants */
#define PKT_SENSOR_MIN_MM           50U
#define PKT_SENSOR_MAX_ENCODABLE_MM 560U
#define PKT_SENSOR_EMPTY_CODE       511U
#define PKT_SENSOR_EMPTY_MM         600U

#define PKT_SERVO_MIN_US            600U
#define PKT_SERVO_MAX_US            2400U
#define PKT_SERVO_STEP_US           4U
#define PKT_SERVO_MAX_CODE          450U

typedef enum {
    PKT_QOS_STREAM  = 0U, /* Best-effort real-time latest-wins (no retransmit) */
    PKT_QOS_CONTROL = 1U  /* Reliable control plane (Seq + ACK + 15 ms x 3 retry) */
} pkt_qos_t;

typedef enum {
    PKT_TYPE_HEARTBEAT  = 0x01U, /* Periodic 100 ms link & nonce heartbeat */
    PKT_TYPE_READY_IND  = 0x02U, /* STM2-I/O -> STM1 manual READY arming */
    PKT_TYPE_BIND_GRANT = 0x03U, /* STM1 -> STM2-I/O binding approval + session_id */
    PKT_TYPE_MODE_SYNC  = 0x04U, /* Scale / Wave preset / Ceiling sync */
    PKT_TYPE_ACK        = 0x05U, /* Control-QoS acknowledgment */
    PKT_TYPE_SENSOR_6CH = 0x10U, /* STM2-I -> STM1 6ch ultrasonic distances (9b x 6 + 2b) */
    PKT_TYPE_SERVO_6CH  = 0x11U  /* STM1 -> STM2-O 6ch servo pulse targets (9b x 6 + 2b) */
} pkt_type_t;

typedef enum {
    LINK_STATE_BOOT       = 0U,
    LINK_STATE_LINKED     = 1U,
    LINK_STATE_READY_WAIT = 2U,
    LINK_STATE_BOUND_RUN  = 3U,
    LINK_STATE_SAFE_HOLD  = 4U
} link_state_t;

typedef enum {
    SCALE_MODE_PENTATONIC      = 0U,
    SCALE_MODE_C_MAJOR         = 1U,
    SCALE_MODE_CHROMATIC_GLIDE = 2U,
    SCALE_MODE_COUNT           = 3U
} scale_mode_t;

typedef enum {
    WAVE_PRESET_CALM     = 0U,
    WAVE_PRESET_STANDARD = 1U,
    WAVE_PRESET_RESONANT = 2U,
    WAVE_PRESET_COUNT    = 3U
} wave_preset_t;

typedef struct {
    uint8_t qos;
    uint8_t type;
    uint8_t seq;
    uint8_t session_id;
    uint8_t payload[PKT_PAYLOAD_SIZE];
} pkt_frame_t;

typedef struct {
    uint16_t dist_mm[6];   /* [50..560] mm valid, 600 mm = EMPTY */
    uint8_t  cal_active;   /* 1 bit */
    uint8_t  diag_active;  /* 1 bit */
} pkt_sensor_6ch_t;

typedef struct {
    uint16_t pulse_us[6];  /* Clamped [600..2400] us, 4 us resolution */
    uint8_t  armed;        /* 1 bit */
    uint8_t  wave_preset;  /* 1 bit LSB or status flag */
} pkt_servo_6ch_t;

typedef struct {
    uint8_t  node_id;
    uint8_t  state;
    uint16_t boot_nonce;
    uint8_t  rx_err_cnt;
    uint8_t  flags;
} pkt_heartbeat_t;

typedef struct {
    uint8_t  node_id;
    uint8_t  ready_armed;
    uint16_t boot_nonce;
    uint16_t ceiling_mm;
} pkt_ready_ind_t;

typedef struct {
    uint8_t  grant_flags;
    uint8_t  scale_mode;
    uint16_t hub_nonce;
    uint16_t ceiling_mm;
} pkt_bind_grant_t;

typedef struct {
    uint8_t  scale_mode;
    uint8_t  wave_preset;
    int8_t   octave_shift;
    uint16_t ceiling_mm;
    uint8_t  flags;
} pkt_mode_sync_t;

typedef struct {
    uint8_t acked_seq;
    uint8_t acked_type;
    uint8_t status;
    uint8_t node_id;
} pkt_ack_t;

#endif /* INCLUDE_PKT_PROTOCOL_H_ */
