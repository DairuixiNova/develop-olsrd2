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
 *         Header file for the Rime mesh routing protocol
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup rime
 * @{
 */

/**
 * \defgroup routediscovery Rime route discovery protocol
 * @{
 *
 * The route-discovery module does route discovery for Rime.
 *
 * \section route-discovery-channels Channels
 *
 * The ibc module uses 2 channels; one for the flooded route request
 * packets and one for the unicast route replies.
 *
 */
#ifndef ROUTE_DISCOVERY_H_
#define ROUTE_DISCOVERY_H_

#include "net/rime/unicast.h"
#include "net/rime/netflood.h"
#include "sys/ctimer.h"

#define root_id 0x0001

struct route_discovery_conn;

struct route_discovery_callbacks {
  void (* new_route)(struct route_discovery_conn *c, const linkaddr_t *to);
  void (* timedout)(struct route_discovery_conn *c);
};

#define ROUTE_DISCOVERY_ENTRIES 8

//20260316新增：链路事件原因定义（用于统一 NOACK/HELLO 超时处理入口）
#define ROUTE_DISCOVERY_LINK_EVENT_NOACK 1
#define ROUTE_DISCOVERY_LINK_EVENT_HELLO_TIMEOUT 2

struct route_discovery_conn {
  struct netflood_conn rreqconn;
  struct unicast_conn rrepconn;
  //20260311新增：独立 RERR 单播连接
  struct unicast_conn rerrconn;
  //20260316新增：独立 HELLO 单播连接（周期性链路监测）
  struct unicast_conn helloconn;
  struct ctimer t;
  //20260316新增：HELLO 周期发包与邻居检测定时器
  struct ctimer hello_tx_timer;
  struct ctimer hello_check_timer;
  linkaddr_t last_rreq_originator;
  uint16_t last_rreq_id;
  uint16_t rreq_id;
  uint16_t orig_seqno; //20260311新增：本节点源序列号，每次发起RREQ递增
  uint16_t hello_seqno; //20260316新增：HELLO 报文序号
  const struct route_discovery_callbacks *cb;
};

void route_discovery_mark_noack(struct route_discovery_conn *c, const linkaddr_t *target);
void route_discovery_clear_noack(struct route_discovery_conn *c, const linkaddr_t *target);

void route_discovery_open(struct route_discovery_conn *c, clock_time_t time,
			  uint16_t channels,
			  const struct route_discovery_callbacks *callbacks);
void route_discovery_explicit_open(struct route_discovery_conn *c, clock_time_t time,
				   uint16_t netflood_channel,
				   uint16_t unicast_channel,
				   const struct route_discovery_callbacks *callbacks);
int route_discovery_discover(struct route_discovery_conn *c, const linkaddr_t *dest,
			     clock_time_t timeout);

//20260316新增：统一链路事件入口（NOACK/HELLO 超时都走这里）
void route_discovery_handle_link_event(struct route_discovery_conn *c,
                                       uint8_t reason,
                                       const linkaddr_t *failed_nexthop,
                                       const linkaddr_t *trigger_dest);

//20260316新增：上报链路存活（收到/发成功都可调用，用于刷新 HELLO 邻居状态）
void route_discovery_report_link_alive(struct route_discovery_conn *c,
                                       const linkaddr_t *neighbor);

//20260311新增：链路失效处理与RERR传播接口
void route_discovery_link_break(struct route_discovery_conn *c,
                                const linkaddr_t *failed_nexthop,
                                const linkaddr_t *trigger_dest);

void route_discovery_close(struct route_discovery_conn *c);

#endif /* ROUTE_DISCOVERY_H_ */
/** @} */
/** @} */
