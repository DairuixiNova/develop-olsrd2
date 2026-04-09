/*
 * Copyright (c) 2006, Swedish Institute of Computer Science.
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
 * \addtogroup rimeibc
 * @{
 */

/**
 * \file
 *         Identified best-effort local area broadcast (broadcast)
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

#include "contiki-net.h"
#include <string.h>

// 20240328更新 增加一个roothead//在broadcast这里会快速丢弃不是同一个头id的数据包
#define IGNORE_DIFF_HEAD 1
#if IGNORE_DIFF_HEAD
#endif

static const struct packetbuf_attrlist attributes[] =
    {
        BROADCAST_ATTRIBUTES PACKETBUF_ATTR_LAST};

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

/*---------------------------------------------------------------------------*/
static void
recv_from_abc(struct abc_conn *bc)
{
  linkaddr_t sender;
  struct broadcast_conn *c = (struct broadcast_conn *)bc;

  linkaddr_copy(&sender, packetbuf_addr(PACKETBUF_ADDR_SENDER));

  PRINTF("%d.%d: broadcast: from %d.%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         sender.u8[0], sender.u8[1]);
  // 2024/03/21 增加一个屏蔽节点判断，如果是屏蔽列表里的节点，则不执行下面的内容
  if (is_ignore_node(packetbuf_addr(PACKETBUF_ADDR_SENDER)))
  {
    return;
  }
  if (c->u->recv)
  {
    c->u->recv(c, &sender);
  }
}
/*---------------------------------------------------------------------------*/
static void
sent_by_abc(struct abc_conn *bc, int status, int num_tx)
{
  struct broadcast_conn *c = (struct broadcast_conn *)bc;

  PRINTF("%d.%d: sent to %d.%d status %d num_tx %d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         packetbuf_addr(PACKETBUF_ADDR_SENDER)->u8[0],
         packetbuf_addr(PACKETBUF_ADDR_SENDER)->u8[1],
         status, num_tx);
  if (c->u->sent)
  {
    c->u->sent(c, status, num_tx);
  }
}
/*---------------------------------------------------------------------------*/
static const struct abc_callbacks broadcast = {recv_from_abc, sent_by_abc};  //写入下层回调函数
/*---------------------------------------------------------------------------*/
void broadcast_open(struct broadcast_conn *c, uint16_t channel,
                    const struct broadcast_callbacks *u)
{
  abc_open(&c->c, channel, &broadcast);
  c->u = u;
  channel_set_attributes(channel, attributes);
}
/*---------------------------------------------------------------------------*/
void broadcast_close(struct broadcast_conn *c)
{
  abc_close(&c->c);
}
/*---------------------------------------------------------------------------*/
int broadcast_send(struct broadcast_conn *c)
{
  PRINTF("%d.%d: broadcast_send\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1]);
  packetbuf_set_addr(PACKETBUF_ADDR_SENDER, &linkaddr_node_addr);
  return abc_send(&c->c);
}

// 定义一个屏蔽节点列表，初始化为0，数量为20
static linkaddr_t ignore_nodes[10];
// 往屏蔽节点列表里增加一个节点，如果节点已经在列表里了，就不增加
void add_ignore_node(linkaddr_t *node)
{
  int i;
  for (i = 0; i < sizeof(ignore_nodes) / sizeof(ignore_nodes[0]); i++)
  {
    if (linkaddr_cmp(&ignore_nodes[i], node))
    {
      return;
    }
  }
  for (i = 0; i < sizeof(ignore_nodes) / sizeof(ignore_nodes[0]); i++)
  {
    if (linkaddr_cmp(&ignore_nodes[i], &linkaddr_null))
    {
      linkaddr_copy(&ignore_nodes[i], node);
      return;
    }
  }
}
// 在屏蔽节点列表里搜索一个节点，如果找到了就返回1，否则返回0
int is_ignore_node(linkaddr_t *node)
{
  int i;
#if IGNORE_DIFF_HEAD
  if (node->u8[1] != linkaddr_node_addr.u8[1])
  {
    return 1;
  }
#endif
  for (i = 0; i < sizeof(ignore_nodes) / sizeof(ignore_nodes[0]); i++)
  {
    if (linkaddr_cmp(&ignore_nodes[i], node))
    {
      return 1;
    }
  }
  return 0;
}
// 从屏蔽节点列表里删除一个节点
void remove_ignore_node(linkaddr_t *node)
{
  int i;
  for (i = 0; i < sizeof(ignore_nodes) / sizeof(ignore_nodes[0]); i++)
  {
    if (linkaddr_cmp(&ignore_nodes[i], node))
    {
      linkaddr_copy(&ignore_nodes[i], &linkaddr_null);
      return;
    }
  }
}

/*---------------------------------------------------------------------------*/
/** @} */
