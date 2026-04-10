/*
 * Copyright (c) 2007, Swedish Institute of Computer Science.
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
 *         Multihop forwarding
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup rime
 * @{
 */

#include "contiki.h"
#include "net/rime/rime.h"
#include "net/rime/multihop.h"
#include "net/rime/route.h"

#include <stddef.h> /* For offsetof */
#include <string.h>

//20260312新增：snapshot按(conn,dest)隔离，避免多目的并发覆盖
extern void mesh_snapshot_save(struct mesh_conn *c, const linkaddr_t *to);
/* externs for mesh pending/dest helpers (implementations in mesh.c) */
extern void mesh_dest_set_scheduled(const linkaddr_t *dest);
extern uint8_t mesh_dest_is_scheduled(const linkaddr_t *dest);
extern int mesh_pending_add(struct mesh_conn *c, struct queuebuf *qb, const linkaddr_t *dest);

static const struct packetbuf_attrlist attributes[] =
  {
    MULTIHOP_ATTRIBUTES
    PACKETBUF_ATTR_LAST
  };

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

//2023/09/28 缺少一个sent回调函数
void sent_by_multihop(struct unicast_conn *unicast, int status, int num_tx)
{
  struct multihop_conn *c = (struct multihop_conn *)unicast;
  if(c->cb->sent) {
    c->cb->sent(c, status, num_tx);
  }
}
/*---------------------------------------------------------------------------*/
void
data_packet_received(struct unicast_conn *uc, const linkaddr_t *from)
{
  struct multihop_conn *c = (struct multihop_conn *)uc;
  linkaddr_t *nexthop;
  linkaddr_t sender, receiver;

  static struct timer multihop_et;


  /* Copy the packet attributes to avoid them being overwritten or
     cleared by an application program that uses the packet buffer for
     its own needs. */
  linkaddr_copy(&sender, packetbuf_addr(PACKETBUF_ADDR_ESENDER));
  linkaddr_copy(&receiver, packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));

  PRINTF("data_packet_received from %d.%d towards %d.%d len %d\r\n",
	 from->u8[0], from->u8[1],
	 packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[0],
	 packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[1],
	 packetbuf_datalen());
  
  //2023/11/07 收到一条信息而本地没有该路由的话说明是中间节点回复的rrep，本地节点需要更新该路由
    PRINTF("data_packet_received: adding route to %d.%d via %d.%d\r\n",
     sender.u8[0], sender.u8[1],
     from->u8[0], from->u8[1]);
    //2023/11/07 利用multihop过程中记录的跳数
    //2023/11/13 先要删除之前的路由，route_lookup里面会寻找cost最小路由
    route_remove(route_lookup(&sender));
    route_add(&sender, from, packetbuf_attr(PACKETBUF_ATTR_HOPS), 0);
  
  if(linkaddr_cmp(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER),
				 &linkaddr_node_addr)) { //如果是最终节点，则调用回调函数
    PRINTF("for us!\r\n");
    if(c->cb->recv) {
      c->cb->recv(c, &sender, from,
		  packetbuf_attr(PACKETBUF_ATTR_HOPS));
    }
  } else { //如果不是最终节点，则继续转发：使用forward函数查找下一跳
    nexthop = NULL;
    // mesh_snapshot_save(&receiver);  //!20260123新增，用于属性覆盖前保留原始中转信息
    if(c->cb->forward) {
      //20231108 multihop转发一次则hops会增1
      packetbuf_set_attr(PACKETBUF_ATTR_HOPS,
			packetbuf_attr(PACKETBUF_ATTR_HOPS) + 1);
      nexthop = c->cb->forward(c, &sender, &receiver,
			       from, packetbuf_attr(PACKETBUF_ATTR_HOPS) - 1);
			PRINTF("nexthop:%d.%d",nexthop->u8[0],nexthop->u8[1]);
    }
    if(nexthop) {
      PRINTF("forwarding to %d.%d\r\n", nexthop->u8[0], nexthop->u8[1]);
      /* 若目标 dest 上已有 scheduled，则把当前包入 pending，并返回不立即发送 */
      if(mesh_dest_is_scheduled(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER))) {
        struct queuebuf *qb = queuebuf_new_from_packetbuf();
        if(qb) {
          mesh_pending_add((struct mesh_conn *)((char *)c - offsetof(struct mesh_conn, multihop)), qb,
                           packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
          PRINTF("data_packet_received: queued pending for dest %d.%d due to existing scheduled\r\n",
                 packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[0],
                 packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[1]);
        }
      } else {
        //20260312新增：保存到当前mesh_conn对应的snapshot槽，避免并发目的覆盖
        mesh_snapshot_save((struct mesh_conn *)((char *)c - offsetof(struct mesh_conn, multihop)), &receiver);  //!20260123新增，用于属性覆盖前保留原始中转信息
        /* 否则正常发送，并在后续的 data_packet_sent/回调里清除 scheduled 并 schedule 下一个 */
        unicast_send(&c->c, nexthop);
        /* 标记 dest 为 scheduled（multihop 已入队 MAC） */
        mesh_dest_set_scheduled(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
      }
    }
  }
}
/*---------------------------------------------------------------------------*/
static const struct unicast_callbacks data_callbacks = { data_packet_received ,sent_by_multihop};
/*---------------------------------------------------------------------------*/
void
multihop_open(struct multihop_conn *c, uint16_t channel,
	const struct multihop_callbacks *callbacks)
{
  unicast_open(&c->c, channel, &data_callbacks);
  channel_set_attributes(channel, attributes);
  c->cb = callbacks;
}
/*---------------------------------------------------------------------------*/
void
multihop_close(struct multihop_conn *c)
{
  unicast_close(&c->c);
}
/*---------------------------------------------------------------------------*/
int
multihop_send(struct multihop_conn *c, const linkaddr_t *to)
{
  linkaddr_t *nexthop;
	
	//u16 i=0;

  if(c->cb->forward == NULL) {
    return 0;
  }
  packetbuf_compact();
  packetbuf_set_addr(PACKETBUF_ADDR_ERECEIVER, to);
  packetbuf_set_addr(PACKETBUF_ADDR_ESENDER, &linkaddr_node_addr);
  //!20231108 这里将multihop_send的起始跳数设置为0，原本是1
  packetbuf_set_attr(PACKETBUF_ATTR_HOPS, 0);
  nexthop = c->cb->forward(c, &linkaddr_node_addr, to, NULL, 0);
	
  if(nexthop == NULL) {
    PRINTF("multihop_send: no route\r\n");
    return 0;
  } else {
    PRINTF("multihop_send: sending data towards %d.%d\r\n",
	   nexthop->u8[0], nexthop->u8[1]);
    unicast_send(&c->c, nexthop);
    return 1;
  }
}
/*---------------------------------------------------------------------------*/
void
multihop_resend(struct multihop_conn *c, const linkaddr_t *nexthop)
{
  unicast_send(&c->c, nexthop);
}
/*---------------------------------------------------------------------------*/
/** @} */
