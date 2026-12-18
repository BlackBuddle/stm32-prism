#include "hal_lcd_nb.h"
#include "pinmap_3node.h"
#include "lcd.h"

#include <string.h>

#define NB_LCD_RS             0x01U
#define NB_LCD_E              0x04U
#define NB_LCD_BL             0x08U
#define NB_LCD_I2C_TIMEOUT_MS 3U

static I2C_HandleTypeDef *s_hi2c = NULL;
static uint16_t           s_lcd_addr = LCD_I2C_ADDR_PRIMARY_8BIT;
static bool               s_lcd_online = false;
static bool               s_lcd_io_err = false;
static uint8_t            s_rec_state = 0U;
static uint32_t           s_rec_next_ms = 0U;

static bool nb_i2c_write_nibble(uint8_t high_nibble, uint8_t rs_mask)
{
    uint8_t base;
    uint8_t seq[3];

    if (s_hi2c == NULL) {
        s_lcd_io_err = true;
        return false;
    }

    base   = (uint8_t)((high_nibble & 0xF0U) | rs_mask | NB_LCD_BL);
    seq[0] = base;
    seq[1] = (uint8_t)(base | NB_LCD_E);
    seq[2] = base;

    if (HAL_I2C_Master_Transmit(s_hi2c, s_lcd_addr, seq, 3U, NB_LCD_I2C_TIMEOUT_MS) != HAL_OK) {
        s_lcd_io_err = true;
        return false;
    }
    return true;
}

static bool nb_i2c_write_byte(uint8_t val, uint8_t rs_mask)
{
    if (!nb_i2c_write_nibble(val, rs_mask)) {
        return false;
    }
    return nb_i2c_write_nibble((uint8_t)(val << 4U), rs_mask);
}

static void lcd_ops_set_cursor(uint8_t row, uint8_t col)
{
    uint8_t addr;
    if (!s_lcd_online || s_lcd_io_err) {
        return;
    }
    addr = (uint8_t)(0x80U | ((row % 2U) * 0x40U + (col % 16U)));
    (void)nb_i2c_write_byte(addr, 0U);
}

static void lcd_ops_put_char(char ch)
{
    if (!s_lcd_online || s_lcd_io_err) {
        return;
    }
    (void)nb_i2c_write_byte((uint8_t)ch, NB_LCD_RS);
}

static const ui_lcd_ops_t kLcdOps = {
    lcd_ops_set_cursor,
    lcd_ops_put_char
};

bool hal_lcd_nb_init(I2C_HandleTypeDef *hi2c, ui_lcd_ctx_t *ctx)
{
    ui_lcd_ctx_init(ctx);
    s_hi2c = hi2c;
    s_lcd_addr = LCD_I2C_ADDR_PRIMARY_8BIT;
    s_lcd_online = false;
    s_lcd_io_err = false;
    s_rec_state = 0U;
    s_rec_next_ms = 0U;

    if (hi2c == NULL) {
        return false;
    }

    /* Probe PCF8574 backpack (0x27 primary, 0x3F fallback) once at boot with 5 ms timeout */
    if (HAL_I2C_IsDeviceReady(hi2c, LCD_I2C_ADDR_PRIMARY_8BIT, 1U, 5U) == HAL_OK) {
        s_lcd_addr = LCD_I2C_ADDR_PRIMARY_8BIT;
        LCD_Init(hi2c);
        s_lcd_online = true;
    } else if (HAL_I2C_IsDeviceReady(hi2c, LCD_I2C_ADDR_FALLBACK_8BIT, 1U, 5U) == HAL_OK) {
        s_lcd_addr = LCD_I2C_ADDR_FALLBACK_8BIT;
        s_lcd_online = true;
        s_rec_state = 1U;
        s_rec_next_ms = 0U;
    }
    return s_lcd_online;
}

bool hal_lcd_nb_is_online(void)
{
    return s_lcd_online;
}

static void step_lcd_recovery(ui_lcd_ctx_t *ctx, uint32_t now_ms)
{
    if ((int32_t)(now_ms - s_rec_next_ms) < 0) {
        return;
    }

    switch (s_rec_state) {
    case 1U: {
        uint8_t idle = NB_LCD_BL;
        (void)HAL_I2C_DeInit(s_hi2c);
        (void)HAL_I2C_Init(s_hi2c);
        s_lcd_io_err = false;
        if (HAL_I2C_Master_Transmit(s_hi2c, s_lcd_addr, &idle, 1U, NB_LCD_I2C_TIMEOUT_MS) == HAL_OK &&
            nb_i2c_write_nibble(0x30U, 0U)) {
            s_rec_state = 2U;
            s_rec_next_ms = now_ms + 6U;
        } else {
            s_rec_next_ms = now_ms + 500U;
        }
        break;
    }
    case 2U:
        s_lcd_io_err = false;
        if (nb_i2c_write_nibble(0x30U, 0U)) {
            s_rec_state = 3U;
            s_rec_next_ms = now_ms + 2U;
        } else {
            s_rec_state = 1U;
            s_rec_next_ms = now_ms + 500U;
        }
        break;
    case 3U:
        s_lcd_io_err = false;
        if (nb_i2c_write_nibble(0x30U, 0U)) {
            s_rec_state = 4U;
            s_rec_next_ms = now_ms + 2U;
        } else {
            s_rec_state = 1U;
            s_rec_next_ms = now_ms + 500U;
        }
        break;
    case 4U:
        s_lcd_io_err = false;
        if (nb_i2c_write_nibble(0x20U, 0U)) {
            s_rec_state = 5U;
            s_rec_next_ms = now_ms + 2U;
        } else {
            s_rec_state = 1U;
            s_rec_next_ms = now_ms + 500U;
        }
        break;
    case 5U:
    default:
        s_lcd_io_err = false;
        if (nb_i2c_write_byte(0x28U, 0U) &&
            nb_i2c_write_byte(0x0CU, 0U) &&
            nb_i2c_write_byte(0x06U, 0U)) {
            s_rec_state = 0U;
            s_lcd_io_err = false;
            memset(ctx->shadow, 0xFF, sizeof(ctx->shadow));
            ctx->scan_pos = 0U;
            ctx->last_frame_ms = (uint32_t)(now_ms - UI_LCD_REFRESH_MS);
        } else {
            s_rec_state = 1U;
            s_rec_next_ms = now_ms + 500U;
        }
        break;
    }
}

void hal_lcd_nb_update(ui_lcd_ctx_t *ctx, const char *row0, const char *row1, uint32_t now_ms)
{
    if (ctx == NULL) {
        return;
    }
    ui_lcd_set_lines(ctx, row0, row1);

    if (!s_lcd_online) {
        return;
    }
    if (s_rec_state != 0U) {
        step_lcd_recovery(ctx, now_ms);
        return;
    }

    s_lcd_io_err = false;
    (void)ui_lcd_flush_step(ctx, now_ms, &kLcdOps);
    if (s_lcd_io_err) {
        s_rec_state = 1U;
        s_rec_next_ms = now_ms + 50U;
    }
}
