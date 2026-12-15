#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "ui_view.h"

static char    s_vscreen[2][16];
static uint8_t s_cur_r = 0U;
static uint8_t s_cur_c = 0U;
static uint32_t s_write_calls = 0U;

static void mock_set_cursor(uint8_t row, uint8_t col)
{
    assert(row < 2U && col < 16U);
    s_cur_r = row;
    s_cur_c = col;
}

static void mock_put_char(char ch)
{
    assert(s_cur_r < 2U && s_cur_c < 16U);
    s_vscreen[s_cur_r][s_cur_c] = ch;
    if (s_cur_c < 15U) {
        s_cur_c++;
    }
    s_write_calls++;
}

static const ui_lcd_ops_t kMockOps = {
    mock_set_cursor,
    mock_put_char
};

static void test_exact_16col_formatters(void)
{
    char r0[17], r1[17];
    uint16_t dist[6] = { 180U, 220U, 600U, 600U, 310U, 600U };
    uint16_t srv[6]  = { 1500U, 1720U, 1380U, 1250U, 1520U, 1500U };

    /* STM1: Unbound, Bound (1-hand & 2-hand), Safe */
    ui_format_stm1(LINK_STATE_READY_WAIT, LINK_STATE_READY_WAIT, LINK_STATE_LINKED,
                   SCALE_MODE_PENTATONIC, "C4 ", 0U, 0U, 0U, 0U, 0U, r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);

    ui_format_stm1(LINK_STATE_BOUND_RUN, LINK_STATE_BOUND_RUN, LINK_STATE_BOUND_RUN,
                   SCALE_MODE_PENTATONIC, "C4 ", 2U, 2U, 18U, 5U, 31U, r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);
    assert(strstr(r0, "PENTA") != NULL);

    ui_format_stm1(LINK_STATE_SAFE_HOLD, LINK_STATE_SAFE_HOLD, LINK_STATE_BOUND_RUN,
                   SCALE_MODE_C_MAJOR, "---", 0U, 0U, 0U, 0U, 0U, r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);
    assert(strstr(r0, "SAFE") != NULL);

    /* STM2-I: 6ch cm summary in exact 16 cols */
    ui_format_stm2_i(LINK_STATE_BOUND_RUN, false, 55U, 0U, dist, r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);
    assert(strcmp(r0, "I:RUN E0 | 18 22") == 0);
    assert(strcmp(r1, "55Hz|-- -- 31 --") == 0);

    /* STM2-O: 6ch 3-digit servo degrees in exact 16 cols */
    ui_format_stm2_o(LINK_STATE_BOUND_RUN, WAVE_PRESET_STANDARD, srv, r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);
    assert(strcmp(r0, "O:RUN M2|090 112") == 0);
    assert(strcmp(r1, "078 065 |092 090") == 0);

    /* HW_DIAG formatter */
    ui_format_diag(1U, 2U, "BUZ+DOT SWEEP", r0, r1);
    assert(strlen(r0) == 16U && strlen(r1) == 16U);
}

static void test_dirty_cell_cap_and_rate_limit(void)
{
    ui_lcd_ctx_t ctx;
    uint32_t t;
    uint8_t n;

    memset(s_vscreen, ' ', sizeof(s_vscreen));
    s_write_calls = 0U;

    ui_lcd_ctx_init(&ctx);
    ui_lcd_set_lines(&ctx, "I:RUN E0 | 18 22", "55Hz|-- -- 31 --");

    /* Each pass must emit <= UI_LCD_MAX_CHARS_PASS (4 chars) */
    for (t = 0U; t < 20U; ++t) {
        n = ui_lcd_flush_step(&ctx, t * 5U, &kMockOps);
        assert(n <= UI_LCD_MAX_CHARS_PASS);
    }
    assert(memcmp(s_vscreen[0], "I:RUN E0 | 18 22", 16U) == 0);
    assert(memcmp(s_vscreen[1], "55Hz|-- -- 31 --", 16U) == 0);

    /* Unchanged lines should emit 0 writes */
    {
        uint32_t before = s_write_calls;
        n = ui_lcd_flush_step(&ctx, 500U, &kMockOps);
        assert(n == 0U && s_write_calls == before);
    }

    /* Changing 1 character updates only 1 char after 100 ms cadence */
    ui_lcd_set_lines(&ctx, "I:RUN E1 | 18 22", "55Hz|-- -- 31 --");
    assert(ui_lcd_flush_step(&ctx, 520U, &kMockOps) == 0U); /* Rate-limited (< 100 ms) */
    n = ui_lcd_flush_step(&ctx, 610U, &kMockOps);
    assert(n == 1U);
    assert(s_vscreen[0][7] == '1');
}

static void test_button_short_and_long_gestures(void)
{
    ui_btn_tracker_t btn;
    uint32_t ms;

    ui_btn_init(&btn);

    /* Short press: 50 ms press + 30 ms release -> UI_BTN_EVT_SHORT */
    for (ms = 0U; ms < 50U; ++ms) {
        ui_btn_tick_1ms(&btn, true, ms);
        assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);
    }
    for (ms = 50U; ms < 80U; ++ms) {
        ui_btn_tick_1ms(&btn, false, ms);
    }
    assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_SHORT);

    /* Long press: >= 1500 ms -> fires one-shot UI_BTN_EVT_LONG_PRESS without duplicate SHORT */
    {
        bool got_long = false;
        for (ms = 100U; ms < 1700U; ++ms) {
            ui_btn_tick_1ms(&btn, true, ms);
            if (ui_btn_pop_event(&btn) == UI_BTN_EVT_LONG_PRESS) {
                got_long = true;
            }
        }
        assert(got_long);
        for (ms = 1700U; ms < 1750U; ++ms) {
            ui_btn_tick_1ms(&btn, false, ms);
            assert(ui_btn_pop_event(&btn) == UI_BTN_EVT_NONE);
        }
    }
}

int main(void)
{
    test_exact_16col_formatters();
    test_dirty_cell_cap_and_rate_limit();
    test_button_short_and_long_gestures();
    printf("[test_ui] ALL TESTS PASSED\n");
    return 0;
}
