#include "ui_view.h"

#include <stdio.h>
#include <string.h>

static void pad16(char dst[17], const char *src)
{
    uint8_t i = 0U;
    if (src != NULL) {
        while (i < UI_LCD_COLS && src[i] != '\0') {
            char c = src[i];
            dst[i] = (c >= 32 && c <= 126) ? c : ' ';
            i++;
        }
    }
    while (i < UI_LCD_COLS) {
        dst[i++] = ' ';
    }
    dst[UI_LCD_COLS] = '\0';
}

/* ---------- Button Debounce & Gesture Decoder ---------- */

void ui_btn_init(ui_btn_tracker_t *b)
{
    if (b == NULL) {
        return;
    }
    memset(b, 0, sizeof(*b));
}

void ui_btn_tick_1ms(ui_btn_tracker_t *b, bool raw_active_low_pressed, uint32_t now_ms)
{
    if (b == NULL) {
        return;
    }

    if (raw_active_low_pressed) {
        b->release_cnt = 0U;
        if (!b->pressed) {
            if (b->press_cnt < UI_BTN_DEBOUNCE_PRESS) {
                b->press_cnt++;
            }
            if (b->press_cnt >= UI_BTN_DEBOUNCE_PRESS) {
                b->pressed = true;
                b->long_fired = false;
                b->press_start_ms = now_ms;
            }
        } else if (!b->long_fired) {
            if ((uint32_t)(now_ms - b->press_start_ms) >= UI_BTN_LONG_PRESS_MS) {
                b->long_fired = true;
                b->pending_evt = UI_BTN_EVT_LONG_PRESS;
            }
        }
    } else {
        b->press_cnt = 0U;
        if (b->pressed) {
            if (b->release_cnt < UI_BTN_DEBOUNCE_RELEASE) {
                b->release_cnt++;
            }
            if (b->release_cnt >= UI_BTN_DEBOUNCE_RELEASE) {
                b->pressed = false;
                if (!b->long_fired && b->pending_evt == UI_BTN_EVT_NONE) {
                    b->pending_evt = UI_BTN_EVT_SHORT;
                }
            }
        }
    }
}

void ui_btn_inject(ui_btn_tracker_t *b, ui_btn_event_t evt)
{
    if (b != NULL && evt != UI_BTN_EVT_NONE) {
        b->pending_evt = evt;
    }
}

ui_btn_event_t ui_btn_pop_event(ui_btn_tracker_t *b)
{
    ui_btn_event_t evt;
    if (b == NULL) {
        return UI_BTN_EVT_NONE;
    }
    evt = b->pending_evt;
    b->pending_evt = UI_BTN_EVT_NONE;
    return evt;
}

/* ---------- Non-Blocking Incremental LCD Diff Flusher ---------- */

void ui_lcd_ctx_init(ui_lcd_ctx_t *ctx)
{
    if (ctx == NULL) {
        return;
    }
    memset(ctx, 0, sizeof(*ctx));
    memset(ctx->shadow, 0xFF, sizeof(ctx->shadow)); /* Force initial full sync */
    memset(ctx->target, ' ', sizeof(ctx->target));
    ctx->initialized = true;
}

void ui_lcd_set_lines(ui_lcd_ctx_t *ctx, const char *row0, const char *row1)
{
    char tmp0[17];
    char tmp1[17];

    if (ctx == NULL) {
        return;
    }
    pad16(tmp0, row0);
    pad16(tmp1, row1);
    memcpy(ctx->target[0], tmp0, UI_LCD_COLS);
    memcpy(ctx->target[1], tmp1, UI_LCD_COLS);
}

uint8_t ui_lcd_flush_step(ui_lcd_ctx_t *ctx, uint32_t now_ms, const ui_lcd_ops_t *ops)
{
    uint8_t written = 0U;
    uint8_t checked = 0U;
    uint8_t last_row = 0xFFU;
    uint8_t last_col = 0xFFU;

    if (ctx == NULL || ops == NULL || ops->set_cursor == NULL || ops->put_char == NULL) {
        return 0U;
    }

    /* Rate-limit new frame sweeps to <= 10 Hz (100 ms), while allowing in-progress sweep to finish */
    if (ctx->scan_pos == 0U && ctx->chars_written > 0U) {
        if ((uint32_t)(now_ms - ctx->last_frame_ms) < UI_LCD_REFRESH_MS) {
            return 0U;
        }
        ctx->last_frame_ms = now_ms;
    }

    while (checked < (UI_LCD_ROWS * UI_LCD_COLS) && written < UI_LCD_MAX_CHARS_PASS) {
        uint8_t pos = ctx->scan_pos;
        uint8_t r = (uint8_t)(pos / UI_LCD_COLS);
        uint8_t c = (uint8_t)(pos % UI_LCD_COLS);

        ctx->scan_pos = (uint8_t)((pos + 1U) % (UI_LCD_ROWS * UI_LCD_COLS));
        checked++;

        if (ctx->shadow[r][c] != ctx->target[r][c]) {
            if (r != last_row || c != (uint8_t)(last_col + 1U)) {
                ops->set_cursor(r, c);
            }
            ops->put_char(ctx->target[r][c]);
            ctx->shadow[r][c] = ctx->target[r][c];
            last_row = r;
            last_col = c;
            written++;
            ctx->chars_written++;
        }
        if (ctx->scan_pos == 0U) {
            ctx->last_frame_ms = now_ms;
            break;
        }
    }
    return written;
}

/* ---------- Exact 16-Column Formatters ---------- */

static const char *peer_short_tag(link_state_t st)
{
    switch (st) {
    case LINK_STATE_BOOT:       return "BOOT";
    case LINK_STATE_LINKED:     return "LINK";
    case LINK_STATE_READY_WAIT: return "RDY ";
    case LINK_STATE_BOUND_RUN:  return "RUN ";
    case LINK_STATE_SAFE_HOLD:  return "SAFE";
    default:                    return "----";
    }
}

static const char *scale_short_tag(scale_mode_t mode)
{
    switch (mode) {
    case SCALE_MODE_PENTATONIC:      return "PENTA";
    case SCALE_MODE_C_MAJOR:         return "MAJOR";
    case SCALE_MODE_CHROMATIC_GLIDE: return "GLIDE";
    default:                         return "PENTA";
    }
}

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
                    char out_row1[17])
{
    char b0[32];
    char b1[32];

    if (hub_state == LINK_STATE_SAFE_HOLD) {
        pad16(out_row0, "[SAFE] LINK LOST");
        pad16(out_row1, "MUTE+SRV90 HOLD ");
        return;
    }

    if (hub_state != LINK_STATE_BOUND_RUN) {
        snprintf(b0, sizeof(b0), "I:%s  O:%s",
                 peer_short_tag(peer_i_state), peer_short_tag(peer_o_state));
        pad16(out_row0, b0);
        pad16(out_row1, "WAIT BIND [B1]  ");
        return;
    }

    snprintf(b0, sizeof(b0), "[BND] %-5s %.3s",
             scale_short_tag(scale_mode),
             (note_name != NULL && note_name[0] != '\0') ? note_name : "---");
    if (active_hands == 0U) {
        snprintf(b1, sizeof(b1), "H1:-,-- H2:-,-- ");
    } else if (active_hands == 1U) {
        if (h1_cm > 99U) { h1_cm = 99U; }
        snprintf(b1, sizeof(b1), "H1:%u,%02u H2:-,-- ", (unsigned)(h1_ch % 10U), (unsigned)h1_cm);
    } else {
        if (h1_cm > 99U) { h1_cm = 99U; }
        if (h2_cm > 99U) { h2_cm = 99U; }
        snprintf(b1, sizeof(b1), "H1:%u,%02u H2:%u,%02u ",
                 (unsigned)(h1_ch % 10U), (unsigned)h1_cm,
                 (unsigned)(h2_ch % 10U), (unsigned)h2_cm);
    }
    pad16(out_row0, b0);
    pad16(out_row1, b1);
}

static void fmt_cm2(uint16_t dist_mm, char out2[3])
{
    if (dist_mm < 50U || dist_mm >= 550U) {
        out2[0] = '-';
        out2[1] = '-';
        out2[2] = '\0';
    } else {
        uint16_t cm = (uint16_t)((dist_mm + 5U) / 10U);
        if (cm > 99U) { cm = 99U; }
        out2[0] = (char)('0' + (cm / 10U));
        out2[1] = (char)('0' + (cm % 10U));
        out2[2] = '\0';
    }
}

void ui_format_stm2_i(link_state_t state,
                      bool cal_active,
                      uint8_t scan_hz,
                      uint8_t err_cnt,
                      const uint16_t dist_mm[6],
                      char out_row0[17],
                      char out_row1[17])
{
    char b0[32];
    char b1[32];
    char c[6][3];
    const char *st_tag;
    uint32_t i;

    for (i = 0U; i < 6U; ++i) {
        fmt_cm2((dist_mm != NULL) ? dist_mm[i] : 600U, c[i]);
    }

    if (cal_active) {
        st_tag = "CAL";
    } else {
        switch (state) {
        case LINK_STATE_BOOT:       st_tag = "BOT"; break;
        case LINK_STATE_LINKED:     st_tag = "LNK"; break;
        case LINK_STATE_READY_WAIT: st_tag = "RDY"; break;
        case LINK_STATE_BOUND_RUN:  st_tag = "RUN"; break;
        case LINK_STATE_SAFE_HOLD:  st_tag = "SAF"; break;
        default:                    st_tag = "---"; break;
        }
    }

    if (scan_hz > 99U) { scan_hz = 99U; }
    if (err_cnt > 9U)  { err_cnt = 9U; }

    /* Exact 16-col layout: "I:RUN E0 | 18 22" / "55Hz|-- -- 31 --" */
    snprintf(b0, sizeof(b0), "I:%s E%u | %s %s", st_tag, (unsigned)err_cnt, c[0], c[1]);
    snprintf(b1, sizeof(b1), "%02uHz|%s %s %s %s", (unsigned)scan_hz, c[2], c[3], c[4], c[5]);
    pad16(out_row0, b0);
    pad16(out_row1, b1);
}

static uint16_t pulse_to_deg(uint16_t pulse_us)
{
    if (pulse_us <= 600U) {
        return 0U;
    }
    if (pulse_us >= 2400U) {
        return 180U;
    }
    return (uint16_t)((pulse_us - 600U + 5U) / 10U);
}

void ui_format_stm2_o(link_state_t state,
                      wave_preset_t preset,
                      const uint16_t pulse_us[6],
                      char out_row0[17],
                      char out_row1[17])
{
    char b0[32];
    char b1[32];
    uint16_t deg[6];
    const char *st_tag;
    uint32_t i;

    for (i = 0U; i < 6U; ++i) {
        deg[i] = pulse_to_deg((pulse_us != NULL) ? pulse_us[i] : 1500U);
    }

    switch (state) {
    case LINK_STATE_BOOT:       st_tag = "BOT"; break;
    case LINK_STATE_LINKED:     st_tag = "LNK"; break;
    case LINK_STATE_READY_WAIT: st_tag = "RDY"; break;
    case LINK_STATE_BOUND_RUN:  st_tag = "RUN"; break;
    case LINK_STATE_SAFE_HOLD:  st_tag = "SAF"; break;
    default:                    st_tag = "---"; break;
    }

    /* Exact 16-col layout: "O:RUN M1|090 112" / "078 065 |092 090" */
    snprintf(b0, sizeof(b0), "O:%s M%u|%03u %03u",
             st_tag, (unsigned)((preset < WAVE_PRESET_COUNT) ? (preset + 1U) : 2U),
             (unsigned)deg[0], (unsigned)deg[1]);
    snprintf(b1, sizeof(b1), "%03u %03u |%03u %03u",
             (unsigned)deg[2], (unsigned)deg[3],
             (unsigned)deg[4], (unsigned)deg[5]);
    pad16(out_row0, b0);
    pad16(out_row1, b1);
}

void ui_format_diag(uint8_t node_id,
                    uint8_t sub_step,
                    const char *detail_16,
                    char out_row0[17],
                    char out_row1[17])
{
    char b0[32];
    const char *nt = (node_id == 1U) ? "STM1" : ((node_id == 2U) ? "STM2I" : "STM2O");
    snprintf(b0, sizeof(b0), "[DIAG] %s #%u", nt, (unsigned)(sub_step % 10U));
    pad16(out_row0, b0);
    pad16(out_row1, (detail_16 != NULL) ? detail_16 : "RUNNING...      ");
}
