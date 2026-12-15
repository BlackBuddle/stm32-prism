#ifndef NODE_STM2_O_STM2_O_APP_H_
#define NODE_STM2_O_STM2_O_APP_H_

#include "hal_uart_dma.h"

extern hal_uart_link_t g_link_hub;

void stm2_o_app_init(void);
void stm2_o_app_run(void);

#endif /* NODE_STM2_O_STM2_O_APP_H_ */
