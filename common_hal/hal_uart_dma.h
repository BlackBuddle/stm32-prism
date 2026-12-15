#ifndef COMMON_HAL_HAL_UART_DMA_H_
#define COMMON_HAL_HAL_UART_DMA_H_

#include <stdbool.h>
#include <stdint.h>

#include "stm32f4xx_hal.h"
#include "pkt_codec.h"

#define HAL_UART_RX_RING_SIZE   128U
#define HAL_UART_TX_QUEUE_DEPTH 8U

typedef struct {
    UART_HandleTypeDef huart;
    DMA_HandleTypeDef  hdma_rx;
    DMA_HandleTypeDef  hdma_tx;

    uint8_t            rx_ring[HAL_UART_RX_RING_SIZE];
    uint16_t           rx_read_pos;
    pkt_parser_t       parser;

    uint8_t            tx_queue[HAL_UART_TX_QUEUE_DEPTH][PKT_FRAME_SIZE];
    volatile uint8_t   tx_head;
    volatile uint8_t   tx_tail;
    volatile uint8_t   tx_busy;

    uint32_t           err_recover_count;
} hal_uart_link_t;

void hal_uart_link_init_usart1(hal_uart_link_t *link);
void hal_uart_link_init_usart6(hal_uart_link_t *link);

bool hal_uart_link_send_frame(hal_uart_link_t *link, const pkt_frame_t *frame);
void hal_uart_link_pump_tx(hal_uart_link_t *link);
bool hal_uart_link_poll_frame(hal_uart_link_t *link, pkt_frame_t *out_frame);

void hal_uart_link_on_tx_cplt(hal_uart_link_t *link);
void hal_uart_link_on_error(hal_uart_link_t *link);

#endif /* COMMON_HAL_HAL_UART_DMA_H_ */
