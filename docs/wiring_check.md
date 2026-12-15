# 목~금 현장 하드웨어 배선·전원·플래싱·실험 점검표

> 대상 보드: `NUCLEO-F411RE` × 3대 (`STM1`, `STM2-I`, `STM2-O`) | 펌웨어 산출물: `build/node_stm1.elf`, `build/node_stm2_i.elf`, `build/node_stm2_o.elf`

---

## 1. 전원 및 전기 안전 필수 점검 (통전 전 체크)
- [ ] **절대 금지**: 3개 Nucleo 보드 간 `+5V` 또는 `U5V`(`CN10-8`) 핀을 서로 직결하지 않습니다.
- [ ] **Star Common GND**: 3개 보드 `GND`와 서보 전원 `GND`를 단일 접지 버스(빵판 `GND` 레일)로 공통 결선합니다.
- [ ] **서보 6개(`SG90`) 급전 선택**:
  - **1순위**: 실습실 DC 벤치 파워서플라이 `5.0 V / 2.5~3.0 A` → 서보 `VCC/GND` 전용 레일 + `470~1000 µF` 전해 커패시터 병렬.
  - **2순위**: `5V 2A+` 스마트폰 충전기/보조배터리 여분 USB 케이블 → 서보 `VCC/GND` 전용 레일 + 커패시터 + 공통 `GND`.
  - **3순위 (비상 USB 분산)**: 서보 `VCC`만 2개씩 3보드 `CN10-8 (U5V)`로 분리 급전 (`서보 1~2 → STM1`, `서보 3~4 → STM2-I`, `서보 5~6 → STM2-O`). PWM 6개 신호선은 모두 `STM2-O`에 연결합니다.
- [ ] **`PA0` 금지 확인**: `STM2-I`의 초음파 `ECHO`가 `PA0`(3.3V 전용 `TC` 핀)에 꽂히지 않았는지 확인합니다.
- [ ] **`ECHO` 직렬 보호저항**: `STM2-I` `ECHO 1..6`(`PC6~9`, `PB6~7`) 라인에 `1 kΩ` 직렬 저항 삽입을 권장합니다.
- [ ] **2핀 코일 수동부저 보호**: `STM1` 부저 3개(`PA8`, `PB4`, `PB6`)는 `ULN2003/2803` 또는 NPN(`2N2222`/`S8050` + `1 kΩ` 베이스 저항 + `1N4148` 플라이백 다이오드)으로 구동합니다(비상 직결 시 `220~330 Ω` 직렬 저항 필수).

---

## 2. 보드별 핀 배선 점검표 (`CN5`–`CN10`)

### 2.1 3보드 공통 백본
| 신호 | 핀 (물리 헤더) | 비고 |
|---|---|---|
| PC 로거 (`USART2`) | `PA2/PA3` (내부 ST-LINK VCP) | `D0/D1` 외부 배선 금지 |
| 16x2 I2C LCD (`I2C1`) | `PB8` (`CN5-10` SCL), `PB9` (`CN5-9` SDA) | 미연결 시에도 부팅 프로브 후 자동 스킵 |
| 버튼 4개 (Pull-Up) | `PC10`(`CN7-1` MODE), `PC11`(`CN7-2` UP), `PC12`(`CN7-3` DOWN), `PC13`(온보드 `B1` READY) | Active-Low |
| 상태 LED | `PA5` (`LD2`) | 100 ms 하트비트 토글 |

### 2.2 보드 간 2-Line UART 교차 결선 (`460,800 bps`)
| 출발 보드 (TX) | 도착 보드 (RX) | 비고 |
|---|---|---|
| `STM1` `PA9` (`CN5-1`/`D8`) | `STM2-I` `PA10` (`CN9-3`/`D2`) | `USART1` 교차 |
| `STM1` `PA10` (`CN9-3`/`D2`) | `STM2-I` `PA9` (`CN5-1`/`D8`) | `USART1` 교차 |
| `STM1` `PC6` (`CN10-4`) | `STM2-O` `PA10` (`CN9-3`/`D2`) | `STM1 USART6 ↔ STM2-O USART1` |
| `STM1` `PC7` (`CN5-2`/`D9`) | `STM2-O` `PA9` (`CN5-1`/`D8`) | `STM1 USART6 ↔ STM2-O USART1` |

### 2.3 보드별 전용 주변장치
- **`STM1`**:
  - 부저 1~3: `PA8` (`CN9-8`, `TIM1_CH1`), `PB4` (`CN9-6`, `TIM3_CH1`), `PB6` (`CN5-3`, `TIM4_CH1`)
  - 도트매트릭스×3 (`74HC595`×4 체인 `SPI2`): `PB13` (`CN10-30` `SHCP`), `PB15` (`CN10-26` `DS`), `PB12` (`CN10-16` `STCP`)
- **`STM2-I`** (전방 `10~15°` 기울임 + `8~10 cm` 간격 + `1.5~2.0 cm` 음향 슬리브):
  - `TRIG 1..6`: `PC0` (`CN8-6`), `PC1` (`CN8-5`), `PC2` (`CN7-35`), `PC3` (`CN7-37`), `PC4` (`CN10-34`), `PC5` (`CN10-6`)
  - `ECHO 1..6` (100% `FT`): `PC6` (`CN10-4`), `PC7` (`CN5-2`), `PC8` (`CN10-2`), `PC9` (`CN10-1`), `PB6` (`CN5-3`), `PB7` (`CN7-21`)
- **`STM2-O`**:
  - `SERVO 1..6`: `PC6` (`CN10-4`), `PC7` (`CN5-2`), `PC8` (`CN10-2`), `PC9` (`CN10-1`), `PB6` (`CN5-3`), `PB7` (`CN7-21`)

---

## 3. 펌웨어 플래싱 및 `HW_DIAG` 단독 자가진단

### 3.1 보드 3대 순차 플래싱 (`STM32_Programmer_CLI`)
```powershell
STM32_Programmer_CLI.exe -c port=SWD -w build\node_stm1.elf   -v -rst
STM32_Programmer_CLI.exe -c port=SWD -w build\node_stm2_i.elf -v -rst
STM32_Programmer_CLI.exe -c port=SWD -w build\node_stm2_o.elf -v -rst
```

### 3.2 타 보드 미연결 단독 점검 (`HW_DIAG`)
- 각 보드에서 **`PC10` (`BTN_MODE`)을 누른 채 리셋(전원 인가)** 하면 `HW_DIAG` 모드로 진입합니다.
  - **`STM1`**: `UP/DOWN`으로 Voice 1/2/3/3화음 전환 + 도트매트릭스 24열 스윕 점등 확인 (`READY` 1.5초 장누름으로 종료).
  - **`STM2-I`**: 6채널 초음파 실시간 거리(`cm`) LCD 및 `USART2` (`$DIAG_I,...`) 출력 확인 (`READY` 단누름으로 종료).
  - **`STM2-O`**: 30 ms 시차 소프트스타트 후 서보 6개 완만 사인파(`75°~105°`) 구동 및 브라운아웃 무리셋 확인.

---

## 4. 3노드 바인딩 및 금요일 `EXP-1~4` 실측 절차
1. 3보드 동시 전원 인가 → `STM1` LCD에 `I:LINK  O:LINK` 표시 확인.
2. `STM2-I` `PC10` 1.5초 장누름 → `1.5초` 천장 반사 `Auto-Ceiling CAL` 완료 확인.
3. `STM2-I`, `STM2-O` 각각 온보드 **`B1`(`PC13`)** 단누름 → `STM1`이 `BIND_GRANT` 승인 및 3화음 징글 재생, `[BND] PENTA` 진입 확인 (또는 `STM1` `B1` 1.5초 장누름으로 강제 바인딩).
4. PC에서 `STM1` ST-LINK VCP 포트(`COMx`)로 실측 로그 수집:
```powershell
python scripts/capture_exp_serial.py --port COM3 --duration 60 --exp exp_fri_run1
```
5. `EXP-4` 검증: 연주 중 `STM2-I` 또는 `STM2-O` UART 선 분리 → `300 ms` 이내 `[SAFE] LINK LOST`, 부저 즉시 Mute, 서보 90° 감속 복귀 확인 → 재결선 시 무조작 자동 복구 확인.
