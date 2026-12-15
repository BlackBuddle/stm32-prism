#include "btn.h"

void Button_Init(Button_Handler_t *hBtn, GPIO_TypeDef *GPIOx, uint16_t pinNum)
{
   hBtn -> GPIOx    = GPIOx;
   hBtn -> pinNum  = pinNum;

   hBtn -> pressCount     = 0;
   hBtn -> releaseCount = 0;
   hBtn -> pressed     = 0;
   hBtn -> state       = BTN_EVT_NONE;
}

void Button_Update(Button_Handler_t *hBtn)
{
   int pinLevel = HAL_GPIO_ReadPin(hBtn -> GPIOx, hBtn -> pinNum);

   if(pinLevel == BTN_LEVEL_PRESSED)
   {
      hBtn -> releaseCount = 0;

      if(hBtn -> pressed == 0)
      {
         if(hBtn -> pressCount < BTN_PRESS_COUNT_MAX)   // 최대값 5
            hBtn -> pressCount++;
         if(hBtn -> pressCount >= BTN_PRESS_COUNT_MAX)
         {
            hBtn -> pressed = 1;

            if(hBtn -> state == BTN_EVT_NONE)
               hBtn -> state = BTN_EVT_PUSHED;
         }
      }
   }
   else
   {
      hBtn -> pressCount = 0;

      if(hBtn -> pressed == 1)
      {
         if(hBtn -> releaseCount < BTN_RELEASE_COUNT_MAX)   // 최대값 20
            hBtn -> releaseCount++;
         if(hBtn -> releaseCount >= BTN_RELEASE_COUNT_MAX)
         {
            hBtn -> pressed = 0;

            if(hBtn -> state == BTN_EVT_NONE)
               hBtn -> state = BTN_EVT_RELEASED;
         }
      }
   }
}

button_state_t Button_GetState(Button_Handler_t *hBtn)
{
   button_state_t currentState = hBtn -> state;

   if(currentState == BTN_EVT_PUSHED || currentState == BTN_EVT_RELEASED)
      hBtn -> state = BTN_EVT_NONE;

   return currentState;
}
