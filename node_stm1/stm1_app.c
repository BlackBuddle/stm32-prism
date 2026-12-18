#include "stm1_app.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "hal_board.h"
#include "hal_lcd_nb.h"
#include "pinmap_3node.h"
#include "pkt_codec.h"
#include "theremin_core.h"
#include "ui_view.h"

hal_uart_link_t g_link_i; /* USART1 <-> STM2-I */
hal_uart_link_t g_link_o; /* USART6 <-> STM2-O */

static TIM_HandleTypeDef s_htim1_buz1;
static TIM_HandleTypeDef s_htim3_buz2;
static TIM_HandleTypeDef s_htim4_buz3;

static link_peer_fsm_t   s_peer_i;
static link_peer_fsm_t   s_peer_o;
static pkt_ctrl_tx_t     s_ctrl_i;
static pkt_ctrl_tx_t     s_ctrl_o;
static uint8_t           s_seq_i = 0U;
static uint8_t           s_seq_o = 0U;
static uint8_t           s_next_session_id = 1U;

static theremin_state_t  s_core;
static theremin_out_t    s_out;
static float             s_latest_raw_mm[CORE_N_CH];
static bool              s_have_sensor_frame = false;

static ui_lcd_ctx_t      s_lcd;
static bool              s_diag_mode = false;
static uint8_t           s_diag_sub = 0U;
static bool              s_diag_mute = false;
static uint8_t           s_diag_oct_mul = 1U;
static uint32_t          s_last_diag_step_ms = 0U;
static uint32_t          s_last_diag_log_ms = 0U;
static bool              s_sim_inject = false;

static uint32_t          s_last_step_ms = 0U;
static uint32_t          s_last_hb_ms = 0U;
static uint32_t          s_last_log_ms = 0U;
static uint32_t          s_last_play_ms = 0U;
static uint32_t          s_last_stat_ms = 0U;
static uint32_t          s_last_exec_us = 0U;
static uint32_t          s_jingle_start_ms = 0U;
static bool              s_jingle_active = false;
static bool              s_song_active = false;
static bool              s_raw_log = false;
static bool              s_pc_audio_mute = false;
static hal_cmd_line_t    s_cmd_line;
static bool              s_force_stat = false;
static uint8_t           s_song_idx = 0U;
static uint32_t          s_song_step_ms = 0U;

#ifndef DOT_FLIP_VERTICAL
#define DOT_FLIP_VERTICAL 1U
#endif
#ifndef DOT_FLIP_HORIZONTAL
#define DOT_FLIP_HORIZONTAL 1U
#endif

/* 24x8 Dot-Matrix ping-pong framebuffer scanned at 3 kHz (125.1 Hz full 3-panel, max 8 LEDs/tick) via TIM5 + SPI2 */
static volatile uint8_t  s_dot_bufs[2][DOT_NUM_COLS];
static volatile uint8_t  s_dot_front = 0U;
static volatile uint8_t  s_dot_scan_row = 0U;
static volatile uint8_t  s_dot_scan_panel = 0U;
static volatile bool     s_dot_all_on = false;

static void dot_fb_commit(const uint8_t src[DOT_NUM_COLS])
{
    uint8_t back = (uint8_t)(s_dot_front ^ 1U);
    uint32_t i;
    for (i = 0U; i < DOT_NUM_COLS; ++i) {
        s_dot_bufs[back][i] = (src != NULL) ? src[i] : 0U;
    }
    __DMB();
    s_dot_front = back;
}

/* ============================================================================
 * 1. Direct CMSIS SPI2 (PB13 SCK, PB15 MOSI, PB12 STCP) -> 74HC595 x 4
 *    Zero dependency on stm32f4xx_hal_spi.c; 4-byte shift = ~5.1 us @ 6.25 MHz.
 *    Dedicated TIM5 3003 Hz ISR scans 1 panel x 1 row/slot (125.1 Hz, <= 8 LEDs).
 * ============================================================================ */
static void dot_spi2_shift4_isr(uint8_t b0, uint8_t b1, uint8_t b2, uint8_t b3)
{
    const uint8_t bytes[4] = { b0, b1, b2, b3 };
    uint32_t i;

    for (i = 0U; i < 4U; ++i) {
        while ((SPI2->SR & SPI_SR_TXE) == 0U) {
        }
        *((volatile uint8_t *)&SPI2->DR) = bytes[i];
    }
    while ((SPI2->SR & SPI_SR_TXE) == 0U) {
    }
    while ((SPI2->SR & SPI_SR_BSY) != 0U) {
    }

    for (i = 0U; i < 16U; ++i) {
        __NOP();
    }
    /* Latch 74HC595 STCP rising edge with breadboard setup/pulse margin */
    DOT_LATCH_PORT->BSRR = DOT_LATCH_PIN;
    for (i = 0U; i < 16U; ++i) {
        __NOP();
    }
    DOT_LATCH_PORT->BSRR = (uint32_t)DOT_LATCH_PIN << 16U;
}

static void dot_spi2_init(void)
{
    GPIO_InitTypeDef gpio = {0};
    const uint8_t row_blank = (DOT_ROW_ACTIVE_HIGH == 0U) ? 0xFFU : 0x00U;
    const uint8_t col_blank = (DOT_COL_ACTIVE_LOW == 1U) ? 0xFFU : 0x00U;

    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_SPI2_CLK_ENABLE();

    /* PB13 (SCK -> SHCP), PB15 (MOSI -> DS) */
    gpio.Pin       = DOT_SCK_PIN | DOT_MOSI_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_NOPULL;
    gpio.Speed     = GPIO_SPEED_FREQ_LOW;
    gpio.Alternate = DOT_SPI_AF;
    HAL_GPIO_Init(GPIOB, &gpio);

    /* PB12 (STCP Latch) */
    HAL_GPIO_WritePin(DOT_LATCH_PORT, DOT_LATCH_PIN, GPIO_PIN_RESET);
    gpio.Pin   = DOT_LATCH_PIN;
    gpio.Mode  = GPIO_MODE_OUTPUT_PP;
    gpio.Pull  = GPIO_NOPULL;
    gpio.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(DOT_LATCH_PORT, &gpio);

    /* SPI2 Master, APB1=50 MHz / 32 = 1.5625 MHz (BR=100), 8-bit MSB first, SSM=1, SSI=1 */
    SPI2->CR1 = 0U;
    SPI2->CR2 = 0U;
    SPI2->CR1 = SPI_CR1_MSTR | SPI_CR1_BR_2 | SPI_CR1_SSM | SPI_CR1_SSI;
    SPI2->CR1 |= SPI_CR1_SPE;

    /* Shift initial all-OFF blank frame before starting TIM5 scan ISR */
    dot_spi2_shift4_isr(row_blank, col_blank, col_blank, col_blank);

    __HAL_RCC_TIM5_CLK_ENABLE();
    TIM5->CR1  = 0U;
    TIM5->PSC  = DOT_SCAN_TIM_PSC;
    TIM5->ARR  = DOT_SCAN_TIM_ARR;
    TIM5->CNT  = 0U;
    TIM5->EGR  = TIM_EGR_UG;
    TIM5->SR   = 0U;
    TIM5->DIER = TIM_DIER_UIE;
    HAL_NVIC_SetPriority(TIM5_IRQn, 2U, 1U);
    HAL_NVIC_EnableIRQ(TIM5_IRQn);
    TIM5->CR1  = TIM_CR1_ARPE | TIM_CR1_CEN;
}

static void dot_scan_step_isr(void)
{
    const uint8_t row_blank = (DOT_ROW_ACTIVE_HIGH == 0U) ? 0xFFU : 0x00U;
    const uint8_t col_blank = (DOT_COL_ACTIVE_LOW == 1U) ? 0xFFU : 0x00U;
    const volatile uint8_t *fb = s_dot_bufs[s_dot_front];
    uint8_t row = s_dot_scan_row;
    uint8_t panel = s_dot_scan_panel;
    uint8_t row_mask = (uint8_t)(1U << row);
#if (DOT_FLIP_VERTICAL == 1U)
    uint8_t src_mask = (uint8_t)(1U << (7U - row));
#else
    uint8_t src_mask = row_mask;
#endif
    uint8_t col_bytes[3] = { 0U, 0U, 0U };

    /* Brief ALL-OFF blanking dead-time (~20.5 us) eliminates inter-row/inter-panel ghosting */
    dot_spi2_shift4_isr(row_blank, col_blank, col_blank, col_blank);

    if (s_dot_all_on) {
        col_bytes[panel] = 0xFFU;
    } else {
        uint8_t base = (uint8_t)(panel << 3U);
        uint8_t bit;
        uint8_t mask = 0U;
        for (bit = 0U; bit < 8U; ++bit) {
            uint8_t col_idx = (DOT_FLIP_HORIZONTAL == 1U)
                                  ? (uint8_t)((DOT_NUM_COLS - 1U) - (base + bit))
                                  : (uint8_t)(base + bit);
            if ((fb[col_idx] & src_mask) != 0U) {
                mask |= (uint8_t)(1U << bit);
            }
        }
        col_bytes[panel] = mask;
    }

#if (DOT_ROW_ACTIVE_HIGH == 0U)
    row_mask = (uint8_t)(~row_mask);
#endif
#if (DOT_COL_ACTIVE_LOW == 1U)
    col_bytes[0] = (uint8_t)(~col_bytes[0]);
    col_bytes[1] = (uint8_t)(~col_bytes[1]);
    col_bytes[2] = (uint8_t)(~col_bytes[2]);
#endif

    /* Daisy-chain shift order: furthest chip (U4 row) first, then U3(MAT3), U2(MAT2), U1(MAT1) */
    dot_spi2_shift4_isr(row_mask, col_bytes[2], col_bytes[1], col_bytes[0]);

    panel++;
    if (panel >= 3U) {
        panel = 0U;
        row = (uint8_t)((row + 1U) & 0x07U);
    }
    s_dot_scan_panel = panel;
    s_dot_scan_row = row;
}

void TIM5_IRQHandler(void);
void TIM5_IRQHandler(void)
{
    if ((TIM5->SR & TIM_SR_UIF) != 0U) {
        TIM5->SR = ~TIM_SR_UIF;
        dot_scan_step_isr();
    }
}

void stm1_on_1ms_tick(uint32_t tick_ms)
{
    (void)tick_ms;
}

/* ============================================================================
 * 2. 3x Independent Hardware-Timer Passive Coil Buzzers (TIM1/TIM3/TIM4)
 *    ARPE=1 + safe CNT clamp + CCR1=0 (LOW = 0 mA DC coil idle current)
 * ============================================================================ */
static void buzzer_timer_init_one(TIM_HandleTypeDef *htim,
                                  TIM_TypeDef *inst,
                                  GPIO_TypeDef *port,
                                  uint16_t pin,
                                  uint8_t af)
{
    GPIO_InitTypeDef gpio = {0};
    TIM_OC_InitTypeDef oc = {0};

    gpio.Pin       = pin;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_NOPULL;
    gpio.Speed     = GPIO_SPEED_FREQ_HIGH;
    gpio.Alternate = af;
    HAL_GPIO_Init(port, &gpio);

    htim->Instance               = inst;
    htim->Init.Prescaler         = BUZZER_TIM_PSC;
    htim->Init.CounterMode       = TIM_COUNTERMODE_UP;
    htim->Init.Period            = 1000U;
    htim->Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    htim->Init.RepetitionCounter = 0U;
    htim->Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
    if (HAL_TIM_PWM_Init(htim) != HAL_OK) {
        hal_board_error_handler();
    }

    oc.OCMode     = TIM_OCMODE_PWM1;
    oc.Pulse      = 0U; /* Start muted (0 V LOW -> 0 mA coil current) */
    oc.OCPolarity = TIM_OCPOLARITY_HIGH;
    oc.OCFastMode = TIM_OCFAST_DISABLE;
    if (HAL_TIM_PWM_ConfigChannel(htim, &oc, TIM_CHANNEL_1) != HAL_OK) {
        hal_board_error_handler();
    }

    (void)HAL_TIM_PWM_Start(htim, TIM_CHANNEL_1);
    if (inst == TIM1) {
        __HAL_TIM_MOE_ENABLE(htim);
    }
}

static void buzzers_init(void)
{
    __HAL_RCC_TIM1_CLK_ENABLE();
    __HAL_RCC_TIM3_CLK_ENABLE();
    __HAL_RCC_TIM4_CLK_ENABLE();

    buzzer_timer_init_one(&s_htim1_buz1, BUZ1_TIM, BUZ1_PORT, BUZ1_PIN, BUZ1_AF);
    buzzer_timer_init_one(&s_htim3_buz2, BUZ2_TIM, BUZ2_PORT, BUZ2_PIN, BUZ2_AF);
    buzzer_timer_init_one(&s_htim4_buz3, BUZ3_TIM, BUZ3_PORT, BUZ3_PIN, BUZ3_AF);
}

static void buzzer_set_voice_duty(TIM_HandleTypeDef *htim, uint16_t freq_hz, uint16_t duty_pm)
{
    uint32_t arr;
    uint32_t ccr;
    uint32_t max_ccr;

    if (s_pc_audio_mute) {
        __HAL_TIM_SET_COMPARE(htim, TIM_CHANNEL_1, 0U);
        return;
    }

    if (freq_hz < BUZZER_FREQ_MIN_HZ || freq_hz > BUZZER_FREQ_MAX_HZ || duty_pm == 0U) {
        __HAL_TIM_SET_COMPARE(htim, TIM_CHANNEL_1, 0U);
        return;
    }

    if (duty_pm > 500U) {
        duty_pm = 500U;
    }

    arr = (BUZZER_TIM_CLK_HZ / (uint32_t)freq_hz);
    if (arr > 1U) {
        arr -= 1U;
    }
    if (arr > 65535U) {
        arr = 65535U;
    }

    max_ccr = (arr + 1U) >> 1U;
    ccr = ((arr + 1U) * (uint32_t)duty_pm) / 1000U;
    if (ccr < 2U) {
        ccr = 2U;
    } else if (ccr > max_ccr) {
        ccr = max_ccr;
    }

    __HAL_TIM_SET_AUTORELOAD(htim, arr);
    __HAL_TIM_SET_COMPARE(htim, TIM_CHANNEL_1, ccr);
    if (__HAL_TIM_GET_COUNTER(htim) >= arr) {
        __HAL_TIM_SET_COUNTER(htim, 0U);
    }
}

static void buzzers_apply(const uint16_t hz[3])
{
    buzzer_set_voice_duty(&s_htim1_buz1, hz[0], 500U);
    buzzer_set_voice_duty(&s_htim3_buz2, hz[1], 500U);
    buzzer_set_voice_duty(&s_htim4_buz3, hz[2], 500U);
}

static void buzzers_apply_expr(const uint16_t hz[3], const uint16_t duty_pm[3])
{
    buzzer_set_voice_duty(&s_htim1_buz1, hz[0], duty_pm[0]);
    buzzer_set_voice_duty(&s_htim3_buz2, hz[1], duty_pm[1]);
    buzzer_set_voice_duty(&s_htim4_buz3, hz[2], duty_pm[2]);
}

/* ============================================================================
 * 3. Protocol Helpers (Hub -> STM2-I / STM2-O)
 * ============================================================================ */
static void send_ack(hal_uart_link_t *link, uint8_t *seq_ctr, uint8_t session_id,
                     uint8_t acked_seq, uint8_t acked_type)
{
    pkt_frame_t f = {0};
    pkt_ack_t ack = {0};

    ack.acked_seq  = acked_seq;
    ack.acked_type = acked_type;
    ack.status     = 0U;
    ack.node_id    = (uint8_t)NODE_ID_STM1;

    f.qos        = PKT_QOS_CONTROL;
    f.type       = PKT_TYPE_ACK;
    f.seq        = (*seq_ctr)++;
    f.session_id = session_id;
    pkt_pack_ack(&ack, f.payload);
    (void)hal_uart_link_send_frame(link, &f);
}

static void send_heartbeat(hal_uart_link_t *link, uint8_t *seq_ctr, const link_peer_fsm_t *peer)
{
    pkt_frame_t f = {0};
    pkt_heartbeat_t hb = {0};

    hb.node_id    = (uint8_t)NODE_ID_STM1;
    hb.state      = (uint8_t)peer->state;
    hb.boot_nonce = peer->local_nonce;
    hb.rx_err_cnt = (uint8_t)(link->parser.crc_err_count & 0xFFU);
    hb.flags      = s_diag_mode ? 1U : 0U;

    f.qos        = PKT_QOS_STREAM;
    f.type       = PKT_TYPE_HEARTBEAT;
    f.seq        = (*seq_ctr)++;
    f.session_id = peer->session_id;
    pkt_pack_heartbeat(&hb, f.payload);
    (void)hal_uart_link_send_frame(link, &f);
}

static void issue_bind_grant(uint32_t now_ms)
{
    pkt_frame_t f = {0};
    pkt_bind_grant_t gr = {0};

    gr.grant_flags = 1U;
    gr.scale_mode  = (uint8_t)s_core.cfg.scale_mode;
    gr.hub_nonce   = s_peer_i.local_nonce;
    gr.ceiling_mm  = (uint16_t)(s_core.cfg.h_max_mm + 100.0f);

    /* Send to STM2-I */
    f.qos        = PKT_QOS_CONTROL;
    f.type       = PKT_TYPE_BIND_GRANT;
    f.seq        = s_seq_i++;
    f.session_id = s_peer_i.session_id;
    pkt_pack_bind_grant(&gr, f.payload);
    pkt_ctrl_tx_arm(&s_ctrl_i, &f, now_ms);
    (void)hal_uart_link_send_frame(&g_link_i, &f);

    /* Send to STM2-O */
    f.seq        = s_seq_o++;
    f.session_id = s_peer_o.session_id;
    pkt_ctrl_tx_arm(&s_ctrl_o, &f, now_ms);
    (void)hal_uart_link_send_frame(&g_link_o, &f);

    /* Start non-blocking 3-note bind confirmation jingle */
    s_jingle_active = true;
    s_jingle_start_ms = now_ms;
    hal_log_printf("$EXP4,BIND_GRANT,ms=%lu,sid=%u\r\n",
                   (unsigned long)now_ms, (unsigned)s_peer_i.session_id);
}

static void broadcast_mode_sync(uint32_t now_ms)
{
    pkt_frame_t f = {0};
    pkt_mode_sync_t ms = {0};

    ms.scale_mode   = (uint8_t)s_core.cfg.scale_mode;
    ms.wave_preset  = (uint8_t)s_core.cfg.wave_preset;
    ms.octave_shift = s_core.cfg.octave_shift;
    ms.ceiling_mm   = (uint16_t)(s_core.cfg.h_max_mm + 100.0f);
    ms.flags        = 0U;

    f.qos        = PKT_QOS_CONTROL;
    f.type       = PKT_TYPE_MODE_SYNC;
    f.seq        = s_seq_o++;
    f.session_id = s_peer_o.session_id;
    pkt_pack_mode_sync(&ms, f.payload);
    pkt_ctrl_tx_arm(&s_ctrl_o, &f, now_ms);
    (void)hal_uart_link_send_frame(&g_link_o, &f);
}

static link_state_t compute_hub_state(void)
{
    if (s_peer_i.state == LINK_STATE_SAFE_HOLD || s_peer_o.state == LINK_STATE_SAFE_HOLD) {
        return LINK_STATE_SAFE_HOLD;
    }
    if (s_peer_i.state == LINK_STATE_BOUND_RUN && s_peer_o.state == LINK_STATE_BOUND_RUN) {
        return LINK_STATE_BOUND_RUN;
    }
    if (s_peer_i.state == LINK_STATE_READY_WAIT || s_peer_o.state == LINK_STATE_READY_WAIT) {
        return LINK_STATE_READY_WAIT;
    }
    if (s_peer_i.state == LINK_STATE_LINKED || s_peer_o.state == LINK_STATE_LINKED) {
        return LINK_STATE_LINKED;
    }
    return LINK_STATE_BOOT;
}

static void handle_peer_rx(hal_uart_link_t *link,
                           link_peer_fsm_t *peer,
                           pkt_ctrl_tx_t *ctrl,
                           uint8_t *seq_ctr,
                           bool is_input_peer,
                           uint32_t now_ms)
{
    pkt_frame_t f;

    while (hal_uart_link_poll_frame(link, &f)) {
        if (f.qos == PKT_QOS_CONTROL && f.type != PKT_TYPE_ACK) {
            send_ack(link, seq_ctr, peer->session_id, f.seq, f.type);
        }

        switch (f.type) {
        case PKT_TYPE_HEARTBEAT: {
            pkt_heartbeat_t hb;
            pkt_unpack_heartbeat(f.payload, &hb);
            link_peer_on_heartbeat(peer, &hb, f.session_id, now_ms);
            break;
        }
        case PKT_TYPE_READY_IND: {
            pkt_ready_ind_t ind;
            pkt_unpack_ready_ind(f.payload, &ind);
            link_peer_on_ready_ind(peer, &ind, now_ms);
            if (is_input_peer && ind.ceiling_mm >= 320U && ind.ceiling_mm <= 600U) {
                theremin_core_set_ceiling_mm(&s_core, (float)ind.ceiling_mm);
            }
            if (link_peer_try_hub_grant(&s_peer_i, &s_peer_o, false, &s_next_session_id)) {
                issue_bind_grant(now_ms);
            }
            break;
        }
        case PKT_TYPE_ACK: {
            pkt_ack_t ack;
            pkt_unpack_ack(f.payload, &ack);
            (void)pkt_ctrl_tx_on_ack(ctrl, ack.acked_seq, ack.acked_type);
            break;
        }
        case PKT_TYPE_SENSOR_6CH:
            if (is_input_peer) {
                pkt_sensor_6ch_t s6;
                uint32_t i;
                pkt_unpack_sensor_6ch(f.payload, &s6);
                link_peer_on_stream_rx(peer, f.session_id, now_ms);
                for (i = 0U; i < CORE_N_CH; ++i) {
                    s_latest_raw_mm[i] = (float)s6.dist_mm[i];
                }
                s_have_sensor_frame = true;
            }
            break;
        default:
            break;
        }
    }
}

void stm1_app_init(void)
{
    uint32_t i;
    uint16_t nonce;
    theremin_cfg_t cfg = theremin_default_cfg();

    s_diag_mode = hal_boot_diag_requested();

    for (i = 0U; i < CORE_N_CH; ++i) {
        s_latest_raw_mm[i] = CORE_EMPTY_MM;
    }

    cfg.scale_mode = SCALE_MODE_CHROMATIC_GLIDE;
    cfg.octave_shift = 1; /* Default +1 octave for higher passive buzzer SPL */
    theremin_core_init(&s_core, &cfg);
    (void)hal_lcd_nb_init(&g_hi2c1, &s_lcd);
    dot_spi2_init();
    buzzers_init();

    hal_uart_link_init_usart1(&g_link_i);
    hal_uart_link_init_usart6(&g_link_o);

    nonce = hal_make_boot_nonce((uint8_t)NODE_ID_STM1);
    link_peer_init(&s_peer_i, (uint8_t)NODE_ID_STM1, nonce);
    link_peer_init(&s_peer_o, (uint8_t)NODE_ID_STM1, nonce);
    pkt_ctrl_tx_init(&s_ctrl_i);
    pkt_ctrl_tx_init(&s_ctrl_o);

    hal_log_printf("$BOOT,STM1,nonce=%u,diag=%u,lcd=%u\r\n",
                   (unsigned)nonce, s_diag_mode ? 1U : 0U,
                   hal_lcd_nb_is_online() ? 1U : 0U);
}

static uint16_t diag_tone_hz(uint16_t base_hz)
{
    uint32_t f = (uint32_t)base_hz * (uint32_t)s_diag_oct_mul;
    if (f > BUZZER_FREQ_MAX_HZ) {
        f = BUZZER_FREQ_MAX_HZ;
    }
    return (uint16_t)f;
}

static void diag_enter(uint32_t now_ms)
{
    uint16_t zero_hz[3] = { 0U, 0U, 0U };

    s_diag_mode = true;
    s_diag_sub = 0U;
    s_diag_mute = false;
    s_diag_oct_mul = 1U;
    s_last_diag_step_ms = (uint32_t)(now_ms - 20U);
    s_last_diag_log_ms = now_ms;
    buzzers_apply(zero_hz);
    hal_log_printf("$DIAG,STM1,enter=1\r\n");
}

static void diag_exit(void)
{
    uint16_t zero_hz[3] = { 0U, 0U, 0U };

    s_diag_mode = false;
    buzzers_apply(zero_hz);
    dot_fb_commit(NULL);
    hal_log_printf("$DIAG,STM1,enter=0\r\n");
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

static void emit_play_frame(uint32_t now_ms)
{
    static const char kHex[16] = "0123456789ABCDEF";
    char dot_hex[DOT_NUM_COLS * 2U + 1U];
    char note[4] = "---";
    int x100;
    int z_mm;
    uint8_t i;

    if ((uint32_t)(now_ms - s_last_play_ms) < 20U) {
        return;
    }
    s_last_play_ms = now_ms;

    x100 = (s_out.active_hands == 0U) ? -1 : (int)rintf(s_out.hand[0].x_pos * 100.0f);
    z_mm = (s_out.active_hands == 0U) ? -1 : (int)rintf(s_out.hand[0].d_min_mm);

    if (s_out.note_name[0] != '\0') {
        for (i = 0U; i < 3U; ++i) {
            unsigned char nc = (unsigned char)s_out.note_name[i];
            if (nc < 32U || nc > 126U || nc == (unsigned char)',') {
                note[i] = ' ';
            } else {
                note[i] = (char)nc;
            }
        }
        note[3] = '\0';
    }

    {
        const volatile uint8_t *fb = s_dot_bufs[s_dot_front];
        for (i = 0U; i < DOT_NUM_COLS; ++i) {
            uint8_t col = fb[i];
            dot_hex[i * 2U]      = kHex[(col >> 4U) & 0x0FU];
            dot_hex[i * 2U + 1U] = kHex[col & 0x0FU];
        }
    }
    dot_hex[DOT_NUM_COLS * 2U] = '\0';

    hal_log_printf("$PLAY,%lu,%u,%d,%d,%u,%u,%u,%u,%.3s,%u,%u,%u,%u,%u,%u,%s\r\n",
                   (unsigned long)now_ms,
                   (unsigned)s_out.active_hands,
                   x100,
                   z_mm,
                   (unsigned)s_out.voices_hz[0],
                   (unsigned)s_out.voices_duty_pm[0],
                   (unsigned)s_out.voices_duty_pm[1],
                   (unsigned)s_out.voices_duty_pm[2],
                   note,
                   (unsigned)s_latest_raw_mm[0],
                   (unsigned)s_latest_raw_mm[1],
                   (unsigned)s_latest_raw_mm[2],
                   (unsigned)s_latest_raw_mm[3],
                   (unsigned)s_latest_raw_mm[4],
                   (unsigned)s_latest_raw_mm[5],
                   dot_hex);
}

static void emit_stat1(uint32_t now_ms, uint32_t exec_us)
{
    char r0_san[17];
    char r1_san[17];
    uint16_t pin_mask;

    if (!s_force_stat && (uint32_t)(now_ms - s_last_stat_ms) < 100U) {
        return;
    }
    s_force_stat = false;
    s_last_stat_ms = now_ms;

    pin_mask = 0x0001U
             | 0x0002U
             | (hal_lcd_nb_is_online() ? 0x0004U : 0U)
             | 0x0008U
             | ((s_peer_i.state >= LINK_STATE_LINKED) ? 0x0010U : 0U)
             | ((s_peer_o.state >= LINK_STATE_LINKED) ? 0x0020U : 0U)
             | 0x0040U
             | 0x0080U
             | 0x0100U
             | 0x0200U
             | (s_pc_audio_mute ? 0x0400U : 0U);

    sanitize_lcd16(s_lcd.target[0], r0_san);
    sanitize_lcd16(s_lcd.target[1], r1_san);

    hal_log_printf("$STAT1,ms=%lu,st=%u,pi=%u,po=%u,sc=%u,wp=%u,oct=%d,diag=%u,mute=%u,lcd=%u,us=%lu,eI=%lu,eO=%lu,btn=%u,pin=%04X,r0=%s,r1=%s\r\n",
                   (unsigned long)now_ms,
                   (unsigned)compute_hub_state(),
                   (unsigned)s_peer_i.state,
                   (unsigned)s_peer_o.state,
                   (unsigned)s_core.cfg.scale_mode,
                   (unsigned)s_core.cfg.wave_preset,
                   (int)s_core.cfg.octave_shift,
                   s_diag_mode ? 1U : 0U,
                   s_pc_audio_mute ? 1U : 0U,
                   hal_lcd_nb_is_online() ? 1U : 0U,
                   (unsigned long)exec_us,
                   (unsigned long)g_link_i.parser.crc_err_count,
                   (unsigned long)g_link_o.parser.crc_err_count,
                   (unsigned)hal_btn_raw_mask(),
                   (unsigned)pin_mask,
                   r0_san,
                   r1_san);
}

static void run_hw_diag(uint32_t now_ms,
                        ui_btn_event_t evt_mode,
                        ui_btn_event_t evt_up,
                        ui_btn_event_t evt_down,
                        ui_btn_event_t evt_ready)
{
    static const uint16_t kDiagNotes[3] = { 262U, 330U, 392U };
    uint16_t hz[3] = { 0U, 0U, 0U };
    uint8_t dot_buf[DOT_NUM_COLS];
    const char *detail = "BUZ1 262Hz+DOT  ";
    char r0[17];
    char r1[17];

    if (evt_up == UI_BTN_EVT_LONG_PRESS || evt_ready == UI_BTN_EVT_LONG_PRESS) {
        diag_exit();
        return;
    }

    if (evt_up == UI_BTN_EVT_SHORT) {
        s_diag_sub = (uint8_t)((s_diag_sub + 1U) % 6U);
        s_last_diag_step_ms = (uint32_t)(now_ms - 20U);
    }
    if (evt_down == UI_BTN_EVT_SHORT) {
        s_diag_sub = (uint8_t)((s_diag_sub + 5U) % 6U);
        s_last_diag_step_ms = (uint32_t)(now_ms - 20U);
    }
    if (evt_mode == UI_BTN_EVT_SHORT) {
        if (s_diag_sub == 5U) {
            scale_mode_t next = (scale_mode_t)((s_core.cfg.scale_mode + 1U) % SCALE_MODE_COUNT);
            theremin_core_set_mode(&s_core, next, s_core.cfg.wave_preset, s_core.cfg.octave_shift);
        } else if (s_diag_sub <= 3U) {
            s_diag_oct_mul = (s_diag_oct_mul >= 8U) ? 1U : (uint8_t)(s_diag_oct_mul * 2U);
        }
    }
    if (evt_ready == UI_BTN_EVT_SHORT) {
        s_diag_mute = !s_diag_mute;
    }

    if (s_diag_sub < 3U) {
        if (!s_diag_mute) {
            hz[s_diag_sub] = diag_tone_hz(kDiagNotes[s_diag_sub]);
        }
        if ((uint32_t)(now_ms - s_last_diag_step_ms) >= 20U) {
            s_last_diag_step_ms = now_ms;
            theremin_render_dot24x8(NULL, LINK_STATE_BOOT, now_ms, true, dot_buf);
            dot_fb_commit(dot_buf);
        }
        if (s_diag_mute) {
            detail = (s_diag_sub == 0U) ? "BUZ1 MUTE +DOT  "
                     : ((s_diag_sub == 1U) ? "BUZ2 MUTE +DOT  " : "BUZ3 MUTE +DOT  ");
        } else if (s_diag_oct_mul > 1U) {
            detail = (s_diag_sub == 0U) ? "BUZ1 HI  +DOT   "
                     : ((s_diag_sub == 1U) ? "BUZ2 HI  +DOT   " : "BUZ3 HI  +DOT   ");
        } else {
            detail = (s_diag_sub == 0U) ? "BUZ1 262Hz+DOT  "
                     : ((s_diag_sub == 1U) ? "BUZ2 330Hz+DOT  " : "BUZ3 392Hz+DOT  ");
        }
    } else if (s_diag_sub == 3U) {
        if (!s_diag_mute) {
            hz[0] = diag_tone_hz(kDiagNotes[0]);
            hz[1] = diag_tone_hz(kDiagNotes[1]);
            hz[2] = diag_tone_hz(kDiagNotes[2]);
        }
        if ((uint32_t)(now_ms - s_last_diag_step_ms) >= 20U) {
            s_last_diag_step_ms = now_ms;
            theremin_render_dot24x8(NULL, LINK_STATE_BOOT, now_ms, true, dot_buf);
            dot_fb_commit(dot_buf);
        }
        detail = s_diag_mute ? "3-CHORD MUTE+DOT"
                             : ((s_diag_oct_mul > 1U) ? "3-CHORD HI +DOT " : "3-CHORD+DOT     ");
    } else if (s_diag_sub == 4U) {
        if ((uint32_t)(now_ms - s_last_diag_step_ms) >= 20U) {
            s_last_diag_step_ms = now_ms;
            theremin_render_dot24x8(NULL, LINK_STATE_BOOT, now_ms, true, dot_buf);
            dot_fb_commit(dot_buf);
        }
        detail = "DOT-ONLY (MUTE) ";
    } else {
        if ((uint32_t)(now_ms - s_last_diag_step_ms) >= 20U) {
            float sim_mm[CORE_N_CH];
            float phase = (float)(now_ms % 4000U) * (6.283185f / 4000.0f);
            uint32_t i;

            s_last_diag_step_ms = now_ms;
            for (i = 0U; i < CORE_N_CH; ++i) {
                sim_mm[i] = CORE_EMPTY_MM;
            }
            sim_mm[1] = 185.0f + 105.0f * sinf(phase);
            sim_mm[4] = 185.0f - 105.0f * sinf(phase * 1.25f);

            theremin_core_step(&s_core, sim_mm, true, &s_out);
            theremin_render_dot24x8(&s_out, LINK_STATE_BOUND_RUN, now_ms, false, dot_buf);
            dot_fb_commit(dot_buf);
        }
        if (!s_diag_mute) {
            hz[0] = s_out.voices_hz[0];
            hz[1] = s_out.voices_hz[1];
            hz[2] = s_out.voices_hz[2];
        }
        detail = s_diag_mute ? "SIM 2-HAND MUTE " : "SIM 2-HAND DEMO ";
    }

    if (s_diag_sub == 5U && !s_diag_mute) {
        buzzers_apply_expr(s_out.voices_hz, s_out.voices_duty_pm);
    } else {
        buzzers_apply(hz);
    }

    if ((uint32_t)(now_ms - s_last_diag_log_ms) >= 200U) {
        s_last_diag_log_ms = now_ms;
        hal_led_toggle();
        hal_log_printf("$DIAG_1,sub=%u,mute=%u,hz=%u,%u,%u\r\n",
                       (unsigned)s_diag_sub,
                       s_diag_mute ? 1U : 0U,
                       (unsigned)hz[0], (unsigned)hz[1], (unsigned)hz[2]);
    }

    ui_format_diag((uint8_t)NODE_ID_STM1, s_diag_sub, detail, r0, r1);
    hal_lcd_nb_update(&s_lcd, r0, r1, now_ms);
    emit_play_frame(now_ms);
    emit_stat1(now_ms, 0U);
}

static void run_song_demo(uint32_t now_ms)
{
    typedef struct {
        uint16_t hz[3];
        uint16_t dur_ms;
    } song_step_t;

    /* 3-Voice Canon in C voiced across 3 distinct loud buzzer bands:
     *   BUZ1: 5th-6th oct bass (659..1047 Hz)
     *   BUZ2: 6th oct mid harmony (1175..1760 Hz)
     *   BUZ3: 6th-7th oct resonant lead (1568..3136 Hz)
     */
    static const song_step_t kCanonSteps[] = {
        /* Phrase 1: Lyrical 3-part Canon theme (8 x 420 ms) */
        { { 1047U, 1319U, 2637U }, 420U }, /* C  */
        { {  784U, 1175U, 2349U }, 420U }, /* G  */
        { {  880U, 1319U, 2093U }, 420U }, /* Am */
        { {  659U, 1568U, 1976U }, 420U }, /* Em */
        { {  698U, 1397U, 1760U }, 420U }, /* F  */
        { { 1047U, 1319U, 1568U }, 420U }, /* C  */
        { {  698U, 1397U, 1760U }, 420U }, /* F  */
        { {  784U, 1568U, 1976U }, 420U }, /* G  */
        /* Phrase 2: Sparkling arpeggio variation (16 x 220 ms) */
        { { 1047U, 1319U, 2093U }, 220U },
        { { 1047U, 1568U, 2637U }, 220U },
        { {  784U, 1175U, 2349U }, 220U },
        { {  784U, 1568U, 1976U }, 220U },
        { {  880U, 1319U, 2093U }, 220U },
        { {  880U, 1760U, 2637U }, 220U },
        { {  659U, 1568U, 1976U }, 220U },
        { {  659U, 1319U, 2637U }, 220U },
        { {  698U, 1397U, 2794U }, 220U },
        { {  698U, 1760U, 2093U }, 220U },
        { { 1047U, 1319U, 2637U }, 220U },
        { { 1047U, 1568U, 3136U }, 220U },
        { {  698U, 1397U, 2794U }, 220U },
        { {  698U, 1760U, 2637U }, 220U },
        { {  784U, 1175U, 2349U }, 220U },
        { {  784U, 1568U, 3136U }, 220U },
        /* Finale resolved C-major chord */
        { { 1047U, 1568U, 2093U }, 900U }
    };
    static const uint8_t kNumSteps = (uint8_t)(sizeof(kCanonSteps) / sizeof(kCanonSteps[0]));
    const uint16_t zero_hz[3] = { 0U, 0U, 0U };
    uint32_t elapsed = (uint32_t)(now_ms - s_song_step_ms);
    const song_step_t *cur;

    if (s_song_idx >= kNumSteps) {
        s_song_active = false;
        buzzers_apply(zero_hz);
        hal_log_printf("$SONG,done=1\r\n");
        return;
    }

    cur = &kCanonSteps[s_song_idx];
    if (elapsed >= (uint32_t)cur->dur_ms) {
        s_song_idx++;
        s_song_step_ms = now_ms;
        if (s_song_idx >= kNumSteps) {
            s_song_active = false;
            buzzers_apply(zero_hz);
            hal_log_printf("$SONG,done=1\r\n");
            return;
        }
        cur = &kCanonSteps[s_song_idx];
        elapsed = 0U;
    }

    /* Crisp 25 ms articulation gap before next note (except finale chord) */
    if ((s_song_idx + 1U) < kNumSteps && (elapsed + 25U) >= (uint32_t)cur->dur_ms) {
        buzzers_apply(zero_hz);
    } else {
        buzzers_apply(cur->hz);
    }

    /* Sync 24x8 wave visualizer across Left(BUZ1), Center(BUZ2), Right(BUZ3) at 50 Hz */
    if ((uint32_t)(now_ms - s_last_step_ms) >= 20U) {
        float song_mm[CORE_N_CH];
        uint8_t dot_buf[DOT_NUM_COLS];
        float b1 = ((float)cur->hz[0] - 600.0f) / 500.0f;
        float b2 = ((float)cur->hz[1] - 1100.0f) / 700.0f;
        float b3 = ((float)cur->hz[2] - 1500.0f) / 1700.0f;

        s_last_step_ms = now_ms;
        if (b1 < 0.1f) { b1 = 0.1f; } else if (b1 > 1.0f) { b1 = 1.0f; }
        if (b2 < 0.1f) { b2 = 0.1f; } else if (b2 > 1.0f) { b2 = 1.0f; }
        if (b3 < 0.1f) { b3 = 0.1f; } else if (b3 > 1.0f) { b3 = 1.0f; }

        song_mm[0] = 280.0f - 180.0f * b1;
        song_mm[1] = 260.0f - 180.0f * b1;
        song_mm[2] = 280.0f - 180.0f * b2;
        song_mm[3] = 260.0f - 180.0f * b2;
        song_mm[4] = 260.0f - 190.0f * b3;
        song_mm[5] = 280.0f - 190.0f * b3;

        theremin_core_step(&s_core, song_mm, true, &s_out);
        theremin_render_dot24x8(&s_out, LINK_STATE_BOUND_RUN, now_ms, false, dot_buf);
        dot_fb_commit(dot_buf);
    }

    emit_play_frame(now_ms);
    emit_stat1(now_ms, 0U);
}

void stm1_app_run(void)
{
    uint32_t now_ms = hal_tick_ms();
    ui_btn_event_t evt_mode;
    ui_btn_event_t evt_up;
    ui_btn_event_t evt_down;
    ui_btn_event_t evt_ready;
    uint8_t rx_cmd;
    pkt_frame_t retry_f;
    link_state_t hub_state;
    char r0[17];
    char r1[17];

    while (hal_log_pop_rx_byte(&rx_cmd)) {
        char line[32];
        bool was_line_byte = false;

        if (hal_cmd_feed_byte(&s_cmd_line, rx_cmd, line, &was_line_byte)) {
            if (!hal_cmd_handle_common(line, "STM1", now_ms, &s_force_stat)) {
                if (strcmp(line, "MUTE,1") == 0) {
                    uint16_t zero_hz[3] = { 0U, 0U, 0U };
                    s_pc_audio_mute = true;
                    buzzers_apply(zero_hz);
                    hal_log_printf("$MUTE,hw=1\r\n");
                } else if (strcmp(line, "MUTE,0") == 0) {
                    s_pc_audio_mute = false;
                    hal_log_printf("$MUTE,hw=0\r\n");
                } else if (strcmp(line, "BIND") == 0) {
                    if (link_peer_try_hub_grant(&s_peer_i, &s_peer_o, true, &s_next_session_id)) {
                        issue_bind_grant(now_ms);
                    }
                } else if (strcmp(line, "SONG,1") == 0) {
                    if (s_diag_mode) {
                        diag_exit();
                    }
                    s_dot_all_on = false;
                    s_sim_inject = false;
                    s_song_active = true;
                    s_song_idx = 0U;
                    s_song_step_ms = now_ms;
                    s_last_step_ms = (uint32_t)(now_ms - 20U);
                    hal_log_printf("$SONG,start=1\r\n");
                } else if (strcmp(line, "SONG,0") == 0) {
                    uint16_t zero_hz[3] = { 0U, 0U, 0U };
                    s_song_active = false;
                    buzzers_apply(zero_hz);
                    hal_log_printf("$SONG,stop=1\r\n");
                } else if (strcmp(line, "SIM,1") == 0) {
                    s_sim_inject = true;
                    hal_log_printf("$SIM,enabled=%u\r\n", 1U);
                } else if (strcmp(line, "SIM,0") == 0) {
                    s_sim_inject = false;
                    hal_log_printf("$SIM,enabled=%u\r\n", 0U);
                } else if (strcmp(line, "RAW,1") == 0) {
                    s_raw_log = true;
                    hal_log_printf("$RAW,enabled=%u\r\n", 1U);
                } else if (strcmp(line, "RAW,0") == 0) {
                    s_raw_log = false;
                    hal_log_printf("$RAW,enabled=%u\r\n", 0U);
                }
            }
        } else if (!was_line_byte) {
            if (rx_cmd == 'A' || rx_cmd == 'a') {
                s_dot_all_on = !s_dot_all_on;
                hal_log_printf("$DOT,all_on=%u\r\n", s_dot_all_on ? 1U : 0U);
            } else if (rx_cmd == 'D' || rx_cmd == 'd') {
                if (!s_diag_mode) {
                    diag_enter(now_ms);
                    s_diag_sub = 4U;
                    s_diag_mute = true;
                    hal_log_printf("$DOT,scan_diag=1\r\n");
                } else {
                    diag_exit();
                    hal_log_printf("$DOT,scan_diag=0\r\n");
                }
            } else if (rx_cmd == 'S' || rx_cmd == 's') {
                s_sim_inject = !s_sim_inject;
                hal_log_printf("$SIM,enabled=%u\r\n", s_sim_inject ? 1U : 0U);
            } else if (rx_cmd == 'B' || rx_cmd == 'b') {
                if (link_peer_try_hub_grant(&s_peer_i, &s_peer_o, true, &s_next_session_id)) {
                    issue_bind_grant(now_ms);
                }
            } else if (rx_cmd >= '1' && rx_cmd <= '4') {
                if (!s_diag_mode) {
                    diag_enter(now_ms);
                }
                s_dot_all_on = false;
                s_diag_sub = (uint8_t)(rx_cmd - '1');
                s_diag_mute = false;
                s_last_diag_step_ms = (uint32_t)(now_ms - 20U);
                hal_log_printf("$BUZ_TEST,sub=%u,oct=%u\r\n", (unsigned)s_diag_sub, (unsigned)s_diag_oct_mul);
            } else if (rx_cmd == '5' || rx_cmd == '6' || rx_cmd == '7') {
                if (!s_diag_mode) {
                    diag_enter(now_ms);
                    s_diag_sub = 0U;
                    s_diag_mute = false;
                }
                s_dot_all_on = false;
                s_diag_oct_mul = (rx_cmd == '5') ? 2U : ((rx_cmd == '6') ? 4U : 8U);
                s_diag_mute = false;
                hal_log_printf("$BUZ_TEST,oct=%u\r\n", (unsigned)s_diag_oct_mul);
            } else if (rx_cmd == 'M' || rx_cmd == 'm') {
                if (s_diag_mode) {
                    s_diag_mute = !s_diag_mute;
                    hal_log_printf("$BUZ_TEST,mute=%u\r\n", s_diag_mute ? 1U : 0U);
                }
            } else if (rx_cmd == 'P' || rx_cmd == 'p') {
                if (!s_song_active) {
                    if (s_diag_mode) {
                        diag_exit();
                    }
                    s_dot_all_on = false;
                    s_sim_inject = false;
                    s_song_active = true;
                    s_song_idx = 0U;
                    s_song_step_ms = now_ms;
                    s_last_step_ms = (uint32_t)(now_ms - 20U);
                    hal_log_printf("$SONG,start=1\r\n");
                } else {
                    uint16_t zero_hz[3] = { 0U, 0U, 0U };
                    s_song_active = false;
                    buzzers_apply(zero_hz);
                    hal_log_printf("$SONG,stop=1\r\n");
                }
            } else if (rx_cmd == 'R' || rx_cmd == 'r') {
                s_raw_log = !s_raw_log;
                hal_log_printf("$RAW,enabled=%u\r\n", s_raw_log ? 1U : 0U);
            } else if (rx_cmd == 'Q' || rx_cmd == 'q') {
                uint16_t zero_hz[3] = { 0U, 0U, 0U };
                s_pc_audio_mute = true;
                buzzers_apply(zero_hz);
                hal_log_printf("$MUTE,hw=1\r\n");
            } else if (rx_cmd == 'U' || rx_cmd == 'u') {
                s_pc_audio_mute = false;
                hal_log_printf("$MUTE,hw=0\r\n");
            } else if (rx_cmd == '0') {
                uint16_t zero_hz[3] = { 0U, 0U, 0U };
                s_dot_all_on = false;
                s_sim_inject = false;
                s_song_active = false;
                s_raw_log = false;
                buzzers_apply(zero_hz);
                if (s_diag_mode) {
                    diag_exit();
                }
                hal_log_printf("$BUZ_TEST,stop=1\r\n");
            }
        }
    }

    evt_mode  = hal_btn_pop(BTN_IDX_MODE);
    evt_up    = hal_btn_pop(BTN_IDX_UP);
    evt_down  = hal_btn_pop(BTN_IDX_DOWN);
    evt_ready = hal_btn_pop(BTN_IDX_READY);

    if (!s_diag_mode && evt_up == UI_BTN_EVT_LONG_PRESS) {
        s_song_active = false;
        diag_enter(now_ms);
        return;
    }

    if (s_diag_mode) {
        run_hw_diag(now_ms, evt_mode, evt_up, evt_down, evt_ready);
        return;
    }

    if (s_song_active) {
        run_song_demo(now_ms);
        return;
    }

    /* 1. Poll USART1 (STM2-I) & USART6 (STM2-O) DMA rings */
    handle_peer_rx(&g_link_i, &s_peer_i, &s_ctrl_i, &s_seq_i, true, now_ms);
    handle_peer_rx(&g_link_o, &s_peer_o, &s_ctrl_o, &s_seq_o, false, now_ms);
    hal_uart_link_pump_tx(&g_link_i);
    hal_uart_link_pump_tx(&g_link_o);

    /* 2. Control-QoS Retries (15 ms x 3) */
    if (pkt_ctrl_tx_poll_retry(&s_ctrl_i, now_ms, &retry_f)) {
        (void)hal_uart_link_send_frame(&g_link_i, &retry_f);
    }
    if (pkt_ctrl_tx_poll_retry(&s_ctrl_o, now_ms, &retry_f)) {
        (void)hal_uart_link_send_frame(&g_link_o, &retry_f);
    }

    /* 3. Watchdog Tick (300 ms -> SAFE_HOLD fail-closed) */
    if (link_peer_tick(&s_peer_i, now_ms)) {
        hal_log_printf("$EXP4,SAFE_HOLD,peer=I,ms=%lu\r\n", (unsigned long)now_ms);
    }
    if (link_peer_tick(&s_peer_o, now_ms)) {
        hal_log_printf("$EXP4,SAFE_HOLD,peer=O,ms=%lu\r\n", (unsigned long)now_ms);
    }

    /* 4. Periodic 100 ms Heartbeat + LD2 Blink */
    if ((uint32_t)(now_ms - s_last_hb_ms) >= PKT_HEARTBEAT_PERIOD_MS) {
        s_last_hb_ms = now_ms;
        send_heartbeat(&g_link_i, &s_seq_i, &s_peer_i);
        send_heartbeat(&g_link_o, &s_seq_o, &s_peer_o);
        hal_led_toggle();
    }

    /* 5. Buttons & PC Serial Commands */
    if (evt_mode == UI_BTN_EVT_SHORT) {
        scale_mode_t next = (scale_mode_t)((s_core.cfg.scale_mode + 1U) % SCALE_MODE_COUNT);
        theremin_core_set_mode(&s_core, next, s_core.cfg.wave_preset, s_core.cfg.octave_shift);
        broadcast_mode_sync(now_ms);
    }
    if (evt_up == UI_BTN_EVT_SHORT) {
        wave_preset_t next = (wave_preset_t)((s_core.cfg.wave_preset + 1U) % WAVE_PRESET_COUNT);
        theremin_core_set_mode(&s_core, s_core.cfg.scale_mode, next, s_core.cfg.octave_shift);
        broadcast_mode_sync(now_ms);
    }
    if (evt_down == UI_BTN_EVT_SHORT) {
        int8_t oct = (s_core.cfg.octave_shift >= 1) ? -1 : (int8_t)(s_core.cfg.octave_shift + 1);
        theremin_core_set_mode(&s_core, s_core.cfg.scale_mode, s_core.cfg.wave_preset, oct);
        broadcast_mode_sync(now_ms);
    }
    if (evt_ready == UI_BTN_EVT_LONG_PRESS) {
        if (link_peer_try_hub_grant(&s_peer_i, &s_peer_o, true, &s_next_session_id)) {
            issue_bind_grant(now_ms);
        }
    }

    /* Serial commands handled at top of stm1_app_run() so 'A'/'S'/'B' work in any mode */

    /* 6. 50 Hz (20 ms) Real-Time Core Step -> Buzzers + Dot Matrix + STM2-O Servo Stream */
    hub_state = compute_hub_state();
    if ((uint32_t)(now_ms - s_last_step_ms) >= 20U) {
        uint32_t cyc_start = hal_cycles_now();
        bool armed = (hub_state == LINK_STATE_BOUND_RUN) || s_sim_inject;
        float input_mm[CORE_N_CH];
        uint8_t dot_buf[DOT_NUM_COLS];
        uint32_t i;

        s_last_step_ms = now_ms;

        if (s_sim_inject) {
            float phase = (float)(now_ms % 4000U) * (6.283185f / 4000.0f);
            for (i = 0U; i < CORE_N_CH; ++i) {
                input_mm[i] = CORE_EMPTY_MM;
            }
            input_mm[1] = 185.0f + 105.0f * sinf(phase);
            input_mm[4] = 185.0f - 105.0f * sinf(phase * 1.25f);
        } else {
            for (i = 0U; i < CORE_N_CH; ++i) {
                input_mm[i] = s_have_sensor_frame ? s_latest_raw_mm[i] : CORE_EMPTY_MM;
            }
        }

        theremin_core_step(&s_core, input_mm, armed, &s_out);

        /* Non-blocking bind confirmation jingle overrides audio for 210 ms */
        if (s_jingle_active) {
            uint32_t dt = (uint32_t)(now_ms - s_jingle_start_ms);
            uint16_t jhz[3] = { 0U, 0U, 0U };
            if (dt < 70U) {
                jhz[0] = 523U;
            } else if (dt < 140U) {
                jhz[0] = 523U; jhz[1] = 659U;
            } else if (dt < 210U) {
                jhz[0] = 523U; jhz[1] = 659U; jhz[2] = 784U;
            } else {
                s_jingle_active = false;
            }
            if (s_jingle_active) {
                buzzers_apply(jhz);
            } else {
                buzzers_apply_expr(s_out.voices_hz, s_out.voices_duty_pm);
            }
        } else {
            buzzers_apply_expr(s_out.voices_hz, s_out.voices_duty_pm);
        }

        theremin_render_dot24x8(&s_out,
                                s_sim_inject ? LINK_STATE_BOUND_RUN : hub_state,
                                now_ms, false, dot_buf);
        dot_fb_commit(dot_buf);

        /* Stream SERVO_6CH to STM2-O */
        {
            pkt_frame_t sf = {0};
            pkt_servo_6ch_t s6 = {0};
            for (i = 0U; i < CORE_N_CH; ++i) {
                s6.pulse_us[i] = s_out.servo_u16[i];
            }
            s6.armed = armed ? 1U : 0U;
            s6.wave_preset = (uint8_t)(s_core.cfg.wave_preset & 0x01U);

            sf.qos        = PKT_QOS_STREAM;
            sf.type       = PKT_TYPE_SERVO_6CH;
            sf.seq        = s_seq_o++;
            sf.session_id = s_peer_o.session_id;
            pkt_pack_servo_6ch(&s6, sf.payload);
            (void)hal_uart_link_send_frame(&g_link_o, &sf);
        }

        /* 10 Hz CSV Experiment Telemetry on USART2 */
        s_last_exec_us = hal_cycles_to_us(hal_cycles_now() - cyc_start);
        if ((uint32_t)(now_ms - s_last_log_ms) >= 100U) {
            s_last_log_ms = now_ms;
            hal_log_printf("$EXP,ms=%lu,st=%u,us=%lu,h=%u,bin=%d,s0=%u,s5=%u,errI=%lu,errO=%lu\r\n",
                           (unsigned long)now_ms,
                           (unsigned)hub_state,
                           (unsigned long)s_last_exec_us,
                           (unsigned)s_out.active_hands,
                           (int)s_out.lead_bin,
                           (unsigned)s_out.servo_u16[0],
                           (unsigned)s_out.servo_u16[5],
                           (unsigned long)g_link_i.parser.crc_err_count,
                           (unsigned long)g_link_o.parser.crc_err_count);
            if (s_raw_log) {
                int32_t x10 = (s_out.active_hands >= 1U) ? (int32_t)rintf(s_out.hand[0].x_pos * 10.0f) : -1;
                int32_t zmm = (s_out.active_hands >= 1U) ? (int32_t)rintf(s_out.hand[0].d_min_mm) : -1;
                hal_log_printf("$RAW,d=%u,%u,%u,%u,%u,%u,x10=%d,z=%d,hz=%u,du=%u,%u,%u\r\n",
                               (unsigned)s_latest_raw_mm[0], (unsigned)s_latest_raw_mm[1],
                               (unsigned)s_latest_raw_mm[2], (unsigned)s_latest_raw_mm[3],
                               (unsigned)s_latest_raw_mm[4], (unsigned)s_latest_raw_mm[5],
                               (int)x10, (int)zmm, (unsigned)s_out.voices_hz[0],
                               (unsigned)s_out.voices_duty_pm[0],
                               (unsigned)s_out.voices_duty_pm[1],
                               (unsigned)s_out.voices_duty_pm[2]);
            }
        }
    }

    /* 7. Non-Blocking Incremental LCD Refresh (<= 10 Hz, <= 4 dirty chars/pass) */
    {
        uint8_t h1_ch = (s_out.active_hands >= 1U) ? (uint8_t)(rintf(s_out.hand[0].x_pos) + 1.0f) : 0U;
        uint8_t h1_cm = (s_out.active_hands >= 1U) ? (uint8_t)(s_out.hand[0].d_min_mm / 10.0f) : 0U;
        uint8_t h2_ch = (s_out.active_hands >= 2U) ? (uint8_t)(rintf(s_out.hand[1].x_pos) + 1.0f) : 0U;
        uint8_t h2_cm = (s_out.active_hands >= 2U) ? (uint8_t)(s_out.hand[1].d_min_mm / 10.0f) : 0U;

        ui_format_stm1(hub_state, s_peer_i.state, s_peer_o.state,
                       s_core.cfg.scale_mode, s_out.note_name,
                       s_out.active_hands, h1_ch, h1_cm, h2_ch, h2_cm,
                       r0, r1);
        hal_lcd_nb_update(&s_lcd, r0, r1, now_ms);
    }

    emit_play_frame(now_ms);
    emit_stat1(now_ms, s_last_exec_us);
}
