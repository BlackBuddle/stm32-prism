#ifndef COMMON_UI_UI_VIEW_H_
#define COMMON_UI_UI_VIEW_H_

#include <stdbool.h>
#include <stdint.h>

#include "pkt_protocol.h"

#define UI_LCD_ROWS             2U
#define UI_LCD_COLS             16U
#define UI_LCD_REFRESH_MS       100U  /* <= 10 Hz refresh cadence */
#define UI_LCD_MAX_CHARS_PASS   2U    /* Max dirty chars written per main-loop pass (<= 3.2 ms I2C) */
#define UI_BTN_DEBOUNCE_PRESS   5U    /* 5 ms press debounce */
#define UI_BTN_DEBOUNCE_RELEASE 20U   /* 20 ms release debounce */
#define UI_BTN_LONG_PRESS_MS    1500U

typedef enum {
    UI_BTN_EVT_NONE       = 0U,
    UI_BTN_EVT_SHORT      = 1U,
    UI_BTN_EVT_LONG_PRESS = 2U
} ui_btn_event_t;

typedef struct {
    uint8_t  press_cnt;
    uint8_t  release_cnt;
    bool     pressed;
    bool     long_fired;
    uint32_t press_start_ms;
    ui_btn_event_t pending_evt;
} ui_btn_tracker_t;

typedef struct {
    void (*set_cursor)(uint8_t row, uint8_t col);
    void (*put_char)(char ch);
} ui_lcd_ops_t;

typedef struct {
    char     shadow[UI_LCD_ROWS][UI_LCD_COLS];
    char     target[UI_LCD_ROWS][UI_LCD_COLS];
    bool     initialized;
    uint8_t  scan_pos;       /* 0..31 cursor across 2x16 cells */
    uint32_t last_frame_ms;
    uint32_t chars_written;
} ui_lcd_ctx_t;

/* ---------- Button Debounce & Gesture API ---------- */
void ui_btn_init(ui_btn_tracker_t *b);
void ui_btn_tick_1ms(ui_btn_tracker_t *b, bool raw_active_low_pressed, uint32_t now_ms);
void ui_btn_inject(ui_btn_tracker_t *b, ui_btn_event_t evt);
ui_btn_event_t ui_btn_pop_event(ui_btn_tracker_t *b);

/* ---------- Non-Blocking Incremental LCD API ---------- */
void ui_lcd_ctx_init(ui_lcd_ctx_t *ctx);
void ui_lcd_set_lines(ui_lcd_ctx_t *ctx, const char *row0, const char *row1);
uint8_t ui_lcd_flush_step(ui_lcd_ctx_t *ctx, uint32_t now_ms, const ui_lcd_ops_t *ops);

/* ---------- Exact 16-Char Row Formatters (Zero Overflow) ---------- */
void ui_format_stm1(link_state_t hub_state,
                    link_state_t peer_i_state,
                    link_state_t peer_o_state,
                    scale_mode_t scale_mode,
                    const char note_name[4],
                    uint8_t active_hands,
                    uint8_t h1_ch,
                    uint8_t h1_cm,
                    uint8_t h2_ch,
                    uint8_t h2_cm,
                    char out_row0[17],
                    char out_row1[17]);

void ui_format_stm2_i(link_state_t state,
                      bool cal_active,
                      uint8_t scan_hz,
                      uint8_t err_cnt,
                      const uint16_t dist_mm[6],
                      char out_row0[17],
                      char out_row1[17]);

void ui_format_stm2_o(link_state_t state,
                      wave_preset_t preset,
                      const uint16_t pulse_us[6],
                      char out_row0[17],
                      char out_row1[17]);

void ui_format_diag(uint8_t node_id,
                    uint8_t sub_step,
                    const char *detail_16,
                    char out_row0[17],
                    char out_row1[17]);

#endif /* COMMON_UI_UI_VIEW_H_ */
