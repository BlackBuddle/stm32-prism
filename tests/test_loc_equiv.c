#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "theremin_core.h"

/*
 * CLI bridge for verifying C99 common_core far-distance localization equivalence
 * against experiments/tf_20261218_far_localization/golden.jsonl.
 * Protocol on stdin:
 *   RESET              -> re-init theremin_state_t with default cfg
 *   d0,d1,d2,d3,d4,d5  -> advance one 20 ms theremin_core_step(&st, raw, true, &out)
 *   EMIT               -> print "active,x_pos,z_mm\n" for the latest step
 */
int main(void)
{
    theremin_cfg_t cfg = theremin_default_cfg();
    theremin_state_t st;
    theremin_out_t out;
    char line[256];

    theremin_core_init(&st, &cfg);
    memset(&out, 0, sizeof(out));

    while (fgets(line, sizeof(line), stdin) != NULL) {
        float raw[6];
        if (strncmp(line, "RESET", 5U) == 0) {
            theremin_core_init(&st, &cfg);
            memset(&out, 0, sizeof(out));
            continue;
        }
        if (strncmp(line, "EMIT", 4U) == 0) {
            float x_out = (out.active_hands > 0U) ? out.hand[0].x_pos : 0.0f;
            float z_out = (out.active_hands > 0U) ? out.hand[0].d_min_mm : 0.0f;
            printf("%u,%.6f,%.4f\n", (unsigned)out.active_hands, x_out, z_out);
            continue;
        }
        if (sscanf(line, "%f,%f,%f,%f,%f,%f",
                   &raw[0], &raw[1], &raw[2], &raw[3], &raw[4], &raw[5]) == 6) {
            theremin_core_step(&st, raw, true, &out);
        }
    }
    return 0;
}
