#include "stm32f4xx_hal.h"
#include "hal_board.h"
#include "stm1_app.h"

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

void USART2_IRQHandler(void)
{
    hal_board_on_usart2_irq();
}

void USART1_IRQHandler(void)
{
    HAL_UART_IRQHandler(&g_link_i.huart);
}

void USART6_IRQHandler(void)
{
    HAL_UART_IRQHandler(&g_link_o.huart);
}

void DMA2_Stream2_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_i.hdma_rx);
}

void DMA2_Stream7_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_i.hdma_tx);
}

void DMA2_Stream1_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_o.hdma_rx);
}

void DMA2_Stream6_IRQHandler(void)
{
    HAL_DMA_IRQHandler(&g_link_o.hdma_tx);
}

void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *htim)
{
    if (htim->Instance == TIM2) {
        hal_board_on_tim2_period_elapsed();
    }
}

void HAL_UART_TxCpltCallback(UART_HandleTypeDef *huart)
{
    if (huart->Instance == USART1) {
        hal_uart_link_on_tx_cplt(&g_link_i);
    } else if (huart->Instance == USART6) {
        hal_uart_link_on_tx_cplt(&g_link_o);
    }
}

void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart)
{
    if (huart->Instance == USART1) {
        hal_uart_link_on_error(&g_link_i);
    } else if (huart->Instance == USART6) {
        hal_uart_link_on_error(&g_link_o);
    }
}
