#include "rtimer-arch.h"
#include "sys/rtimer.h"
#include "stm32f4xx.h"
#include "stm32f4xx_tim.h"

#define DEBUG 0
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

#define RTIMER_ARR 65535
#define RTIMER_PSC 8399
// 中断时间 = (period+1) * (prescaler+1) / timer_clk
// 其中 timer_clk = PCLK1 * (APB1_prescaler > 1 ? 2 : 1)
// 在本工程 (SystemCoreClock = 168000000) 常见配置下，APB1 timer_clk = 84,000,000
// 目标是每 100 us 计数�? 1 => 10000 �?/秒，PSC+1 = timer_clk / 10000 = 8400 => PSC = 8399
// 这里是每100us计数器加1，所�? RTIMER_ARCH_SECOND �? 10000
void rtimer_arch_init(void)
{
    TIM_TimeBaseInitTypeDef TIM_TimeBaseStructure;
    NVIC_InitTypeDef NVIC_InitStructure;

    RCC_APB1PeriphClockCmd(RCC_APB1Periph_TIM3, ENABLE);

    TIM_TimeBaseStructure.TIM_Period = RTIMER_ARR;
    TIM_TimeBaseStructure.TIM_Prescaler = RTIMER_PSC;
    TIM_TimeBaseStructure.TIM_ClockDivision = TIM_CKD_DIV1;
    TIM_TimeBaseStructure.TIM_CounterMode = TIM_CounterMode_Up;
    TIM_TimeBaseInit(TIM3, &TIM_TimeBaseStructure);

   /*  TIM_OCInitStructure.TIM_OCMode = TIM_OCMode_Timing;
    TIM_OCInitStructure.TIM_OutputState = TIM_OutputState_Disable;
    TIM_OC1Init(TIM2, &TIM_OCInitStructure);
    TIM_OC1PreloadConfig(TIM2, TIM_OCPreload_Disable);

    TIM_ITConfig(TIM2, TIM_IT_CC1, DISABLE); */

    TIM_ITConfig(TIM3, TIM_IT_Update, ENABLE);

    NVIC_InitStructure.NVIC_IRQChannel = TIM3_IRQn;
    NVIC_InitStructure.NVIC_IRQChannelPreemptionPriority = 1;
    NVIC_InitStructure.NVIC_IRQChannelSubPriority = 1;
    NVIC_InitStructure.NVIC_IRQChannelCmd = ENABLE;
    NVIC_Init(&NVIC_InitStructure);

    TIM_ITConfig(TIM3, TIM_IT_Update, DISABLE); // 配置中断但不立即启用

    TIM_Cmd(TIM3, ENABLE);   // 启动定时器但暂时不启用中�? //只有在有rtimer需要调度时才启用中�?
}

void TIM3_IRQHandler(void)
{
    if (TIM_GetITStatus(TIM3, TIM_IT_Update) != RESET)
    {
        TIM_ClearITPendingBit(TIM3, TIM_IT_Update);
        rtimer_arch_reset();
        rtimer_run_next();
    }
}

void rtimer_arch_disable_irq(void)
{
    TIM_ITConfig(TIM3, TIM_IT_Update, DISABLE);
}
void rtimer_arch_enable_irq(void)
{
    TIM_ITConfig(TIM3, TIM_IT_Update, ENABLE);
}

//设置定时器的计数�?
void rtimer_arch_set(rtimer_clock_t t)
{ 
    //由于每次设置rtimer的时候都会用RTIMER_NOW()获取当前的计数值，所以这里不需要把CNT清零
    //rtimer_arch_reset();
    TIM_ITConfig(TIM3, TIM_IT_Update, DISABLE);     //关闭中断 //!设定计数值之后中断需要重新在外部打开（使用schedule函数即可�?
    //打印当前的计数�?
    PRINTF("rtimer_arch_set now %d \n", rtimer_arch_now());
    TIM_SetAutoreload(TIM3, t);                 //重设ARR
    PRINTF("rtimer_arch_set time %d \n", t);
} 

/*
*函数功能：实现对中断的定时参数设计，常用
*/
void rtimer_arch_schedule(rtimer_clock_t t)
{
    rtimer_arch_set(t);
    TIM_ITConfig(TIM3, TIM_IT_Update, ENABLE);
}

//获取当前定时器的计数�?
rtimer_clock_t rtimer_arch_now(void)
{
  return TIM_GetCounter(TIM3);
  
}

//重置定时器的计数�?
void rtimer_arch_reset(void)
{
  TIM_SetCounter(TIM3, 0);
}

void rtimer_close(void)
{
    TIM_Cmd(TIM3, DISABLE);
    TIM_ITConfig(TIM3, TIM_IT_Update, DISABLE);
}

