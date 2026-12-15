#include "stm32f4xx_hal.h"
#include "hal_board.h"
#include "stm2_i_app.h"

void NMI_Handler(void)        { while (1) {} }
void HardFault_Handler(void)  { while (1) {} }
void MemManage_Handler(void)  { while (1) {} }
void BusFault_Handler(void)   { while (1) {} }
void UsageFault_Handler(void) { while (1) {} }
void SVC_Handler(void)        {}
void DebugMon_Handler(void)   {}
void PendSV_Handler(void)     {}

void SysTick_Handler(void)
{
    HAL_IncTick();
}

void TIM2_IRQHandler(void)
{
    HAL_TIM_IRQHandler(&g_htim2);
}

void TIM3_IRQHandler(void)
{
    HAL_TIM_IRQHandler(&g_htim3_ic);
}

void TIM4_IRQHandler(void)
{
    HAL_TIM_IRQHandler(&g_htim4_ic);
}

void USART2_IRQHandler(void)
{
    hal_board_on_usart2_irq();
}

void USART1_IRQHandler(void)
{
    HAL_UART_IRQHandler(&g_link_hub.huart);
}

void DMA2_Stream2_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_hub.hdma_rx);
}

void DMA2_Stream7_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_hub.hdma_tx);
}

void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *htim)
{
    if (htim->Instance == TIM2) {
        hal_board_on_tim2_period_elapsed();
    }
}

void HAL_TIM_IC_CaptureCallback(TIM_HandleTypeDef *htim)
{
    stm2_i_on_ic_capture(htim);
}

void HAL_UART_TxCpltCallback(UART_HandleTypeDef *huart)
{
    if (huart->Instance == USART1) {
        hal_uart_link_on_tx_cplt(&g_link_hub);
    }
}

void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart)
{
    if (huart->Instance == USART1) {
        hal_uart_link_on_error(&g_link_hub);
    }
}
