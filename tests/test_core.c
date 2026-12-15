#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "crc16.h"
#include "pkt_codec.h"
#include "theremin_core.h"

static void test_crc16_vector(void)
{
    /* Standard CRC-16/CCITT-FALSE check value for "123456789" is 0x29B1 */
    const uint8_t msg[9] = { '1','2','3','4','5','6','7','8','9' };
    uint16_t crc = core_crc16_ccitt(msg, 9U);
    assert(crc == 0x29B1U);
}

static void test_packet_codec_and_resync(void)
{
    pkt_frame_t tx = {0};
    pkt_frame_t rx = {0};
    uint8_t raw[PKT_FRAME_SIZE];
    pkt_parser_t parser;
    size_t i;

    /* 9-bit x 6 sensor pack/unpack accuracy (1 mm exact) */
    pkt_sensor_6ch_t s_in = { { 50U, 123U, 250U, 449U, 560U, 600U }, 1U, 0U };
    pkt_sensor_6ch_t s_out = {0};
    tx.qos = PKT_QOS_STREAM;
    tx.type = PKT_TYPE_SENSOR_6CH;
    tx.seq = 42U;
    tx.session_id = 7U;
    pkt_pack_sensor_6ch(&s_in, tx.payload);
    pkt_encode_frame(&tx, raw);
    assert(pkt_decode_frame(raw, &rx));
    assert(rx.qos == PKT_QOS_STREAM && rx.type == PKT_TYPE_SENSOR_6CH && rx.seq == 42U && rx.session_id == 7U);
    pkt_unpack_sensor_6ch(rx.payload, &s_out);
    for (i = 0U; i < 6U; ++i) {
        assert(s_out.dist_mm[i] == s_in.dist_mm[i]);
    }
    assert(s_out.cal_active == 1U && s_out.diag_active == 0U);

    /* 9-bit x 6 servo pack/unpack accuracy (<= 2 us rounding error, [600, 2400] clamped) */
    pkt_servo_6ch_t v_in = { { 500U, 600U, 1500U, 1984U, 2400U, 3000U }, 1U, 1U };
    pkt_servo_6ch_t v_out = {0};
    pkt_pack_servo_6ch(&v_in, tx.payload);
    pkt_unpack_servo_6ch(tx.payload, &v_out);
    assert(v_out.pulse_us[0] == 600U);
    assert(v_out.pulse_us[1] == 600U);
    assert(v_out.pulse_us[2] == 1500U);
    assert(v_out.pulse_us[3] == 1984U);
    assert(v_out.pulse_us[4] == 2400U);
    assert(v_out.pulse_us[5] == 2400U);
    assert(v_out.armed == 1U && v_out.wave_preset == 1U);

    /* Bit-flip rejection: every single bit flip must fail CRC16 (0% corrupted pass-through) */
    for (i = 0U; i < PKT_FRAME_SIZE; ++i) {
        uint8_t bad[PKT_FRAME_SIZE];
        memcpy(bad, raw, PKT_FRAME_SIZE);
        bad[i] ^= 0x04U;
        assert(!pkt_decode_frame(bad, &rx));
    }

    /* Noisy streaming parser: false SOF (0xAA 0x55) followed immediately by valid frame */
    pkt_parser_init(&parser);
    {
        uint8_t stream[4 + PKT_FRAME_SIZE];
        bool got = false;
        stream[0] = 0x13U;
        stream[1] = 0xAAU;
        stream[2] = 0x55U;
        stream[3] = 0xFFU;
        memcpy(&stream[4], raw, PKT_FRAME_SIZE);
        for (i = 0U; i < sizeof(stream); ++i) {
            if (pkt_parser_push_byte(&parser, stream[i], &rx)) {
                got = true;
            }
        }
        assert(got);
        assert(parser.rx_ok_count == 1U);
        assert(parser.crc_err_count >= 1U);
    }
}

static void test_binding_fsm_and_watchdog(void)
{
    link_peer_fsm_t hub_i, hub_o;
    uint8_t next_sid = 1U;
    pkt_heartbeat_t hb_i = { 2U, LINK_STATE_BOOT, 0x1111U, 0U, 0U };
    pkt_heartbeat_t hb_o = { 3U, LINK_STATE_BOOT, 0x2222U, 0U, 0U };
    pkt_ready_ind_t rdy_i = { 2U, 1U, 0x1111U, 550U };
    pkt_ready_ind_t rdy_o = { 3U, 1U, 0x2222U, 550U };

    link_peer_init(&hub_i, 1U, 0xAAAAU);
    link_peer_init(&hub_o, 1U, 0xAAAAU);

    link_peer_on_heartbeat(&hub_i, &hb_i, 0U, 100U);
    link_peer_on_heartbeat(&hub_o, &hb_o, 0U, 100U);
    assert(hub_i.state == LINK_STATE_LINKED && hub_o.state == LINK_STATE_LINKED);

    /* Not ready yet -> grant must be refused unless force_bind */
    assert(!link_peer_try_hub_grant(&hub_i, &hub_o, false, &next_sid));

    link_peer_on_ready_ind(&hub_i, &rdy_i, 150U);
    link_peer_on_ready_ind(&hub_o, &rdy_o, 150U);
    assert(link_peer_try_hub_grant(&hub_i, &hub_o, false, &next_sid));
    assert(hub_i.state == LINK_STATE_BOUND_RUN && hub_o.state == LINK_STATE_BOUND_RUN);
    assert(hub_i.session_id == 1U && hub_o.session_id == 1U);

    /* 300 ms heartbeat loss -> Fail-Closed SAFE_HOLD */
    assert(!link_peer_tick(&hub_i, 400U));
    assert(link_peer_tick(&hub_i, 450U));
    assert(hub_i.state == LINK_STATE_SAFE_HOLD);

    /* Reconnect with same session_id -> auto-recover to BOUND_RUN */
    link_peer_on_heartbeat(&hub_i, &hb_i, 1U, 500U);
    assert(hub_i.state == LINK_STATE_BOUND_RUN);

    /* Peer reboot (boot_nonce changes) -> reset cleanly to LINKED */
    hb_i.boot_nonce = 0x3333U;
    link_peer_on_heartbeat(&hub_i, &hb_i, 1U, 550U);
    assert(hub_i.state == LINK_STATE_LINKED && hub_i.session_id == 0U);
}

static void test_c3_lead_cluster_hijack_and_two_hand_split(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    int t;
    int8_t steady_bin = -1;

    cfg.enable_c3_lead_guard = true;
    theremin_core_init(&st, &cfg);

    /* 1-hand steady hover on ch 1-2 at 200 mm, with 2-frame far ghost on ch 5 at 350 mm */
    for (t = 0; t < 20; ++t) {
        float raw[6] = { 600.0f, 200.0f, 225.0f, 600.0f, 600.0f, 600.0f };
        if (t == 10 || t == 11) {
            raw[5] = 350.0f; /* Inject 2-frame outer ghost that used to hijack C3 */
        }
        theremin_core_step(&st, raw, true, &out);
        if (t >= 4) {
            if (steady_bin < 0) {
                steady_bin = out.lead_bin;
            }
            assert(out.lead_bin == steady_bin);
            assert(out.active_hands == 1U);
            assert(out.voices_hz[0] > 0U && out.voices_hz[1] > 0U && out.voices_hz[2] > 0U);
        }
    }

    /* Now introduce genuine 2nd hand on ch 4-5 for >= 5 frames -> confirmed 2-hand split */
    for (t = 0; t < 8; ++t) {
        float raw[6] = { 180.0f, 210.0f, 600.0f, 600.0f, 260.0f, 285.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    assert(out.active_hands == 2U);
    assert(out.bass_bin >= 0 && out.lead_bin >= 0);
    assert(out.voices_hz[0] < out.voices_hz[2]); /* Bass voice lower than lead melody */
}

static void test_fail_closed_and_nan_fuzz(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    float nan_val = 0.0f / 0.0f;
    float inf_val = 1.0f / 0.0f;
    float bad[6] = { nan_val, inf_val, -inf_val, -50.0f, 99999.0f, 150.0f };
    int i, t;

    theremin_core_init(&st, &cfg);
    theremin_core_step(&st, bad, true, &out);
    for (i = 0; i < 6; ++i) {
        assert(isfinite(out.servo_us[i]));
        assert(out.servo_us[i] >= 600.0f && out.servo_us[i] <= 2400.0f);
    }

    /* Fail-closed when armed == false: immediate mute + smooth slew back to 1500 us */
    for (t = 0; t < 40; ++t) {
        float prev[6];
        memcpy(prev, out.servo_us, sizeof(prev));
        theremin_core_step(&st, bad, false, &out);
        assert(out.voices_hz[0] == 0U && out.voices_hz[1] == 0U && out.voices_hz[2] == 0U);
        for (i = 0; i < 6; ++i) {
            assert(fabsf(out.servo_us[i] - prev[i]) <= CORE_MAX_SLEW_US + 1e-3f);
            assert(out.servo_us[i] >= 600.0f && out.servo_us[i] <= 2400.0f);
        }
    }
    for (i = 0; i < 6; ++i) {
        assert(fabsf(out.servo_us[i] - CORE_SERVO_MID_US) < 1.0f);
    }

    /* Dot-matrix renderer produces non-zero pattern in BOUND_RUN and SAFE_HOLD */
    {
        uint8_t cols[24];
        theremin_render_dot24x8(&out, LINK_STATE_SAFE_HOLD, 250U, false, cols);
        assert(cols[0] != 0U);
        theremin_render_dot24x8(&out, LINK_STATE_BOUND_RUN, 500U, true, cols);
        assert(cols[0] != 0U || cols[6] != 0U);
    }
}

int main(void)
{
    test_crc16_vector();
    test_packet_codec_and_resync();
    test_binding_fsm_and_watchdog();
    test_c3_lead_cluster_hijack_and_two_hand_split();
    test_fail_closed_and_nan_fuzz();
    printf("[test_core] ALL TESTS PASSED\n");
    return 0;
}
