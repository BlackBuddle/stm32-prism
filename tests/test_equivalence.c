#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "theremin_core.h"

/*
 * CLI bridge for verifying C99 common_core parity against Python digital twin (golden.jsonl)
 * and benchmarking the C3 lead-cluster guard across all 15 seeds.
 * Usage:
 *   ./build/test_equivalence legacy  < frames.csv
 *   ./build/test_equivalence c3guard < frames.csv
 * Input lines:  d0,d1,d2,d3,d4,d5
 * Output lines: active,lead_bin,s0,s1,s2,s3,s4,s5
 */
int main(int argc, char **argv)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    char line[256];

    cfg.init_servo_us = CORE_SERVO_MIN_US; /* Match digital twin initial servo state */
    cfg.enable_c3_lead_guard = true;
    if (argc >= 2 && strcmp(argv[1], "legacy") == 0) {
        cfg.enable_c3_lead_guard = false;
    }

    theremin_core_init(&st, &cfg);

    while (fgets(line, sizeof(line), stdin) != NULL) {
        float raw[6];
        if (sscanf(line, "%f,%f,%f,%f,%f,%f",
                   &raw[0], &raw[1], &raw[2], &raw[3], &raw[4], &raw[5]) != 6) {
            continue;
        }
        theremin_core_step(&st, raw, true, &out);
        printf("%u,%d,%.6f,%.6f,%.6f,%.6f,%.6f,%.6f\n",
               (unsigned)out.active_hands,
               (int)out.lead_bin,
               out.servo_us[0], out.servo_us[1], out.servo_us[2],
               out.servo_us[3], out.servo_us[4], out.servo_us[5]);
    }
    return 0;
}
