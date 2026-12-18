#ifndef INCLUDE_PINMAP_3NODE_H_
#define INCLUDE_PINMAP_3NODE_H_

#include <stdint.h>

#ifdef USE_HAL_DRIVER
#include "stm32f4xx_hal.h"
#endif

/* ============================================================================
 * 3-Node STM32F411RE Ultrasonic Theremin & Wave Sculpture Frozen Pinmap
 * Target MCU: STM32F411RET6/RET7 (LQFP64, 100 MHz HSI PLL)
 * Hardware Safety Rules:
 *   1. PA0 (3.3V-only TC pin) is STRICTLY FORBIDDEN across all 3 nodes.
 *   2. STM2-I ECHO1..6 use 100% 5V-tolerant (FT) pins: PC6..9, PB6..7.
 *   3. USART2 (PA2/PA3) is reserved for ST-LINK VCP telemetry (D0/D1 NC).
 *   4. STM1 74HC595x4 uses direct CMSIS SPI2 (PB13/PB15 + PB12 STCP latch).
 * ============================================================================ */

typedef enum {
    NODE_ID_STM1   = 1U, /* Central Hub: Audio (3x Buzzer) + Visual (3x 8x8 Dot) + Dual-UART Router */
    NODE_ID_STM2_I = 2U, /* Input Node:  6x HC-SR04 Ultrasonic FT Input Capture + TDM */
    NODE_ID_STM2_O = 3U  /* Output Node: 6x SG90 50 Hz Servo Wave + Staggered Soft-Start */
} node_id_t;

/* ---------- Common Numeric System Constants (Host & Target Safe) ---------- */
#define SYS_HCLK_HZ                 100000000UL
#define SYS_TIM2_PSC                99U     /* 100 MHz / 100 = 1 MHz */
#define SYS_TIM2_ARR                999U    /* 1 MHz / 1000  = 1 kHz (1 ms tick) */
#define DOT_SCAN_TIM_PSC            99U     /* 100 MHz / 100 = 1 MHz */
#define DOT_SCAN_TIM_ARR            332U    /* 1 MHz / 333 = 3003 Hz -> 125.1 Hz (24 slots) */

#define US_NUM_CHANNELS             6U
#define SERVO_NUM_CHANNELS          6U
#define BUZZER_NUM_VOICES           3U
#define DOT_NUM_COLS                24U
#define DOT_NUM_ROWS                8U

#define LINK_UART_BAUD              460800UL
#define LOG_UART_BAUD               115200UL
#define I2C_LCD_CLOCK_HZ            100000UL
#define LCD_I2C_ADDR_PRIMARY_8BIT   (0x27U << 1)
#define LCD_I2C_ADDR_FALLBACK_8BIT  (0x3FU << 1)

/* Servo PWM timing (50 Hz, 1 us tick @ 100 MHz timer clock) */
#define SERVO_PWM_PSC               99U
#define SERVO_PWM_ARR               19999U  /* 20,000 us = 20 ms = 50 Hz */
#define SERVO_PULSE_MIN_US          600U
#define SERVO_PULSE_MID_US          1500U
#define SERVO_PULSE_MAX_US          2400U
#define SERVO_MAX_SLEW_US_PER_20MS  35U     /* 3.5 deg / 20 ms -> < 350 mA / 2-servo U5V port */
#define SERVO_SOFTSTART_STAGGER_MS  30U     /* 30 ms per channel staggered power-on ramp */

/* Ultrasonic Input Capture timing (1 us tick @ 100 MHz timer clock) */
#define US_IC_PSC                   99U
#define US_IC_ARR                   65535U
#define US_IC_FILTER                4U      /* Digital EMI glitch filter */
#define US_TDM_SLOTS                3U      /* Far-pair 2-TX ({0,3}, {1,4}, {2,5}) across 24.3-24.8 cm */
#define US_TDM_SLOT_MS              11U     /* C2 EERUF nominal/fallback mean slot (11 ms * 3 = 33 ms -> ~30.3 Hz/ch) */
#define US_EERUF_STAGGER_LEN        5U      /* Coprime P=5 stagger table [7, 11, 15, 9, 13] ms (gcd(5,3)=1) */
#define US_ECHO_BUSY_MAX_EXTRA_MS   1U      /* Echo-Busy interlock grace */
#define US_ECHO_TIMEOUT_MS          6U      /* Hard echo timeout (< min stagger 7 ms) -> EMPTY_MM */
#define US_NO_RISE_HOLD_MAX         2U      /* Verified-only hold across <=2 no-rise skips (<=110 ms); fail-closed <=120 ms */
#define US_TRIG_PULSE_US            10U

/* Buzzer PWM timer base (1 MHz tick -> ARR = (1000000 / freq) - 1) */
#define BUZZER_TIM_PSC              99U
#define BUZZER_TIM_CLK_HZ           1000000UL
#define BUZZER_FREQ_MIN_HZ          65U
#define BUZZER_FREQ_MAX_HZ          4000U

/* 74HC595 x 4 Dot-Matrix polarity switches (1588BS Row-Anode / Col-Cathode: 1U/1U) */
#define DOT_ROW_ACTIVE_HIGH         1U
#define DOT_COL_ACTIVE_LOW          1U

/* Button indices (common across all 3 nodes) */
#define BTN_IDX_MODE                0U      /* PC10 (CN7-1): Mode / 1.5s Auto-CAL / Boot HW_DIAG */
#define BTN_IDX_UP                  1U      /* PC11 (CN7-2): Up / Octave+ / Diag Next */
#define BTN_IDX_DOWN                2U      /* PC12 (CN7-3): Down / Octave- / Diag Prev */
#define BTN_IDX_READY               3U      /* PC13 (CN7-23 / B1): Ready / 1.5s Master Bind */
#define BTN_NUM_COUNT               4U

#ifdef USE_HAL_DRIVER

/* ============================================================================
 * 1. Common Backbone Pins (All 3 Nodes)
 * ============================================================================ */
/* PC Telemetry / CSV Logger: USART2 (ST-LINK VCP, SB13/14 ON) */
#define LOG_UART_INSTANCE           USART2
#define LOG_UART_TX_PORT            GPIOA
#define LOG_UART_TX_PIN             GPIO_PIN_2
#define LOG_UART_RX_PORT            GPIOA
#define LOG_UART_RX_PIN             GPIO_PIN_3
#define LOG_UART_AF                 GPIO_AF7_USART2

/* 16x2 I2C LCD Backpack: I2C1 */
#define LCD_I2C_INSTANCE            I2C1
#define LCD_I2C_SCL_PORT            GPIOB
#define LCD_I2C_SCL_PIN             GPIO_PIN_8   /* CN5-10 / D15 */
#define LCD_I2C_SDA_PORT            GPIOB
#define LCD_I2C_SDA_PIN             GPIO_PIN_9   /* CN5-9  / D14 */
#define LCD_I2C_AF                  GPIO_AF4_I2C1

/* 4x Local Push Buttons (GPIO_INPUT, GPIO_PULLUP, Active-Low) */
#define BTN_MODE_PORT               GPIOC
#define BTN_MODE_PIN                GPIO_PIN_10  /* CN7-1 */
#define BTN_UP_PORT                 GPIOC
#define BTN_UP_PIN                  GPIO_PIN_11  /* CN7-2 */
#define BTN_DOWN_PORT               GPIOC
#define BTN_DOWN_PIN                GPIO_PIN_12  /* CN7-3 */
#define BTN_READY_PORT              GPIOC
#define BTN_READY_PIN               GPIO_PIN_13  /* CN7-23 / B1 */

/* Status LED (Nucleo LD2) */
#define LED_STATUS_PORT             GPIOA
#define LED_STATUS_PIN              GPIO_PIN_5   /* CN10-11 / D13 */

/* ============================================================================
 * 2. Inter-MCU UART DMA Links (460,800 bps 8N1)
 * ============================================================================ */
/* Link A: USART1 (STM1 <-> STM2-I, and STM2-O <-> STM1 USART6) */
#define LINK1_UART_INSTANCE         USART1
#define LINK1_UART_TX_PORT          GPIOA
#define LINK1_UART_TX_PIN           GPIO_PIN_9   /* CN5-1 / D8 */
#define LINK1_UART_RX_PORT          GPIOA
#define LINK1_UART_RX_PIN           GPIO_PIN_10  /* CN9-3 / D2 */
#define LINK1_UART_AF               GPIO_AF7_USART1
#define LINK1_DMA_RX_STREAM         DMA2_Stream2
#define LINK1_DMA_RX_CHANNEL        DMA_CHANNEL_4
#define LINK1_DMA_RX_IRQn           DMA2_Stream2_IRQn
#define LINK1_DMA_TX_STREAM         DMA2_Stream7
#define LINK1_DMA_TX_CHANNEL        DMA_CHANNEL_4
#define LINK1_DMA_TX_IRQn           DMA2_Stream7_IRQn

/* Link B (STM1 Only): USART6 (STM1 <-> STM2-O USART1) */
#define LINK6_UART_INSTANCE         USART6
#define LINK6_UART_TX_PORT          GPIOC
#define LINK6_UART_TX_PIN           GPIO_PIN_6   /* CN10-4 */
#define LINK6_UART_RX_PORT          GPIOC
#define LINK6_UART_RX_PIN           GPIO_PIN_7   /* CN5-2 / D9 */
#define LINK6_UART_AF               GPIO_AF8_USART6
#define LINK6_DMA_RX_STREAM         DMA2_Stream1
#define LINK6_DMA_RX_CHANNEL        DMA_CHANNEL_5
#define LINK6_DMA_RX_IRQn           DMA2_Stream1_IRQn
#define LINK6_DMA_TX_STREAM         DMA2_Stream6
#define LINK6_DMA_TX_CHANNEL        DMA_CHANNEL_5
#define LINK6_DMA_TX_IRQn           DMA2_Stream6_IRQn

/* ============================================================================
 * 3. STM1 Dedicated Peripherals (3x Passive Buzzers + SPI2 74HC595x4 Dot Matrix)
 * ============================================================================ */
/* 3x Independent Hardware-Timer Passive Coil Buzzers */
#define BUZ1_PORT                   GPIOA
#define BUZ1_PIN                    GPIO_PIN_8   /* CN9-8 / D7, TIM1_CH1 */
#define BUZ1_AF                     GPIO_AF1_TIM1
#define BUZ1_TIM                    TIM1
#define BUZ1_CHANNEL                TIM_CHANNEL_1

#define BUZ2_PORT                   GPIOB
#define BUZ2_PIN                    GPIO_PIN_4   /* CN9-6 / D5, TIM3_CH1 */
#define BUZ2_AF                     GPIO_AF2_TIM3
#define BUZ2_TIM                    TIM3
#define BUZ2_CHANNEL                TIM_CHANNEL_1

#define BUZ3_PORT                   GPIOB
#define BUZ3_PIN                    GPIO_PIN_6   /* CN5-3 / D10, TIM4_CH1 */
#define BUZ3_AF                     GPIO_AF2_TIM4
#define BUZ3_TIM                    TIM4
#define BUZ3_CHANNEL                TIM_CHANNEL_1

/* 74HC595 x 4 Daisy Chain on Direct CMSIS SPI2 (16-pin 8x8 Dot Matrix x 3) */
#define DOT_SPI_INSTANCE            SPI2
#define DOT_SCK_PORT                GPIOB
#define DOT_SCK_PIN                 GPIO_PIN_13  /* CN10-30 -> SHCP */
#define DOT_MOSI_PORT               GPIOB
#define DOT_MOSI_PIN                GPIO_PIN_15  /* CN10-26 -> DS */
#define DOT_SPI_AF                  GPIO_AF5_SPI2
#define DOT_LATCH_PORT              GPIOB
#define DOT_LATCH_PIN               GPIO_PIN_12  /* CN10-16 -> STCP */

/* ============================================================================
 * 4. STM2-I Dedicated Peripherals (6x HC-SR04: TRIG PC0..5, FT ECHO PC6..9 PB6..7)
 * ============================================================================ */
#define US_TRIG_PORT                GPIOC
#define US_TRIG_0_PIN               GPIO_PIN_0   /* CN8-6 / A5 */
#define US_TRIG_1_PIN               GPIO_PIN_1   /* CN8-5 / A4 */
#define US_TRIG_2_PIN               GPIO_PIN_2   /* CN7-35 */
#define US_TRIG_3_PIN               GPIO_PIN_3   /* CN7-37 */
#define US_TRIG_4_PIN               GPIO_PIN_4   /* CN10-34 */
#define US_TRIG_5_PIN               GPIO_PIN_5   /* CN10-6 */

/* 100% 5V-Tolerant (FT) Hardware Input Capture Pins */
#define US_ECHO_TIM3_PORT           GPIOC
#define US_ECHO_0_PIN               GPIO_PIN_6   /* TIM3_CH1 */
#define US_ECHO_1_PIN               GPIO_PIN_7   /* TIM3_CH2 */
#define US_ECHO_2_PIN               GPIO_PIN_8   /* TIM3_CH3 */
#define US_ECHO_3_PIN               GPIO_PIN_9   /* TIM3_CH4 */
#define US_ECHO_TIM3_AF             GPIO_AF2_TIM3

#define US_ECHO_TIM4_PORT           GPIOB
#define US_ECHO_4_PIN               GPIO_PIN_6   /* TIM4_CH1 */
#define US_ECHO_5_PIN               GPIO_PIN_7   /* TIM4_CH2 */
#define US_ECHO_TIM4_AF             GPIO_AF2_TIM4

/* ============================================================================
 * 5. STM2-O Dedicated Peripherals (6x SG90 50 Hz PWM: PC6..9 PB6..7)
 * ============================================================================ */
#define SRV_TIM3_PORT               GPIOC
#define SRV_0_PIN                   GPIO_PIN_6   /* TIM3_CH1 */
#define SRV_1_PIN                   GPIO_PIN_7   /* TIM3_CH2 */
#define SRV_2_PIN                   GPIO_PIN_8   /* TIM3_CH3 */
#define SRV_3_PIN                   GPIO_PIN_9   /* TIM3_CH4 */
#define SRV_TIM3_AF                 GPIO_AF2_TIM3

#define SRV_TIM4_PORT               GPIOB
#define SRV_4_PIN                   GPIO_PIN_6   /* TIM4_CH1 */
#define SRV_5_PIN                   GPIO_PIN_7   /* TIM4_CH2 */
#define SRV_TIM4_AF                 GPIO_AF2_TIM4

#endif /* USE_HAL_DRIVER */

#endif /* INCLUDE_PINMAP_3NODE_H_ */
