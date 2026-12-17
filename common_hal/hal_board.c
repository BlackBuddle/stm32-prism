#include "hal_board.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

TIM_HandleTypeDef  g_htim2;
I2C_HandleTypeDef  g_hi2c1;
UART_HandleTypeDef g_huart2;

static volatile uint32_t s_tick_ms = 0U;
static hal_tick_1ms_cb_t s_user_1ms_cb = NULL;
static ui_btn_tracker_t  s_btns[BTN_NUM_COUNT];

/* Non-blocking USART2 TX & RX ring buffers */
#define LOG_TX_RING_SIZE 1024U
#define LOG_RX_RING_SIZE 64U

static uint8_t           s_log_tx_ring[LOG_TX_RING_SIZE];
static volatile uint16_t s_log_tx_head = 0U;
static volatile uint16_t s_log_tx_tail = 0U;

static uint8_t           s_log_rx_ring[LOG_RX_RING_SIZE];
static volatile uint16_t s_log_rx_head = 0U;
static volatile uint16_t s_log_rx_tail = 0U;

void hal_board_error_handler(void)
{
    __disable_irq();
    while (1) {
        /* Fail-safe halt */
    }
}

static void system_clock_100mhz(void)
{
    RCC_OscInitTypeDef osc = {0};
    RCC_ClkInitTypeDef clk = {0};

    __HAL_RCC_PWR_CLK_ENABLE();
    __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

    osc.OscillatorType      = RCC_OSCILLATORTYPE_HSI;
    osc.HSIState            = RCC_HSI_ON;
    osc.HSICalibrationValue = RCC_HSICALIBRATION_DEFAULT;
    osc.PLL.PLLState        = RCC_PLL_ON;
    osc.PLL.PLLSource       = RCC_PLLSOURCE_HSI;
    osc.PLL.PLLM            = 8U;
    osc.PLL.PLLN            = 100U;
    osc.PLL.PLLP            = RCC_PLLP_DIV2;
    osc.PLL.PLLQ            = 4U;
    if (HAL_RCC_OscConfig(&osc) != HAL_OK) {
        hal_board_error_handler();
    }

    clk.ClockType      = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK |
                         RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
    clk.SYSCLKSource   = RCC_SYSCLKSOURCE_PLLCLK;
    clk.AHBCLKDivider  = RCC_SYSCLK_DIV1;
    clk.APB1CLKDivider = RCC_HCLK_DIV2;  /* 50 MHz APB1 -> 100 MHz APB1 timers */
    clk.APB2CLKDivider = RCC_HCLK_DIV1;  /* 100 MHz APB2 -> 100 MHz APB2 timers */
    if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_3) != HAL_OK) {
        hal_board_error_handler();
    }
}

void hal_dwt_init(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->CYCCNT = 0U;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
}

uint32_t hal_cycles_now(void)
{
    return DWT->CYCCNT;
}

uint32_t hal_cycles_to_us(uint32_t cycles)
{
    return cycles / (SYS_HCLK_HZ / 1000000UL);
}

void hal_delay_us_dwt(uint32_t us)
{
    uint32_t start = DWT->CYCCNT;
    uint32_t ticks = us * (SYS_HCLK_HZ / 1000000UL);
    while ((uint32_t)(DWT->CYCCNT - start) < ticks) {
        /* Bounded short pulse wait (e.g. 10 us HC-SR04 TRIG) */
    }
}

uint32_t hal_tick_ms(void)
{
    return s_tick_ms;
}

uint16_t hal_make_boot_nonce(uint8_t node_id)
{
    uint32_t mix = HAL_GetUIDw0() ^ HAL_GetUIDw1() ^ HAL_GetUIDw2() ^ DWT->CYCCNT ^ ((uint32_t)node_id << 8U);
    uint16_t nonce = (uint16_t)((mix ^ (mix >> 16U)) & 0xFFFFU);
    return (nonce == 0U) ? 0xA501U : nonce;
}

static void init_common_gpio(void)
{
    GPIO_InitTypeDef gpio = {0};

    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_DMA2_CLK_ENABLE();

    /* LD2 Status LED: PA5 */
    HAL_GPIO_WritePin(LED_STATUS_PORT, LED_STATUS_PIN, GPIO_PIN_RESET);
    gpio.Pin   = LED_STATUS_PIN;
    gpio.Mode  = GPIO_MODE_OUTPUT_PP;
    gpio.Pull  = GPIO_NOPULL;
    gpio.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(LED_STATUS_PORT, &gpio);

    /* 4x Local Push Buttons: PC10..PC13 Pull-Up (Active-Low) */
    gpio.Pin  = BTN_MODE_PIN | BTN_UP_PIN | BTN_DOWN_PIN | BTN_READY_PIN;
    gpio.Mode = GPIO_MODE_INPUT;
    gpio.Pull = GPIO_PULLUP;
    HAL_GPIO_Init(GPIOC, &gpio);
}

static void init_tim2_1ms(void)
{
    __HAL_RCC_TIM2_CLK_ENABLE();

    g_htim2.Instance               = TIM2;
    g_htim2.Init.Prescaler         = SYS_TIM2_PSC;
    g_htim2.Init.CounterMode       = TIM_COUNTERMODE_UP;
    g_htim2.Init.Period            = SYS_TIM2_ARR;
    g_htim2.Init.ClockDivision     = TIM_CLOCKDIVISION_DIV1;
    g_htim2.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
    if (HAL_TIM_Base_Init(&g_htim2) != HAL_OK) {
        hal_board_error_handler();
    }

    HAL_NVIC_SetPriority(TIM2_IRQn, 2U, 0U);
    HAL_NVIC_EnableIRQ(TIM2_IRQn);
    HAL_TIM_Base_Start_IT(&g_htim2);
}

static void init_i2c1_lcd(void)
{
    GPIO_InitTypeDef gpio = {0};

    __HAL_RCC_I2C1_CLK_ENABLE();

    gpio.Pin       = LCD_I2C_SCL_PIN | LCD_I2C_SDA_PIN;
    gpio.Mode      = GPIO_MODE_AF_OD;
    gpio.Pull      = GPIO_PULLUP;
    gpio.Speed     = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio.Alternate = LCD_I2C_AF;
    HAL_GPIO_Init(LCD_I2C_SCL_PORT, &gpio);

    g_hi2c1.Instance             = LCD_I2C_INSTANCE;
    g_hi2c1.Init.ClockSpeed      = I2C_LCD_CLOCK_HZ;
    g_hi2c1.Init.DutyCycle       = I2C_DUTYCYCLE_2;
    g_hi2c1.Init.OwnAddress1     = 0U;
    g_hi2c1.Init.AddressingMode  = I2C_ADDRESSINGMODE_7BIT;
    g_hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
    g_hi2c1.Init.OwnAddress2     = 0U;
    g_hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
    g_hi2c1.Init.NoStretchMode   = I2C_NOSTRETCH_DISABLE;
    (void)HAL_I2C_Init(&g_hi2c1);
}

static void init_usart2_logger(void)
{
    GPIO_InitTypeDef gpio = {0};

    __HAL_RCC_USART2_CLK_ENABLE();

    gpio.Pin       = LOG_UART_TX_PIN | LOG_UART_RX_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_PULLUP;
    gpio.Speed     = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio.Alternate = LOG_UART_AF;
    HAL_GPIO_Init(LOG_UART_TX_PORT, &gpio);

    g_huart2.Instance          = LOG_UART_INSTANCE;
    g_huart2.Init.BaudRate     = LOG_UART_BAUD;
    g_huart2.Init.WordLength   = UART_WORDLENGTH_8B;
    g_huart2.Init.StopBits     = UART_STOPBITS_1;
    g_huart2.Init.Parity       = UART_PARITY_NONE;
    g_huart2.Init.Mode         = UART_MODE_TX_RX;
    g_huart2.Init.HwFlowCtl    = UART_HWCONTROL_NONE;
    g_huart2.Init.OverSampling = UART_OVERSAMPLING_16;
    if (HAL_UART_Init(&g_huart2) != HAL_OK) {
        hal_board_error_handler();
    }

    __HAL_UART_ENABLE_IT(&g_huart2, UART_IT_RXNE);
    HAL_NVIC_SetPriority(USART2_IRQn, 3U, 0U);
    HAL_NVIC_EnableIRQ(USART2_IRQn);
}

void hal_board_init(hal_tick_1ms_cb_t user_1ms_cb)
{
    uint8_t i;

    HAL_Init();
    system_clock_100mhz();
    hal_dwt_init();

    s_user_1ms_cb = user_1ms_cb;
    for (i = 0U; i < BTN_NUM_COUNT; ++i) {
        ui_btn_init(&s_btns[i]);
    }

    init_common_gpio();
    init_i2c1_lcd();
    init_usart2_logger();
    init_tim2_1ms();
}

void hal_led_set(bool on)
{
    HAL_GPIO_WritePin(LED_STATUS_PORT, LED_STATUS_PIN, on ? GPIO_PIN_SET : GPIO_PIN_RESET);
}

void hal_led_toggle(void)
{
    HAL_GPIO_TogglePin(LED_STATUS_PORT, LED_STATUS_PIN);
}

bool hal_btn_raw_pressed(uint8_t btn_idx)
{
    uint16_t pin;
    switch (btn_idx) {
    case BTN_IDX_MODE:  pin = BTN_MODE_PIN;  break;
    case BTN_IDX_UP:    pin = BTN_UP_PIN;    break;
    case BTN_IDX_DOWN:  pin = BTN_DOWN_PIN;  break;
    case BTN_IDX_READY: pin = BTN_READY_PIN; break;
    default:            return false;
    }
    return (HAL_GPIO_ReadPin(GPIOC, pin) == GPIO_PIN_RESET);
}

uint8_t hal_btn_raw_mask(void)
{
    uint8_t mask = 0U;
    uint8_t i;
    for (i = 0U; i < BTN_NUM_COUNT; ++i) {
        if (hal_btn_raw_pressed(i)) {
            mask |= (uint8_t)(1U << i);
        }
    }
    return mask;
}

bool hal_boot_diag_requested(void)
{
    return hal_btn_raw_pressed(BTN_IDX_MODE);
}

void hal_btn_inject(uint8_t btn_idx, ui_btn_event_t evt)
{
    if (btn_idx >= BTN_NUM_COUNT) {
        return;
    }
    ui_btn_inject(&s_btns[btn_idx], evt);
}

ui_btn_event_t hal_btn_pop(uint8_t btn_idx)
{
    if (btn_idx >= BTN_NUM_COUNT) {
        return UI_BTN_EVT_NONE;
    }
    return ui_btn_pop_event(&s_btns[btn_idx]);
}

bool hal_cmd_feed_byte(hal_cmd_line_t *ctx, uint8_t byte, char out_line[32], bool *was_line_byte)
{
    if (ctx == NULL) {
        if (was_line_byte != NULL) {
            *was_line_byte = false;
        }
        return false;
    }

    if (!ctx->active) {
        if (byte == (uint8_t)'!') {
            ctx->active = true;
            ctx->len = 0U;
            if (was_line_byte != NULL) {
                *was_line_byte = true;
            }
            return false;
        }
        if (was_line_byte != NULL) {
            *was_line_byte = false;
        }
        return false;
    }

    if (was_line_byte != NULL) {
        *was_line_byte = true;
    }

    if (byte == (uint8_t)'\r' || byte == (uint8_t)'\n') {
        bool non_empty;
        ctx->buf[ctx->len] = '\0';
        if (out_line != NULL) {
            memcpy(out_line, ctx->buf, (size_t)ctx->len + 1U);
            non_empty = (out_line[0] != '\0');
        } else {
            non_empty = false;
        }
        ctx->active = false;
        ctx->len = 0U;
        return non_empty;
    }

    if (ctx->len < 31U) {
        ctx->buf[ctx->len++] = (char)byte;
    } else {
        ctx->active = false;
        ctx->len = 0U;
    }
    return false;
}

bool hal_cmd_handle_common(const char *line, const char *node_name, uint32_t now_ms, bool *force_stat_out)
{
    if (line == NULL) {
        return false;
    }

    if (strncmp(line, "BTN,", 4U) == 0 &&
        line[4] >= '0' && line[4] <= '3' &&
        line[5] == ',' &&
        (line[6] == 'S' || line[6] == 's' || line[6] == 'L' || line[6] == 'l') &&
        line[7] == '\0') {
        uint8_t idx = (uint8_t)(line[4] - '0');
        bool is_long = (line[6] == 'L' || line[6] == 'l');
        hal_btn_inject(idx, is_long ? UI_BTN_EVT_LONG_PRESS : UI_BTN_EVT_SHORT);
        hal_log_printf("$ACK,BTN,%u,%c\r\n", (unsigned)idx, is_long ? 'L' : 'S');
        return true;
    }

    if (strcmp(line, "PING") == 0) {
        hal_log_printf("$PONG,%s,ms=%lu\r\n",
                       (node_name != NULL) ? node_name : "NODE",
                       (unsigned long)now_ms);
        return true;
    }

    if (strcmp(line, "STAT") == 0) {
        if (force_stat_out != NULL) {
            *force_stat_out = true;
        }
        return true;
    }

    return false;
}

void hal_board_on_tim2_period_elapsed(void)
{
    uint8_t i;
    s_tick_ms++;

    for (i = 0U; i < BTN_NUM_COUNT; ++i) {
        ui_btn_tick_1ms(&s_btns[i], hal_btn_raw_pressed(i), s_tick_ms);
    }

    if (s_user_1ms_cb != NULL) {
        s_user_1ms_cb(s_tick_ms);
    }
}

void hal_log_write(const char *str)
{
    if (str == NULL) {
        return;
    }
    while (*str != '\0') {
        uint16_t next = (uint16_t)((s_log_tx_head + 1U) % LOG_TX_RING_SIZE);
        if (next == s_log_tx_tail) {
            break; /* Drop excess telemetry instead of blocking real-time loop */
        }
        s_log_tx_ring[s_log_tx_head] = (uint8_t)(*str++);
        s_log_tx_head = next;
    }
    __HAL_UART_ENABLE_IT(&g_huart2, UART_IT_TXE);
}

void hal_log_printf(const char *fmt, ...)
{
    char buf[256];
    va_list args;
    va_start(args, fmt);
    (void)vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);
    hal_log_write(buf);
}

bool hal_log_pop_rx_byte(uint8_t *out_byte)
{
    if (out_byte == NULL || s_log_rx_head == s_log_rx_tail) {
        return false;
    }
    *out_byte = s_log_rx_ring[s_log_rx_tail];
    s_log_rx_tail = (uint16_t)((s_log_rx_tail + 1U) % LOG_RX_RING_SIZE);
    return true;
}

void hal_board_on_usart2_irq(void)
{
    uint32_t sr = USART2->SR;

    if ((sr & (USART_SR_ORE | USART_SR_FE | USART_SR_NE | USART_SR_PE)) != 0U) {
        volatile uint32_t dummy = USART2->DR;
        (void)dummy;
    }

    if ((sr & USART_SR_RXNE) != 0U) {
        uint8_t b = (uint8_t)(USART2->DR & 0xFFU);
        uint16_t next = (uint16_t)((s_log_rx_head + 1U) % LOG_RX_RING_SIZE);
        if (next != s_log_rx_tail) {
            s_log_rx_ring[s_log_rx_head] = b;
            s_log_rx_head = next;
        }
    }

    if (((sr & USART_SR_TXE) != 0U) && ((USART2->CR1 & USART_CR1_TXEIE) != 0U)) {
        if (s_log_tx_head != s_log_tx_tail) {
            USART2->DR = s_log_tx_ring[s_log_tx_tail];
            s_log_tx_tail = (uint16_t)((s_log_tx_tail + 1U) % LOG_TX_RING_SIZE);
        } else {
            __HAL_UART_DISABLE_IT(&g_huart2, UART_IT_TXE);
        }
    }
}
