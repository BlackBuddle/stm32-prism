#include "lcd.h"

static uint8_t lcdData = 0;
static I2C_HandleTypeDef *hLcdI2C = 0;

static void LCD_SendData(uint8_t data)
{
	HAL_I2C_Master_Transmit(hLcdI2C, LCD_I2C_ADDR_8BIT, &data, 1, 100);
}

static void LCD_cmdMode(void)
{
	lcdData &= (uint8_t)~(1U << LCD_RS);
}

static void LCD_DataMode(void)
{
	lcdData |= (uint8_t)(1U << LCD_RS);
}

static void LCD_WriteMode(void)
{
	lcdData &= (uint8_t)~(1U << LCD_RW);
}

static void LCD_WriteNibble(uint8_t nibble)
{
	uint8_t ctrl = (uint8_t)(lcdData & (uint8_t)~(0xF0U | (1U << LCD_E)));
	uint8_t base = (uint8_t)((nibble & 0xF0U) | ctrl);
	uint8_t seq[3];

	/* 1) RS/RW/D7~D4 를 E=0 상태로 먼저 안정화 (t_AS 보장)
	 * 2) E=1 펄스 (~90us @ 100kHz I2C)
	 * 3) E=0 하강 엣지에서 HD44780 래치
	 */
	seq[0] = base;
	seq[1] = (uint8_t)(base | (1U << LCD_E));
	seq[2] = base;

	lcdData = base;
	HAL_I2C_Master_Transmit(hLcdI2C, LCD_I2C_ADDR_8BIT, seq, 3, 100);
}

static void LCD_WriteByte(uint8_t data)
{
	LCD_WriteNibble(data);
	LCD_WriteNibble((uint8_t)(data << 4));
}

void LCD_Cmd(uint8_t cmd)
{
	LCD_cmdMode();      // RS = 0
	LCD_WriteMode();    // RW = 0
	LCD_WriteByte(cmd);
}

void LCD_Char(uint8_t character)
{
	LCD_DataMode();     // RS = 1
	LCD_WriteMode();    // RW = 0
	LCD_WriteByte(character);
}

void LCD_BacklightOn(void)
{
	lcdData |= (uint8_t)(1U << LCD_BL);
	LCD_SendData(lcdData);
}

void LCD_BacklightOff(void)
{
	lcdData &= (uint8_t)~(1U << LCD_BL);
	LCD_SendData(lcdData);
}

void LCD_Init(I2C_HandleTypeDef *phi2c)
{
	hLcdI2C = phi2c;

	/* E=0, RS=0, RW=0, BL=1 유휴 상태로 버스 먼저 정리 */
	lcdData = (uint8_t)(1U << LCD_BL);
	LCD_SendData(lcdData);
	HAL_Delay(50);

	LCD_cmdMode();
	LCD_WriteMode();

	/* HD44780 4비트 강제 복구 시퀀스 (소프트웨어 리셋 후 니블 어긋남 방지) */
	LCD_WriteNibble(LCD_CMD_FUNCTION_SET_8BIT);
	HAL_Delay(5);
	LCD_WriteNibble(LCD_CMD_FUNCTION_SET_8BIT);
	HAL_Delay(2);
	LCD_WriteNibble(LCD_CMD_FUNCTION_SET_8BIT);
	HAL_Delay(2);
	LCD_WriteNibble(LCD_CMD_FUNCTION_SET_4BIT);
	HAL_Delay(2);

	LCD_Cmd(LCD_CMD_FUNCTION_SET_4BIT);
	LCD_Cmd(LCD_CMD_DISPLAY_OFF);
	LCD_Clear();
	LCD_Cmd(LCD_CMD_ENTRY_MODE);
	LCD_Cmd(LCD_CMD_DISPLAY_ON);
	LCD_BacklightOn();
}

void LCD_Cursor(uint8_t row, uint8_t col)
{
	col %= 16;
	row %= 2;

	uint8_t lcdRegisterAddress = (uint8_t)((0x40U * row) + col);
	uint8_t command            = (uint8_t)(0x80U | lcdRegisterAddress);

	LCD_Cmd(command);
}

void LCD_Clear(void)
{
	LCD_Cmd(LCD_CMD_CLEAR);
	HAL_Delay(5);       // 최대 실행 시간 4.1ms 이상 대기
}

void LCD_String(const char *pstr)
{
	while(*pstr)
	{
		LCD_Char((uint8_t)(*pstr));
		pstr++;
	}
}
