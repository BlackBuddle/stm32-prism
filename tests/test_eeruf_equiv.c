#define _POSIX_C_SOURCE 200809L

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "us_eeruf.h"

static bool extract_json_string(const char *line, const char *key, char *out, size_t out_sz)
{
    char pat[64];
    const char *p;
    const char *start;
    const char *end;
    size_t len;

    (void)snprintf(pat, sizeof(pat), "\"%s\"", key);
    p = strstr(line, pat);
    if (p == NULL) {
        return false;
    }
    p = strchr(p + strlen(pat), ':');
    if (p == NULL) {
        return false;
    }
    start = strchr(p + 1, '"');
    if (start == NULL) {
        return false;
    }
    start++;
    end = strchr(start, '"');
    if (end == NULL) {
        return false;
    }
    len = (size_t)(end - start);
    if (len + 1U > out_sz) {
        len = out_sz - 1U;
    }
    memcpy(out, start, len);
    out[len] = '\0';
    return true;
}

static bool extract_json_int(const char *line, const char *key, long *out_val)
{
    char pat[64];
    const char *p;
    char *endptr = NULL;
    long val;

    (void)snprintf(pat, sizeof(pat), "\"%s\"", key);
    p = strstr(line, pat);
    if (p == NULL) {
        return false;
    }
    p = strchr(p + strlen(pat), ':');
    if (p == NULL) {
        return false;
    }
    p++;
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    val = strtol(p, &endptr, 10);
    if (endptr == p) {
        return false;
    }
    *out_val = val;
    return true;
}

int main(int argc, char **argv)
{
    FILE *fp = stdin;
    us_eeruf_ctx_t ctx;
    char line[1024];

    if (argc >= 2) {
        fp = fopen(argv[1], "r");
        if (fp == NULL) {
            fprintf(stderr, "Failed to open input JSONL: %s\n", argv[1]);
            return 1;
        }
    }

    /* Single stateful context matching export_golden_vectors() in probe_eeruf.py */
    us_eeruf_init(&ctx);

    while (fgets(line, sizeof(line), fp) != NULL) {
        char id[128];
        long ch = 0;
        long ev = 0;
        long pulse_us = 0;
        long cycle_dt_ms = 0;
        struct timespec t0;
        struct timespec t1;
        uint16_t out_mm;
        uint8_t ver = 0U;
        uint8_t streak = 0U;
        uint16_t elapsed = 0U;
        double lat_ms;

        if (!extract_json_string(line, "id", id, sizeof(id))) {
            continue;
        }
        if (!extract_json_int(line, "ch", &ch) ||
            !extract_json_int(line, "ev", &ev) ||
            !extract_json_int(line, "pulse_us", &pulse_us) ||
            !extract_json_int(line, "cycle_dt_ms", &cycle_dt_ms)) {
            fprintf(stderr, "Malformed input record for id=%s\n", id);
            if (fp != stdin) {
                (void)fclose(fp);
            }
            return 2;
        }

        if (pulse_us < 0) { pulse_us = 0; }
        if (pulse_us > 65535) { pulse_us = 65535; }
        if (cycle_dt_ms < 0) { cycle_dt_ms = 0; }
        if (cycle_dt_ms > 65535) { cycle_dt_ms = 65535; }

        (void)clock_gettime(CLOCK_MONOTONIC, &t0);
        out_mm = us_eeruf_step_channel(&ctx,
                                       (uint8_t)ch,
                                       (uint8_t)ev,
                                       (uint16_t)pulse_us,
                                       (uint16_t)cycle_dt_ms);
        (void)clock_gettime(CLOCK_MONOTONIC, &t1);

        lat_ms = ((double)(t1.tv_sec - t0.tv_sec) * 1e3)
               + ((double)(t1.tv_nsec - t0.tv_nsec) * 1e-6);
        if (lat_ms < 0.0) {
            lat_ms = 0.0;
        }

        if (ch >= 0 && ch < (long)US_EERUF_NUM_CH) {
            ver = ctx.verified[ch];
            streak = ctx.no_rise_streak[ch];
            elapsed = ctx.no_rise_elapsed_ms[ch];
        }

        printf("{\"id\": \"%s\", \"output\": [%u.0, %u.0, %u.0, %u.0], \"latency_ms\": %.6f}\n",
               id,
               (unsigned)out_mm,
               (unsigned)ver,
               (unsigned)streak,
               (unsigned)elapsed,
               lat_ms);
    }

    if (fp != stdin) {
        (void)fclose(fp);
    }
    return 0;
}
