#include "hal_uart_dma.h"
#include "hal_board.h"
#include "pinmap_3node.h"

#include <string.h>

static void start_rx_dma_circular(hal_uart_link_t *link)
{
    link->rx_read_pos = 0U;
    (void)HAL_UARTEx_ReceiveToIdle_DMA(&link->huart, link->rx_ring, HAL_UART_RX_RING_SIZE);
    if (link->huart.hdmarx != NULL) {
        __HAL_DMA_DISABLE_IT(link->huart.hdmarx, DMA_IT_HT);
    }
}

static void init_link_common(hal_uart_link_t *link,
                             USART_TypeDef *instance,
                             DMA_Stream_TypeDef *rx_stream,
                             uint32_t rx_channel,
                             IRQn_Type rx_irqn,
                             DMA_Stream_TypeDef *tx_stream,
                             uint32_t tx_channel,
                             IRQn_Type tx_irqn,
                             IRQn_Type uart_irqn)
{
    memset(link, 0, sizeof(*link));
    pkt_parser_init(&link->parser);

    /* Configure Circular RX DMA */
    link->hdma_rx.Instance                 = rx_stream;
    link->hdma_rx.Init.Channel             = rx_channel;
    link->hdma_rx.Init.Direction           = DMA_PERIPH_TO_MEMORY;
    link->hdma_rx.Init.PeriphInc           = DMA_PINC_DISABLE;
    link->hdma_rx.Init.MemInc              = DMA_MINC_ENABLE;
    link->hdma_rx.Init.PeriphDataAlignment = DMA_PDATAALIGN_BYTE;
    link->hdma_rx.Init.MemDataAlignment    = DMA_MDATAALIGN_BYTE;
    link->hdma_rx.Init.Mode                = DMA_CIRCULAR;
    link->hdma_rx.Init.Priority            = DMA_PRIORITY_HIGH;
    link->hdma_rx.Init.FIFOMode            = DMA_FIFOMODE_DISABLE;
    if (HAL_DMA_Init(&link->hdma_rx) != HAL_OK) {
        hal_board_error_handler();
    }

    /* Configure Normal TX DMA */
    link->hdma_tx.Instance                 = tx_stream;
    link->hdma_tx.Init.Channel             = tx_channel;
    link->hdma_tx.Init.Direction           = DMA_MEMORY_TO_PERIPH;
    link->hdma_tx.Init.PeriphInc           = DMA_PINC_DISABLE;
    link->hdma_tx.Init.MemInc              = DMA_MINC_ENABLE;
    link->hdma_tx.Init.PeriphDataAlignment = DMA_PDATAALIGN_BYTE;
    link->hdma_tx.Init.MemDataAlignment    = DMA_MDATAALIGN_BYTE;
    link->hdma_tx.Init.Mode                = DMA_NORMAL;
    link->hdma_tx.Init.Priority            = DMA_PRIORITY_MEDIUM;
    link->hdma_tx.Init.FIFOMode            = DMA_FIFOMODE_DISABLE;
    if (HAL_DMA_Init(&link->hdma_tx) != HAL_OK) {
        hal_board_error_handler();
    }

    link->huart.Instance          = instance;
    link->huart.Init.BaudRate     = LINK_UART_BAUD;
    link->huart.Init.WordLength   = UART_WORDLENGTH_8B;
    link->huart.Init.StopBits     = UART_STOPBITS_1;
    link->huart.Init.Parity       = UART_PARITY_NONE;
    link->huart.Init.Mode         = UART_MODE_TX_RX;
    link->huart.Init.HwFlowCtl    = UART_HWCONTROL_NONE;
    link->huart.Init.OverSampling = UART_OVERSAMPLING_16;

    __HAL_LINKDMA(&link->huart, hdmarx, link->hdma_rx);
    __HAL_LINKDMA(&link->huart, hdmatx, link->hdma_tx);

    if (HAL_UART_Init(&link->huart) != HAL_OK) {
        hal_board_error_handler();
    }

    HAL_NVIC_SetPriority(rx_irqn, 1U, 0U);
    HAL_NVIC_EnableIRQ(rx_irqn);
    HAL_NVIC_SetPriority(tx_irqn, 1U, 1U);
    HAL_NVIC_EnableIRQ(tx_irqn);
    HAL_NVIC_SetPriority(uart_irqn, 1U, 2U);
    HAL_NVIC_EnableIRQ(uart_irqn);

    start_rx_dma_circular(link);
}

void hal_uart_link_init_usart1(hal_uart_link_t *link)
{
    GPIO_InitTypeDef gpio = {0};

    __HAL_RCC_USART1_CLK_ENABLE();
    __HAL_RCC_DMA2_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();

    /* PA9 TX, PA10 RX (Pull-Up prevents floating noise on live EXP-4 cable pull) */
    gpio.Pin       = LINK1_UART_TX_PIN | LINK1_UART_RX_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_PULLUP;
    gpio.Speed     = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio.Alternate = LINK1_UART_AF;
    HAL_GPIO_Init(LINK1_UART_TX_PORT, &gpio);

    init_link_common(link,
                     LINK1_UART_INSTANCE,
                     LINK1_DMA_RX_STREAM, LINK1_DMA_RX_CHANNEL, LINK1_DMA_RX_IRQn,
                     LINK1_DMA_TX_STREAM, LINK1_DMA_TX_CHANNEL, LINK1_DMA_TX_IRQn,
                     USART1_IRQn);
}

void hal_uart_link_init_usart6(hal_uart_link_t *link)
{
    GPIO_InitTypeDef gpio = {0};

    __HAL_RCC_USART6_CLK_ENABLE();
    __HAL_RCC_DMA2_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();

    /* PC6 TX, PC7 RX (Pull-Up prevents floating noise on live EXP-4 cable pull) */
    gpio.Pin       = LINK6_UART_TX_PIN | LINK6_UART_RX_PIN;
    gpio.Mode      = GPIO_MODE_AF_PP;
    gpio.Pull      = GPIO_PULLUP;
    gpio.Speed     = GPIO_SPEED_FREQ_VERY_HIGH;
    gpio.Alternate = LINK6_UART_AF;
    HAL_GPIO_Init(LINK6_UART_TX_PORT, &gpio);

    init_link_common(link,
                     LINK6_UART_INSTANCE,
                     LINK6_DMA_RX_STREAM, LINK6_DMA_RX_CHANNEL, LINK6_DMA_RX_IRQn,
                     LINK6_DMA_TX_STREAM, LINK6_DMA_TX_CHANNEL, LINK6_DMA_TX_IRQn,
                     USART6_IRQn);
}

bool hal_uart_link_send_frame(hal_uart_link_t *link, const pkt_frame_t *frame)
{
    uint8_t next;

    if (link == NULL || frame == NULL) {
        return false;
    }

    next = (uint8_t)((link->tx_head + 1U) % HAL_UART_TX_QUEUE_DEPTH);
    if (next == link->tx_tail) {
        return false; /* Queue full: never block RT loop */
    }

    pkt_encode_frame(frame, link->tx_queue[link->tx_head]);
    link->tx_head = next;
    hal_uart_link_pump_tx(link);
    return true;
}

void hal_uart_link_pump_tx(hal_uart_link_t *link)
{
    if (link == NULL || link->tx_busy != 0U) {
        return;
    }
    if (link->tx_head == link->tx_tail) {
        return;
    }
    if (link->huart.gState != HAL_UART_STATE_READY) {
        return;
    }

    link->tx_busy = 1U;
    if (HAL_UART_Transmit_DMA(&link->huart, link->tx_queue[link->tx_tail], PKT_FRAME_SIZE) != HAL_OK) {
        link->tx_busy = 0U;
    }
}

void hal_uart_link_on_tx_cplt(hal_uart_link_t *link)
{
    if (link == NULL) {
        return;
    }
    if (link->tx_head != link->tx_tail) {
        link->tx_tail = (uint8_t)((link->tx_tail + 1U) % HAL_UART_TX_QUEUE_DEPTH);
    }
    link->tx_busy = 0U;
    hal_uart_link_pump_tx(link);
}

void hal_uart_link_on_error(hal_uart_link_t *link)
{
    if (link == NULL) {
        return;
    }
    __HAL_UART_CLEAR_OREFLAG(&link->huart);
    __HAL_UART_CLEAR_FEFLAG(&link->huart);
    __HAL_UART_CLEAR_NEFLAG(&link->huart);
    link->err_recover_count++;
    (void)HAL_UART_AbortReceive(&link->huart);
    start_rx_dma_circular(link);
}

bool hal_uart_link_poll_frame(hal_uart_link_t *link, pkt_frame_t *out_frame)
{
    uint16_t write_pos;

    if (link == NULL || out_frame == NULL || link->huart.hdmarx == NULL) {
        return false;
    }

    write_pos = (uint16_t)(HAL_UART_RX_RING_SIZE - __HAL_DMA_GET_COUNTER(link->huart.hdmarx));
    if (write_pos >= HAL_UART_RX_RING_SIZE) {
        write_pos = 0U;
    }

    while (link->rx_read_pos != write_pos) {
        uint8_t b = link->rx_ring[link->rx_read_pos];
        link->rx_read_pos = (uint16_t)((link->rx_read_pos + 1U) % HAL_UART_RX_RING_SIZE);
        if (pkt_parser_push_byte(&link->parser, b, out_frame)) {
            return true;
        }
    }
    return false;
}
