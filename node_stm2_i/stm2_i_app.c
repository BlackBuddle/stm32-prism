#include "stm2_i_app.h"

#include <stdio.h>
#include <string.h>

#include "hal_board.h"
#include "hal_lcd_nb.h"
#include "pinmap_3node.h"
#include "pkt_codec.h"
#include "ui_view.h"

hal_uart_link_t   g_link_hub;
TIM_HandleTypeDef g_htim3_ic;
TIM_HandleTypeDef g_htim4_ic;

typedef struct {
    volatile uint8_t  waiting_fall;
    volatile uint8_t  done;
    volatile uint16_t rise_us;
    volatile uint16_t dist_mm;
    uint32_t          trig_ms;
} us_channel_t;

static us_channel_t    s_ch[US_NUM_CHANNELS];
static uint8_t         s_tdm_slot = 0U;
static uint32_t        s_last_slot_ms = 0U;
static uint32_t        s_scan_frames = 0U;
static uint32_t        s_scan_hz_ms = 0U;
static uint8_t         s_scan_hz = 55U;

static link_peer_fsm_t s_peer_hub;
static pkt_ctrl_tx_t   s_ctrl_tx;
static uint8_t         s_seq = 0U;
static uint32_t        s_last_hb_ms = 0U;

/* Auto-Ceiling Calibration (1.5 s window on PC10 long-press) */
static bool            s_cal_active = false;
static uint32_t        s_cal_start_ms = 0U;
static uint16_t        s_cal_min_mm = PKT_SENSOR_EMPTY_MM;
static uint16_t        s_ceiling_mm = 550U;

static ui_lcd_ctx_t    s_lcd;
static bool            s_diag_mode = false;
static uint8_t         s_diag_ch_view = 0U;   /* 0=ALL 6ch, 1..6=CH1..CH6 */
static uint8_t         s_diag_last_ch = 1U;
static uint32_t        s_last_diag_log_ms = 0U;

/* Anti-aliasing 3-slot TDM pairs: maximally separated (24-30 cm apart) */
static const uint8_t kTdmPairs[3][2] = {
    { 0U, 3U },
    { 1U, 4U },
    { 2U, 5U }
};

static const uint16_t kTrigPins[US_NUM_CHANNELS] = {
    US_TRIG_0_PIN, US_TRIG_1_PIN, US_TRIG_2_PIN,
    US_TRIG_3_PIN, US_TRIG_4_PIN, US_TRIG_5_PIN
};

static TIM_HandleTypeDef *channel_htim(uint8_t idx)
{
    return (idx < 4U) ? &g_htim3_ic : &g_htim4_ic;
}

static uint32_t channel_tim_ch(uint8_t idx)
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

static void ultrasonic_hw_init(void)
{
    GPIO_InitTypeDef gpio = {0};
    TIM_IC_InitTypeDef ic = {0};
    uint8_t i;

    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_TIM3_CLK_ENABLE();
    __HAL_RCC_TIM4_CLK_ENABLE();

    /* TRIG 1..6: PC0..PC5 Output Push-Pull (LOW idle) */
    HAL_GPIO_WritePin(US_TRIG_PORT,
                      US_TRIG_0_PIN | US_TRIG_1_PIN | US_TRIG_2_PIN |
                      US_TRIG_3_PIN | US_TRIG_4_PIN | US_TRIG_5_PIN,
                      GPIO_PIN_RESET);
    gpio.Pin   = US_TRIG_0_PIN | US_TRIG_1_PIN | US_TRIG_2_PIN |
                 US_TRIG_3_PIN | US_TRIG_4_PIN | US_TRIG_5_PIN;
    gpio.Mode  = GPIO_MODE_OUTPUT_PP;
    gpio.Pull  = GPIO_NOPULL;
    gpio.Speed = GPIO_SPEED_FREQ_HIGH;
    HAL_GPIO_Init(US_TRIG_PORT, &gpio);

    /* ECHO 1..4: PC6..PC9 (100% 5V-Tolerant FT pins -> TIM3_CH1..4) */
    gpio.Pin       = US_ECHO_0_PIN | US_ECHO_1_PIN | US_ECHO_2_PIN | US_ECHO_3_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_PULLDOWN;
    gpio.Speed     = GPIO_SPEED_FREQ_HIGH;
    gpio.Alternate = US_ECHO_TIM3_AF;
    HAL_GPIO_Init(US_ECHO_TIM3_PORT, &gpio);

    /* ECHO 5..6: PB6..PB7 (100% 5V-Tolerant FT pins -> TIM4_CH1..2) */
    gpio.Pin       = US_ECHO_4_PIN | US_ECHO_5_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_PULLDOWN;
    gpio.Speed     = GPIO_SPEED_FREQ_HIGH;
    gpio.Alternate = US_ECHO_TIM4_AF;
    HAL_GPIO_Init(US_ECHO_TIM4_PORT, &gpio);

    /* TIM3 (1 us tick, 16-bit free-running) */
    g_htim3_ic.Instance               = TIM3;
    g_htim3_ic.Init.Prescaler         = US_IC_PSC;
    g_htim3_ic.Init.CounterMode       = TIM_COUNTERMODE_UP;
    g_htim3_ic.Init.Period            = US_IC_ARR;
    g_htim3_ic.Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    g_htim3_ic.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
    if (HAL_TIM_IC_Init(&g_htim3_ic) != HAL_OK) {
        hal_board_error_handler();
    }

    /* TIM4 (1 us tick, 16-bit free-running) */
    g_htim4_ic.Instance               = TIM4;
    g_htim4_ic.Init.Prescaler         = US_IC_PSC;
    g_htim4_ic.Init.CounterMode       = TIM_COUNTERMODE_UP;
    g_htim4_ic.Init.Period            = US_IC_ARR;
    g_htim4_ic.Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    g_htim4_ic.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
    if (HAL_TIM_IC_Init(&g_htim4_ic) != HAL_OK) {
        hal_board_error_handler();
    }

    ic.ICPolarity  = TIM_INPUTCHANNELPOLARITY_RISING;
    ic.ICSelection = TIM_ICSELECTION_DIRECTTI;
    ic.ICPrescaler = TIM_ICPSC_DIV1;
    ic.ICFilter    = US_IC_FILTER;

    for (i = 0U; i < US_NUM_CHANNELS; ++i) {
        TIM_HandleTypeDef *ht = channel_htim(i);
        uint32_t ch = channel_tim_ch(i);
        if (HAL_TIM_IC_ConfigChannel(ht, &ic, ch) != HAL_OK) {
            hal_board_error_handler();
        }
        (void)HAL_TIM_IC_Start_IT(ht, ch);
        s_ch[i].dist_mm = PKT_SENSOR_EMPTY_MM;
        s_ch[i].done = 1U;
    }

    HAL_NVIC_SetPriority(TIM3_IRQn, 1U, 0U);
    HAL_NVIC_EnableIRQ(TIM3_IRQn);
    HAL_NVIC_SetPriority(TIM4_IRQn, 1U, 1U);
    HAL_NVIC_EnableIRQ(TIM4_IRQn);
}

void stm2_i_on_ic_capture(TIM_HandleTypeDef *htim)
{
    uint8_t idx = 0xFFU;
    uint32_t ch_id = TIM_CHANNEL_1;

    if (htim->Instance == TIM3) {
        switch (htim->Channel) {
        case HAL_TIM_ACTIVE_CHANNEL_1: idx = 0U; ch_id = TIM_CHANNEL_1; break;
        case HAL_TIM_ACTIVE_CHANNEL_2: idx = 1U; ch_id = TIM_CHANNEL_2; break;
        case HAL_TIM_ACTIVE_CHANNEL_3: idx = 2U; ch_id = TIM_CHANNEL_3; break;
        case HAL_TIM_ACTIVE_CHANNEL_4: idx = 3U; ch_id = TIM_CHANNEL_4; break;
        default: return;
        }
    } else if (htim->Instance == TIM4) {
        switch (htim->Channel) {
        case HAL_TIM_ACTIVE_CHANNEL_1: idx = 4U; ch_id = TIM_CHANNEL_1; break;
        case HAL_TIM_ACTIVE_CHANNEL_2: idx = 5U; ch_id = TIM_CHANNEL_2; break;
        default: return;
        }
    } else {
        return;
    }

    uint16_t cap = (uint16_t)HAL_TIM_ReadCapturedValue(htim, ch_id);

    if (s_ch[idx].waiting_fall == 0U) {
        s_ch[idx].rise_us = cap;
        s_ch[idx].waiting_fall = 1U;
        __HAL_TIM_SET_CAPTUREPOLARITY(htim, ch_id, TIM_INPUTCHANNELPOLARITY_FALLING);
    } else {
        uint16_t pulse_us = (uint16_t)(cap - s_ch[idx].rise_us);
        uint32_t d_mm = ((uint32_t)pulse_us * 343UL) / 2000UL;

        s_ch[idx].waiting_fall = 0U;
        s_ch[idx].done = 1U;
        __HAL_TIM_SET_CAPTUREPOLARITY(htim, ch_id, TIM_INPUTCHANNELPOLARITY_RISING);

        if (d_mm >= PKT_SENSOR_MIN_MM && d_mm <= PKT_SENSOR_MAX_ENCODABLE_MM) {
            s_ch[idx].dist_mm = (uint16_t)d_mm;
        } else {
            s_ch[idx].dist_mm = PKT_SENSOR_EMPTY_MM;
        }
    }
}

static bool any_channel_busy(uint32_t now_ms)
{
    uint8_t i;
    for (i = 0U; i < US_NUM_CHANNELS; ++i) {
        if (s_ch[i].done == 0U) {
            if ((uint32_t)(now_ms - s_ch[i].trig_ms) >= US_ECHO_TIMEOUT_MS) {
                /* Hard 24 ms timeout -> EMPTY_MM and re-arm rising edge */
                s_ch[i].waiting_fall = 0U;
                s_ch[i].done = 1U;
                s_ch[i].dist_mm = PKT_SENSOR_EMPTY_MM;
                __HAL_TIM_SET_CAPTUREPOLARITY(channel_htim(i), channel_tim_ch(i),
                                              TIM_INPUTCHANNELPOLARITY_RISING);
            } else {
                return true;
            }
        }
    }
    return false;
}

static void fire_tdm_slot(uint8_t slot, uint32_t now_ms)
{
    uint8_t a = kTdmPairs[slot][0];
    uint8_t b = kTdmPairs[slot][1];
    uint16_t mask = (uint16_t)(kTrigPins[a] | kTrigPins[b]);

    s_ch[a].waiting_fall = 0U;
    s_ch[a].done = 0U;
    s_ch[a].trig_ms = now_ms;
    __HAL_TIM_SET_CAPTUREPOLARITY(channel_htim(a), channel_tim_ch(a), TIM_INPUTCHANNELPOLARITY_RISING);

    s_ch[b].waiting_fall = 0U;
    s_ch[b].done = 0U;
    s_ch[b].trig_ms = now_ms;
    __HAL_TIM_SET_CAPTUREPOLARITY(channel_htim(b), channel_tim_ch(b), TIM_INPUTCHANNELPOLARITY_RISING);

    /* Simultaneous 10 us DWT trigger pulse on maximally separated pair */
    US_TRIG_PORT->BSRR = mask;
    hal_delay_us_dwt(US_TRIG_PULSE_US);
    US_TRIG_PORT->BSRR = ((uint32_t)mask << 16U);
}

static void send_ready_ind(uint32_t now_ms)
{
    pkt_frame_t f = {0};
    pkt_ready_ind_t ind = {0};

    ind.node_id     = (uint8_t)NODE_ID_STM2_I;
    ind.ready_armed = s_peer_hub.local_ready ? 1U : 0U;
    ind.boot_nonce  = s_peer_hub.local_nonce;
    ind.ceiling_mm  = s_ceiling_mm;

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

    hb.node_id    = (uint8_t)NODE_ID_STM2_I;
    hb.state      = (uint8_t)s_peer_hub.state;
    hb.boot_nonce = s_peer_hub.local_nonce;
    hb.rx_err_cnt = (uint8_t)(g_link_hub.parser.crc_err_count & 0xFFU);
    hb.flags      = s_cal_active ? 1U : 0U;

    f.qos        = PKT_QOS_STREAM;
    f.type       = PKT_TYPE_HEARTBEAT;
    f.seq        = s_seq++;
    f.session_id = s_peer_hub.session_id;
    pkt_pack_heartbeat(&hb, f.payload);
    (void)hal_uart_link_send_frame(&g_link_hub, &f);
}

static void send_sensor_stream(void)
{
    pkt_frame_t f = {0};
    pkt_sensor_6ch_t s6 = {0};
    uint8_t i;

    for (i = 0U; i < US_NUM_CHANNELS; ++i) {
        s6.dist_mm[i] = s_ch[i].dist_mm;
    }
    s6.cal_active  = s_cal_active ? 1U : 0U;
    s6.diag_active = s_diag_mode ? 1U : 0U;

    f.qos        = PKT_QOS_STREAM;
    f.type       = PKT_TYPE_SENSOR_6CH;
    f.seq        = s_seq++;
    f.session_id = s_peer_hub.session_id;
    pkt_pack_sensor_6ch(&s6, f.payload);
    (void)hal_uart_link_send_frame(&g_link_hub, &f);
}

void stm2_i_app_init(void)
{
    uint16_t nonce = hal_make_boot_nonce((uint8_t)NODE_ID_STM2_I);

    s_diag_mode = hal_boot_diag_requested();
    ultrasonic_hw_init();
    hal_uart_link_init_usart1(&g_link_hub);
    link_peer_init(&s_peer_hub, (uint8_t)NODE_ID_STM2_I, nonce);
    pkt_ctrl_tx_init(&s_ctrl_tx);
    (void)hal_lcd_nb_init(&g_hi2c1, &s_lcd);

    hal_log_printf("$BOOT,STM2-I,nonce=%u,diag=%u,lcd=%u\r\n",
                   (unsigned)nonce, s_diag_mode ? 1U : 0U,
                   hal_lcd_nb_is_online() ? 1U : 0U);
}

static void diag_enter(uint32_t now_ms)
{
    s_diag_mode = true;
    s_cal_active = false;
    s_diag_ch_view = 0U;
    s_diag_last_ch = 1U;
    s_last_diag_log_ms = now_ms;
    hal_log_printf("$DIAG,STM2-I,enter=1\r\n");
}

static void diag_exit(void)
{
    s_diag_mode = false;
    hal_log_printf("$DIAG,STM2-I,enter=0\r\n");
}

void stm2_i_app_run(void)
{
    uint32_t now_ms = hal_tick_ms();
    ui_btn_event_t evt_mode  = hal_btn_pop(BTN_IDX_MODE);
    ui_btn_event_t evt_up    = hal_btn_pop(BTN_IDX_UP);
    ui_btn_event_t evt_down  = hal_btn_pop(BTN_IDX_DOWN);
    ui_btn_event_t evt_ready = hal_btn_pop(BTN_IDX_READY);
    pkt_frame_t f;
    pkt_frame_t retry_f;
    uint16_t dist_snapshot[US_NUM_CHANNELS];
    uint8_t i;
    char r0[17];
    char r1[17];

    /* 1. Poll Hub UART1 DMA RX */
    while (hal_uart_link_poll_frame(&g_link_hub, &f)) {
        if (f.qos == PKT_QOS_CONTROL && f.type != PKT_TYPE_ACK) {
            pkt_frame_t af = {0};
            pkt_ack_t ack = { f.seq, f.type, 0U, (uint8_t)NODE_ID_STM2_I };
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
            break;
        }
        case PKT_TYPE_ACK: {
            pkt_ack_t ack;
            pkt_unpack_ack(f.payload, &ack);
            (void)pkt_ctrl_tx_on_ack(&s_ctrl_tx, ack.acked_seq, ack.acked_type);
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

    (void)link_peer_tick(&s_peer_hub, now_ms);

    /* 2. Periodic 100 ms Heartbeat */
    if (!s_diag_mode && (uint32_t)(now_ms - s_last_hb_ms) >= PKT_HEARTBEAT_PERIOD_MS) {
        s_last_hb_ms = now_ms;
        send_heartbeat();
        hal_led_toggle();
    }

    /* 3. Buttons: BTN_UP 1.5s DIAG toggle, normal READY/CAL, DIAG channel focus */
    if (evt_up == UI_BTN_EVT_LONG_PRESS) {
        if (s_diag_mode) {
            diag_exit();
        } else {
            diag_enter(now_ms);
        }
    } else if (s_diag_mode) {
        if (evt_ready == UI_BTN_EVT_SHORT) {
            diag_exit();
        } else {
            if (evt_mode == UI_BTN_EVT_SHORT) {
                s_diag_ch_view = (s_diag_ch_view == 0U) ? s_diag_last_ch : 0U;
            }
            if (evt_up == UI_BTN_EVT_SHORT) {
                if (s_diag_ch_view == 0U || s_diag_ch_view >= US_NUM_CHANNELS) {
                    s_diag_ch_view = 1U;
                } else {
                    s_diag_ch_view++;
                }
                s_diag_last_ch = s_diag_ch_view;
            }
            if (evt_down == UI_BTN_EVT_SHORT) {
                if (s_diag_ch_view <= 1U || s_diag_ch_view > US_NUM_CHANNELS) {
                    s_diag_ch_view = (uint8_t)US_NUM_CHANNELS;
                } else {
                    s_diag_ch_view--;
                }
                s_diag_last_ch = s_diag_ch_view;
            }
        }
    } else {
        if (evt_ready == UI_BTN_EVT_SHORT) {
            link_peer_set_local_ready(&s_peer_hub, !s_peer_hub.local_ready);
            send_ready_ind(now_ms);
        }
        if (evt_mode == UI_BTN_EVT_LONG_PRESS) {
            s_cal_active = true;
            s_cal_start_ms = now_ms;
            s_cal_min_mm = PKT_SENSOR_EMPTY_MM;
        }
    }

    /* 4. 18 ms Anti-Aliasing 3-Slot TDM Scheduler + Echo-Busy Interlock */
    {
        uint32_t elapsed = (uint32_t)(now_ms - s_last_slot_ms);
        bool busy = any_channel_busy(now_ms);
        if (elapsed >= US_TDM_SLOT_MS && (!busy || elapsed >= (US_TDM_SLOT_MS + US_ECHO_BUSY_MAX_EXTRA_MS))) {
            s_last_slot_ms = now_ms;
            fire_tdm_slot(s_tdm_slot, now_ms);
            s_tdm_slot = (uint8_t)((s_tdm_slot + 1U) % 3U);
            s_scan_frames++;

            if (!s_diag_mode && (s_peer_hub.state == LINK_STATE_BOUND_RUN ||
                                 s_peer_hub.state == LINK_STATE_READY_WAIT ||
                                 s_peer_hub.state == LINK_STATE_LINKED)) {
                send_sensor_stream();
            }
        }
    }

    /* Measure scan rate every 1 second */
    if ((uint32_t)(now_ms - s_scan_hz_ms) >= 1000U) {
        s_scan_hz_ms = now_ms;
        s_scan_hz = (uint8_t)((s_scan_frames > 99U) ? 99U : s_scan_frames);
        s_scan_frames = 0U;
    }

    for (i = 0U; i < US_NUM_CHANNELS; ++i) {
        dist_snapshot[i] = s_ch[i].dist_mm;
    }

    /* Auto-Ceiling Calibration 1.5 s sampling */
    if (s_cal_active) {
        for (i = 0U; i < US_NUM_CHANNELS; ++i) {
            if (dist_snapshot[i] >= 180U && dist_snapshot[i] < s_cal_min_mm) {
                s_cal_min_mm = dist_snapshot[i];
            }
        }
        if ((uint32_t)(now_ms - s_cal_start_ms) >= 1500U) {
            s_cal_active = false;
            s_ceiling_mm = s_cal_min_mm;
            send_ready_ind(now_ms);
            hal_log_printf("$CAL,STM2-I,ceiling_mm=%u\r\n", (unsigned)s_ceiling_mm);
        }
    }

    /* 5. Standalone HW_DIAG CSV + LCD Refresh */
    if (s_diag_mode) {
        if ((uint32_t)(now_ms - s_last_diag_log_ms) >= 200U) {
            s_last_diag_log_ms = now_ms;
            hal_led_toggle();
            hal_log_printf("$DIAG_I,%u,%u,%u,%u,%u,%u,view=%u\r\n",
                           (unsigned)dist_snapshot[0], (unsigned)dist_snapshot[1],
                           (unsigned)dist_snapshot[2], (unsigned)dist_snapshot[3],
                           (unsigned)dist_snapshot[4], (unsigned)dist_snapshot[5],
                           (unsigned)s_diag_ch_view);
        }
        if (s_diag_ch_view == 0U) {
            ui_format_stm2_i(LINK_STATE_BOOT, false, s_scan_hz, 0U, dist_snapshot, r0, r1);
            r0[0] = 'D';
        } else {
            char detail[17];
            uint8_t ch_num = (s_diag_ch_view <= US_NUM_CHANNELS) ? s_diag_ch_view : 1U;
            uint16_t d = dist_snapshot[ch_num - 1U];
            uint16_t d_disp = (d > 999U) ? 999U : d;
            const char *st = (d >= PKT_SENSOR_EMPTY_MM) ? "EMPTY" : "OK";
            (void)snprintf(detail, sizeof(detail), "CH%u:%3umm %s",
                           (unsigned)ch_num, (unsigned)d_disp, st);
            ui_format_diag((uint8_t)NODE_ID_STM2_I, ch_num, detail, r0, r1);
        }
    } else {
        ui_format_stm2_i(s_peer_hub.state, s_cal_active, s_scan_hz,
                         (uint8_t)(g_link_hub.parser.crc_err_count & 0xFFU),
                         dist_snapshot, r0, r1);
    }
    hal_lcd_nb_update(&s_lcd, r0, r1, now_ms);
}
