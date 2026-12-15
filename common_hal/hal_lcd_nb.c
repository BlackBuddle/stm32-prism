#include "hal_lcd_nb.h"
#include "pinmap_3node.h"
#include "lcd.h"

static bool s_lcd_online = false;

static void lcd_ops_set_cursor(uint8_t row, uint8_t col)
{
    if (s_lcd_online) {
        LCD_Cursor(row, col);
    }
}

static void lcd_ops_put_char(char ch)
{
    if (s_lcd_online) {
        LCD_Char((uint8_t)ch);
    }
}

static const ui_lcd_ops_t kLcdOps = {
    lcd_ops_set_cursor,
    lcd_ops_put_char
};

bool hal_lcd_nb_init(I2C_HandleTypeDef *hi2c, ui_lcd_ctx_t *ctx)
{
    ui_lcd_ctx_init(ctx);
    s_lcd_online = false;

    if (hi2c == NULL) {
        return false;
    }

    /* Probe PCF8574 backpack (0x27) once at boot with 5 ms timeout; skip runtime I2C if absent */
    if (HAL_I2C_IsDeviceReady(hi2c, LCD_I2C_ADDR_PRIMARY_8BIT, 1U, 5U) == HAL_OK) {
        LCD_Init(hi2c);
        s_lcd_online = true;
    }
    return s_lcd_online;
}

bool hal_lcd_nb_is_online(void)
{
    return s_lcd_online;
}

void hal_lcd_nb_update(ui_lcd_ctx_t *ctx, const char *row0, const char *row1, uint32_t now_ms)
{
    if (!s_lcd_online || ctx == NULL) {
        return;
    }
    ui_lcd_set_lines(ctx, row0, row1);
    (void)ui_lcd_flush_step(ctx, now_ms, &kLcdOps);
}
