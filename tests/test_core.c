#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "crc16.h"
#include "pkt_codec.h"
#include "theremin_core.h"
/* Makefile compiles test_core with CORE_SRCS only; pull ui_view.c directly for ui_btn_inject test */
#include "ui_view.c"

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

static void test_horizontal_sweep_and_super_resolution(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    int t;
    uint16_t prev_hz = 0U;

    /* 1. Continuous GLIDE mode: left -> right sweep monotonically increases pitch */
    cfg.scale_mode = SCALE_MODE_CHROMATIC_GLIDE;
    cfg.octave_shift = 0;
    theremin_core_init(&st, &cfg);

    {
        /* Hand sweeping across CH0..CH5 with realistic 2-3 sensor beam overlap */
        const float positions[9][6] = {
            { 180.0f, 240.0f, 600.0f, 600.0f, 600.0f, 600.0f }, /* near CH0 */
            { 190.0f, 195.0f, 260.0f, 600.0f, 600.0f, 600.0f }, /* between CH0-CH1 */
            { 230.0f, 180.0f, 230.0f, 600.0f, 600.0f, 600.0f }, /* CH1 */
            { 600.0f, 195.0f, 190.0f, 250.0f, 600.0f, 600.0f }, /* between CH1-CH2 */
            { 600.0f, 230.0f, 180.0f, 230.0f, 600.0f, 600.0f }, /* CH2 */
            { 600.0f, 600.0f, 195.0f, 190.0f, 250.0f, 600.0f }, /* between CH2-CH3 */
            { 600.0f, 600.0f, 230.0f, 180.0f, 230.0f, 600.0f }, /* CH3 */
            { 600.0f, 600.0f, 600.0f, 230.0f, 180.0f, 230.0f }, /* CH4 */
            { 600.0f, 600.0f, 600.0f, 600.0f, 240.0f, 180.0f }  /* near CH5 */
        };
        float prev_x = -1.0f;
        int p;
        for (p = 0; p < 9; ++p) {
            for (t = 0; t < 35; ++t) {
                theremin_core_step(&st, positions[p], true, &out);
            }
            assert(out.active_hands == 1U);
            assert(out.hand[0].x_pos > prev_x + 0.05f);
            assert(out.voices_hz[0] > prev_hz);
            assert(out.voices_hz[1] == out.voices_hz[0] && out.voices_hz[2] == out.voices_hz[0]);
            assert(strcmp(out.note_name, "GLD") == 0);
            prev_x = out.hand[0].x_pos;
            prev_hz = out.voices_hz[0];
        }
    }

    /* 2. Sub-channel super-resolution between CH1 and CH2 */
    {
        float left_bias[6]  = { 600.0f, 185.0f, 235.0f, 600.0f, 600.0f, 600.0f };
        float mid_split[6]  = { 600.0f, 200.0f, 200.0f, 600.0f, 600.0f, 600.0f };
        float right_bias[6] = { 600.0f, 235.0f, 185.0f, 600.0f, 600.0f, 600.0f };
        float x_l, x_m, x_r;

        theremin_core_init(&st, &cfg);
        for (t = 0; t < 30; ++t) { theremin_core_step(&st, left_bias, true, &out); }
        x_l = out.hand[0].x_pos;
        for (t = 0; t < 30; ++t) { theremin_core_step(&st, mid_split, true, &out); }
        x_m = out.hand[0].x_pos;
        for (t = 0; t < 30; ++t) { theremin_core_step(&st, right_bias, true, &out); }
        x_r = out.hand[0].x_pos;
        assert(x_l > 0.93f && x_l < 1.47f);
        assert(fabsf(x_m - 1.469f) < 0.08f);
        assert(x_r > 1.47f && x_r < 2.05f);
    }

    /* 3. Scale modes (PENTATONIC and C_MAJOR): left -> right ascends monotonically */
    {
        scale_mode_t modes[2] = { SCALE_MODE_PENTATONIC, SCALE_MODE_C_MAJOR };
        int m;
        for (m = 0; m < 2; ++m) {
            uint16_t hz_left, hz_mid, hz_right;
            float raw_l[6] = { 180.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
            float raw_m[6] = { 600.0f, 600.0f, 180.0f, 180.0f, 600.0f, 600.0f };
            float raw_r[6] = { 600.0f, 600.0f, 600.0f, 600.0f, 600.0f, 180.0f };

            cfg.scale_mode = modes[m];
            theremin_core_init(&st, &cfg);
            for (t = 0; t < 30; ++t) { theremin_core_step(&st, raw_l, true, &out); }
            hz_left = out.voices_hz[0];
            assert(out.lead_bin == 0);

            for (t = 0; t < 60; ++t) { theremin_core_step(&st, raw_m, true, &out); }
            hz_mid = out.voices_hz[0];
            assert(out.lead_bin >= 4 && out.lead_bin <= 6);

            for (t = 0; t < 60; ++t) { theremin_core_step(&st, raw_r, true, &out); }
            hz_right = out.voices_hz[0];
            assert(out.lead_bin == 10);

            assert(hz_left > 0U && hz_left < hz_mid && hz_mid < hz_right);
        }
    }
}

static void test_direct_hand_height_wave_and_no_saturation(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    int t;
    float eta_low, eta_mid, eta_high;
    float srv_low, srv_mid, srv_high;
    uint32_t duty_low, duty_mid, duty_high;
    uint8_t cols_mid[24], cols_high[24];
    int bits_mid = 0, bits_high = 0;
    int c, b;

    theremin_core_init(&st, &cfg);

    /* Low hand (80 mm) -> low ripple */
    for (t = 0; t < 60; ++t) {
        float raw[6] = { 600.0f, 600.0f, 80.0f, 80.0f, 600.0f, 600.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    eta_low = out.eta[2];
    srv_low = out.servo_us[2];
    duty_low = (uint32_t)out.voices_duty_pm[0] + out.voices_duty_pm[1] + out.voices_duty_pm[2];
    assert(out.voices_duty_pm[0] <= 500U && out.voices_duty_pm[1] <= 500U && out.voices_duty_pm[2] <= 500U);

    /* Mid hand (220 mm) -> mid wave (must NOT saturate dot matrix!) */
    for (t = 0; t < 60; ++t) {
        float raw[6] = { 600.0f, 600.0f, 220.0f, 220.0f, 600.0f, 600.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    eta_mid = out.eta[2];
    srv_mid = out.servo_us[2];
    duty_mid = (uint32_t)out.voices_duty_pm[0] + out.voices_duty_pm[1] + out.voices_duty_pm[2];
    theremin_render_dot24x8(&out, LINK_STATE_BOUND_RUN, 0U, false, cols_mid);

    /* High hand (410 mm) -> high wave (hand UP -> wave UP) */
    for (t = 0; t < 60; ++t) {
        float raw[6] = { 600.0f, 600.0f, 410.0f, 410.0f, 600.0f, 600.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    eta_high = out.eta[2];
    srv_high = out.servo_us[2];
    duty_high = (uint32_t)out.voices_duty_pm[0] + out.voices_duty_pm[1] + out.voices_duty_pm[2];
    assert(out.voices_duty_pm[0] <= 500U && out.voices_duty_pm[1] <= 500U && out.voices_duty_pm[2] <= 500U);
    assert(duty_low > 0U && duty_low < duty_mid && duty_mid < duty_high);
    theremin_render_dot24x8(&out, LINK_STATE_BOUND_RUN, 0U, false, cols_high);

    assert(eta_low > 0.05f && eta_low < eta_mid && eta_mid < eta_high);
#if (CORE_SERVO_INVERT == 1U)
    assert(srv_low <= 1960.0f && srv_high >= 610.0f && srv_high < 700.0f);
    assert(srv_low > srv_mid && srv_mid > srv_high);
#else
    assert(srv_low >= 610.0f && srv_high <= 1960.0f && srv_high > 1850.0f);
    assert(srv_low < srv_mid && srv_mid < srv_high);
#endif

    for (c = 0; c < 24; ++c) {
        for (b = 0; b < 8; ++b) {
            if ((cols_mid[c] & (1U << b)) != 0U) { bits_mid++; }
            if ((cols_high[c] & (1U << b)) != 0U) { bits_high++; }
        }
    }
    assert(bits_high > bits_mid + 12); /* Proves 22 cm does NOT saturate top row */

    /* Hand leaves -> wave decays back to calm; servos rest safely off 600/2400 us end-stops */
    for (t = 0; t < 60; ++t) {
        float empty[6] = { 600.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st, empty, true, &out);
    }
    assert(out.active_hands == 0U);
    assert(out.voices_hz[0] == 0U);
    assert(out.eta[2] < 0.05f);
#if (CORE_SERVO_INVERT == 1U)
    assert(out.servo_us[2] >= 1880.0f && out.servo_us[2] <= 1970.0f);
#else
    assert(out.servo_us[2] >= 605.0f && out.servo_us[2] <= 700.0f);
#endif

    /* Verify CORE_SERVO_FLIP_LR: hand on CH0 (left) lifts physical servo 5 (left) far more than servo 0 */
    for (t = 0; t < 60; ++t) {
        float left_hand[6] = { 320.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st, left_hand, true, &out);
    }
    assert(out.eta[0] > out.eta[5] + 0.4f);
#if (CORE_SERVO_FLIP_LR == 1U)
#if (CORE_SERVO_INVERT == 1U)
    assert(out.servo_us[5] < out.servo_us[0] - 500.0f);
#else
    assert(out.servo_us[5] > out.servo_us[0] + 500.0f);
#endif
#endif
}

static void test_spike_gate_and_dropout_bridging(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    int t;
    uint16_t steady_hz;

    theremin_core_init(&st, &cfg);

    /* Isolated 1-frame spike from empty must NOT trigger audio */
    {
        float spk[6]   = { 600.0f, 150.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        float empty[6] = { 600.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st, spk, true, &out);
        assert(out.active_hands == 0U && out.voices_hz[0] == 0U);
        theremin_core_step(&st, empty, true, &out);
        assert(out.active_hands == 0U && out.voices_hz[0] == 0U);
    }

    /* Steady hand on CH1-CH2 at 220 mm */
    for (t = 0; t < 10; ++t) {
        float raw[6] = { 600.0f, 220.0f, 240.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    assert(out.active_hands == 1U && out.voices_hz[0] > 0U);
    steady_hz = out.voices_hz[0];

    /* Isolated 1-frame far spike on CH5 + in-flight spike on CH1 must NOT hijack pitch */
    {
        float raw_spike[6] = { 600.0f, 70.0f, 240.0f, 600.0f, 600.0f, 100.0f };
        float raw_ok[6]    = { 600.0f, 220.0f, 240.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st, raw_spike, true, &out);
        assert(out.active_hands == 1U);
        assert(abs((int)out.voices_hz[0] - (int)steady_hz) <= 10);
        theremin_core_step(&st, raw_ok, true, &out);
        assert(abs((int)out.voices_hz[0] - (int)steady_hz) <= 10);
    }

    /* Neighbor 2-frame dropout must NOT cause large pitch jump */
    {
        float drop_ch1[6] = { 600.0f, 600.0f, 240.0f, 600.0f, 600.0f, 600.0f };
        for (t = 0; t < 2; ++t) {
            theremin_core_step(&st, drop_ch1, true, &out);
            assert(out.active_hands == 1U);
            assert(abs((int)out.voices_hz[0] - (int)steady_hz) <= 35);
        }
        for (t = 0; t < 4; ++t) {
            float raw_ok[6] = { 600.0f, 220.0f, 240.0f, 600.0f, 600.0f, 600.0f };
            theremin_core_step(&st, raw_ok, true, &out);
        }
    }

    /* 4-frame (80 ms) dropout bridged gracefully; 5th empty frame (100 ms) releases cleanly */
    {
        float empty[6] = { 600.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        for (t = 0; t < 4; ++t) {
            theremin_core_step(&st, empty, true, &out);
            assert(out.active_hands == 1U && out.voices_hz[0] > 0U);
        }
        theremin_core_step(&st, empty, true, &out);
        assert(out.active_hands == 0U && out.voices_hz[0] == 0U);
    }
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
        assert(out.voices_duty_pm[0] == 0U && out.voices_duty_pm[1] == 0U && out.voices_duty_pm[2] == 0U);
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

static void test_ui_btn_inject(void)
{
    ui_btn_tracker_t btn;

    ui_btn_init(&btn);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);

    /* Inject SHORT -> pops SHORT once, then NONE */
    ui_btn_inject(&btn, UI_BTN_EVT_SHORT);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_SHORT);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);

    /* Inject LONG_PRESS -> pops LONG_PRESS once, then NONE */
    ui_btn_inject(&btn, UI_BTN_EVT_LONG_PRESS);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_LONG_PRESS);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);

    /* NULL pointer and UI_BTN_EVT_NONE are safe no-ops */
    ui_btn_inject(NULL, UI_BTN_EVT_SHORT);
    ui_btn_inject(NULL, UI_BTN_EVT_NONE);
    ui_btn_inject(&btn, UI_BTN_EVT_NONE);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);

    ui_btn_inject(&btn, UI_BTN_EVT_SHORT);
    ui_btn_inject(&btn, UI_BTN_EVT_NONE);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_SHORT);
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);
}

static void test_huber_map_gn_localization_and_fallback(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    int t;
    float x_before;

    theremin_core_init(&st, &cfg);

    /* Symmetric 2-sensor palm centered between CH2 (162mm) and CH3 (248mm) at z=200mm -> x_pos ~ 2.531 */
    for (t = 0; t < 20; ++t) {
        float raw[6] = { 600.0f, 211.0f, 200.0f, 200.0f, 211.0f, 600.0f };
        theremin_core_step(&st, raw, true, &out);
    }
    assert(out.active_hands == 1U);
    assert(fabsf(out.hand[0].x_pos - 2.531f) < 0.15f);
    assert(fabsf(out.hand[0].d_min_mm - 200.0f) < 12.0f);
    x_before = out.hand[0].x_pos;

    /* Transient 4-frame (80 ms) edge-sensor dropout must NOT cause centroid snap */
    for (t = 0; t < 4; ++t) {
        float drop[6] = { 600.0f, 600.0f, 200.0f, 200.0f, 211.0f, 600.0f };
        theremin_core_step(&st, drop, true, &out);
    }
    assert(out.active_hands == 1U);
    assert(fabsf(out.hand[0].x_pos - x_before) < 0.25f);
}

static void test_oblique_echo_and_deadzone_coasting(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st_single;
    theremin_state_t st_oblique;
    theremin_state_t st_coast;
    theremin_out_t out;
    float x_single;
    float x_oblique;
    float x_before_coast;
    int t;

    /* 1. Oblique neighbor echo (+75 mm) must pull midpoint localization toward neighbor */
    theremin_core_init(&st_single, &cfg);
    theremin_core_init(&st_oblique, &cfg);
    for (t = 0; t < 20; ++t) {
        float raw_single[6]  = { 600.0f, 200.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        float raw_oblique[6] = { 600.0f, 200.0f, 275.0f, 600.0f, 600.0f, 600.0f };
        theremin_core_step(&st_single, raw_single, true, &out);
        x_single = out.hand[0].x_pos;
        theremin_core_step(&st_oblique, raw_oblique, true, &out);
        x_oblique = out.hand[0].x_pos;
    }
    assert(out.active_hands == 1U);
    assert(x_oblique > x_single + 0.05f);

    /* 2. Dead-zone coasting bridges 2-frame empty gap during horizontal sweep */
    theremin_core_init(&st_coast, &cfg);
    {
        float p0[6]    = { 180.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        float p1[6]    = { 600.0f, 180.0f, 600.0f, 600.0f, 600.0f, 600.0f };
        float p2[6]    = { 600.0f, 600.0f, 180.0f, 600.0f, 600.0f, 600.0f };
        float empty[6] = { 600.0f, 600.0f, 600.0f, 600.0f, 600.0f, 600.0f };

        for (t = 0; t < 4; ++t) { theremin_core_step(&st_coast, p0, true, &out); }
        for (t = 0; t < 4; ++t) { theremin_core_step(&st_coast, p1, true, &out); }
        for (t = 0; t < 4; ++t) { theremin_core_step(&st_coast, p2, true, &out); }
        assert(out.active_hands == 1U);
        assert(st_coast.map_vx_mms > 150.0f);

        /* First 4 empty frames are bridged by per-channel miss_streak; next 2 trigger coasting */
        for (t = 0; t < (int)(CORE_MISS_BRIDGE_FRAMES - 1U); ++t) {
            theremin_core_step(&st_coast, empty, true, &out);
            assert(out.active_hands == 1U && out.voices_hz[0] > 0U);
        }
        x_before_coast = out.hand[0].x_pos;

        /* 2-frame dead-zone coasting gap: remains active and advances horizontally */
        for (t = 0; t < 2; ++t) {
            theremin_core_step(&st_coast, empty, true, &out);
            assert(out.active_hands == 1U && out.voices_hz[0] > 0U);
            assert(st_coast.coast_frames == (uint8_t)(t + 1));
        }
        assert(out.hand[0].x_pos > x_before_coast);

        /* Immediately silences and resets coast_frames when !armed */
        theremin_core_step(&st_coast, empty, false, &out);
        assert(out.active_hands == 0U && out.voices_hz[0] == 0U);
        assert(st_coast.coast_frames == 0U);
    }
}

int main(void)
{
    test_crc16_vector();
    test_packet_codec_and_resync();
    test_binding_fsm_and_watchdog();
    test_horizontal_sweep_and_super_resolution();
    test_direct_hand_height_wave_and_no_saturation();
    test_spike_gate_and_dropout_bridging();
    test_fail_closed_and_nan_fuzz();
    test_ui_btn_inject();
    test_huber_map_gn_localization_and_fallback();
    test_oblique_echo_and_deadzone_coasting();
    printf("[test_core] ALL TESTS PASSED\n");
    return 0;
}
