#ifndef COMMON_CORE_CRC16_H_
#define COMMON_CORE_CRC16_H_

#include <stddef.h>
#include <stdint.h>

/* CRC-16/CCITT-FALSE: poly=0x1021, init=0xFFFF, no reflect, xorout=0x0000 */
uint16_t core_crc16_ccitt(const uint8_t *data, size_t len);

#endif /* COMMON_CORE_CRC16_H_ */
