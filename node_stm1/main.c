#include "hal_board.h"
#include "stm1_app.h"

int main(void)
{
    hal_board_init(stm1_on_1ms_tick);
    stm1_app_init();

    while (1) {
        stm1_app_run();
    }
}
