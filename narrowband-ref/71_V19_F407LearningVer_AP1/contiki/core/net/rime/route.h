/*
 * Copyright (c) 2005, Swedish Institute of Computer Science.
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
 *         Header file for the Rime route table
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup rime
 * @{
 */

/**
 * \defgroup rimeroute Rime route table
 * @{
 *
 * The route module handles the route table in Rime.
 */

#ifndef ROUTE_H_
#define ROUTE_H_

#include "net/linkaddr.h"
#include "stmflash.h"

//20260311新增：AODV 路由维护参数
#ifndef ROUTE_MAX_PRECURSORS
#define ROUTE_MAX_PRECURSORS 8
#endif

struct route_entry {
  struct route_entry *next;
  linkaddr_t dest;
  linkaddr_t nexthop;
  uint16_t seqno;
  uint8_t cost;
  uint8_t time;

  uint8_t decay;
  uint8_t time_last_decay;
  //20260311新增：路由有效位与失效计时（AODV维护）
  uint8_t valid;
  uint16_t invalid_time;
  //20260311新增：前驱列表（precursor list）
  linkaddr_t precursors[ROUTE_MAX_PRECURSORS];
  uint8_t precursor_count;
};

void route_init(void);
int route_add(const linkaddr_t *dest, const linkaddr_t *nexthop,
	      uint8_t cost, uint16_t seqno);
struct route_entry *route_lookup(const linkaddr_t *dest);
void route_refresh(struct route_entry *e);
void route_decay(struct route_entry *e);
void route_remove(struct route_entry *e);
//20260311新增：AODV维护接口
void route_invalidate(struct route_entry *e, uint16_t new_seqno);
void route_add_precursor(const linkaddr_t *dest, const linkaddr_t *precursor);
uint8_t route_get_precursors(const linkaddr_t *dest, linkaddr_t *out, uint8_t max_out);
void route_clear_precursors(const linkaddr_t *dest);
int route_invalidate_by_nexthop(const linkaddr_t *nexthop,
                                linkaddr_t *unreach_dest,
                                uint16_t *unreach_seqno,
                                uint8_t max_entries);
int route_invalidate_by_dest_nexthop(const linkaddr_t *dest,
                                     const linkaddr_t *nexthop,
                                     uint16_t *new_seqno);
void route_flush_all(void);
void route_set_lifetime(int seconds);

int route_num(void);
struct route_entry *route_get(int num);

void route_get_neighbor_list(linkaddr_t *neighbor_list,uint8_t *neighbor_num);
void route_table_print(void);
// 20240315鏇存柊锛氭瘡娆￠噸鍚椂锛屼粠flash涓鍙栬矾鐢辫〃
void route_table_init_from_flash(void);

#endif /* ROUTE_H_ */
/** @} */
/** @} */
