#ifndef NODE_STM2_I_STM2_I_APP_H_
#define NODE_STM2_I_STM2_I_APP_H_

#include <stdint.h>

#include "stm32f4xx_hal.h"
#include "hal_uart_dma.h"

extern hal_uart_link_t   g_link_hub;
extern TIM_HandleTypeDef g_htim3_ic;
extern TIM_HandleTypeDef g_htim4_ic;

void stm2_i_app_init(void);
void stm2_i_app_run(void);
void stm2_i_on_ic_capture(TIM_HandleTypeDef *htim);

#endif /* NODE_STM2_I_STM2_I_APP_H_ */
