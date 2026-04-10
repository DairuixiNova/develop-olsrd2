/**
 * \file
 *         Header file for the STM32F103-specific rtimer code
 * \author
 *         Simon Berg <ksb@users.sourceforge.net>
 */

#ifndef RTIMER_ARCH_H_
#define RTIMER_ARCH_H_

#include "sys/rtimer.h"
//包含clock.h是为了获取系统时钟滴答数
#include <sys/clock.h>
#include "sys.h"

#if 0
// 说明：rtimer 使用的是 TIM3 的计数时钟（timer_clk），不是直接等于主频 MCK。
// 在 STM32F4 常见配置下 (SystemCoreClock = 168000000)，APB1 的定时器时钟为 84 MHz（PCLK1=42MHz, timer_clk=PCLK1*2）。
// 因此计算 PSC 时应使用 timer_clk 值：PSC = timer_clk / RTIMER_ARCH_SECOND - 1。
// 现在每个滴答为 100 us（即 RTIMER_ARCH_SECOND = 10000），请按 APB1 timer_clk=84MHz 计算 PSC（示例：PSC = 84000000/10000 - 1 = 8399）。
#endif
#define RTIMER_ARCH_SECOND 10000

void rtimer_arch_init(void);
void rtimer_arch_schedule(rtimer_clock_t t);
void rtimer_arch_set(rtimer_clock_t t);

void rtimer_arch_reset(void);

//rtimer_arch_now()函数应该返回当前系统的滴答数，使用系统的滴答数存在精度不足的问题，rtimer要求是100us的精度，而系统滴答数的精度是10ms
rtimer_clock_t rtimer_arch_now(void);

#endif /* RTIMER_ARCH_H_ */
