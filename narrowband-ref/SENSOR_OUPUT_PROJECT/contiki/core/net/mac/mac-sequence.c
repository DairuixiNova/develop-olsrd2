/*
 * Copyright (c) 2010, Swedish Institute of Computer Science.
 * All rights reserved.
 *
 * Copyright (c) 2013, ADVANSEE - http://www.advansee.com/
 * Benoît Thébaudeau <benoit.thebaudeau@advansee.com>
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
 *         MAC sequence numbers management
 * \author
 *         Adam Dunkels <adam@sics.se>
 *         Benoît Thébaudeau <benoit.thebaudeau@advansee.com>
 */

#include <string.h>

#include "contiki-net.h"
#include "net/mac/mac-sequence.h"
#include "net/packetbuf.h"
#include "net/rime/rime.h"

#define DEBUG 0
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#define PRINTDEBUG(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#define PRINTDEBUG(...)
#endif

// 使用timestamp记录该地址节点上一个收到的包的时间
struct seqno
{
  linkaddr_t sender;
  clock_time_t timestamp;
  uint8_t seqno;
};

#ifdef NETSTACK_CONF_MAC_SEQNO_MAX_AGE
#define SEQNO_MAX_AGE NETSTACK_CONF_MAC_SEQNO_MAX_AGE
#else /* NETSTACK_CONF_MAC_SEQNO_MAX_AGE */
// 配置SEQNO_MAX_AGE，如果超过了这个时间，就认为是新的包，否则就认为是重复的包
#define SEQNO_MAX_AGE (CLOCK_SECOND * 30 / 100)
#endif /* NETSTACK_CONF_MAC_SEQNO_MAX_AGE */

// MAX_SEQNOS 决定了最多可以存储多少个不同的地址的seqno
#ifdef NETSTACK_CONF_MAC_SEQNO_HISTORY
#define MAX_SEQNOS NETSTACK_CONF_MAC_SEQNO_HISTORY
#else /* NETSTACK_CONF_MAC_SEQNO_HISTORY */
#define MAX_SEQNOS 16
#endif /* NETSTACK_CONF_MAC_SEQNO_HISTORY */
static struct seqno received_seqnos[MAX_SEQNOS];

/*---------------------------------------------------------------------------*/
// 返回1表示是重复的包，返回0表示不是重复的包
int mac_sequence_is_duplicate(void)
{
  int i;
  clock_time_t now = clock_time();

  /*
   * Check for duplicate packet by comparing the sequence number of the incoming
   * packet with the last few ones we saw.
   */
  // 先在列表里搜索该邻居地址对应的seqno对象
  for (i = 0; i < MAX_SEQNOS; ++i)
  {
    if (linkaddr_cmp(packetbuf_addr(PACKETBUF_ADDR_SENDER),
                     &received_seqnos[i].sender))
    {
      PRINTF("mac_sequence_is_duplicate_SEQNO:%d\r\n", packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO));
      if (packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO) == received_seqnos[i].seqno)
      {
        // 如果找到了，就比较seqno是否相同，如果相同，检查是否超过了最大存活时间SEQNO_MAX_AGE，如果超过了，就返回0，否则返回1
#if SEQNO_MAX_AGE > 0
        PRINTF("now:%d\r\n", now);
        PRINTF("received_seqnos[i].timestamp:%d\r\n", received_seqnos[i].timestamp);
        if (now - received_seqnos[i].timestamp <= SEQNO_MAX_AGE)
        {
          /* Duplicate packet. */
          return 1;
        }
#else  /* SEQNO_MAX_AGE > 0 */
        return 1;
#endif /* SEQNO_MAX_AGE > 0 */
      }
      break;
    }
  }
  return 0;
}
/*---------------------------------------------------------------------------*/
void mac_sequence_register_seqno(void)
{
  int i, j;

  /* Locate possible previous sequence number for this address. */
  for (i = 0; i < MAX_SEQNOS; ++i)
  {
    if (linkaddr_cmp(packetbuf_addr(PACKETBUF_ADDR_SENDER),
                     &received_seqnos[i].sender))
    {
      i++;
      break;
    }
  }
  // 找到了该地址所对应的位置i，然后将i之前的所有seqno对象向后移动一位，然后将更新的seqno对象放在第一个位置
  // 如果遍历之后没有的话i就等于16，这时滴16个会被丢弃，把第一个seqno
  /* Keep the last sequence number for each address as per 802.15.4e. */
  // for循环会先判断，所以当i=0的时候不会执行
  for (j = i - 1; j > 0; --j)
  {
    memcpy(&received_seqnos[j], &received_seqnos[j - 1], sizeof(struct seqno));
  }
  received_seqnos[0].seqno = packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO);
  received_seqnos[0].timestamp = clock_time();
  linkaddr_copy(&received_seqnos[0].sender,
                packetbuf_addr(PACKETBUF_ADDR_SENDER));
  //PRINTF("mac_sequence_register_seqno_SEQNO:%d\r\n", packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO));
  //PRINTF("mac_sequence_register_seqno_SENDER:%d\r\n", packetbuf_addr(PACKETBUF_ADDR_SENDER)->u8[0]);
}
/*---------------------------------------------------------------------------*/
