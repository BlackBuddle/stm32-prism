#include "stm2_o_app.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "hal_board.h"
#include "hal_lcd_nb.h"
#include "pinmap_3node.h"
#include "pkt_codec.h"
#include "ui_view.h"

hal_uart_link_t g_link_hub;

static TIM_HandleTypeDef s_htim3_srv;
static TIM_HandleTypeDef s_htim4_srv;

static link_peer_fsm_t   s_peer_hub;
static pkt_ctrl_tx_t     s_ctrl_tx;
static uint8_t           s_seq = 0U;
static uint32_t          s_last_hb_ms = 0U;
static uint32_t          s_last_20ms = 0U;

static uint16_t          s_target_us[SERVO_NUM_CHANNELS];
static uint16_t          s_current_us[SERVO_NUM_CHANNELS];
static bool              s_pwm_started[SERVO_NUM_CHANNELS];
static bool              s_softstart_active = false;
static uint32_t          s_softstart_t0_ms = 0U;
static wave_preset_t     s_wave_preset = WAVE_PRESET_STANDARD;

static ui_lcd_ctx_t      s_lcd;
static bool              s_diag_mode = false;
static uint8_t           s_diag_pattern = 0U; /* 0=ALL-WAVE, 1=ALL-MID, 2=MANUAL */
static uint8_t           s_diag_sel_ch = 0U;  /* 0..5 */
static uint16_t          s_diag_manual_us[SERVO_NUM_CHANNELS];
static uint32_t          s_last_diag_log_ms = 0U;
static hal_cmd_line_t    s_cmd_line;
static bool              s_force_stat = false;
static uint32_t          s_last_stat_ms = 0U;

static TIM_HandleTypeDef *srv_htim(uint8_t idx)
{
    return (idx < 4U) ? &s_htim3_srv : &s_htim4_srv;
}

static uint32_t srv_tim_ch(uint8_t idx)
{
    switch (idx) {
    case 0U: return TIM_CHANNEL_1;
    case 1U: return TIM_CHANNEL_2;
    case 2U: return TIM_CHANNEL_3;
    case 3U: return TIM_CHANNEL_4;
    case 4U: return TIM_CHANNEL_1;
    case 5U: return TIM_CHANNEL_2;
    default: return TIM_CHANNEL_1;
    }
}

static uint16_t clamp_servo_u16(uint16_t us)
{
    if (us < SERVO_PULSE_MIN_US) {
        return SERVO_PULSE_MIN_US;
    }
    if (us > SERVO_PULSE_MAX_US) {
        return SERVO_PULSE_MAX_US;
    }
    return us;
}

static void servo_hw_init(void)
{
    GPIO_InitTypeDef gpio = {0};
    TIM_OC_InitTypeDef oc = {0};
    uint8_t i;

    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_TIM3_CLK_ENABLE();
    __HAL_RCC_TIM4_CLK_ENABLE();

    /* SERVO 1..4: PC6..PC9 -> TIM3_CH1..4 */
    gpio.Pin       = SRV_0_PIN | SRV_1_PIN | SRV_2_PIN | SRV_3_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_NOPULL;
    gpio.Speed     = GPIO_SPEED_FREQ_HIGH;
    gpio.Alternate = SRV_TIM3_AF;
    HAL_GPIO_Init(SRV_TIM3_PORT, &gpio);

    /* SERVO 5..6: PB6..PB7 -> TIM4_CH1..2 */
    gpio.Pin       = SRV_4_PIN | SRV_5_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_NOPULL;
    gpio.Speed     = GPIO_SPEED_FREQ_HIGH;
    gpio.Alternate = SRV_TIM4_AF;
    HAL_GPIO_Init(SRV_TIM4_PORT, &gpio);

    /* TIM3: 50 Hz (PSC=99 -> 1 us tick, ARR=19999 -> 20 ms period) */
    s_htim3_srv.Instance               = TIM3;
    s_htim3_srv.Init.Prescaler         = SERVO_PWM_PSC;
    s_htim3_srv.Init.CounterMode       = TIM_COUNTERMODE_UP;
    s_htim3_srv.Init.Period            = SERVO_PWM_ARR;
    s_htim3_srv.Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    s_htim3_srv.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
    if (HAL_TIM_PWM_Init(&s_htim3_srv) != HAL_OK) {
        hal_board_error_handler();
    }

    /* TIM4: 50 Hz (PSC=99 -> 1 us tick, ARR=19999 -> 20 ms period) */
    s_htim4_srv.Instance               = TIM4;
    s_htim4_srv.Init.Prescaler         = SERVO_PWM_PSC;
    s_htim4_srv.Init.CounterMode       = TIM_COUNTERMODE_UP;
    s_htim4_srv.Init.Period            = SERVO_PWM_ARR;
    s_htim4_srv.Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    s_htim4_srv.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
    if (HAL_TIM_PWM_Init(&s_htim4_srv) != HAL_OK) {
        hal_board_error_handler();
    }

    oc.OCMode     = TIM_OCMODE_PWM1;
    oc.Pulse      = SERVO_PULSE_MID_US;
    oc.OCPolarity = TIM_OCPOLARITY_HIGH;
    oc.OCFastMode = TIM_OCFAST_DISABLE;

    for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
        if (HAL_TIM_PWM_ConfigChannel(srv_htim(i), &oc, srv_tim_ch(i)) != HAL_OK) {
            hal_board_error_handler();
        }
        s_target_us[i]      = SERVO_PULSE_MID_US;
        s_current_us[i]     = SERVO_PULSE_MID_US;
        s_diag_manual_us[i] = SERVO_PULSE_MID_US;
        s_pwm_started[i]    = false;
    }
}

static void trigger_staggered_softstart(uint32_t now_ms)
{
    if (!s_softstart_active) {
        s_softstart_active = true;
        s_softstart_t0_ms = now_ms;
    }
}

static void pump_staggered_softstart(uint32_t now_ms)
{
    uint8_t i;
    if (!s_softstart_active) {
        return;
    }
    for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
        if (!s_pwm_started[i] &&
            (uint32_t)(now_ms - s_softstart_t0_ms) >= ((uint32_t)i * SERVO_SOFTSTART_STAGGER_MS)) {
            s_current_us[i] = SERVO_PULSE_MID_US;
            __HAL_TIM_SET_COMPARE(srv_htim(i), srv_tim_ch(i), SERVO_PULSE_MID_US);
            (void)HAL_TIM_PWM_Start(srv_htim(i), srv_tim_ch(i));
            s_pwm_started[i] = true;
        }
    }
}

static void apply_slew_step_20ms(bool armed)
{
    uint8_t i;
    for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
        uint16_t tgt = armed ? clamp_servo_u16(s_target_us[i]) : SERVO_PULSE_MID_US;
        int32_t diff = (int32_t)tgt - (int32_t)s_current_us[i];

        if (armed && diff > -18 && diff < 18) {
            diff = 0;
        } else if (diff > (int32_t)SERVO_MAX_SLEW_US_PER_20MS) {
            diff = (int32_t)SERVO_MAX_SLEW_US_PER_20MS;
        } else if (diff < -(int32_t)SERVO_MAX_SLEW_US_PER_20MS) {
            diff = -(int32_t)SERVO_MAX_SLEW_US_PER_20MS;
        }

        s_current_us[i] = clamp_servo_u16((uint16_t)((int32_t)s_current_us[i] + diff));
        if (s_pwm_started[i]) {
            __HAL_TIM_SET_COMPARE(srv_htim(i), srv_tim_ch(i), s_current_us[i]);
        }
    }
}

static void send_ready_ind(uint32_t now_ms)
{
    pkt_frame_t f = {0};
    pkt_ready_ind_t ind = {0};

    ind.node_id     = (uint8_t)NODE_ID_STM2_O;
    ind.ready_armed = s_peer_hub.local_ready ? 1U : 0U;
    ind.boot_nonce  = s_peer_hub.local_nonce;
    ind.ceiling_mm  = 550U;

    f.qos        = PKT_QOS_CONTROL;
    f.type       = PKT_TYPE_READY_IND;
    f.seq        = s_seq++;
    f.session_id = s_peer_hub.session_id;
    pkt_pack_ready_ind(&ind, f.payload);
    pkt_ctrl_tx_arm(&s_ctrl_tx, &f, now_ms);
    (void)hal_uart_link_send_frame(&g_link_hub, &f);
}

static void send_heartbeat(void)
{
    pkt_frame_t f = {0};
    pkt_heartbeat_t hb = {0};

    hb.node_id    = (uint8_t)NODE_ID_STM2_O;
    hb.state      = (uint8_t)s_peer_hub.state;
    hb.boot_nonce = s_peer_hub.local_nonce;
    hb.rx_err_cnt = (uint8_t)(g_link_hub.parser.crc_err_count & 0xFFU);
    hb.flags      = s_diag_mode ? 1U : 0U;

    f.qos        = PKT_QOS_STREAM;
    f.type       = PKT_TYPE_HEARTBEAT;
    f.seq        = s_seq++;
    f.session_id = s_peer_hub.session_id;
    pkt_pack_heartbeat(&hb, f.payload);
    (void)hal_uart_link_send_frame(&g_link_hub, &f);
}

void stm2_o_app_init(void)
{
    uint16_t nonce = hal_make_boot_nonce((uint8_t)NODE_ID_STM2_O);

    s_diag_mode = hal_boot_diag_requested();
    servo_hw_init();
    hal_uart_link_init_usart1(&g_link_hub);
    link_peer_init(&s_peer_hub, (uint8_t)NODE_ID_STM2_O, nonce);
    pkt_ctrl_tx_init(&s_ctrl_tx);
    (void)hal_lcd_nb_init(&g_hi2c1, &s_lcd);

    if (s_diag_mode) {
        trigger_staggered_softstart(hal_tick_ms());
    }

    hal_log_printf("$BOOT,STM2-O,nonce=%u,diag=%u,lcd=%u\r\n",
                   (unsigned)nonce, s_diag_mode ? 1U : 0U,
                   hal_lcd_nb_is_online() ? 1U : 0U);
}

static void diag_enter(uint32_t now_ms)
{
    uint8_t i;

    s_diag_mode = true;
    s_diag_pattern = 0U;
    s_diag_sel_ch = 0U;
    for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
        s_diag_manual_us[i] = SERVO_PULSE_MID_US;
    }
    s_last_diag_log_ms = now_ms;
    trigger_staggered_softstart(now_ms);
    hal_log_printf("$DIAG,STM2-O,enter=1\r\n");
}

static void diag_exit(void)
{
    s_diag_mode = false;
    hal_log_printf("$DIAG,STM2-O,enter=0\r\n");
}

static void sanitize_lcd16(const char src[16], char dst[17])
{
    uint8_t i;
    for (i = 0U; i < 16U; ++i) {
        unsigned char c = (unsigned char)src[i];
        if (c < 32U || c > 126U || c == (unsigned char)',') {
            dst[i] = ' ';
        } else {
            dst[i] = (char)c;
        }
    }
    dst[16] = '\0';
}

void stm2_o_app_run(void)
{
    uint32_t now_ms = hal_tick_ms();
    ui_btn_event_t evt_mode;
    ui_btn_event_t evt_up;
    ui_btn_event_t evt_down;
    ui_btn_event_t evt_ready;
    uint8_t rx_cmd;
    pkt_frame_t f;
    pkt_frame_t retry_f;
    char r0[17];
    char r1[17];

    while (hal_log_pop_rx_byte(&rx_cmd)) {
        char line[32];
        bool was_line_byte = false;
        if (hal_cmd_feed_byte(&s_cmd_line, rx_cmd, line, &was_line_byte)) {
            (void)hal_cmd_handle_common(line, "STM2-O", now_ms, &s_force_stat);
        }
    }

    evt_mode  = hal_btn_pop(BTN_IDX_MODE);
    evt_up    = hal_btn_pop(BTN_IDX_UP);
    evt_down  = hal_btn_pop(BTN_IDX_DOWN);
    evt_ready = hal_btn_pop(BTN_IDX_READY);

    /* 1. Poll Hub UART1 DMA RX (crossed to STM1 USART6) */
    while (hal_uart_link_poll_frame(&g_link_hub, &f)) {
        if (f.qos == PKT_QOS_CONTROL && f.type != PKT_TYPE_ACK) {
            pkt_frame_t af = {0};
            pkt_ack_t ack = { f.seq, f.type, 0U, (uint8_t)NODE_ID_STM2_O };
            af.qos = PKT_QOS_CONTROL;
            af.type = PKT_TYPE_ACK;
            af.seq = s_seq++;
            af.session_id = s_peer_hub.session_id;
            pkt_pack_ack(&ack, af.payload);
            (void)hal_uart_link_send_frame(&g_link_hub, &af);
        }

        switch (f.type) {
        case PKT_TYPE_HEARTBEAT: {
            pkt_heartbeat_t hb;
            pkt_unpack_heartbeat(f.payload, &hb);
            link_peer_on_heartbeat(&s_peer_hub, &hb, f.session_id, now_ms);
            break;
        }
        case PKT_TYPE_BIND_GRANT: {
            pkt_bind_grant_t gr;
            pkt_unpack_bind_grant(f.payload, &gr);
            link_peer_on_bind_grant(&s_peer_hub, &gr, f.session_id, now_ms);
            trigger_staggered_softstart(now_ms);
            break;
        }
        case PKT_TYPE_MODE_SYNC: {
            pkt_mode_sync_t ms;
            pkt_unpack_mode_sync(f.payload, &ms);
            if (ms.wave_preset < WAVE_PRESET_COUNT) {
                s_wave_preset = (wave_preset_t)ms.wave_preset;
            }
            break;
        }
        case PKT_TYPE_ACK: {
            pkt_ack_t ack;
            pkt_unpack_ack(f.payload, &ack);
            (void)pkt_ctrl_tx_on_ack(&s_ctrl_tx, ack.acked_seq, ack.acked_type);
            break;
        }
        case PKT_TYPE_SERVO_6CH: {
            pkt_servo_6ch_t s6;
            uint8_t i;
            pkt_unpack_servo_6ch(f.payload, &s6);
            link_peer_on_stream_rx(&s_peer_hub, f.session_id, now_ms);
            if (s6.armed != 0U && s_peer_hub.state == LINK_STATE_BOUND_RUN) {
                trigger_staggered_softstart(now_ms);
                for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
                    s_target_us[i] = clamp_servo_u16(s6.pulse_us[i]);
                }
            }
            break;
        }
        default:
            break;
        }
    }
    hal_uart_link_pump_tx(&g_link_hub);

    if (pkt_ctrl_tx_poll_retry(&s_ctrl_tx, now_ms, &retry_f)) {
        (void)hal_uart_link_send_frame(&g_link_hub, &retry_f);
    }

    if (link_peer_tick(&s_peer_hub, now_ms)) {
        hal_log_printf("$EXP4,STM2-O,SAFE_HOLD,ms=%lu\r\n", (unsigned long)now_ms);
    }

    /* 2. Periodic 100 ms Heartbeat */
    if (!s_diag_mode && (uint32_t)(now_ms - s_last_hb_ms) >= PKT_HEARTBEAT_PERIOD_MS) {
        s_last_hb_ms = now_ms;
        send_heartbeat();
        hal_led_toggle();
    }

    /* 3. Buttons: BTN_UP 1.5s DIAG toggle, normal READY, DIAG pattern/manual control */
    if (evt_up == UI_BTN_EVT_LONG_PRESS) {
        if (s_diag_mode) {
            diag_exit();
        } else {
            diag_enter(now_ms);
        }
    } else if (s_diag_mode) {
        if (evt_ready == UI_BTN_EVT_LONG_PRESS ||
            (evt_ready == UI_BTN_EVT_SHORT && s_diag_pattern != 2U)) {
            diag_exit();
        } else {
            if (evt_mode == UI_BTN_EVT_SHORT) {
                s_diag_pattern = (uint8_t)((s_diag_pattern + 1U) % 3U);
            }
            if (s_diag_pattern == 2U) {
                if (evt_ready == UI_BTN_EVT_SHORT) {
                    s_diag_sel_ch = (uint8_t)((s_diag_sel_ch + 1U) % SERVO_NUM_CHANNELS);
                }
                if (evt_up == UI_BTN_EVT_SHORT) {
                    s_diag_manual_us[s_diag_sel_ch] =
                        clamp_servo_u16((uint16_t)(s_diag_manual_us[s_diag_sel_ch] + 150U));
                }
                if (evt_down == UI_BTN_EVT_SHORT) {
                    uint16_t cur = s_diag_manual_us[s_diag_sel_ch];
                    uint16_t next = (cur > (SERVO_PULSE_MIN_US + 150U))
                                        ? (uint16_t)(cur - 150U)
                                        : SERVO_PULSE_MIN_US;
                    s_diag_manual_us[s_diag_sel_ch] = clamp_servo_u16(next);
                }
            }
        }
    } else {
        if (evt_ready == UI_BTN_EVT_SHORT) {
            link_peer_set_local_ready(&s_peer_hub, !s_peer_hub.local_ready);
            send_ready_ind(now_ms);
        }
    }

    /* 4. Staggered Soft-Start + 50 Hz (20 ms) Slew-Limited Servo Update */
    pump_staggered_softstart(now_ms);

    if ((uint32_t)(now_ms - s_last_20ms) >= 20U) {
        s_last_20ms = now_ms;
        if (s_diag_mode) {
            uint8_t i;
            if (s_diag_pattern == 0U) {
                float base = (float)(now_ms % 3000U) * (6.283185f / 3000.0f);
                for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
                    float p = 1500.0f + 250.0f * sinf(base + (float)i * 0.65f);
                    s_target_us[i] = clamp_servo_u16((uint16_t)rintf(p));
                }
            } else if (s_diag_pattern == 1U) {
                for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
                    s_target_us[i] = SERVO_PULSE_MID_US;
                }
            } else {
                for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
                    s_target_us[i] = clamp_servo_u16(s_diag_manual_us[i]);
                }
            }
            apply_slew_step_20ms(true);
        } else {
            bool armed = (s_peer_hub.state == LINK_STATE_BOUND_RUN);
            apply_slew_step_20ms(armed);
        }
    }

    /* 5. Standalone HW_DIAG CSV + Non-Blocking Incremental LCD Refresh */
    if (s_diag_mode) {
        if ((uint32_t)(now_ms - s_last_diag_log_ms) >= 200U) {
            s_last_diag_log_ms = now_ms;
            hal_led_toggle();
            hal_log_printf("$DIAG_O,pat=%u,ch=%u,%u,%u,%u,%u,%u,%u\r\n",
                           (unsigned)s_diag_pattern,
                           (unsigned)s_diag_sel_ch,
                           (unsigned)s_current_us[0], (unsigned)s_current_us[1],
                           (unsigned)s_current_us[2], (unsigned)s_current_us[3],
                           (unsigned)s_current_us[4], (unsigned)s_current_us[5]);
        }
        if (s_diag_pattern == 2U) {
            char detail[17];
            uint8_t ch_idx = (uint8_t)(s_diag_sel_ch % SERVO_NUM_CHANNELS);
            uint16_t us = clamp_servo_u16(s_diag_manual_us[ch_idx]);
            uint16_t deg = (us >= SERVO_PULSE_MIN_US)
                               ? (uint16_t)((us - SERVO_PULSE_MIN_US) / 10U)
                               : 0U;
            if (deg > 180U) {
                deg = 180U;
            }
            (void)snprintf(detail, sizeof(detail), "S%u:%4uus %3udeg",
                           (unsigned)(ch_idx + 1U), (unsigned)us, (unsigned)deg);
            ui_format_diag((uint8_t)NODE_ID_STM2_O, (uint8_t)(ch_idx + 1U), detail, r0, r1);
        } else {
            ui_format_stm2_o(LINK_STATE_BOUND_RUN, s_wave_preset, s_current_us, r0, r1);
            r0[0] = 'D';
            r0[1] = (s_diag_pattern == 0U) ? 'W' : 'M';
        }
    } else {
        ui_format_stm2_o(s_peer_hub.state, s_wave_preset, s_current_us, r0, r1);
    }
    hal_lcd_nb_update(&s_lcd, r0, r1, now_ms);

    if (s_force_stat || (uint32_t)(now_ms - s_last_stat_ms) >= 100U) {
        char r0_san[17];
        char r1_san[17];
        uint8_t soft_mask = 0U;
        uint16_t pin_mask = 0U;
        uint8_t i;

        s_force_stat = false;
        s_last_stat_ms = now_ms;

        for (i = 0U; i < SERVO_NUM_CHANNELS; ++i) {
            if (s_pwm_started[i]) {
                soft_mask |= (uint8_t)(1U << i);
            }
            if (s_current_us[i] >= SERVO_PULSE_MIN_US && s_current_us[i] <= SERVO_PULSE_MAX_US) {
                pin_mask |= (uint16_t)(1U << i);
            }
        }
        pin_mask |= ((s_peer_hub.state >= LINK_STATE_LINKED) ? 0x0040U : 0U)
                  | (hal_lcd_nb_is_online() ? 0x0080U : 0U)
                  | 0x0100U
                  | 0x0200U
                  | 0x0400U;

        sanitize_lcd16(s_lcd.target[0], r0_san);
        sanitize_lcd16(s_lcd.target[1], r1_san);

        hal_log_printf("$STATO,ms=%lu,st=%u,wp=%u,diag=%u,soft=%02X,lcd=%u,err=%lu,btn=%u,pin=%04X,s=%u,%u,%u,%u,%u,%u,r0=%s,r1=%s\r\n",
                       (unsigned long)now_ms,
                       (unsigned)s_peer_hub.state,
                       (unsigned)s_wave_preset,
                       s_diag_mode ? 1U : 0U,
                       (unsigned)soft_mask,
                       hal_lcd_nb_is_online() ? 1U : 0U,
                       (unsigned long)g_link_hub.parser.crc_err_count,
                       (unsigned)hal_btn_raw_mask(),
                       (unsigned)pin_mask,
                       (unsigned)s_current_us[0],
                       (unsigned)s_current_us[1],
                       (unsigned)s_current_us[2],
                       (unsigned)s_current_us[3],
                       (unsigned)s_current_us[4],
                       (unsigned)s_current_us[5],
                       r0_san,
                       r1_san);
    }
}
