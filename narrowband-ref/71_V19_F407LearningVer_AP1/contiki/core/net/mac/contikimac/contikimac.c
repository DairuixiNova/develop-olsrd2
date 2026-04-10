/*
 * Copyright (c) 2010, Swedish Institute of Computer Science.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the Institute nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE INSTITUTE AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE INSTITUTE OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 *
 * This file is part of the Contiki operating system.
 *
 */

/**
 * \file
 *         Implementation of the ContikiMAC power-saving radio duty cycling protocol
 * \author
 *         Adam Dunkels <adam@sics.se>
 *         Niclas Finne <nfi@sics.se>
 *         Joakim Eriksson <joakime@sics.se>
 */

#include "contiki-conf.h"
#include "dev/leds.h"
#include "dev/radio.h"
#include "dev/watchdog.h"
#include "lib/random.h"
#include "net/mac/mac-sequence.h"
#include "net/mac/contikimac/contikimac.h"
#include "net/netstack.h"
#include "net/rime/rime.h"
#include "sys/compower.h"
#include "sys/pt.h"
#include "sys/rtimer.h"
#include "usart1.h"
#include <string.h>

//20260319������ACK�ȴ��ڼ���nullradio��ռ����USART3���ձ�־������ContikiMAC��ռ����ACK����
extern unsigned char waiting_ack(void);

int CCA_sleeptime1 = RTIMER_ARCH_SECOND * 600 / 1000;
int get_CCA_Sleeptime(void)
{
  return CCA_sleeptime1;
}
void set_CCA_Sleeptime(int time)
{
  CCA_sleeptime1 = time;
}
//2024/05/10 把这里发送前监听的次数改�?2�?
int CCA_countmax_tx =2;
int get_CCA_countmax_tx(void)
{
  return CCA_countmax_tx;
}
void set_CCA_countmax_tx(int count)
{
  CCA_countmax_tx = count;
}
void set_contikimac(int sleeptime, int countmax_tx)
{
  set_CCA_Sleeptime(sleeptime);
  set_CCA_countmax_tx(countmax_tx);
}
#define CCA_Checktime_CONF 8 // 这里要实际运行了才能进行配置
// 原本是RTIMER_ARCH_SECOND/8
#define CONTIKIMAC_CONF_CCA_CHECK_TIME RTIMER_ARCH_SECOND * 1000 / 1000
//#define CONTIKIMAC_CONF_CCA_SLEEP_TIME RTIMER_ARCH_SECOND*150/1000

#define CONTIKIMAC_CONF_CCA_COUNT_MAX_TX get_CCA_countmax_tx()

//  这里的宏是自己补充的，决定是否使用bridge模式
#define NETSTACK_CONF_BRIDGE_MODE 0

#define CONTIKIMAC_CONF_CCA_SLEEP_TIME get_CCA_Sleeptime()


/* TX/RX cycles are synchronized with neighbor wake periods */
#ifdef CONTIKIMAC_CONF_WITH_PHASE_OPTIMIZATION
#define WITH_PHASE_OPTIMIZATION CONTIKIMAC_CONF_WITH_PHASE_OPTIMIZATION
#else /* CONTIKIMAC_CONF_WITH_PHASE_OPTIMIZATION */
#define WITH_PHASE_OPTIMIZATION 1 //相位优化,默认开启（�?1�?
#endif /* CONTIKIMAC_CONF_WITH_PHASE_OPTIMIZATION */
/* More aggressive radio sleeping when channel is busy with other traffic */
#ifndef WITH_FAST_SLEEP //是否快速睡�?
#define WITH_FAST_SLEEP 1
#endif
/* Radio does CSMA and autobackoff */
#ifndef RDC_CONF_HARDWARE_CSMA
#define RDC_CONF_HARDWARE_CSMA 0
#endif
/* Radio returns TX_OK/TX_NOACK after autoack wait */
#ifndef RDC_CONF_HARDWARE_ACK
#define RDC_CONF_HARDWARE_ACK 1
#endif
/* MCU can sleep during radio off */
#ifndef RDC_CONF_MCU_SLEEP
#define RDC_CONF_MCU_SLEEP 0
#endif

#if NETSTACK_RDC_CHANNEL_CHECK_RATE >= 64
#undef WITH_PHASE_OPTIMIZATION
#define WITH_PHASE_OPTIMIZATION 0
#endif

/* CYCLE_TIME for channel cca checks, in rtimer ticks. */
#ifdef CONTIKIMAC_CONF_CYCLE_TIME
#define CYCLE_TIME (CONTIKIMAC_CONF_CYCLE_TIME)
#else
// 原本是RTIMER_ARCH_SECOND / NETSTACK_RDC_CHANNEL_CHECK_RATE
#define CYCLE_TIME (CONTIKIMAC_CONF_CCA_CHECK_TIME + CCA_SLEEP_TIME)
#endif

/* CHANNEL_CHECK_RATE is enforced to be a power of two.
 * If RTIMER_ARCH_SECOND is not also a power of two, there will be an inexact
 * number of channel checks per second due to the truncation of CYCLE_TIME.
 * This will degrade the effectiveness of phase optimization with neighbors that
 * do not have the same truncation error.
 * Define SYNC_CYCLE_STARTS to ensure an integral number of checks per second.
 */
#if RTIMER_ARCH_SECOND & (RTIMER_ARCH_SECOND - 1)
#define SYNC_CYCLE_STARTS 0 //禁止同步周期开�?
#endif

/* INTER_PACKET_DEADLINE is the maximum time a receiver waits for the
   next packet of a burst when FRAME_PENDING is set. */
#ifdef CONTIKIMAC_CONF_INTER_PACKET_DEADLINE
#define INTER_PACKET_DEADLINE CONTIKIMAC_CONF_INTER_PACKET_DEADLINE
#else
#define INTER_PACKET_DEADLINE CLOCK_SECOND / 32
#endif

/* ContikiMAC performs periodic channel checks. Each channel check
   consists of two or more CCA checks. CCA_COUNT_MAX is the number of
   CCAs to be done for each periodic channel check. The default is
   two.*/
#ifdef CONTIKIMAC_CONF_CCA_COUNT_MAX //CCA检查次�?
#define CCA_COUNT_MAX (CONTIKIMAC_CONF_CCA_COUNT_MAX)
#else
#define CCA_COUNT_MAX 3
#endif

/* Before starting a transmission, Contikimac checks the availability
   of the channel with CCA_COUNT_MAX_TX consecutive CCAs */
#ifdef CONTIKIMAC_CONF_CCA_COUNT_MAX_TX
#define CCA_COUNT_MAX_TX (CONTIKIMAC_CONF_CCA_COUNT_MAX_TX)
#else
#define CCA_COUNT_MAX_TX 4
#endif

/* CCA_CHECK_TIME is the time it takes to perform a CCA check. */
/* Note this may be zero. AVRs have 7612 ticks/sec, but block until cca is done */
#ifdef CONTIKIMAC_CONF_CCA_CHECK_TIME  //CCA检查时�?
#define CCA_CHECK_TIME (CONTIKIMAC_CONF_CCA_CHECK_TIME)
#else
#define CCA_CHECK_TIME RTIMER_ARCH_SECOND / 8192
#endif

/* CCA_SLEEP_TIME is the time between two successive CCA checks. */
/* Add 1 when rtimer ticks are coarse */
#ifdef CONTIKIMAC_CONF_CCA_SLEEP_TIME
#define CCA_SLEEP_TIME CONTIKIMAC_CONF_CCA_SLEEP_TIME
#else
#if RTIMER_ARCH_SECOND > 8000
#define CCA_SLEEP_TIME (RTIMER_ARCH_SECOND * 150 / 1000)
#else
#define CCA_SLEEP_TIME (RTIMER_ARCH_SECOND / 2000) + 1
#endif /* RTIMER_ARCH_SECOND > 8000 */
#endif /* CONTIKIMAC_CONF_CCA_SLEEP_TIME */

/* CHECK_TIME is the total time it takes to perform CCA_COUNT_MAX
   CCAs. */
#define CHECK_TIME (CCA_COUNT_MAX * (CCA_CHECK_TIME + CCA_SLEEP_TIME))

/* CHECK_TIME_TX is the total time it takes to perform CCA_COUNT_MAX_TX
   CCAs. */
#define CHECK_TIME_TX (CCA_COUNT_MAX_TX * (CCA_CHECK_TIME + CCA_SLEEP_TIME))

/* LISTEN_TIME_AFTER_PACKET_DETECTED is the time that we keep checking
   for activity after a potential packet has been detected by a CCA
   check. */
#ifdef CONTIKIMAC_CONF_LISTEN_TIME_AFTER_PACKET_DETECTED
#define LISTEN_TIME_AFTER_PACKET_DETECTED CONTIKIMAC_CONF_LISTEN_TIME_AFTER_PACKET_DETECTED
#else
#define LISTEN_TIME_AFTER_PACKET_DETECTED CYCLE_TIME
#endif

/* MAX_SILENCE_PERIODS is the maximum amount of periods (a period is
   CCA_CHECK_TIME + CCA_SLEEP_TIME) that we allow to be silent before
   we turn of the radio. */
#ifdef CONTIKIMAC_CONF_MAX_SILENCE_PERIODS
#define MAX_SILENCE_PERIODS CONTIKIMAC_CONF_MAX_SILENCE_PERIODS
#else
#define MAX_SILENCE_PERIODS 5
#endif

/* MAX_NONACTIVITY_PERIODS is the maximum number of periods we allow
   the radio to be turned on without any packet being received, when
   WITH_FAST_SLEEP is enabled. */
#ifdef CONTIKIMAC_CONF_MAX_NONACTIVITY_PERIODS
#define MAX_NONACTIVITY_PERIODS CONTIKIMAC_CONF_MAX_NONACTIVITY_PERIODS
#else
#define MAX_NONACTIVITY_PERIODS 10
#endif

/* STROBE_TIME is the maximum amount of time a transmitted packet
   should be repeatedly transmitted as part of a transmission. */
#define STROBE_TIME (CYCLE_TIME + 2 * CHECK_TIME)

/* GUARD_TIME is the time before the expected phase of a neighbor that
   a transmitted should begin transmitting packets. */
#ifdef CONTIKIMAC_CONF_GUARD_TIME
#define GUARD_TIME CONTIKIMAC_CONF_GUARD_TIME
#else
#define GUARD_TIME 10 * CHECK_TIME + CHECK_TIME_TX
#endif

/* INTER_PACKET_INTERVAL is the interval between two successive packet transmissions */
// INTER_PACKET_INTERVAL是两个连续数据包传输之间的间隔，同时也是发送了数据包后等待ACK的时�?
#ifdef CONTIKIMAC_CONF_INTER_PACKET_INTERVAL
#define INTER_PACKET_INTERVAL CONTIKIMAC_CONF_INTER_PACKET_INTERVAL
#else
#define INTER_PACKET_INTERVAL CYCLE_TIME
#endif

/* AFTER_ACK_DETECTED_WAIT_TIME is the time to wait after a potential
   ACK packet has been detected until we can read it out from the
   radio. */
#ifdef CONTIKIMAC_CONF_AFTER_ACK_DETECTED_WAIT_TIME
#define AFTER_ACK_DETECTED_WAIT_TIME CONTIKIMAC_CONF_AFTER_ACK_DETECTED_WAIT_TIME
#else
#define AFTER_ACK_DETECTED_WAIT_TIME RTIMER_ARCH_SECOND / 1500
#endif

/* MAX_PHASE_STROBE_TIME is the time that we transmit repeated packets
   to a neighbor for which we have a phase lock. */
#ifdef CONTIKIMAC_CONF_MAX_PHASE_STROBE_TIME
#define MAX_PHASE_STROBE_TIME CONTIKIMAC_CONF_MAX_PHASE_STROBE_TIME
#else
#define MAX_PHASE_STROBE_TIME RTIMER_ARCH_SECOND / 60
#endif

//启用时（值为1），ContikiMAC会在软件层面构造和发�?802.15.4标准的ACK帧，而不是依赖硬件自动ACK功能
#ifdef CONTIKIMAC_CONF_SEND_SW_ACK
#define CONTIKIMAC_SEND_SW_ACK CONTIKIMAC_CONF_SEND_SW_ACK
#else
#define CONTIKIMAC_SEND_SW_ACK 0
#endif

#define ACK_LEN 3

#include <stdio.h>
static struct rtimer rt;
static struct pt pt;

// contikimac_is_on只在四个地方被更改，一个是初始化，一个是turn_on，一个是turn_off，一个是发送时强制打开
static volatile uint8_t contikimac_is_on = 0;
static volatile uint8_t contikimac_keep_radio_on = 0;   //决定是否应该保持无线电一直处于开启状�?
static volatile unsigned char radio_is_on = 0;

/* Are we currently receiving a burst? */
static int we_are_receiving_burst = 0;
static volatile unsigned char we_are_sending = 0;

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#define PRINTDEBUG(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#define PRINTDEBUG(...)
#endif

#if CONTIKIMAC_CONF_COMPOWER
static struct compower_activity current_packet;//功率管理
#endif /* CONTIKIMAC_CONF_COMPOWER */

#if WITH_PHASE_OPTIMIZATION

#include "net/mac/phase.h"

#endif /* WITH_PHASE_OPTIMIZATION */

#define DEFAULT_STREAM_TIME (4 * CYCLE_TIME)

#if CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT//广播速率限制
static struct timer broadcast_rate_timer;
static int broadcast_rate_counter;
#endif /* CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT */

/*---------------------------------------------------------------------------*/
// on和off函数是对radio的操作，将radio打开或者关�?
static void on(void)
{
  if (contikimac_is_on && radio_is_on == 0)   //PS: == 的优先级更高
  {
    radio_is_on = 1;
    NETSTACK_RADIO.on();
  }
}
/*---------------------------------------------------------------------------*/
static void off(void)
{
  if (contikimac_is_on && radio_is_on != 0 &&
      contikimac_keep_radio_on == 0)
  {
    radio_is_on = 0;
    NETSTACK_RADIO.off();
  }
}
/*---------------------------------------------------------------------------*/
static void powercycle_wrapper(struct rtimer *t, void *ptr);
static char powercycle(struct rtimer *t, void *ptr);
/*---------------------------------------------------------------------------*/
static volatile rtimer_clock_t cycle_start;
#if SYNC_CYCLE_STARTS
static volatile rtimer_clock_t sync_cycle_start;
static volatile uint8_t sync_cycle_phase;
#endif
/*---------------------------------------------------------------------------*/

/*
*电源循环操作定时执行
*设置时间，到点自动调用powercycle_wrapper函数进行节点环形和信道侦听等的电源循环操�?
!函数传入参数time为相对时间，由于now比较小所以这里当作绝对时间一样设置了
*/
static void schedule_powercycle(struct rtimer *t, rtimer_clock_t time)
{
  int r;
  rtimer_clock_t now;

  if (contikimac_is_on)
  {

    // time += RTIMER_TIME(t); //由于此时now的值会比较�? 所以time不加上这个�?
    now = RTIMER_NOW();
    if (RTIMER_CLOCK_LT(time, now + RTIMER_GUARD_TIME))
    {
      time = now + RTIMER_GUARD_TIME;   //确保设定时间不会过近
    }

    r = rtimer_set(t, time, 1, powercycle_wrapper, NULL); 

    if (r != RTIMER_OK)
    {
      PRINTF("schedule_powercycle: could not set rtimer\n");
    }
  }
}

/*---------------------------------------------------------------------------*/
static void schedule_powercycle_fixed(struct rtimer *t, rtimer_clock_t fixed_time)
{
  //传入参数t为要设置的rtimer定时器实�?
  int r;
  rtimer_clock_t now;

  if (contikimac_is_on)
  {

    now = RTIMER_NOW(); //返回当前时间
    if (RTIMER_CLOCK_LT(fixed_time, now + RTIMER_GUARD_TIME))// 如果fixed_time小于当前时间加上一个时间间�?
    {
      // 打印fixed_time和now的�?
      PRINTF("schedule_powercycle_fixed: fixed_time %d now %d RTIMER_GUARD_TIME %d\n", fixed_time, now, RTIMER_GUARD_TIME);
      fixed_time = now + RTIMER_GUARD_TIME;
    }

    r = rtimer_set(t, fixed_time, 1, powercycle_wrapper, NULL); //rtimer_set中应当传入绝对时�?
    if (r != RTIMER_OK)
    {
      PRINTF("schedule_powercycle: could not set rtimer\n");
    }
  }
}
/*---------------------------------------------------------------------------*/
static void
powercycle_turn_radio_off(void)
{
#if CONTIKIMAC_CONF_COMPOWER
  uint8_t was_on = radio_is_on;
#endif /* CONTIKIMAC_CONF_COMPOWER */

  if (we_are_sending == 0 /*&& we_are_receiving_burst == 0*/)
  {
    off();
#if CONTIKIMAC_CONF_COMPOWER
    if (was_on && !radio_is_on)
    {
      compower_accumulate(&compower_idle_activity);
    }
#endif /* CONTIKIMAC_CONF_COMPOWER */
  }
}
/*---------------------------------------------------------------------------*/
static void powercycle_turn_radio_on(void)
{
  if (we_are_sending == 0 && we_are_receiving_burst == 0)
  {
    on();
  }
}
/*---------------------------------------------------------------------------*/
static void powercycle_wrapper(struct rtimer *t, void *ptr)
{
  PRINTF("\r\npowercycle_wrapper %d\r\n", RTIMER_TIME(t));
  powercycle(t, ptr);
}
/*---------------------------------------------------------------------------*/
static void advance_cycle_start(void)
{
#if SYNC_CYCLE_STARTS

  /* Compute cycle start when RTIMER_ARCH_SECOND is not a multiple
  of CHANNEL_CHECK_RATE */
  if (sync_cycle_phase++ == NETSTACK_RDC_CHANNEL_CHECK_RATE)
  {
    sync_cycle_phase = 0;
    sync_cycle_start += RTIMER_ARCH_SECOND;
    = sync_cycle_start;
  }
  else if ((RTIMER_ARCH_SECOND * NETSTACK_RDC_CHANNEL_CHECK_RATE) > 65535)
  {
    uint32_t phase_time = sync_cycle_phase * RTIMER_ARCH_SECOND;

    = sync_cycle_start + phase_time / NETSTACK_RDC_CHANNEL_CHECK_RATE;
  }
  else
  {
    unsigned phase_time = sync_cycle_phase * RTIMER_ARCH_SECOND;

    cycle_start = sync_cycle_start + phase_time / NETSTACK_RDC_CHANNEL_CHECK_RATE;
  }
#endif

  cycle_start += CYCLE_TIME;
}
/*---------------------------------------------------------------------------*/
static u16 open_time = 100;//CONTIKIMAC_CONF_CCA_CHECK_TIME / RTIMER_ARCH_SECOND * CLOCK_SECOND;

/*
*功能注解:
*记录每次循环开始的静态时间，在open_time的时间内唤醒radio并侦测数据，检测并处理完接收数据或者监测超时之后进入睡眠直到睡眠时间结束开始下一轮循�?;
*周期循环以CCA_COUNT_MAX个轮次为一组作为一个大循环
*现有代码简单保留了超时监测进入休眠的功能，FAST_SLEEP等的功能均被简�?
*/
static char powercycle(struct rtimer *t, void *ptr)
{

  PT_BEGIN(&pt);

#if SYNC_CYCLE_STARTS
  sync_cycle_start = RTIMER_NOW();
#else
  cycle_start = RTIMER_NOW();
#endif

	
  while (1)
  {
	  static uint8_t packet_seen; //标记是否检测到数据�?
    static uint8_t count;       //计数CCA检测次�?
    static clock_time_t start;  //记录开始时�?
    packet_seen = 0;
    count = 0;
    while(count < CCA_COUNT_MAX)
    {
	    powercycle_turn_radio_on();   //!源代码中判断sending和receiving_busrt均复位时才打开，实际中nsm-u1常开，这里只是更改LED状�?               
      start = clock_time();
      while(clock_time() < (start + open_time))
      {
		 //PRINTF("RECV CHECK!01\r\n");
        if (we_are_sending == 0 /*&& we_are_receiving_burst == 0*/)
        {
			//PRINTF("RECV CHECK!02\r\n");
        // 如果检测到串口3中断，就将packet_seen�?1，并且跳出循�?,并且不会重置rtimer
          if((waiting_ack() == 0) && Usart3_GetRxFlag())
          {
            //Disable_USART3();
            packet_seen = 1;
			      PRINTF("USART3 receive!\r\n");
            NETSTACK_RADIO.channel_clear();
            //Enable_USART3();
            // contikimac_cca_detected_input();
            break;
          }
        }
		    os_delay_ms(10);
      }
      //if(packet_seen == 1) break;
	  count++;
	  powercycle_turn_radio_off();
    // 如果没有检测到信道上有数据包，就设置一个rtimer，时间为CCA_SLEEP_TIME,然后等待powercycle被调用，重新进入下面PT_YIELD(&pt);
    schedule_powercycle_fixed(t, RTIMER_NOW() + CCA_SLEEP_TIME);
    PT_YIELD(&pt);
	 
    }
    
	/****
    // CCA检测到信道上有数据�?
    if (packet_seen)
    {
     
      static uint8_t silence_periods, periods;
      // start = RTIMER_NOW();
      start = clock_time();
      periods = silence_periods = 0;
      // 进入下面的循环，直到检测到数据包接收完毕，或者超过了LISTEN_TIME_AFTER_PACKET_DETECTED
      while (we_are_sending == 0 && radio_is_on &&
             (clock_time() < (start + LISTEN_TIME_AFTER_PACKET_DETECTED / RTIMER_ARCH_SECOND * CLOCK_SECOND)))
      {

        // Check for a number of consecutive periods of
             non-activity. If we see two such periods, we turn the
             radio off. Also, if a packet has been successfully
             received (as indicated by the
             NETSTACK_RADIO.pending_packet() function), we stop
             snooping. */
/***
#if !RDC_CONF_HARDWARE_CSMA
        // A cca cycle will disrupt rx on some radios, e.g. mc1322x, rf230 
        //TODO: Modify those drivers to just return the internal RSSI when already in rx mode 
        // if (NETSTACK_RADIO.channel_clear())  这里修改为检测是否正在接收数据包，如果没有，则安静周�?+1
        if (NETSTACK_RADIO.receiving_packet()) //？为什么receiving=1，silence_periods++�?
        {
          ++silence_periods;
        }
        else
        {
          silence_periods = 0;
        }
#endif

        ++periods;

        if (NETSTACK_RADIO.receiving_packet())
        {
          // 检测到数据包正在接收中，则将silence_periods�?0
          silence_periods = 0;
        }
        if (silence_periods > MAX_SILENCE_PERIODS)
        {
          // 如果检测到信道上已经超过了MAX_SILENCE_PERIODS个周期没有在处理数据包，就将radio关闭，并且退出当前CYCLE
          powercycle_turn_radio_off();
          break;
        }
        if (WITH_FAST_SLEEP &&
            periods > MAX_NONACTIVITY_PERIODS &&
            !(NETSTACK_RADIO.receiving_packet() ||
              NETSTACK_RADIO.pending_packet()))
        {
          // 如果检测到信道上已经超过了MAX_NONACTIVITY_PERIODS个周期没有数据包了，就将radio关闭
          powercycle_turn_radio_off();
          break;
        }

        if (NETSTACK_RADIO.pending_packet())
        {
          // 检测到数据包接收完毕，跳出循环
          break;
        }

        // 设置一个rtimer，然后等待powercycle被调用，重新进入下面PT_YIELD(&pt)，直到检测到数据包接收完毕，或者超过了LISTEN_TIME_AFTER_PACKET_DETECTED
        // 交出控制�?
        schedule_powercycle(t, CCA_CHECK_TIME + CCA_SLEEP_TIME);
        PT_YIELD(&pt);
      }
      //Usart3_ChangeRxBeginFlag(0);
      if (radio_is_on)
      {
        if (!(NETSTACK_RADIO.receiving_packet() ||
              NETSTACK_RADIO.pending_packet()) ||
            !RTIMER_CLOCK_LT(RTIMER_NOW(),
                             (start + LISTEN_TIME_AFTER_PACKET_DETECTED)))
        {
          powercycle_turn_radio_off();
        }
      }
    }
	***/
    advance_cycle_start(); // 这里是将cycle_start增加一个CYCLE_TIME，cycle_start记录了循环了多少个回�?*CYCLE_TIME，即当前循环开始的准确时间�?

    //     if (RTIMER_CLOCK_LT(RTIMER_NOW(), cycle_start - CHECK_TIME * 4))
    //     {
    //       /* Schedule the next powercycle interrupt, or sleep the mcu
    //       until then.  Sleeping will not exit from this interrupt, so
    //       ensure an occasional wake cycle or foreground processing will
    //       be blocked until a packet is detected */
    // #if RDC_CONF_MCU_SLEEP

    //       static uint8_t sleepcycle;
    //       if ((sleepcycle++ < 16) && !we_are_sending && !radio_is_on)
    //       {
    //         rtimer_arch_sleep(RTIMER_NOW() - cycle_start);
    //       }
    //       else
    //       {
    //         sleepcycle = 0;
    //         schedule_powercycle_fixed(t, cycle_start);
    //         PT_YIELD(&pt);
    //       }
    // #else
    //       schedule_powercycle_fixed(t, cycle_start);
    //       PT_YIELD(&pt);
    // #endif
    //     }
  }

  PT_END(&pt);
}
/*---------------------------------------------------------------------------*/
static int broadcast_rate_drop(void) //是否限制广播速率�?1：限制，0：不限制
{
#if CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT
  if (!timer_expired(&broadcast_rate_timer))
  {
    broadcast_rate_counter++;
    if (broadcast_rate_counter < CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT)
    {
      return 0;
    }
    else
    {
      return 1;
    }
  }
  else
  {
    timer_set(&broadcast_rate_timer, CLOCK_SECOND);
    broadcast_rate_counter = 0;
    return 0;
  }
#else  /* CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT */
  return 0;
#endif /* CONTIKIMAC_CONF_BROADCAST_RATE_LIMIT */
}
/*---------------------------------------------------------------------------*/
int transmit_len;
/*
*参数说明�?
*mac_callback和mac_callback_ptr：发送完成后的回调函数及参数
*buf_list：待发送的数据缓冲区列�?
*is_receiver_awake：接收方是否已唤醒的标志
*函数功能流程：发送包识别->信道侦听->发送准备与strobe机制下的发�?->ack回传与结果返�?
*/
static int send_packet(mac_callback_t mac_callback, void *mac_callback_ptr,
            struct rdc_buf_list *buf_list,
            int is_receiver_awake)
{
  int j;
  clock_time_t t0;  //记录发送开始时�?
#if WITH_PHASE_OPTIMIZATION
  rtimer_clock_t encounter_time = 0;
#endif
  int strobes;  //strobe发送次数计�?
  uint8_t got_strobe_ack = 0;   //是否收到strobe确认
  uint8_t is_broadcast = 0;     //是否为广播包
  uint8_t is_known_receiver = 0;  //?是否知道接收方的相位信息
  uint8_t collisions;     //冲突计数
  
  int ret;    //函数最终返回�?
  uint8_t contikimac_was_on;    //保存ContikiMac的状�?
#if !RDC_CONF_HARDWARE_ACK
  int len;
  uint8_t seqno;
#endif

  /* Exit if RDC and radio were explicitly turned off */
  if (!contikimac_is_on && !contikimac_keep_radio_on)
  {
    PRINTF("contikimac: radio is turned off\n");
    return MAC_TX_ERR_FATAL;
  }

  if (packetbuf_totlen() == 0)
  {
    PRINTF("contikimac: send_packet data len 0\n");
    return MAC_TX_ERR_FATAL;
  }

#if !NETSTACK_CONF_BRIDGE_MODE
  /* If NETSTACK_CONF_BRIDGE_MODE is set, assume PACKETBUF_ADDR_SENDER is already set. */
  packetbuf_set_addr(PACKETBUF_ADDR_SENDER, &linkaddr_node_addr);    //设置发送方地址为当前节点Rime地址
#endif

  // 检测是否是广播包，是的话，设置is_broadcast�?1
  if (packetbuf_holds_broadcast())
  {
    is_broadcast = 1;
    PRINTDEBUG("contikimac: send broadcast\n");

    if (broadcast_rate_drop())  //如果广播包速率超过限制
    {
      return MAC_TX_COLLISION;
    }
  }
  else    //若不是广播包
  {
#if NETSTACK_CONF_WITH_IPV6
    PRINTDEBUG("contikimac: send unicast to %02x%02x:%02x%02x:%02x%02x:%02x%02x\n",
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[0],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[1],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[2],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[3],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[4],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[5],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[6],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[7]); //IPV6下取�?8字节作为目的地址
#else  /* NETSTACK_CONF_WITH_IPV6 */
    PRINTDEBUG("contikimac: send unicast to %u.%u\r\n",
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[0],
               packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[1]); //IPV4下取�?2字节作为目的地址
#endif /* NETSTACK_CONF_WITH_IPV6 */
  }

  // 在send_list函数里有PACKETBUF_ATTR_IS_CREATED_AND_SECURED�?1，所以不会进行下面的操作
  if (!packetbuf_attr(PACKETBUF_ATTR_IS_CREATED_AND_SECURED))
  {
    // 检测是否有相位优化，没有就会开启ACK
    packetbuf_set_attr(PACKETBUF_ATTR_MAC_ACK, 1);
    // 在这里创建帧
    if (NETSTACK_FRAMER.create() < 0) //数据包未创建保护时需要mAC层确认标志并创建�?
    {
      PRINTF("contikimac: framer failed\n");
      return MAC_TX_ERR_FATAL;
    }
  }

  /* By setting we_are_sending to one, we ensure that the rtimer
    powercycle interrupt do not interfere with us sending the packet. */
  we_are_sending = 1;

  if (!is_broadcast && !is_receiver_awake)
  {
#if WITH_PHASE_OPTIMIZATION
    ret = phase_wait(packetbuf_addr(PACKETBUF_ADDR_RECEIVER),
                     CYCLE_TIME, GUARD_TIME,
                     mac_callback, mac_callback_ptr, buf_list);
    if (ret == PHASE_DEFERRED)
    {
      return MAC_TX_DEFERRED;
    }
    if (ret != PHASE_UNKNOWN)
    {
      is_known_receiver = 1;
    }
#endif /* WITH_PHASE_OPTIMIZATION */
  }

  /* If we have a pending packet in the radio, we should not send now,
     because we will trash the received packet. Instead, we signal
     that we have a collision, which lets the packet be received. This
     packet will be retransmitted later by the MAC protocol
     instread. */
  // 判断当前设备是否在接收数据，如果是的话，就会返回MAC_TX_COLLISION
  if (NETSTACK_RADIO.receiving_packet() || NETSTACK_RADIO.pending_packet())
  {
    we_are_sending = 0;
    PRINTF("contikimac: collision receiving %d, pending %d\r\n",
           NETSTACK_RADIO.receiving_packet(), NETSTACK_RADIO.pending_packet());
    return MAC_TX_COLLISION;
  }

  // 如果没有和系统接收的过程产生碰撞就会执行到这里继续发�?
  /* Switch off the radio to ensure that we didn't start sending while
     the radio was doing a channel check. */
  //在sending_packet前关闭radio，防止准备发送时radio还在进行信道监测
  // off();   //!radio关闭并未有硬件实现，这里是否产生冲突存疑

  //初始化发送参�?
  strobes = 0;
  /* Send a train of strobes until the receiver answers with an ACK. */
  collisions = 0;
  got_strobe_ack = 0;

  /* Set contikimac_is_on to one to allow the on() and off() functions
     to control the radio. We restore the old value of
     contikimac_is_on when we are done. */
  //发送前强制开启RDC确保其可控制Radio开关状�?
  contikimac_was_on = contikimac_is_on;
  contikimac_is_on = 1;
  
/*如果contikimac又出错就来这里找问题**********************************************************************************************/
#if !RDC_CONF_HARDWARE_CSMA
  /* Check if there are any transmissions by others. */
  /* TODO: why does this give collisions before sending with the mc1322x? */
  // 在发送之前，检测CCA_COUNT_MAX_TX次，如果其中有一次检测到有人在发送，就会产生碰撞，collisions++
  /***
  //暂时屏蔽，因为TPUNB没有前导码，不需要发送前检�?
  if (is_receiver_awake == 0)
  {
    int i;
    for (i = 0; i < CCA_COUNT_MAX_TX; i++)
    {
      // t0 = RTIMER_NOW();
      on();
#if CCA_CHECK_TIME > 0
      // while (RTIMER_CLOCK_LT(RTIMER_NOW(), t0 + CCA_CHECK_TIME))
      // {
      // }
      // os_delay_ms((CCA_CHECK_TIME/RTIMER_ARCH_SECOND)*CLOCK_SECOND*10);
#endif
      if (NETSTACK_RADIO.channel_clear() == 0)
      {
        collisions++;
        off();
        break;
      }
      off();
      // 这里有个问题是在哪里重置的rtimer，这里应该是把rtimer当成系统时钟来用了？不是，rtimer只是一个基于相对时间的定时器而已
      // rtimer_arch_reset();//在这里重置一下rtimer的counter，就不会出现卡在下面的cca_sleep_time里面�?
      // t0 = RTIMER_NOW();
      // while (RTIMER_CLOCK_LT(RTIMER_NOW(), t0 + CCA_SLEEP_TIME))
      // {
      // }
      os_delay_ms((CLOCK_SECOND * CCA_SLEEP_TIME / RTIMER_ARCH_SECOND * 10));
    }
  }

  if (collisions > 0)
  {
    we_are_sending = 0;
    off();
    PRINTF("contikimac: collisions before sending\n");
    contikimac_is_on = contikimac_was_on;
    return MAC_TX_COLLISION;
  }
  ***/
#endif /* RDC_CONF_HARDWARE_CSMA */

  /*如果contikimac又出错就来这里找问题**********************************************************************************************/

#if !RDC_CONF_HARDWARE_ACK
  if (!is_broadcast)
  {
    /* Turn radio on to receive expected unicast ack.  Not necessary
       with hardware ack detection, and may trigger an unnecessary cca
       or rx cycle */
    on();
  }
  seqno = packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO);
#endif

  transmit_len = packetbuf_totlen();
  // NETSTACK_RADIO.prepare(packetbuf_hdrptr(), transmit_len);

  // 下面这个for循环是发送数据包的主要部分，每次发送后都会立刻检测是否有ACK，如果没有就会继续发送，直到发送成功或者超时，strobes记录了发送的次数
  //  这里似乎要自己实现看门狗
  // watchdog_periodic();//这里看门狗的作用应该是防止发送过程中出现死循环，如果超过一定时间还没有发送成功就会退�?
  // rtimer_arch_reset();//在这里重置一下rtimer的counter，就不会出现卡在下面的cca_sleep_time里面�?
  // t0 = RTIMER_NOW();
  t0 = clock_time();
   
   //PRINTF("NOW PACKETBUF HEADER:");
   //for(j=0;j<packetbuf_totlen();j++)
   //{
     //PRINTF("%x ",*((uint8_t *)packetbuf_hdrptr()+j));
   //}
   //PRINTF("\r\n");
  for (strobes = 0, collisions = 0;
       got_strobe_ack == 0 && collisions == 0 &&
       (clock_time() < (t0 + STROBE_TIME / RTIMER_ARCH_SECOND * CLOCK_SECOND));
       strobes++)
  {

    // watchdog_periodic();

    // if (!is_broadcast && (is_receiver_awake || is_known_receiver) &&
    //     !(clock_time()<(t0+MAX_PHASE_STROBE_TIME/RTIMER_ARCH_SECOND*CLOCK_SECOND)))
    // {
    //   PRINTF("miss to %d\n", packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[0]);
    //   break;
    // }

#if !RDC_CONF_HARDWARE_ACK
    len = 0;
#endif

    rtimer_clock_t wt;
#if WITH_PHASE_OPTIMIZATION
    rtimer_clock_t txtime = RTIMER_NOW();
#endif
#if RDC_CONF_HARDWARE_ACK
    // 2023/09/17 重发必须重新prepare，因为接收ack的时候会清空buffer
    NETSTACK_RADIO.prepare(packetbuf_hdrptr(), transmit_len);
    ret = NETSTACK_RADIO.transmit(transmit_len);
#else
    NETSTACK_RADIO.transmit(transmit_len);
#endif

// 下面是在发送之后等待ack的过�?
#if RDC_CONF_HARDWARE_ACK //硬件ACK
    /* For radios that block in the transmit routine and detect the ACK in hardware */
    if (ret == RADIO_TX_OK)
    {
      if (!is_broadcast)
      {
        got_strobe_ack = 1;
#if WITH_PHASE_OPTIMIZATION
        encounter_time = txtime;
#endif
        break;
      }
      else
      {
        break;
      }
    }
    else if (ret == RADIO_TX_NOACK)
    {
      PRINTF("contikimac: noack\r\n");
    }
    else if (ret == RADIO_TX_COLLISION)
    {
      PRINTF("contikimac: collisions while sending\n");
      collisions++;
    }
    // wt = RTIMER_NOW();
    // while (RTIMER_CLOCK_LT(RTIMER_NOW(), wt + INTER_PACKET_INTERVAL))
    // {
    // }
    srand(clock_time());
    os_delay_ms((CYCLE_TIME/20)* (random_rand() % 4));//为了防止一直碰�?//原本是CYCLE_TIME/2
    //os_delay_ms((INTER_PACKET_INTERVAL / RTIMER_ARCH_SECOND) * CLOCK_SECOND * 10);
#else /* RDC_CONF_HARDWARE_ACK */ //软件ACK
    /* Wait for the ACK packet */
    wt = RTIMER_NOW();
    while (RTIMER_CLOCK_LT(RTIMER_NOW(), wt + INTER_PACKET_INTERVAL))
    {
    }

    if (!is_broadcast && (NETSTACK_RADIO.receiving_packet() ||
                          NETSTACK_RADIO.pending_packet() /*||
                          NETSTACK_RADIO.channel_clear() == 0*/))
    {
      uint8_t ackbuf[ACK_LEN];
      wt = RTIMER_NOW();
      while (RTIMER_CLOCK_LT(RTIMER_NOW(), wt + AFTER_ACK_DETECTED_WAIT_TIME))
      {
      }

      len = NETSTACK_RADIO.read(ackbuf, ACK_LEN);
      if (len == ACK_LEN && seqno == ackbuf[ACK_LEN - 1])
      {
        got_strobe_ack = 1;
#if WITH_PHASE_OPTIMIZATION
        encounter_time = txtime;
#endif
        break;
      }
      else
      {
        PRINTF("contikimac: collisions while sending\n");
        collisions++;
      }
    }
#endif /* RDC_CONF_HARDWARE_ACK */
  }

  off();

  PRINTF("contikimac: send (broadcast:%s strobes=%u, len=%u, %s, %s), done\r\n",
         is_broadcast ? "yes" : "no",
         strobes,
         packetbuf_totlen(),
         got_strobe_ack ? "ack" : "no ack",
         collisions ? "collision" : "no collision");

#if CONTIKIMAC_CONF_COMPOWER
  /* Accumulate the power consumption for the packet transmission. */
  compower_accumulate(&current_packet);

  /* Convert the accumulated power consumption for the transmitted
     packet to packet attributes so that the higher levels can keep
     track of the amount of energy spent on transmitting the
     packet. */
  compower_attrconv(&current_packet);

  /* Clear the accumulated power consumption so that it is ready for
     the next packet. */
  compower_clear(&current_packet);
#endif /* CONTIKIMAC_CONF_COMPOWER */

  contikimac_is_on = contikimac_was_on; // 恢复之前的状�?
  we_are_sending = 0;

  /* Determine the return value that we will return from the
     function. We must pass this value to the phase module before we
     return from the function.  */
  if (collisions > 0)
  {
    ret = MAC_TX_COLLISION;
  }
  else if (!is_broadcast && !got_strobe_ack)
  {
    ret = MAC_TX_NOACK;
  }
  else
  {
    ret = MAC_TX_OK;
  }

#if WITH_PHASE_OPTIMIZATION
  if (is_known_receiver && got_strobe_ack)
  {
    PRINTF("no miss %d wake-ups %d\n",
           packetbuf_addr(PACKETBUF_ADDR_RECEIVER)->u8[0],
           strobes);
  }

  if (!is_broadcast)
  {
    if (collisions == 0 && is_receiver_awake == 0)
    {
      phase_update(packetbuf_addr(PACKETBUF_ADDR_RECEIVER),
                   encounter_time, ret);
    }
  }
#endif /* WITH_PHASE_OPTIMIZATION */

  return ret;
}
/*---------------------------------------------------------------------------*/
static void
qsend_packet(mac_callback_t sent, void *ptr)    //单包发送函数的包装
{
  int ret = send_packet(sent, ptr, NULL, 0);
  // MAC_TX_DEFERRED表示发送推迟，需要等待下一次发�?
  if (ret != MAC_TX_DEFERRED)
  {
    mac_call_sent_callback(sent, ptr, ret, 1);
  }
}
/*---------------------------------------------------------------------------*/

/*
*函数功能：burst多包发送函数的包装
*流程：信道侦�?->连续包的帧创建和保护->连续发�?
*返回值：�?
*/
static void
qsend_list(mac_callback_t sent, void *ptr, struct rdc_buf_list *buf_list) //burst传输，发送多个相关数据包的函数封�?
{
  struct rdc_buf_list *curr;
  struct rdc_buf_list *next;
  int ret;
  int is_receiver_awake;
  int pending;

  if (buf_list == NULL)
  {
    return;
  }
  /* Do not send during reception of a burst */
  if (we_are_receiving_burst)
  {
    /* Prepare the packetbuf for callback */
    queuebuf_to_packetbuf(buf_list->buf); // 把buf_list->buf拷贝进packetbuf�?
    /* Return COLLISION so the MAC may try again later */
    mac_call_sent_callback(sent, ptr, MAC_TX_COLLISION, 1);
    return;
  }

  /* Create and secure frames in advance */
  curr = buf_list;
  do
  {
    next = list_item_next(curr);      //获取当前buf的下一个邻接buf
    queuebuf_to_packetbuf(curr->buf); //当前buf放入发送缓冲列�?
    if (!packetbuf_attr(PACKETBUF_ATTR_IS_CREATED_AND_SECURED))   //进行帧创建和保护
    {
      /* create and secure this frame */
      if (next != NULL)
      {
        packetbuf_set_attr(PACKETBUF_ATTR_PENDING, 1); // 置PACKETBUF_ATTR_PENDING�?1
      }
#if !NETSTACK_CONF_BRIDGE_MODE
      /* If NETSTACK_CONF_BRIDGE_MODE is set, assume PACKETBUF_ADDR_SENDER is already set. */
      packetbuf_set_addr(PACKETBUF_ADDR_SENDER, &linkaddr_node_addr);
#endif
      packetbuf_set_attr(PACKETBUF_ATTR_MAC_ACK, 1); // 置PACKETBUF_ATTR_MAC_ACK�?1
      if (NETSTACK_FRAMER.create() < 0) //create之后数据还是在packetbuf�?
      {
        PRINTF("contikimac: framer failed\n");
        mac_call_sent_callback(sent, ptr, MAC_TX_ERR_FATAL, 1);
        return;
      }
      // 在create之后会用queuebuf_update_from_packetbuf更新queuebuf，包括addr attr属�?
      packetbuf_set_attr(PACKETBUF_ATTR_IS_CREATED_AND_SECURED, 1); // 置PACKETBUF_ATTR_IS_CREATED_AND_SECURED�?1
      queuebuf_update_from_packetbuf(curr->buf);    //将packetbuf中数据拷贝回queuebuf�?
    }
    curr = next;    // curr指向下一个buf
  } while (next != NULL);

  /* The receiver needs to be awoken before we send */
  is_receiver_awake = 1;
  curr = buf_list;
  //PRINTF("send-packet:%s\r\n",curr->buf->ram_ptr->data);
  do
  { /* A loop sending a burst of packets from buf_list */
    next = list_item_next(curr);

    /* Prepare the packetbuf */
    queuebuf_to_packetbuf(curr->buf);

    pending = packetbuf_attr(PACKETBUF_ATTR_PENDING);

    /* Send the current packet */
    ret = send_packet(sent, ptr, curr, is_receiver_awake);
    if (ret != MAC_TX_DEFERRED)
    {
      mac_call_sent_callback(sent, ptr, ret, 1); //回调后该qsend_list函数返回
    }

    if (ret == MAC_TX_OK)
    {
      if (next != NULL)
      {
        /* We're in a burst, no need to wake the receiver up again */
        is_receiver_awake = 1; //发送前置零，进行CCA检测；发送一次成功后无需再进行CCA
        curr = next;
      }
    }
    else
    {
      /* The transmission failed, we stop the burst */
      next = NULL;
    }
  } while ((next != NULL) && pending);
}
/*---------------------------------------------------------------------------*/
/* Timer callback triggered when receiving a burst, after having
   waited for a next packet for a too long time. Turns the radio off
   and leaves burst reception mode */
/*
*这是一个定时器回调函数
*当接收burst数据时，如果等待下一个数据包的时间过长，会调用此函数
*/
static void
recv_burst_off(void *ptr)
{
  off();
  we_are_receiving_burst = 0;
}
/*---------------------------------------------------------------------------*/
/*
*函数功能:处理接收到的数据�?
*/
static void input_packet(void)
{
  static struct ctimer ct;
  int duplicate = 0;

#if CONTIKIMAC_SEND_SW_ACK
  int original_datalen;
  uint8_t *original_dataptr;

  original_datalen = packetbuf_datalen();
  original_dataptr = packetbuf_dataptr();
#endif

  if (!we_are_receiving_burst) //一进入input，we_are_receiving_burst=0（该变量在后续代码中改变，且最终归零），关闭radio
  {
    off();
  }

  if (packetbuf_datalen() == ACK_LEN)
  {
    /* Ignore ack packets */
    PRINTF("ContikiMAC: ignored ack\n");
    return;
  }

  /*  printf("cycle_start 0x%02x 0x%02x\n", cycle_start, cycle_start % CYCLE_TIME);*/

  if (packetbuf_totlen() > 0 && NETSTACK_FRAMER.parse() >= 0)
  {
    if (packetbuf_datalen() > 0 &&
        packetbuf_totlen() > 0 &&
        (linkaddr_cmp(packetbuf_addr(PACKETBUF_ADDR_RECEIVER),
                      &linkaddr_node_addr) ||
         packetbuf_holds_broadcast()))
    {
      // 检测到这不是一个ack包，且这个包是发给我们的，或者是广播�?
      /* This is a regular packet that is destined to us or to the
         broadcast address. */

      /* If FRAME_PENDING is set, we are receiving a packets in a burst */
      we_are_receiving_burst = packetbuf_attr(PACKETBUF_ATTR_PENDING); //如果FRAME_PENDING被设置，说明这个包后面还有包
      if (we_are_receiving_burst)
      {
        on();
        /* Set a timer to turn the radio off in case we do not receive
     a next packet */
        ctimer_set(&ct, INTER_PACKET_DEADLINE, recv_burst_off, NULL); //函数在nullradio的数据接收中被反复调用，以达到可以接收连续burst包的效果
      }
      else
      {
        off();
        ctimer_stop(&ct);
      }

// 使用了mac-sequence.c中的函数用来检测是否是重复包，mac-sequence.c中的函数使用了一个数组来存储已经接收到的包的序列号，如果接收到的包的序列号在数组中已经存在，就说明这是一个重复包
#if RDC_WITH_DUPLICATE_DETECTION
      /* Check for duplicate packet. */
      duplicate = mac_sequence_is_duplicate();
      if (duplicate)
      {
        /* Drop the packet. */
        PRINTF("contikimac: Drop duplicate\r\n");
      }
      else
      {
        // 如果不是重复包，就将这个包的序列号存入数组中
        mac_sequence_register_seqno();
      }
#endif /* RDC_WITH_DUPLICATE_DETECTION */

#if CONTIKIMAC_CONF_COMPOWER
      /* Accumulate the power consumption for the packet reception. */
      compower_accumulate(&current_packet);
      /* Convert the accumulated power consumption for the received
         packet to packet attributes so that the higher levels can
         keep track of the amount of energy spent on receiving the
         packet. */
      compower_attrconv(&current_packet);

      /* Clear the accumulated power consumption so that it is ready
         for the next packet. */
      compower_clear(&current_packet);
#endif /* CONTIKIMAC_CONF_COMPOWER */

      PRINTDEBUG("contikimac: data (%u)\r\n", packetbuf_datalen());

#if CONTIKIMAC_SEND_SW_ACK
      {
        frame802154_t info154;
        frame802154_parse(original_dataptr, original_datalen, &info154);
        if (info154.fcf.frame_type == FRAME802154_DATAFRAME &&
            info154.fcf.ack_required != 0 &&
            linkaddr_cmp((linkaddr_t *)&info154.dest_addr,
                         &linkaddr_node_addr))
        {
          uint8_t ackdata[ACK_LEN] = {0, 0, 0};

          we_are_sending = 1;
          ackdata[0] = FRAME802154_ACKFRAME;
          ackdata[1] = 0;
          ackdata[2] = info154.seq;
          NETSTACK_RADIO.send(ackdata, ACK_LEN);
          we_are_sending = 0;
        }
      }
#endif /* CONTIKIMAC_SEND_SW_ACK */

      if (!duplicate)
      {
        NETSTACK_MAC.input();
      }
      return;
    }
    else
    {
      PRINTDEBUG("contikimac: data not for us\n");
    }
  }
  else
  {
    PRINTF("contikimac: failed to parse (%u)\n", packetbuf_totlen());
    // 进行packetbuf的清�?
    packetbuf_clear();
  }
}
/*---------------------------------------------------------------------------*/
static void
init(void)
{
  radio_is_on = 0;
  PT_INIT(&pt);

  contikimac_is_on = 1;
  // rtimer_set(&rt, RTIMER_NOW() + CYCLE_TIME, 1, powercycle_wrapper, NULL);

#if WITH_PHASE_OPTIMIZATION
  phase_init();
#endif /* WITH_PHASE_OPTIMIZATION */
}
/*---------------------------------------------------------------------------*/
static int
turn_on(void)
{
  if (contikimac_is_on == 0)
  {
    contikimac_is_on = 1;
    contikimac_keep_radio_on = 0;
    rtimer_set(&rt, RTIMER_NOW() + CYCLE_TIME, 1, powercycle_wrapper, NULL);
  }
  return 1;
}
/*---------------------------------------------------------------------------*/
// turn_off函数会将contikimac_is_on�?0，然后根据keep_radio_on的值来决定是否关闭radio
static int
turn_off(int keep_radio_on)
{
  contikimac_is_on = 0;
  contikimac_keep_radio_on = keep_radio_on;
  if (keep_radio_on)
  {
    radio_is_on = 1;
    return NETSTACK_RADIO.on();
  }
  else
  {
    radio_is_on = 0;
    return NETSTACK_RADIO.off();
  }
}
/*---------------------------------------------------------------------------*/
static unsigned short
duty_cycle(void)
{
  return (1ul * CLOCK_SECOND * CYCLE_TIME) / RTIMER_ARCH_SECOND; // 1ul是指unsigned long类型�?1，ul是一个后缀
}
/*---------------------------------------------------------------------------*/
const struct rdc_driver contikimac_driver = {
    "ContikiMAC",
    init,
    qsend_packet,
    qsend_list,
    input_packet,
    turn_on,
    turn_off,
    duty_cycle,
};
/*---------------------------------------------------------------------------*/
uint16_t
contikimac_debug_print(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/* 加一个自定义CCA检测到数据包进行接收处理的函数 */
void contikimac_cca_detected_input(void)
{
  uint16_t data_len;
  data_len = NETSTACK_RADIO.read(packetbuf_dataptr(), data_len);
}
/*---------------------------------------------------------------------------*/
/* 加一个初始化检测CCA_Checktime的函�?
 * 该函数会在初始化时被调用，用来初始化检测CCA_Checktime的�?
 * 使用系统时钟去做检测，系统时钟的精度是0.01s
 */
int CCA_Checktime = 0;
void contikimac_CCA_checktime_init(void)
{
  struct check_interval_timer t;
  interval_start_ms(&t);
  NETSTACK_RADIO.channel_clear();
  CCA_Checktime = 100 * interval_end_ms(&t); // rtimer的精度是系统时钟�?100倍，所以这里要乘以100
}
