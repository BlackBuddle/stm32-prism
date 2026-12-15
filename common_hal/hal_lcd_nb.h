#ifndef COMMON_HAL_HAL_LCD_NB_H_
#define COMMON_HAL_HAL_LCD_NB_H_

#include <stdbool.h>
#include <stdint.h>

#include "stm32f4xx_hal.h"
#include "ui_view.h"

/* Boot-time probe + non-blocking incremental LCD adapter wrapping 00_Common_Drivers/lcd.c */
bool hal_lcd_nb_init(I2C_HandleTypeDef *hi2c, ui_lcd_ctx_t *ctx);
bool hal_lcd_nb_is_online(void);
void hal_lcd_nb_update(ui_lcd_ctx_t *ctx, const char *row0, const char *row1, uint32_t now_ms);

#endif /* COMMON_HAL_HAL_LCD_NB_H_ */
