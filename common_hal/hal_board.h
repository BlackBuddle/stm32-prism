#ifndef COMMON_HAL_HAL_BOARD_H_
#define COMMON_HAL_HAL_BOARD_H_

#include <stdbool.h>
#include <stdint.h>

#include "stm32f4xx_hal.h"
#include "pinmap_3node.h"
#include "ui_view.h"

extern TIM_HandleTypeDef  g_htim2;
extern I2C_HandleTypeDef  g_hi2c1;
extern UART_HandleTypeDef g_huart2;

typedef void (*hal_tick_1ms_cb_t)(uint32_t tick_ms);

void     hal_board_init(hal_tick_1ms_cb_t user_1ms_cb);
void     hal_board_error_handler(void);

/* DWT 10 ns cycle counter & 1 ms monotonic tick */
void     hal_dwt_init(void);
uint32_t hal_cycles_now(void);
uint32_t hal_cycles_to_us(uint32_t cycles);
void     hal_delay_us_dwt(uint32_t us);
uint32_t hal_tick_ms(void);
uint16_t hal_make_boot_nonce(uint8_t node_id);

/* Status LED & Common 4-Button Access */
void     hal_led_set(bool on);
void     hal_led_toggle(void);
bool     hal_btn_raw_pressed(uint8_t btn_idx);
bool     hal_boot_diag_requested(void);
ui_btn_event_t hal_btn_pop(uint8_t btn_idx);

/* Non-Blocking USART2 PC CSV Logger & RX Command Poll (Zero HAL_UART_Transmit) */
void     hal_log_write(const char *str);
void     hal_log_printf(const char *fmt, ...);
bool     hal_log_pop_rx_byte(uint8_t *out_byte);
void     hal_board_on_usart2_irq(void);
void     hal_board_on_tim2_period_elapsed(void);

#endif /* COMMON_HAL_HAL_BOARD_H_ */
