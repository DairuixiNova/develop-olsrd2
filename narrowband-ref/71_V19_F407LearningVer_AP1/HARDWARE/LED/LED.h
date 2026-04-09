#ifndef __LED_H
#define __LED_H

#include "stm32f4xx.h"

void LED_Init(void);

/* 原来的 PBout/PEout 宏为 STM32F1 风格位带写法，移植到 F4 后在此提供等效的控制接口 */
#define LED0_ON()  GPIO_SetBits(GPIOB, GPIO_Pin_5)
#define LED0_OFF() GPIO_ResetBits(GPIOB, GPIO_Pin_5)
#define LED1_ON()  GPIO_SetBits(GPIOE, GPIO_Pin_5)
#define LED1_OFF() GPIO_ResetBits(GPIOE, GPIO_Pin_5)

#endif


