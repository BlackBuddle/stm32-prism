#ifndef DRV_LCD_H_
#define DRV_LCD_H_

#include "common.h"

#define LCD_RS 0
#define LCD_RW 1
#define LCD_E  2
#define LCD_BL 3

#define LCD_I2C_ADDR_7BIT 0x27
#define LCD_I2C_ADDR_8BIT (LCD_I2C_ADDR_7BIT << 1)

#define LCD_CMD_CLEAR               0x01
#define LCD_CMD_HOME                0x02
#define LCD_CMD_ENTRY_MODE          0x06
#define LCD_CMD_DISPLAY_ON          0x0C
#define LCD_CMD_DISPLAY_OFF         0x08
#define LCD_CMD_FUNCTION_SET_4BIT   0x28
#define LCD_CMD_FUNCTION_SET_8BIT   0x38


void LCD_Init(I2C_HandleTypeDef *phi2c);
void LCD_Cmd(uint8_t cmd);
void LCD_Char(uint8_t character);
void LCD_BacklightOn(void);
void LCD_BacklightOff(void);
void LCD_Cursor(uint8_t row, uint8_t col);
void LCD_Clear(void);
void LCD_String(const char *pstr);

#endif /* DRV_LCD_H_ */
