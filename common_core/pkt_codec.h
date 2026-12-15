#ifndef COMMON_CORE_PKT_CODEC_H_
#define COMMON_CORE_PKT_CODEC_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pkt_protocol.h"

/* ---------- 14-Byte Frame Encode / Decode / Streaming Parser ---------- */

void pkt_encode_frame(const pkt_frame_t *frame, uint8_t out_raw[PKT_FRAME_SIZE]);
bool pkt_decode_frame(const uint8_t raw[PKT_FRAME_SIZE], pkt_frame_t *out_frame);

typedef struct {
    uint8_t  buf[PKT_FRAME_SIZE];
    uint8_t  len;
    uint32_t rx_ok_count;
    uint32_t crc_err_count;
} pkt_parser_t;

void pkt_parser_init(pkt_parser_t *p);
bool pkt_parser_push_byte(pkt_parser_t *p, uint8_t byte, pkt_frame_t *out_frame);

/* ---------- 7-Byte (56-Bit) Payload Packers / Unpackers ---------- */

void pkt_pack_sensor_6ch(const pkt_sensor_6ch_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_sensor_6ch(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_sensor_6ch_t *out);

void pkt_pack_servo_6ch(const pkt_servo_6ch_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_servo_6ch(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_servo_6ch_t *out);

void pkt_pack_heartbeat(const pkt_heartbeat_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_heartbeat(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_heartbeat_t *out);

void pkt_pack_ready_ind(const pkt_ready_ind_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_ready_ind(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_ready_ind_t *out);

void pkt_pack_bind_grant(const pkt_bind_grant_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_bind_grant(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_bind_grant_t *out);

void pkt_pack_mode_sync(const pkt_mode_sync_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_mode_sync(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_mode_sync_t *out);

void pkt_pack_ack(const pkt_ack_t *in, uint8_t payload[PKT_PAYLOAD_SIZE]);
void pkt_unpack_ack(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_ack_t *out);

/* ---------- Control-QoS Reliable Retransmission Tracker ---------- */

typedef struct {
    bool        pending;
    uint8_t     retries_left;
    uint32_t    last_tx_ms;
    pkt_frame_t frame;
} pkt_ctrl_tx_t;

void pkt_ctrl_tx_init(pkt_ctrl_tx_t *tx);
void pkt_ctrl_tx_arm(pkt_ctrl_tx_t *tx, const pkt_frame_t *frame, uint32_t now_ms);
bool pkt_ctrl_tx_on_ack(pkt_ctrl_tx_t *tx, uint8_t acked_seq, uint8_t acked_type);
bool pkt_ctrl_tx_poll_retry(pkt_ctrl_tx_t *tx, uint32_t now_ms, pkt_frame_t *out_retry);

/* ---------- 2-Stage Auto-Link + Manual READY Binding FSM ---------- */

typedef struct {
    link_state_t state;
    uint8_t      node_id;
    uint8_t      session_id;
    uint16_t     local_nonce;
    uint16_t     peer_nonce;
    bool         peer_nonce_known;
    bool         local_ready;
    bool         peer_ready;
    uint32_t     last_rx_ms;
    uint32_t     last_hb_tx_ms;
    uint32_t     link_drop_count;
} link_peer_fsm_t;

void link_peer_init(link_peer_fsm_t *fsm, uint8_t local_node_id, uint16_t local_nonce);
void link_peer_set_local_ready(link_peer_fsm_t *fsm, bool ready);
void link_peer_on_heartbeat(link_peer_fsm_t *fsm,
                            const pkt_heartbeat_t *hb,
                            uint8_t rx_session_id,
                            uint32_t now_ms);
void link_peer_on_ready_ind(link_peer_fsm_t *fsm,
                            const pkt_ready_ind_t *ind,
                            uint32_t now_ms);
void link_peer_on_bind_grant(link_peer_fsm_t *fsm,
                             const pkt_bind_grant_t *grant,
                             uint8_t new_session_id,
                             uint32_t now_ms);
void link_peer_on_stream_rx(link_peer_fsm_t *fsm, uint8_t rx_session_id, uint32_t now_ms);
bool link_peer_try_hub_grant(link_peer_fsm_t *peer_i,
                             link_peer_fsm_t *peer_o,
                             bool force_bind,
                             uint8_t *io_next_session_id);
bool link_peer_tick(link_peer_fsm_t *fsm, uint32_t now_ms);

#endif /* COMMON_CORE_PKT_CODEC_H_ */
