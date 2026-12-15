#include "hal_board.h"
#include "stm2_o_app.h"

int main(void)
{
    hal_board_init(NULL);
    stm2_o_app_init();

    while (1) {
        stm2_o_app_run();
    }
}
