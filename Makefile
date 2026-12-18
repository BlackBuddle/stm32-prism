# ============================================================================
# 3-Node STM32F411RE Ultrasonic Theremin & Wave Sculpture Unified Makefile
# Targets:
#   make test_host  - Build & run C99 host unit tests + equivalence CLI (WSL/Linux gcc)
#   make firmware   - Cross-compile node_stm1, node_stm2_i, node_stm2_o (.elf/.bin/.map)
#   make clean      - Remove build/ artifacts
# ============================================================================

HOST_CC      ?= gcc
HOST_CFLAGS  := -std=c99 -O2 -Wall -Wextra -Werror -Iinclude -Icommon_core -Icommon_ui
HOST_LDFLAGS := -lm

ARM_PREFIX   ?= arm-none-eabi-
ARM_CC       := $(ARM_PREFIX)gcc
ARM_OBJCOPY  := $(ARM_PREFIX)objcopy
ARM_SIZE     := $(ARM_PREFIX)size

BUILD_DIR    := build
OBJ_DIR      := $(BUILD_DIR)/obj

CORE_SRCS    := common_core/crc16.c common_core/pkt_codec.c common_core/theremin_core.c common_core/us_eeruf.c
UI_SRCS      := common_ui/ui_view.c

# Vendor STM32CubeF4 HAL & BSP (read-only snapshot synced into vendor/)
VENDOR_DIR   := vendor
HAL_SRC_DIR  := $(VENDOR_DIR)/Drivers/STM32F4xx_HAL_Driver/Src
BSP_DIR      := $(VENDOR_DIR)/bsp
COMMON_DRV   := $(VENDOR_DIR)/00_Common_Drivers

ARM_INC      := \
	-Iinclude \
	-Icommon_core \
	-Icommon_ui \
	-Icommon_hal \
	-I$(COMMON_DRV) \
	-I$(BSP_DIR)/Core/Inc \
	-I$(VENDOR_DIR)/Drivers/STM32F4xx_HAL_Driver/Inc \
	-I$(VENDOR_DIR)/Drivers/STM32F4xx_HAL_Driver/Inc/Legacy \
	-I$(VENDOR_DIR)/Drivers/CMSIS/Device/ST/STM32F4xx/Include \
	-I$(VENDOR_DIR)/Drivers/CMSIS/Include

ARM_MCU_FLAGS := -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb
ARM_DEFS      := -DUSE_HAL_DRIVER -DSTM32F411xE
ARM_USER_CFLAGS := $(ARM_MCU_FLAGS) -O2 -std=gnu11 -Wall -Wextra -Werror $(ARM_DEFS) -ffunction-sections -fdata-sections $(ARM_INC)
ARM_VEND_CFLAGS := $(ARM_MCU_FLAGS) -O2 -std=gnu11 -w $(ARM_DEFS) -ffunction-sections -fdata-sections $(ARM_INC)
ARM_ASFLAGS     := $(ARM_MCU_FLAGS) -x assembler-with-cpp
ARM_LDFLAGS     := $(ARM_MCU_FLAGS) -T$(BSP_DIR)/STM32F411RETX_FLASH.ld \
	--specs=nano.specs --specs=nosys.specs -Wl,--gc-sections -static \
	-Wl,--start-group -lc -lm -Wl,--end-group

VENDOR_C_SRCS := \
	$(HAL_SRC_DIR)/stm32f4xx_hal.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_cortex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_dma.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_dma_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_exti.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_flash.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_flash_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_gpio.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_i2c.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_i2c_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_pwr.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_pwr_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_rcc.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_rcc_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_tim.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_tim_ex.c \
	$(HAL_SRC_DIR)/stm32f4xx_hal_uart.c \
	$(BSP_DIR)/Core/Src/system_stm32f4xx.c \
	$(BSP_DIR)/Core/Src/syscalls.c \
	$(BSP_DIR)/Core/Src/sysmem.c \
	$(COMMON_DRV)/lcd.c

VENDOR_ASM_SRCS := $(BSP_DIR)/Core/Startup/startup_stm32f411retx.s

SHARED_HAL_SRCS := \
	common_hal/hal_board.c \
	common_hal/hal_uart_dma.c \
	common_hal/hal_lcd_nb.c

SHARED_USER_SRCS := $(CORE_SRCS) $(UI_SRCS) $(SHARED_HAL_SRCS)

STM1_SRCS  := node_stm1/main.c node_stm1/stm1_app.c node_stm1/stm32f4xx_it.c
STM2I_SRCS := node_stm2_i/main.c node_stm2_i/stm2_i_app.c node_stm2_i/stm32f4xx_it.c
STM2O_SRCS := node_stm2_o/main.c node_stm2_o/stm2_o_app.c node_stm2_o/stm32f4xx_it.c

VENDOR_OBJS := $(patsubst %.c,$(OBJ_DIR)/vend/%.o,$(VENDOR_C_SRCS)) $(OBJ_DIR)/vend/startup.o
SHARED_OBJS := $(patsubst %.c,$(OBJ_DIR)/shared/%.o,$(SHARED_USER_SRCS))
STM1_OBJS   := $(patsubst %.c,$(OBJ_DIR)/stm1/%.o,$(STM1_SRCS))
STM2I_OBJS  := $(patsubst %.c,$(OBJ_DIR)/stm2i/%.o,$(STM2I_SRCS))
STM2O_OBJS  := $(patsubst %.c,$(OBJ_DIR)/stm2o/%.o,$(STM2O_SRCS))

.PHONY: all test_host firmware clean

all: test_host

$(BUILD_DIR):
	@mkdir -p $(BUILD_DIR)

CORE_HDRS    := $(wildcard include/*.h common_core/*.h)
UI_HDRS      := $(wildcard include/*.h common_ui/*.h)

# ---------- Host C99 Tests ----------
$(BUILD_DIR)/test_core: $(CORE_SRCS) $(CORE_HDRS) tests/test_core.c | $(BUILD_DIR)
	$(HOST_CC) $(HOST_CFLAGS) $(CORE_SRCS) tests/test_core.c $(HOST_LDFLAGS) -o $@

$(BUILD_DIR)/test_ui: $(UI_SRCS) $(UI_HDRS) tests/test_ui.c | $(BUILD_DIR)
	$(HOST_CC) $(HOST_CFLAGS) $(UI_SRCS) tests/test_ui.c $(HOST_LDFLAGS) -o $@

$(BUILD_DIR)/test_equivalence: $(CORE_SRCS) $(CORE_HDRS) tests/test_equivalence.c | $(BUILD_DIR)
	$(HOST_CC) $(HOST_CFLAGS) $(CORE_SRCS) tests/test_equivalence.c $(HOST_LDFLAGS) -o $@

$(BUILD_DIR)/test_eeruf_equiv: common_core/us_eeruf.c $(CORE_HDRS) tests/test_eeruf_equiv.c | $(BUILD_DIR)
	$(HOST_CC) $(HOST_CFLAGS) common_core/us_eeruf.c tests/test_eeruf_equiv.c -o $@

$(BUILD_DIR)/test_loc_equiv: $(CORE_SRCS) $(CORE_HDRS) tests/test_loc_equiv.c | $(BUILD_DIR)
	$(HOST_CC) $(HOST_CFLAGS) $(CORE_SRCS) tests/test_loc_equiv.c $(HOST_LDFLAGS) -o $@

test_host: $(BUILD_DIR)/test_core $(BUILD_DIR)/test_ui $(BUILD_DIR)/test_equivalence $(BUILD_DIR)/test_eeruf_equiv $(BUILD_DIR)/test_loc_equiv
	./$(BUILD_DIR)/test_core
	./$(BUILD_DIR)/test_ui

# ---------- ARM Cortex-M4F Firmware Cross-Compilation ----------
$(OBJ_DIR)/vend/startup.o: $(VENDOR_ASM_SRCS)
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_ASFLAGS) -c $< -o $@

$(OBJ_DIR)/vend/%.o: %.c
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_VEND_CFLAGS) -c $< -o $@

$(OBJ_DIR)/shared/%.o: %.c
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_USER_CFLAGS) -c $< -o $@

$(OBJ_DIR)/stm1/%.o: %.c
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_USER_CFLAGS) -Inode_stm1 -c $< -o $@

$(OBJ_DIR)/stm2i/%.o: %.c
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_USER_CFLAGS) -Inode_stm2_i -c $< -o $@

$(OBJ_DIR)/stm2o/%.o: %.c
	@mkdir -p $(dir $@)
	$(ARM_CC) $(ARM_USER_CFLAGS) -Inode_stm2_o -c $< -o $@

$(BUILD_DIR)/node_stm1.elf: $(VENDOR_OBJS) $(SHARED_OBJS) $(STM1_OBJS) | $(BUILD_DIR)
	$(ARM_CC) $(VENDOR_OBJS) $(SHARED_OBJS) $(STM1_OBJS) $(ARM_LDFLAGS) -Wl,-Map=$(BUILD_DIR)/node_stm1.map -o $@
	$(ARM_OBJCOPY) -O binary $@ $(BUILD_DIR)/node_stm1.bin
	$(ARM_SIZE) $@

$(BUILD_DIR)/node_stm2_i.elf: $(VENDOR_OBJS) $(SHARED_OBJS) $(STM2I_OBJS) | $(BUILD_DIR)
	$(ARM_CC) $(VENDOR_OBJS) $(SHARED_OBJS) $(STM2I_OBJS) $(ARM_LDFLAGS) -Wl,-Map=$(BUILD_DIR)/node_stm2_i.map -o $@
	$(ARM_OBJCOPY) -O binary $@ $(BUILD_DIR)/node_stm2_i.bin
	$(ARM_SIZE) $@

$(BUILD_DIR)/node_stm2_o.elf: $(VENDOR_OBJS) $(SHARED_OBJS) $(STM2O_OBJS) | $(BUILD_DIR)
	$(ARM_CC) $(VENDOR_OBJS) $(SHARED_OBJS) $(STM2O_OBJS) $(ARM_LDFLAGS) -Wl,-Map=$(BUILD_DIR)/node_stm2_o.map -o $@
	$(ARM_OBJCOPY) -O binary $@ $(BUILD_DIR)/node_stm2_o.bin
	$(ARM_SIZE) $@

firmware: $(BUILD_DIR)/node_stm1.elf $(BUILD_DIR)/node_stm2_i.elf $(BUILD_DIR)/node_stm2_o.elf

clean:
	rm -rf $(BUILD_DIR)
