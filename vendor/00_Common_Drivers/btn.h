#ifndef DRV_BTN_H_
#define DRV_BTN_H_

#include "common.h"
#include "pinmap.h"

#define BTN_PRESS_COUNT_MAX 5
#define BTN_RELEASE_COUNT_MAX 20

enum
{
   BTN_LEVEL_PRESSED    = 0,
   BTN_LEVEL_RELEASED    = 1
};

typedef enum
{
   BTN_EVT_NONE     = 0,
   BTN_EVT_PUSHED     = 1,
   BTN_EVT_RELEASED = 2
}button_state_t;

typedef struct
{
   GPIO_TypeDef *GPIOx;
   uint16_t     pinNum;

   volatile uint8_t pressCount;
   volatile uint8_t releaseCount;
   volatile uint8_t pressed;
   volatile button_state_t state;
}Button_Handler_t;


void Button_Init(Button_Handler_t *hBtn, GPIO_TypeDef *GPIOx, uint16_t pinNum);
void Button_Update(Button_Handler_t *hBtn);
button_state_t Button_GetState(Button_Handler_t *hBtn);


#endif /* DRV_BTN_H_ */
