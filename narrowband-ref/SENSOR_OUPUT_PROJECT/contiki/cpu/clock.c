#include "stm32f4xx.h"
#include "stm32f4xx_it.h"
#include <sys/clock.h>
#include <sys/cc.h>
#include <sys/etimer.h>
#include <debug-uart.h>
#include "usart1.h"
#include "wdg.h"

static volatile clock_time_t current_clock = 0;
static volatile unsigned long current_seconds = 0;    //计时从上电开始到现在经过的秒数
static unsigned int second_countdown = CLOCK_SECOND;

#define WDG_FEED_TIME 10
static unsigned int Wdg_countdown = WDG_FEED_TIME; // 10s喂狗一次

#define NODE_LIFE_TIME 345600 // 设置一个设备生存时间，超过这个时间就强制让他自动复位//设置为4天
#define ROOT_LIFE_TIME 5356800 // 设置一个设备生存时间，超过这个时间就强制让他自动复位//设置为62天
#define MACHINE_LIFE_TIME ROOT_LIFE_TIME
// void
// SysTick_handler(void) __attribute__ ((interrupt));

static char buf[100];
void SysTick_Handler(void)
{
  current_clock++;        //每次产生中断current_clock加1
  if (etimer_pending() && etimer_next_expiration_time() <= current_clock)   //用于contiki中的etimer定时事件调度
  {
    etimer_request_poll();
    // printf("%d,%d\n",clock_time(),etimer_next_expiration_time     ());
  }
  if (--second_countdown == 0)   //每个tick为10ms，计数second_countdown之后current_seconds加1,对应1s
  {
    current_seconds++;
    second_countdown = CLOCK_SECOND;    //重新设置second_countdown，开始下一次1s的计时
    sprintf(buf, "DCV24(50,30,'TIME: %d s',0);\r\n", current_seconds); // 刷32号字体变化数字0-50
    Usart_SendString2(USART1,buf);
    if (--Wdg_countdown == 0)
    {
      if (current_seconds < MACHINE_LIFE_TIME)    // 当前计时秒数小于机器生命时间时每10s喂一次狗
      {
        Wdg_countdown = WDG_FEED_TIME;
        IWDG_Feed();
        printf("IWDG_Feed\n");
      }
    }
  }
}

void clock_init()
{
  // 每次计数到SystemCoreClock / CLOCK_SECOND的值就中断一次，那么中断的频率就是CLOCK_SECOND,contiki_conf.h中定义其为100Hz即10ms
  if (SysTick_Config(SystemCoreClock / CLOCK_SECOND))
  {
    while (1)
      ;
  }
  NVIC_SetPriority(SysTick_IRQn, 0); // 设置systick优先级为最高   //?为何Systick的中断优先级比rtimer的高呢
}

clock_time_t
clock_time(void)
{
  return current_clock;
}

#if 0
/* The inner loop takes 4 cycles. The outer 5+SPIN_COUNT*4. */

#define SPIN_TIME 2 /* us */
#define SPIN_COUNT (((MCK * SPIN_TIME / 1000000) - 5) / 4)

#ifndef __MAKING_DEPS__

void
clock_delay(unsigned int t)
{
#ifdef __THUMBEL__ 
  asm volatile("1: mov r1,%2\n2:\tsub r1,#1\n\tbne 2b\n\tsub %0,#1\n\tbne 1b\n":"=l"(t):"0"(t),"l"(SPIN_COUNT));
#else
#error Must be compiled in thumb mode
#endif
}
#endif
#endif /* __MAKING_DEPS__ */

unsigned long
clock_seconds(void)
{
  return current_seconds;
}

//20260325新增：使用DWT实现通用微秒延时，不改Contiki的SysTick时基
static void os_delay_dwt_init(void)
{
  if ((CoreDebug->DEMCR & CoreDebug_DEMCR_TRCENA_Msk) == 0)
  {
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  }

  if ((DWT->CTRL & DWT_CTRL_CYCCNTENA_Msk) == 0)
  {
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
  }
}

void os_delay_us(unsigned int us)
{
  uint32_t start;
  uint32_t ticks;

  if (us == 0)
  {
    return;
  }

  os_delay_dwt_init();
  ticks = (SystemCoreClock / 1000000U) * us;
  start = DWT->CYCCNT;
  while ((uint32_t)(DWT->CYCCNT - start) < ticks)
  {
  }
}

//20260325新增：兼容clock.h里已有的clock_delay_usec接口
void clock_delay_usec(uint16_t dt)
{
  os_delay_us((unsigned int)dt);
}

void os_delay_ms(unsigned int ms)
{
  unsigned int start_time;
  start_time = clock_time();
  while (clock_time() - start_time < ms / 10)   //变量ms的最小单位:10
    ;
}

void os_delay_sec(unsigned int sec)
{
  unsigned int start_time;
  start_time = clock_time();
  while (clock_time() - start_time < sec * CLOCK_SECOND)
    ;
}

