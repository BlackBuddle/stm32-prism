#ifndef NODE_STM1_STM1_APP_H_
#define NODE_STM1_STM1_APP_H_

#include <stdint.h>

#include "hal_uart_dma.h"

extern hal_uart_link_t g_link_i;  /* USART1 <-> STM2-I */
extern hal_uart_link_t g_link_o;  /* USART6 <-> STM2-O */

void stm1_app_init(void);
void stm1_app_run(void);
void stm1_on_1ms_tick(uint32_t tick_ms);

#endif /* NODE_STM1_STM1_APP_H_ */
