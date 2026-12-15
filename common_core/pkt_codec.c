#include "pkt_codec.h"
#include "crc16.h"

#include <string.h>

static void write_u16_le(uint8_t *dst, uint16_t val)
{
    dst[0] = (uint8_t)(val & 0xFFU);
    dst[1] = (uint8_t)((val >> 8U) & 0xFFU);
}

static uint16_t read_u16_le(const uint8_t *src)
{
    return (uint16_t)((uint16_t)src[0] | ((uint16_t)src[1] << 8U));
}

void pkt_encode_frame(const pkt_frame_t *frame, uint8_t out_raw[PKT_FRAME_SIZE])
{
    uint16_t crc;

    out_raw[0] = PKT_SOF_0;
    out_raw[1] = PKT_SOF_1;
    out_raw[2] = (uint8_t)(((frame->qos & 0x01U) << 7U) | (frame->type & 0x7FU));
    out_raw[3] = frame->seq;
    out_raw[4] = frame->session_id;
    memcpy(&out_raw[5], frame->payload, PKT_PAYLOAD_SIZE);

    crc = core_crc16_ccitt(out_raw, PKT_FRAME_SIZE - PKT_CRC_SIZE);
    write_u16_le(&out_raw[12], crc);
}

bool pkt_decode_frame(const uint8_t raw[PKT_FRAME_SIZE], pkt_frame_t *out_frame)
{
    uint16_t expected_crc;
    uint16_t actual_crc;

    if (raw == NULL || out_frame == NULL) {
        return false;
    }
    if (raw[0] != PKT_SOF_0 || raw[1] != PKT_SOF_1) {
        return false;
    }

    expected_crc = core_crc16_ccitt(raw, PKT_FRAME_SIZE - PKT_CRC_SIZE);
    actual_crc = read_u16_le(&raw[12]);
    if (expected_crc != actual_crc) {
        return false;
    }

    out_frame->qos = (uint8_t)((raw[2] >> 7U) & 0x01U);
    out_frame->type = (uint8_t)(raw[2] & 0x7FU);
    out_frame->seq = raw[3];
    out_frame->session_id = raw[4];
    memcpy(out_frame->payload, &raw[5], PKT_PAYLOAD_SIZE);
    return true;
}

void pkt_parser_init(pkt_parser_t *p)
{
    if (p == NULL) {
        return;
    }
    memset(p, 0, sizeof(*p));
}

bool pkt_parser_push_byte(pkt_parser_t *p, uint8_t byte, pkt_frame_t *out_frame)
{
    uint8_t i;
    uint8_t shift;

    if (p == NULL || out_frame == NULL) {
        return false;
    }

    if (p->len == 0U) {
        if (byte == PKT_SOF_0) {
            p->buf[0] = byte;
            p->len = 1U;
        }
        return false;
    }

    if (p->len == 1U) {
        if (byte == PKT_SOF_1) {
            p->buf[1] = byte;
            p->len = 2U;
        } else if (byte == PKT_SOF_0) {
            p->buf[0] = PKT_SOF_0;
            p->len = 1U;
        } else {
            p->len = 0U;
        }
        return false;
    }

    p->buf[p->len++] = byte;
    if (p->len < PKT_FRAME_SIZE) {
        return false;
    }

    if (pkt_decode_frame(p->buf, out_frame)) {
        p->len = 0U;
        p->rx_ok_count++;
        return true;
    }

    /* CRC mismatch: slide buffer to next possible SOF so overlapping valid frames are never lost */
    p->crc_err_count++;
    shift = PKT_FRAME_SIZE;
    for (i = 1U; i < PKT_FRAME_SIZE; ++i) {
        if (p->buf[i] == PKT_SOF_0) {
            if ((i + 1U) < PKT_FRAME_SIZE) {
                if (p->buf[i + 1U] == PKT_SOF_1) {
                    shift = i;
                    break;
                }
            } else {
                shift = i;
                break;
            }
        }
    }

    if (shift < PKT_FRAME_SIZE) {
        uint8_t rem = (uint8_t)(PKT_FRAME_SIZE - shift);
        memmove(&p->buf[0], &p->buf[shift], rem);
        p->len = rem;
    } else {
        p->len = 0U;
    }
    return false;
}

/* ---------- 56-Bit (6 x 9-bit + 2-bit flags) Bitstream Packing ---------- */

static void pack_6x9_2(const uint16_t vals[6], uint8_t f0, uint8_t f1, uint8_t out[PKT_PAYLOAD_SIZE])
{
    uint64_t bits = 0ULL;
    uint32_t i;

    for (i = 0U; i < 6U; ++i) {
        bits |= ((uint64_t)(vals[i] & 0x1FFU)) << (i * 9U);
    }
    bits |= ((uint64_t)(f0 & 0x01U)) << 54U;
    bits |= ((uint64_t)(f1 & 0x01U)) << 55U;

    for (i = 0U; i < PKT_PAYLOAD_SIZE; ++i) {
        out[i] = (uint8_t)((bits >> (i * 8U)) & 0xFFULL);
    }
}

static void unpack_6x9_2(const uint8_t in[PKT_PAYLOAD_SIZE], uint16_t vals[6], uint8_t *f0, uint8_t *f1)
{
    uint64_t bits = 0ULL;
    uint32_t i;

    for (i = 0U; i < PKT_PAYLOAD_SIZE; ++i) {
        bits |= ((uint64_t)in[i]) << (i * 8U);
    }
    for (i = 0U; i < 6U; ++i) {
        vals[i] = (uint16_t)((bits >> (i * 9U)) & 0x1FFULL);
    }
    *f0 = (uint8_t)((bits >> 54U) & 0x01ULL);
    *f1 = (uint8_t)((bits >> 55U) & 0x01ULL);
}

void pkt_pack_sensor_6ch(const pkt_sensor_6ch_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    uint16_t codes[6];
    uint32_t i;

    for (i = 0U; i < 6U; ++i) {
        uint16_t d = in->dist_mm[i];
        if (d < PKT_SENSOR_MIN_MM || d > PKT_SENSOR_MAX_ENCODABLE_MM) {
            codes[i] = PKT_SENSOR_EMPTY_CODE;
        } else {
            codes[i] = (uint16_t)(d - PKT_SENSOR_MIN_MM);
        }
    }
    pack_6x9_2(codes, in->cal_active, in->diag_active, payload);
}

void pkt_unpack_sensor_6ch(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_sensor_6ch_t *out)
{
    uint16_t codes[6];
    uint32_t i;

    unpack_6x9_2(payload, codes, &out->cal_active, &out->diag_active);
    for (i = 0U; i < 6U; ++i) {
        if (codes[i] >= PKT_SENSOR_EMPTY_CODE) {
            out->dist_mm[i] = PKT_SENSOR_EMPTY_MM;
        } else {
            out->dist_mm[i] = (uint16_t)(PKT_SENSOR_MIN_MM + codes[i]);
        }
    }
}

void pkt_pack_servo_6ch(const pkt_servo_6ch_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    uint16_t codes[6];
    uint32_t i;

    for (i = 0U; i < 6U; ++i) {
        uint16_t p = in->pulse_us[i];
        uint16_t code;
        if (p < PKT_SERVO_MIN_US) {
            p = PKT_SERVO_MIN_US;
        } else if (p > PKT_SERVO_MAX_US) {
            p = PKT_SERVO_MAX_US;
        }
        code = (uint16_t)((p - PKT_SERVO_MIN_US + (PKT_SERVO_STEP_US / 2U)) / PKT_SERVO_STEP_US);
        if (code > PKT_SERVO_MAX_CODE) {
            code = PKT_SERVO_MAX_CODE;
        }
        codes[i] = code;
    }
    pack_6x9_2(codes, in->armed, in->wave_preset, payload);
}

void pkt_unpack_servo_6ch(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_servo_6ch_t *out)
{
    uint16_t codes[6];
    uint32_t i;

    unpack_6x9_2(payload, codes, &out->armed, &out->wave_preset);
    for (i = 0U; i < 6U; ++i) {
        uint16_t code = codes[i];
        uint16_t pulse;
        if (code > PKT_SERVO_MAX_CODE) {
            code = PKT_SERVO_MAX_CODE;
        }
        pulse = (uint16_t)(PKT_SERVO_MIN_US + code * PKT_SERVO_STEP_US);
        if (pulse < PKT_SERVO_MIN_US) {
            pulse = PKT_SERVO_MIN_US;
        } else if (pulse > PKT_SERVO_MAX_US) {
            pulse = PKT_SERVO_MAX_US;
        }
        out->pulse_us[i] = pulse;
    }
}

void pkt_pack_heartbeat(const pkt_heartbeat_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    payload[0] = in->node_id;
    payload[1] = in->state;
    write_u16_le(&payload[2], in->boot_nonce);
    payload[4] = in->rx_err_cnt;
    payload[5] = in->flags;
    payload[6] = 0U;
}

void pkt_unpack_heartbeat(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_heartbeat_t *out)
{
    out->node_id = payload[0];
    out->state = payload[1];
    out->boot_nonce = read_u16_le(&payload[2]);
    out->rx_err_cnt = payload[4];
    out->flags = payload[5];
}

void pkt_pack_ready_ind(const pkt_ready_ind_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    payload[0] = in->node_id;
    payload[1] = in->ready_armed;
    write_u16_le(&payload[2], in->boot_nonce);
    write_u16_le(&payload[4], in->ceiling_mm);
    payload[6] = 0U;
}

void pkt_unpack_ready_ind(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_ready_ind_t *out)
{
    out->node_id = payload[0];
    out->ready_armed = payload[1];
    out->boot_nonce = read_u16_le(&payload[2]);
    out->ceiling_mm = read_u16_le(&payload[4]);
}

void pkt_pack_bind_grant(const pkt_bind_grant_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    payload[0] = in->grant_flags;
    payload[1] = in->scale_mode;
    write_u16_le(&payload[2], in->hub_nonce);
    write_u16_le(&payload[4], in->ceiling_mm);
    payload[6] = 0U;
}

void pkt_unpack_bind_grant(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_bind_grant_t *out)
{
    out->grant_flags = payload[0];
    out->scale_mode = payload[1];
    out->hub_nonce = read_u16_le(&payload[2]);
    out->ceiling_mm = read_u16_le(&payload[4]);
}

void pkt_pack_mode_sync(const pkt_mode_sync_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    payload[0] = in->scale_mode;
    payload[1] = in->wave_preset;
    payload[2] = (uint8_t)in->octave_shift;
    write_u16_le(&payload[3], in->ceiling_mm);
    payload[5] = in->flags;
    payload[6] = 0U;
}

void pkt_unpack_mode_sync(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_mode_sync_t *out)
{
    out->scale_mode = payload[0];
    out->wave_preset = payload[1];
    out->octave_shift = (int8_t)payload[2];
    out->ceiling_mm = read_u16_le(&payload[3]);
    out->flags = payload[5];
}

void pkt_pack_ack(const pkt_ack_t *in, uint8_t payload[PKT_PAYLOAD_SIZE])
{
    payload[0] = in->acked_seq;
    payload[1] = in->acked_type;
    payload[2] = in->status;
    payload[3] = in->node_id;
    payload[4] = 0U;
    payload[5] = 0U;
    payload[6] = 0U;
}

void pkt_unpack_ack(const uint8_t payload[PKT_PAYLOAD_SIZE], pkt_ack_t *out)
{
    out->acked_seq = payload[0];
    out->acked_type = payload[1];
    out->status = payload[2];
    out->node_id = payload[3];
}

/* ---------- Control-QoS Retransmission Tracker ---------- */

void pkt_ctrl_tx_init(pkt_ctrl_tx_t *tx)
{
    if (tx == NULL) {
        return;
    }
    memset(tx, 0, sizeof(*tx));
}

void pkt_ctrl_tx_arm(pkt_ctrl_tx_t *tx, const pkt_frame_t *frame, uint32_t now_ms)
{
    if (tx == NULL || frame == NULL) {
        return;
    }
    tx->pending = true;
    tx->retries_left = PKT_CTRL_MAX_RETRIES;
    tx->last_tx_ms = now_ms;
    tx->frame = *frame;
}

bool pkt_ctrl_tx_on_ack(pkt_ctrl_tx_t *tx, uint8_t acked_seq, uint8_t acked_type)
{
    if (tx == NULL || !tx->pending) {
        return false;
    }
    if (tx->frame.seq == acked_seq && tx->frame.type == acked_type) {
        tx->pending = false;
        tx->retries_left = 0U;
        return true;
    }
    return false;
}

bool pkt_ctrl_tx_poll_retry(pkt_ctrl_tx_t *tx, uint32_t now_ms, pkt_frame_t *out_retry)
{
    if (tx == NULL || !tx->pending) {
        return false;
    }
    if ((uint32_t)(now_ms - tx->last_tx_ms) < PKT_CTRL_RETRY_MS) {
        return false;
    }
    if (tx->retries_left == 0U) {
        tx->pending = false;
        return false;
    }
    tx->retries_left--;
    tx->last_tx_ms = now_ms;
    if (out_retry != NULL) {
        *out_retry = tx->frame;
    }
    return true;
}

/* ---------- 2-Stage Auto-Link + Manual READY Binding FSM ---------- */

void link_peer_init(link_peer_fsm_t *fsm, uint8_t local_node_id, uint16_t local_nonce)
{
    if (fsm == NULL) {
        return;
    }
    memset(fsm, 0, sizeof(*fsm));
    fsm->state = LINK_STATE_BOOT;
    fsm->node_id = local_node_id;
    fsm->local_nonce = (local_nonce == 0U) ? 1U : local_nonce;
}

void link_peer_set_local_ready(link_peer_fsm_t *fsm, bool ready)
{
    if (fsm == NULL) {
        return;
    }
    fsm->local_ready = ready;
    if (ready && fsm->state == LINK_STATE_LINKED) {
        fsm->state = LINK_STATE_READY_WAIT;
    } else if (!ready && fsm->state == LINK_STATE_READY_WAIT) {
        fsm->state = LINK_STATE_LINKED;
    }
}

void link_peer_on_heartbeat(link_peer_fsm_t *fsm,
                            const pkt_heartbeat_t *hb,
                            uint8_t rx_session_id,
                            uint32_t now_ms)
{
    if (fsm == NULL || hb == NULL) {
        return;
    }

    fsm->last_rx_ms = now_ms;

    /* Detect peer reboot via boot_nonce change -> fail-closed reset to LINKED */
    if (fsm->peer_nonce_known && hb->boot_nonce != fsm->peer_nonce) {
        fsm->peer_nonce = hb->boot_nonce;
        fsm->session_id = 0U;
        fsm->peer_ready = false;
        fsm->local_ready = false;
        fsm->state = LINK_STATE_LINKED;
        return;
    }

    fsm->peer_nonce = hb->boot_nonce;
    fsm->peer_nonce_known = true;

    if (hb->state == (uint8_t)LINK_STATE_READY_WAIT) {
        fsm->peer_ready = true;
    }

    switch (fsm->state) {
    case LINK_STATE_BOOT:
        fsm->state = fsm->local_ready ? LINK_STATE_READY_WAIT : LINK_STATE_LINKED;
        break;
    case LINK_STATE_SAFE_HOLD:
        /* Auto-recover seamlessly if session_id still matches */
        if (fsm->session_id != 0U && rx_session_id == fsm->session_id) {
            fsm->state = LINK_STATE_BOUND_RUN;
        } else if (rx_session_id == 0U) {
            fsm->session_id = 0U;
            fsm->peer_ready = false;
            fsm->state = LINK_STATE_LINKED;
        }
        break;
    default:
        break;
    }
}

void link_peer_on_ready_ind(link_peer_fsm_t *fsm,
                            const pkt_ready_ind_t *ind,
                            uint32_t now_ms)
{
    if (fsm == NULL || ind == NULL) {
        return;
    }
    fsm->last_rx_ms = now_ms;
    fsm->peer_nonce = ind->boot_nonce;
    fsm->peer_nonce_known = true;
    fsm->peer_ready = (ind->ready_armed != 0U);

    if (fsm->state == LINK_STATE_BOOT || fsm->state == LINK_STATE_LINKED) {
        fsm->state = fsm->peer_ready ? LINK_STATE_READY_WAIT : LINK_STATE_LINKED;
    } else if (fsm->state == LINK_STATE_READY_WAIT && !fsm->peer_ready) {
        fsm->state = LINK_STATE_LINKED;
    }
}

void link_peer_on_bind_grant(link_peer_fsm_t *fsm,
                             const pkt_bind_grant_t *grant,
                             uint8_t new_session_id,
                             uint32_t now_ms)
{
    if (fsm == NULL || grant == NULL || new_session_id == 0U) {
        return;
    }
    fsm->last_rx_ms = now_ms;
    fsm->peer_nonce = grant->hub_nonce;
    fsm->peer_nonce_known = true;
    fsm->session_id = new_session_id;
    fsm->state = LINK_STATE_BOUND_RUN;
}

void link_peer_on_stream_rx(link_peer_fsm_t *fsm, uint8_t rx_session_id, uint32_t now_ms)
{
    if (fsm == NULL) {
        return;
    }
    fsm->last_rx_ms = now_ms;
    if (fsm->state == LINK_STATE_SAFE_HOLD && fsm->session_id != 0U && rx_session_id == fsm->session_id) {
        fsm->state = LINK_STATE_BOUND_RUN;
    }
}

bool link_peer_try_hub_grant(link_peer_fsm_t *peer_i,
                             link_peer_fsm_t *peer_o,
                             bool force_bind,
                             uint8_t *io_next_session_id)
{
    bool i_linked;
    bool o_linked;
    bool ready_to_bind;
    uint8_t sid;

    if (peer_i == NULL || peer_o == NULL || io_next_session_id == NULL) {
        return false;
    }

    i_linked = (peer_i->state == LINK_STATE_LINKED ||
                peer_i->state == LINK_STATE_READY_WAIT ||
                peer_i->state == LINK_STATE_BOUND_RUN);
    o_linked = (peer_o->state == LINK_STATE_LINKED ||
                peer_o->state == LINK_STATE_READY_WAIT ||
                peer_o->state == LINK_STATE_BOUND_RUN);

    if (!i_linked || !o_linked) {
        return false;
    }

    ready_to_bind = force_bind || (peer_i->peer_ready && peer_o->peer_ready);
    if (!ready_to_bind) {
        return false;
    }

    sid = *io_next_session_id;
    if (sid == 0U || sid >= 255U) {
        sid = 1U;
    }
    *io_next_session_id = (sid >= 254U) ? 1U : (uint8_t)(sid + 1U);

    peer_i->session_id = sid;
    peer_o->session_id = sid;
    peer_i->state = LINK_STATE_BOUND_RUN;
    peer_o->state = LINK_STATE_BOUND_RUN;
    return true;
}

bool link_peer_tick(link_peer_fsm_t *fsm, uint32_t now_ms)
{
    bool entered_safe = false;

    if (fsm == NULL) {
        return false;
    }

    if (fsm->state != LINK_STATE_BOOT) {
        if ((uint32_t)(now_ms - fsm->last_rx_ms) >= PKT_WATCHDOG_TIMEOUT_MS) {
            if (fsm->state == LINK_STATE_BOUND_RUN) {
                fsm->state = LINK_STATE_SAFE_HOLD;
                fsm->link_drop_count++;
                entered_safe = true;
            } else if (fsm->state == LINK_STATE_LINKED || fsm->state == LINK_STATE_READY_WAIT) {
                fsm->state = LINK_STATE_BOOT;
                fsm->peer_ready = false;
                fsm->link_drop_count++;
            }
        }
    }
    return entered_safe;
}
