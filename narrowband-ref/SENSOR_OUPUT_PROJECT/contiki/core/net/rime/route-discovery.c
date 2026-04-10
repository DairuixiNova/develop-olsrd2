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
 *         Route discovery protocol
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup routediscovery
 * @{
 */

#include "contiki.h"
#include "rime.h"
#include "route.h"
#include "route-discovery.h"
#include "lib/random.h"

#include <stddef.h> /* For offsetof */
#include <stdio.h>

struct route_msg
{
  linkaddr_t dest;
  uint16_t dest_seqno; //20260311新增：期望的目的序列号（AODV）
  uint16_t orig_seqno; //20260311新增：源节点当前序列号（AODV）
  uint8_t rreq_id;
  uint8_t pad;
};

struct rrep_hdr
{
  uint8_t type; //20260311新增：报文类型区分（RREP/RERR）
  uint8_t rreq_id;
  uint8_t hops;
  uint16_t dest_seqno; //20260311新增：RREP携带的目的序列号
  linkaddr_t dest;
  linkaddr_t originator;
};

//20260311新增：RERR报文（单条不可达项）
struct rerr_hdr
{
  uint8_t type;
  uint8_t reserved;
  linkaddr_t unreachable_dest;
  uint16_t unreachable_seqno;
};

//20260316新增：HELLO 报文（用于周期性链路状态监测）
struct hello_hdr
{
  uint8_t type;
  uint8_t reserved;
  uint16_t seqno;
};

#define RD_MSG_TYPE_RREP 1
#define RD_MSG_TYPE_RERR 2
#define RD_MSG_TYPE_HELLO 3

#define RERR_UNREACH_MAX 8
#define RERR_PRECURSOR_MAX 16
//20260312新增：RERR 去重缓存配置
#define RERR_SEEN_TABLE_SIZE 16
#define RERR_SEEN_WINDOW_SEC 15

//20260312新增：非阻塞 jitter 配置（用于错峰发送，避免回调阻塞）
#ifndef ROUTE_DISCOVERY_CONF_RREQ_JITTER_MAX_MS
#define ROUTE_DISCOVERY_RREQ_JITTER_MAX_MS 120
#else
#define ROUTE_DISCOVERY_RREQ_JITTER_MAX_MS ROUTE_DISCOVERY_CONF_RREQ_JITTER_MAX_MS
#endif

#ifndef ROUTE_DISCOVERY_CONF_RREP_JITTER_BASE_MS
#define ROUTE_DISCOVERY_RREP_JITTER_BASE_MS 60
#else
#define ROUTE_DISCOVERY_RREP_JITTER_BASE_MS ROUTE_DISCOVERY_CONF_RREP_JITTER_BASE_MS
#endif

#ifndef ROUTE_DISCOVERY_CONF_RREP_JITTER_RAND_MS
#define ROUTE_DISCOVERY_RREP_JITTER_RAND_MS 100
#else
#define ROUTE_DISCOVERY_RREP_JITTER_RAND_MS ROUTE_DISCOVERY_CONF_RREP_JITTER_RAND_MS
#endif

//20260316新增：HELLO 周期探测参数
#ifndef ROUTE_DISCOVERY_CONF_HELLO_INTERVAL_SEC
#define ROUTE_DISCOVERY_HELLO_INTERVAL_SEC 12
#else
#define ROUTE_DISCOVERY_HELLO_INTERVAL_SEC ROUTE_DISCOVERY_CONF_HELLO_INTERVAL_SEC
#endif

#ifndef ROUTE_DISCOVERY_CONF_HELLO_ALLOWED_LOSS
#define ROUTE_DISCOVERY_HELLO_ALLOWED_LOSS 2
#else
#define ROUTE_DISCOVERY_HELLO_ALLOWED_LOSS ROUTE_DISCOVERY_CONF_HELLO_ALLOWED_LOSS
#endif

#ifndef ROUTE_DISCOVERY_CONF_HELLO_JITTER_MS
#define ROUTE_DISCOVERY_HELLO_JITTER_MS 500
#else
#define ROUTE_DISCOVERY_HELLO_JITTER_MS ROUTE_DISCOVERY_CONF_HELLO_JITTER_MS
#endif

#ifndef ROUTE_DISCOVERY_CONF_HELLO_NEIGHBOR_MAX
#define ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX 24
#else
#define ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX ROUTE_DISCOVERY_CONF_HELLO_NEIGHBOR_MAX
#endif

//20260316新增：链路事件去抖参数，避免 NOACK/HELLO 双触发导致重复 RERR
#define LINK_EVENT_GUARD_TABLE_SIZE 16
#define LINK_EVENT_GUARD_WINDOW_SEC 3

struct rerr_seen_entry {
  uint8_t in_use;
  linkaddr_t from;
  linkaddr_t dest;
  uint16_t seqno;
  uint32_t ts;
};
static struct rerr_seen_entry rerr_seen_table[RERR_SEEN_TABLE_SIZE];

struct deferred_rrep_entry {
  uint8_t in_use;
  struct route_discovery_conn *c;
  linkaddr_t route_to;      /* 路由查找目标（RREP 的 msg->dest） */
  linkaddr_t msg_dest;      /* RREP 头中的 dest */
  linkaddr_t msg_originator;/* RREP 头中的 originator */
  uint8_t hops;
  uint16_t dest_seqno;
  struct ctimer timer;
  uint32_t ts;
};
static struct deferred_rrep_entry deferred_rrep[ROUTE_DISCOVERY_ENTRIES];

//20260316新增：HELLO 邻居状态表（按 conn + neighbor 维度管理）
struct hello_neighbor_entry {
  uint8_t in_use;
  struct route_discovery_conn *c;
  linkaddr_t addr;
  uint32_t last_seen;
  uint32_t ts;
  uint8_t missed;
  uint8_t broken;
};
static struct hello_neighbor_entry hello_neighbors[ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX];

//20260316新增：链路事件去抖缓存
struct link_event_guard_entry {
  uint8_t in_use;
  struct route_discovery_conn *c;
  linkaddr_t nexthop;
  uint8_t reason;
  uint32_t ts;
};
static struct link_event_guard_entry link_event_guard[LINK_EVENT_GUARD_TABLE_SIZE];

static void timeout_handler(void *ptr);
static void deferred_send_rrep(void *ptr);
static void deferred_send_rreq(void *ptr);
static void send_rreq(struct route_discovery_conn *c, const linkaddr_t *dest);
static void hello_packet_received(struct unicast_conn *uc, const linkaddr_t *from);
static void hello_tx_handler(void *ptr);
static void hello_check_handler(void *ptr);

static uint8_t
rerr_seen_is_duplicate(const linkaddr_t *from, const linkaddr_t *dest, uint16_t seqno)
{
  uint8_t i;
  int free_idx = -1;
  uint8_t oldest_idx = 0;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();

  for (i = 0; i < RERR_SEEN_TABLE_SIZE; i++) {
    if (!rerr_seen_table[i].in_use) {
      if (free_idx < 0) {
        free_idx = i;
      }
      continue;
    }

    if ((now - rerr_seen_table[i].ts) > RERR_SEEN_WINDOW_SEC) {
      rerr_seen_table[i].in_use = 0;
      if (free_idx < 0) {
        free_idx = i;
      }
      continue;
    }

    if (linkaddr_cmp(&rerr_seen_table[i].from, from) &&
        linkaddr_cmp(&rerr_seen_table[i].dest, dest) &&
        rerr_seen_table[i].seqno == seqno) {
      return 1;
    }

    if (oldest_ts == 0 || rerr_seen_table[i].ts < oldest_ts) {
      oldest_ts = rerr_seen_table[i].ts;
      oldest_idx = i;
    }
  }

  if (free_idx < 0) {
    free_idx = oldest_idx;
  }
  rerr_seen_table[free_idx].in_use = 1;
  linkaddr_copy(&rerr_seen_table[free_idx].from, from);
  linkaddr_copy(&rerr_seen_table[free_idx].dest, dest);
  rerr_seen_table[free_idx].seqno = seqno;
  rerr_seen_table[free_idx].ts = now;
  return 0;
}

#if CONTIKI_TARGET_NETSIM
#include "ether.h"
#endif

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

// 2023/12/10 构建路由的策略:最大跳数和最小跳数
#define MAX_HOPS 0
#define MIN_HOPS 1
#define ROUTE_TYPE MIN_HOPS   // 路由选择策略（配置MIN_HOPS表示选择跳数最少的路由）

// 20240425:添加路由深度控制，如果路由深度超过HOPS_DEPTH，则不添加路由
#define HOPS_DEPTH 10

// 20240515:添加last_rreq记录清除时间
#define LAST_RREQ_CLEAR_TIME 120

// 20251223:添加noack回调下的路由查找机制
#define NOACK_TABLE_SIZE 8
static struct {
  struct route_discovery_conn *c;
  linkaddr_t target;            /* 被查找的目的（originator） */
  linkaddr_t candidate_nexthop; /* 首个/当前候选的下一跳 */
  uint8_t candidate_hops;
  uint8_t first_received;       /* 0 = none yet, 1 = first stored */
  uint32_t ts;                  /* 20260312新增：用于最老项淘汰 */
} noack_table[NOACK_TABLE_SIZE];

static int noack_find_slot(struct route_discovery_conn *c, const linkaddr_t *target) {
  u8 i;
  for (i = 0; i < NOACK_TABLE_SIZE; i++) {
    if (noack_table[i].c == c && noack_table[i].target.u16 == target->u16) return i;
  }
  return -1;
}
void route_discovery_mark_noack(struct route_discovery_conn *c, const linkaddr_t *target) {
  u8 i;
  int exist_idx;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();

  /* 若已存在则刷新，避免重复占用 */
  exist_idx = noack_find_slot(c, target);
  if (exist_idx >= 0 && exist_idx < NOACK_TABLE_SIZE) {
    noack_table[exist_idx].first_received = 0;
    noack_table[exist_idx].candidate_hops = 0;
    noack_table[exist_idx].ts = now;
    return;
  }

  for (i = 0; i < NOACK_TABLE_SIZE; i++) {
    if (noack_table[i].c == NULL) {
      noack_table[i].c = c;
      noack_table[i].target = *target;
      noack_table[i].first_received = 0;
      noack_table[i].candidate_hops = 0;
      noack_table[i].ts = now;
      return;
    }
    if (oldest_ts == 0 || noack_table[i].ts < oldest_ts) {
      oldest_ts = noack_table[i].ts;
      oldest_idx = i;
    }
  }
  //20260312新增：表满时淘汰最老项，避免长期固定覆盖槽0
  noack_table[oldest_idx].c = c;
  noack_table[oldest_idx].target = *target;
  noack_table[oldest_idx].first_received = 0;
  noack_table[oldest_idx].candidate_hops = 0;
  noack_table[oldest_idx].ts = now;
}
void route_discovery_clear_noack(struct route_discovery_conn *c, const linkaddr_t *target) {
  int i = noack_find_slot(c, target);
  if (i >= 0) {
    noack_table[i].c = NULL;
    noack_table[i].first_received = 0;
    noack_table[i].ts = 0;
  }
}

static uint16_t node_dest_seqno = 1; //20260311新增：本节点作为目的时维护的序列号

/* 清理指定 conn 的所有 noack 条目（在 close/timeout 时使用） */
void route_discovery_clear_all(struct route_discovery_conn *c) {
  int i;
  for (i = 0; i < NOACK_TABLE_SIZE; i++) {
    if (noack_table[i].c == c) {
      noack_table[i].c = NULL;
      noack_table[i].first_received = 0;
      noack_table[i].ts = 0;
    }
  }
}

//20260316新增：HELLO 邻居表与统一链路事件管理实现
static int
hello_neighbor_find(struct route_discovery_conn *c, const linkaddr_t *addr)
{
  int i;
  if (c == NULL || addr == NULL) {
    return -1;
  }
  for (i = 0; i < ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX; i++) {
    if (hello_neighbors[i].in_use &&
        hello_neighbors[i].c == c &&
        linkaddr_cmp(&hello_neighbors[i].addr, addr)) {
      return i;
    }
  }
  return -1;
}

static int
hello_neighbor_alloc_slot(void)
{
  int i;
  int free_idx = -1;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;

  for (i = 0; i < ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX; i++) {
    if (!hello_neighbors[i].in_use) {
      free_idx = i;
      break;
    }
    if (oldest_ts == 0 || hello_neighbors[i].ts < oldest_ts) {
      oldest_ts = hello_neighbors[i].ts;
      oldest_idx = i;
    }
  }

  if (free_idx >= 0) {
    return free_idx;
  }
  return oldest_idx;
}

static void
hello_neighbor_clear_all_for_conn(struct route_discovery_conn *c)
{
  int i;
  if (c == NULL) {
    return;
  }
  for (i = 0; i < ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX; i++) {
    if (hello_neighbors[i].in_use && hello_neighbors[i].c == c) {
      hello_neighbors[i].in_use = 0;
      hello_neighbors[i].c = NULL;
      hello_neighbors[i].last_seen = 0;
      hello_neighbors[i].ts = 0;
      hello_neighbors[i].missed = 0;
      hello_neighbors[i].broken = 0;
      linkaddr_copy(&hello_neighbors[i].addr, &linkaddr_null);
    }
  }
}

static uint8_t
link_event_guard_should_drop(struct route_discovery_conn *c,
                             uint8_t reason,
                             const linkaddr_t *failed_nexthop)
{
  int i;
  int free_idx = -1;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();

  if (c == NULL || failed_nexthop == NULL) {
    return 1;
  }

  for (i = 0; i < LINK_EVENT_GUARD_TABLE_SIZE; i++) {
    if (!link_event_guard[i].in_use) {
      if (free_idx < 0) {
        free_idx = i;
      }
      continue;
    }

    if ((now - link_event_guard[i].ts) > LINK_EVENT_GUARD_WINDOW_SEC) {
      link_event_guard[i].in_use = 0;
      if (free_idx < 0) {
        free_idx = i;
      }
      continue;
    }

    if (link_event_guard[i].c == c &&
        link_event_guard[i].reason == reason &&
        linkaddr_cmp(&link_event_guard[i].nexthop, failed_nexthop)) {
      return 1;
    }

    if (oldest_ts == 0 || link_event_guard[i].ts < oldest_ts) {
      oldest_ts = link_event_guard[i].ts;
      oldest_idx = i;
    }
  }

  if (free_idx < 0) {
    free_idx = oldest_idx;
  }
  link_event_guard[free_idx].in_use = 1;
  link_event_guard[free_idx].c = c;
  link_event_guard[free_idx].reason = reason;
  link_event_guard[free_idx].ts = now;
  linkaddr_copy(&link_event_guard[free_idx].nexthop, failed_nexthop);
  return 0;
}

static void
link_event_guard_clear_all_for_conn(struct route_discovery_conn *c)
{
  int i;
  if (c == NULL) {
    return;
  }
  for (i = 0; i < LINK_EVENT_GUARD_TABLE_SIZE; i++) {
    if (link_event_guard[i].in_use && link_event_guard[i].c == c) {
      link_event_guard[i].in_use = 0;
      link_event_guard[i].c = NULL;
      link_event_guard[i].reason = 0;
      link_event_guard[i].ts = 0;
      linkaddr_copy(&link_event_guard[i].nexthop, &linkaddr_null);
    }
  }
}

static uint8_t
hello_collect_targets(linkaddr_t *out, uint8_t max_out)
{
  int rn;
  int i;
  uint8_t count = 0;

  rn = route_num();
  for (i = 0; i < rn; i++) {
    uint8_t exists = 0;
    uint8_t j;
    struct route_entry *e = route_get(i);
    if (e == NULL || !e->valid) {
      continue;
    }
    if (linkaddr_cmp(&e->nexthop, &linkaddr_null) || linkaddr_cmp(&e->nexthop, &linkaddr_node_addr)) {
      continue;
    }
    for (j = 0; j < count; j++) {
      if (linkaddr_cmp(&out[j], &e->nexthop)) {
        exists = 1;
        break;
      }
    }
    if (!exists && count < max_out) {
      linkaddr_copy(&out[count], &e->nexthop);
      count++;
    }
  }
  return count;
}

static void
hello_send_once(struct route_discovery_conn *c)
{
  struct hello_hdr *h;
  linkaddr_t targets[ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX];
  uint8_t count;
  uint8_t i;

  if (c == NULL) {
    return;
  }

  count = hello_collect_targets(targets, ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX);
  for (i = 0; i < count; i++) {
    packetbuf_clear();
    h = packetbuf_dataptr();
    packetbuf_set_datalen(sizeof(struct hello_hdr));
    h->type = RD_MSG_TYPE_HELLO;
    h->reserved = 0;
    h->seqno = c->hello_seqno++;
    unicast_send(&c->helloconn, &targets[i]);
  }
}

static void
hello_schedule_tx(struct route_discovery_conn *c)
{
  clock_time_t delay;
  clock_time_t jitter = 0;

  if (c == NULL) {
    return;
  }
  delay = ROUTE_DISCOVERY_HELLO_INTERVAL_SEC * CLOCK_SECOND;
  if (ROUTE_DISCOVERY_HELLO_JITTER_MS > 0) {
    jitter = (clock_time_t)((random_rand() % ROUTE_DISCOVERY_HELLO_JITTER_MS) * CLOCK_SECOND / 1000);
  }
  if (delay + jitter < 1) {
    delay = 1;
    jitter = 0;
  }
  ctimer_set(&c->hello_tx_timer, delay + jitter, hello_tx_handler, c);
}

static void
hello_tx_handler(void *ptr)
{
  struct route_discovery_conn *c = (struct route_discovery_conn *)ptr;
  if (c == NULL) {
    return;
  }
  hello_send_once(c);
  hello_schedule_tx(c);
}

static void
hello_check_handler(void *ptr)
{
  int i;
  uint32_t now = (uint32_t)clock_seconds();
  uint32_t timeout_sec;
  uint32_t interval_sec;
  struct route_discovery_conn *c = (struct route_discovery_conn *)ptr;

  if (c == NULL) {
    return;
  }

  interval_sec = (uint32_t)ROUTE_DISCOVERY_HELLO_INTERVAL_SEC;
  if (interval_sec < 1) {
    interval_sec = 1;
  }

  timeout_sec = interval_sec * (uint32_t)ROUTE_DISCOVERY_HELLO_ALLOWED_LOSS;
  if (timeout_sec < 1) {
    timeout_sec = 1;
  }

  for (i = 0; i < ROUTE_DISCOVERY_HELLO_NEIGHBOR_MAX; i++) {
    uint32_t elapsed;
    if (!hello_neighbors[i].in_use || hello_neighbors[i].c != c) {
      continue;
    }

    elapsed = now - hello_neighbors[i].last_seen;
    hello_neighbors[i].missed = (uint8_t)(elapsed / interval_sec);
    if (elapsed >= timeout_sec) {
      if (!hello_neighbors[i].broken) {
        PRINTF("%d.%d: hello timeout detected on %d.%d\r\n",
               linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
               hello_neighbors[i].addr.u8[0], hello_neighbors[i].addr.u8[1]);
        route_discovery_handle_link_event(c,
                                          ROUTE_DISCOVERY_LINK_EVENT_HELLO_TIMEOUT,
                                          &hello_neighbors[i].addr,
                                          NULL);
        hello_neighbors[i].broken = 1;
      }
      hello_neighbors[i].ts = now;
    }
  }

  ctimer_set(&c->hello_check_timer,
             interval_sec * CLOCK_SECOND,
             hello_check_handler,
             c);
}

void route_discovery_report_link_alive(struct route_discovery_conn *c,
                                       const linkaddr_t *neighbor)
{
  int idx;
  uint32_t now;
  struct route_entry *rt;

  if (c == NULL || neighbor == NULL) {
    return;
  }
  if (linkaddr_cmp(neighbor, &linkaddr_null) || linkaddr_cmp(neighbor, &linkaddr_node_addr)) {
    return;
  }

  idx = hello_neighbor_find(c, neighbor);
  if (idx < 0) {
    idx = hello_neighbor_alloc_slot();
  }

  now = (uint32_t)clock_seconds();
  hello_neighbors[idx].in_use = 1;
  hello_neighbors[idx].c = c;
  linkaddr_copy(&hello_neighbors[idx].addr, neighbor);
  hello_neighbors[idx].last_seen = now;
  hello_neighbors[idx].ts = now;
  hello_neighbors[idx].missed = 0;
  hello_neighbors[idx].broken = 0;

  rt = route_lookup(neighbor);
  if (rt != NULL) {
    route_refresh(rt);
  } else {
    route_add(neighbor, neighbor, 0, 0);
  }
}

void route_discovery_handle_link_event(struct route_discovery_conn *c,
                                       uint8_t reason,
                                       const linkaddr_t *failed_nexthop,
                                       const linkaddr_t *trigger_dest)
{
  if (c == NULL || failed_nexthop == NULL) {
    return;
  }

  //20260323新增：打印链路事件入口（含触发源）便于区分 HELLO/NOACK
  PRINTF("%d.%d: link event in reason=%u nexthop=%d.%d trigger_dest=%d.%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         reason,
         failed_nexthop->u8[0], failed_nexthop->u8[1],
         trigger_dest ? trigger_dest->u8[0] : 0,
         trigger_dest ? trigger_dest->u8[1] : 0);

  if (link_event_guard_should_drop(c, reason, failed_nexthop)) {
    //20260323新增：显式打印去抖命中，便于确认“重复触发已被抑制”
    PRINTF("%d.%d: link event suppressed by guard reason=%u nexthop=%d.%d\r\n",
           linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
           reason,
           failed_nexthop->u8[0], failed_nexthop->u8[1]);
    return;
  }

  PRINTF("%d.%d: link event reason=%u nexthop=%d.%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         reason,
         failed_nexthop->u8[0], failed_nexthop->u8[1]);

  route_discovery_link_break(c, failed_nexthop, trigger_dest);
}

static void
hello_packet_received(struct unicast_conn *uc, const linkaddr_t *from)
{
  struct hello_hdr *msg = packetbuf_dataptr();
  struct route_discovery_conn *c = (struct route_discovery_conn *)((char *)uc - offsetof(struct route_discovery_conn, helloconn));

  if (packetbuf_datalen() < sizeof(struct hello_hdr)) {
    return;
  }
  if (msg->type != RD_MSG_TYPE_HELLO) {
    return;
  }

  //20260316新增：HELLO 到达即刷新邻居存活状态
  route_discovery_report_link_alive(c, from);
}


/*---------------------------------------------------------------------------*/
//20260312新增：按目的地址维护并发 route discovery 会话，替代全局 rrep_pending
struct rd_pending_session {
  uint8_t in_use;
  struct route_discovery_conn *c;
  linkaddr_t dest;
  uint32_t ts; //20260312新增：用于最老会话淘汰
  clock_time_t timeout_ticks; //20260312新增：发现超时配置
  struct ctimer t;
  struct ctimer send_t; //20260312新增：非阻塞延时发送 RREQ
};
static struct rd_pending_session rd_sessions[ROUTE_DISCOVERY_ENTRIES];
static void rd_session_stop_by_index(int idx);

static int rd_session_find(struct route_discovery_conn *c, const linkaddr_t *dest)
{
  uint8_t i;
  for (i = 0; i < ROUTE_DISCOVERY_ENTRIES; i++)
  {
    if (rd_sessions[i].in_use && rd_sessions[i].c == c && linkaddr_cmp(&rd_sessions[i].dest, dest))
    {
      return i;
    }
  }
  return -1;
}

static int rd_session_alloc(struct route_discovery_conn *c, const linkaddr_t *dest)
{
  uint8_t i;
  int oldest_idx = -1;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();
  for (i = 0; i < ROUTE_DISCOVERY_ENTRIES; i++)
  {
    if (!rd_sessions[i].in_use)
    {
      rd_sessions[i].in_use = 1;
      rd_sessions[i].c = c;
      linkaddr_copy(&rd_sessions[i].dest, dest);
      rd_sessions[i].ts = now;
      return i;
    }
    if (oldest_idx < 0 || rd_sessions[i].ts < oldest_ts)
    {
      oldest_idx = i;
      oldest_ts = rd_sessions[i].ts;
    }
  }

  if (oldest_idx >= 0)
  {
    //20260312新增：会话表满时淘汰最老会话，避免直接拒绝新发现
    rd_session_stop_by_index(oldest_idx);
    rd_sessions[oldest_idx].in_use = 1;
    rd_sessions[oldest_idx].c = c;
    linkaddr_copy(&rd_sessions[oldest_idx].dest, dest);
    rd_sessions[oldest_idx].ts = now;
    return oldest_idx;
  }
  return -1;
}

static void rd_session_stop_by_index(int idx)
{
  if (idx < 0 || idx >= ROUTE_DISCOVERY_ENTRIES)
  {
    return;
  }
  ctimer_stop(&rd_sessions[idx].t);
  ctimer_stop(&rd_sessions[idx].send_t);
  rd_sessions[idx].in_use = 0;
  rd_sessions[idx].c = NULL;
  rd_sessions[idx].ts = 0;
  rd_sessions[idx].timeout_ticks = 0;
  linkaddr_copy(&rd_sessions[idx].dest, &linkaddr_null);
}

static void deferred_send_rreq(void *ptr)
{
  struct rd_pending_session *s = (struct rd_pending_session *)ptr;
  if (s == NULL || !s->in_use || s->c == NULL)
  {
    return;
  }
  ctimer_set(&s->t, s->timeout_ticks, timeout_handler, s);
  send_rreq(s->c, &s->dest);
}

static void rd_session_stop(struct route_discovery_conn *c, const linkaddr_t *dest)
{
  int idx = rd_session_find(c, dest);
  if (idx >= 0)
  {
    rd_session_stop_by_index(idx);
  }
}

static void rd_session_stop_all(struct route_discovery_conn *c)
{
  uint8_t i;
  for (i = 0; i < ROUTE_DISCOVERY_ENTRIES; i++)
  {
    if (rd_sessions[i].in_use && rd_sessions[i].c == c)
    {
      rd_session_stop_by_index((int)i);
    }
  }
}
/*---------------------------------------------------------------------------*/
static void
send_rreq(struct route_discovery_conn *c, const linkaddr_t *dest)
{
  linkaddr_t dest_copy;
  struct route_msg *msg;

  // //加入sendrreq定时器
  // static struct timer sendrreq_et;
  // timer_set(&sendrreq_et,CLOCK_SECOND*0.3);

  linkaddr_copy(&dest_copy, dest);
  dest = &dest_copy;

  packetbuf_clear();
  msg = packetbuf_dataptr();
  packetbuf_set_datalen(sizeof(struct route_msg));

  msg->pad = 0;
  msg->rreq_id = c->rreq_id;
  /* 20260311新增：填充序列号。orig_seqno 每次RREQ自增；dest_seqno 从现有路由获取，否则置0 */
  c->orig_seqno++; //原为uint16，可自然回绕
  msg->orig_seqno = c->orig_seqno;
  {
    struct route_entry *rt_tmp = route_lookup(dest);
    msg->dest_seqno = rt_tmp ? rt_tmp->seqno : 0;
  }
  linkaddr_copy(&msg->dest, dest);

  PRINTF("%d.%d: send_rreq to %d.%d id %d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         dest->u8[0], dest->u8[1], c->rreq_id);

  // timer_restart(&sendrreq_et);
  // while(!timer_expired(&sendrreq_et));

  netflood_send(&c->rreqconn, c->rreq_id);
  c->rreq_id++;
}
/*---------------------------------------------------------------------------*/
static void
send_rrep(struct route_discovery_conn *c, const linkaddr_t *dest, const linkaddr_t *originator, uint16_t dest_seqno)
{
  struct rrep_hdr temp;
  struct route_entry *rt;
  uint8_t i;
  int free_idx = -1;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();
  clock_time_t jitter_ticks;

  temp.type = RD_MSG_TYPE_RREP;
  temp.rreq_id = 0;
  // 2023/11/07,如果本地节点是originator则hops为0，否则为rt->cost+1
  if (linkaddr_cmp(&linkaddr_node_addr, originator))
  {
    temp.hops = 0;
  }
  else
  {
    // 2023/11/07 允许中间节点转发rrep，所以这里的hops不再是0
    rt = route_lookup(originator); // rreq收到的时候会添加路由表，
    // 打印rt的全部信息
    PRINTF("rt->dest:%d.%d\r\n", rt->dest.u8[0], rt->dest.u8[1]);
    PRINTF("rt->nexthop:%d.%d\r\n", rt->nexthop.u8[0], rt->nexthop.u8[1]);
    PRINTF("rt->cost:%d\r\n", rt->cost);
    temp.hops = rt->cost + 1;
  }
  temp.dest_seqno = dest_seqno; //20260311新增：携带目标节点序列号
  linkaddr_copy(&temp.dest, dest);
  // 2023/11/07 允许中间节点转发rrep，这里的originator应该是本次路由发现的目的节点
  // linkaddr_copy(&rrepmsg->originator, &linkaddr_node_addr);
  linkaddr_copy(&temp.originator, originator);

  // // 2023/11/07 发送rrep需要随机的时延，避免同时发送的rrep碰撞
  // srand(clock_time());
  // delay_time = 100 * (random_rand() % 16);
  // PRINTF("delay_time:%d ms\r\n", delay_time);
  // os_delay_ms(delay_time);

  for (i = 0; i < ROUTE_DISCOVERY_ENTRIES; i++) {
    if (!deferred_rrep[i].in_use) {
      free_idx = i;
      break;
    }
    if (oldest_ts == 0 || deferred_rrep[i].ts < oldest_ts) {
      oldest_ts = deferred_rrep[i].ts;
      oldest_idx = i;
    }
  }
  if (free_idx < 0) {
    //20260312新增：延迟发送表满时淘汰最老项，保证新RREP可发送
    free_idx = oldest_idx;
    ctimer_stop(&deferred_rrep[free_idx].timer);
  }

  deferred_rrep[free_idx].in_use = 1;
  deferred_rrep[free_idx].c = c;
  linkaddr_copy(&deferred_rrep[free_idx].route_to, &temp.dest);
  linkaddr_copy(&deferred_rrep[free_idx].msg_dest, &temp.dest);
  linkaddr_copy(&deferred_rrep[free_idx].msg_originator, &temp.originator);
  deferred_rrep[free_idx].hops = temp.hops;
  deferred_rrep[free_idx].dest_seqno = temp.dest_seqno;
  deferred_rrep[free_idx].ts = now;

  //20260312新增：RREP 非阻塞 jitter（按 hops 分层 + 随机扰动）
  jitter_ticks = (clock_time_t)((temp.hops * ROUTE_DISCOVERY_RREP_JITTER_BASE_MS +
                  (ROUTE_DISCOVERY_RREP_JITTER_RAND_MS > 0 ?
                   (random_rand() % ROUTE_DISCOVERY_RREP_JITTER_RAND_MS) : 0)) * CLOCK_SECOND / 1000);
  if (jitter_ticks < 1) jitter_ticks = 1;
  ctimer_set(&deferred_rrep[free_idx].timer, jitter_ticks, deferred_send_rrep, &deferred_rrep[free_idx]);
}
/*---------------------------------------------------------------------------*/
static void
deferred_send_rrep(void *ptr)
{
  struct deferred_rrep_entry *e = (struct deferred_rrep_entry *)ptr;
  struct rrep_hdr *rrepmsg;
  struct route_entry *rt;

  if (e == NULL || !e->in_use || e->c == NULL)
  {
    return;
  }

  packetbuf_clear();
  rrepmsg = packetbuf_dataptr();
  packetbuf_set_datalen(sizeof(struct rrep_hdr));
  rrepmsg->type = RD_MSG_TYPE_RREP;
  rrepmsg->rreq_id = 0;
  rrepmsg->hops = e->hops;
  rrepmsg->dest_seqno = e->dest_seqno;
  linkaddr_copy(&rrepmsg->dest, &e->msg_dest);
  linkaddr_copy(&rrepmsg->originator, &e->msg_originator);

  rt = route_lookup(&e->route_to);
  if (rt != NULL)
  {
    PRINTF("%d.%d: send_rrep(deferred) to %d.%d via %d.%d\r\n",
           linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
           e->route_to.u8[0], e->route_to.u8[1],
           rt->nexthop.u8[0], rt->nexthop.u8[1]);
    unicast_send(&e->c->rrepconn, &rt->nexthop);
  }
  else
  {
    PRINTF("%d.%d: deferred rrep dropped, no route to %d.%d\r\n",
           linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
           e->route_to.u8[0], e->route_to.u8[1]);
  }

  ctimer_stop(&e->timer);
  e->in_use = 0;
  e->c = NULL;
  e->ts = 0;
  linkaddr_copy(&e->route_to, &linkaddr_null);
  linkaddr_copy(&e->msg_dest, &linkaddr_null);
  linkaddr_copy(&e->msg_originator, &linkaddr_null);
}
/*---------------------------------------------------------------------------*/
static void
insert_route(const linkaddr_t *originator, const linkaddr_t *last_hop,
             uint8_t hops, uint16_t seqno)
{
  PRINTF("%d.%d: Inserting %d.%d into routing table, next hop %d.%d, hop count %d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         originator->u8[0], originator->u8[1],
         last_hop->u8[0], last_hop->u8[1],
         hops);

  route_add(originator, last_hop, hops, (uint16_t)seqno);

#if CONTIKI_TARGET_NETSIM
  ether_set_line(last_hop->u8[0], last_hop->u8[1]);
#endif
}
/*---------------------------------------------------------------------------*/
// 2023/12/10
// 写一个函数，传入一个当前路径的跳数和已存路径的跳数，根据ROUTE_TYPE策略类型，返回一个u8值，1表示当前路径更优，0表示当前路径不优
static uint8_t
compare_route(uint8_t current_hops, uint8_t saved_hops)
{
  if (ROUTE_TYPE == MAX_HOPS)
  {
    if (current_hops > saved_hops)
    {
      return 1;
    }
    else
    {
      return 0;
    }
  }
  else if (ROUTE_TYPE == MIN_HOPS)
  {
    if (current_hops < saved_hops)
    {
      return 1;
    }
    else
    {
      return 0;
    }
  }
  else
  {
    return 0;
  }
}
/*---------------------------------------------------------------------------*/
//20260311新增：发送单条 RERR 给指定前驱
static void
send_rerr_single(struct route_discovery_conn *c,
                 const linkaddr_t *to,
                 const linkaddr_t *unreach_dest,
                 uint16_t unreach_seqno)
{
  struct rerr_hdr *rerr;

  if (c == NULL || to == NULL || unreach_dest == NULL)
  {
    return;
  }

  packetbuf_clear();
  rerr = packetbuf_dataptr();
  packetbuf_set_datalen(sizeof(struct rerr_hdr));
  rerr->type = RD_MSG_TYPE_RERR;
  rerr->reserved = 0;
  linkaddr_copy(&rerr->unreachable_dest, unreach_dest);
  rerr->unreachable_seqno = unreach_seqno;

  PRINTF("%d.%d: send_rerr to %d.%d for unreachable %d.%d seq %u\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         to->u8[0], to->u8[1],
         unreach_dest->u8[0], unreach_dest->u8[1],
         unreach_seqno);
  unicast_send(&c->rerrconn, to);
}
/*---------------------------------------------------------------------------*/
void route_discovery_link_break(struct route_discovery_conn *c,
                                const linkaddr_t *failed_nexthop,
                                const linkaddr_t *trigger_dest)
{
  linkaddr_t unreach_dest[RERR_UNREACH_MAX];
  uint16_t unreach_seq[RERR_UNREACH_MAX];
  linkaddr_t precursors[RERR_PRECURSOR_MAX];
  uint8_t precursor_count = 0;
  uint8_t i;
  int affected;

  if (c == NULL || failed_nexthop == NULL)
  {
    return;
  }

  //20260323新增：记录链路断裂处理入口，便于关联 HELLO 超时场景
  PRINTF("%d.%d: link_break start failed_nexthop=%d.%d trigger_dest=%d.%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         failed_nexthop->u8[0], failed_nexthop->u8[1],
         trigger_dest ? trigger_dest->u8[0] : 0,
         trigger_dest ? trigger_dest->u8[1] : 0);

  affected = route_invalidate_by_nexthop(failed_nexthop,
                                         unreach_dest,
                                         unreach_seq,
                                         RERR_UNREACH_MAX);

  if (affected <= 0 && trigger_dest != NULL)
  {
    uint16_t seq_temp = 0;
    if (route_invalidate_by_dest_nexthop(trigger_dest, failed_nexthop, &seq_temp))
    {
      affected = 1;
      linkaddr_copy(&unreach_dest[0], trigger_dest);
      unreach_seq[0] = seq_temp;
    }
  }

  if (affected <= 0)
  {
      //20260323新增：无可失效路由时打印，便于判断是否只是重复事件
      PRINTF("%d.%d: link_break no affected route for nexthop %d.%d\r\n",
        linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
        failed_nexthop->u8[0], failed_nexthop->u8[1]);
    return;
  }

    //20260323新增：打印本次失效影响条目数量
    PRINTF("%d.%d: link_break affected=%d by nexthop %d.%d\r\n",
      linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
      affected,
      failed_nexthop->u8[0], failed_nexthop->u8[1]);

    for (i = 0; i < (uint8_t)affected && i < RERR_UNREACH_MAX; i++)
    {
      //20260323新增：打印每条被失效目的，便于确认 HELLO 触发后的路由清理结果
      PRINTF("%d.%d: link_break unreachable[%u]=%d.%d seq=%u\r\n",
        linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
        i,
        unreach_dest[i].u8[0], unreach_dest[i].u8[1],
        unreach_seq[i]);
    }

  for (i = 0; i < (uint8_t)affected && i < RERR_UNREACH_MAX; i++)
  {
    linkaddr_t one_prec[ROUTE_MAX_PRECURSORS];
    uint8_t pc;
    uint8_t j;

    pc = route_get_precursors(&unreach_dest[i], one_prec, ROUTE_MAX_PRECURSORS);
    for (j = 0; j < pc; j++)
    {
      uint8_t k;
      uint8_t exists = 0;

      if (linkaddr_cmp(&one_prec[j], &linkaddr_node_addr) || linkaddr_cmp(&one_prec[j], failed_nexthop))
      {
        continue;
      }

      for (k = 0; k < precursor_count; k++)
      {
        if (linkaddr_cmp(&precursors[k], &one_prec[j]))
        {
          exists = 1;
          break;
        }
      }
      if (!exists && precursor_count < RERR_PRECURSOR_MAX)
      {
        linkaddr_copy(&precursors[precursor_count], &one_prec[j]);
        precursor_count++;
      }
    }
  }

  for (i = 0; i < precursor_count; i++)
  {
    uint8_t j;
    for (j = 0; j < (uint8_t)affected && j < RERR_UNREACH_MAX; j++)
    {
      send_rerr_single(c, &precursors[i], &unreach_dest[j], unreach_seq[j]);
    }
  }
}
/*---------------------------------------------------------------------------*/
static void
rrep_packet_received(struct unicast_conn *uc, const linkaddr_t *from)
{
  struct rrep_hdr *msg = packetbuf_dataptr(); // msg直接取的packebuf指针，这样更新信息都会直接更新进去
  struct route_entry *rt;
  struct route_entry *oldrt;
  linkaddr_t dest;
  linkaddr_t originator;
  int j = -1;
  int k;
  struct route_discovery_conn *c = (struct route_discovery_conn *)((char *)uc - offsetof(struct route_discovery_conn, rrepconn));

  if (packetbuf_datalen() < sizeof(struct rrep_hdr) || msg->type != RD_MSG_TYPE_RREP)
  {
    return;
  }

  PRINTF("%d.%d: rrep_packet_received from %d.%d towards %d.%d len %d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         from->u8[0], from->u8[1],
         msg->dest.u8[0], msg->dest.u8[1],
         packetbuf_datalen());

  PRINTF("from %d.%d hops %d rssi %d lqi %d\r\n",
         from->u8[0], from->u8[1],
         msg->hops,
         packetbuf_attr(PACKETBUF_ATTR_RSSI),
         packetbuf_attr(PACKETBUF_ATTR_LINK_QUALITY));
  // 20240425:添加路由深度控制，如果路由深度超过HOPS_DEPTH，则不添加路由
  if (msg->hops > HOPS_DEPTH)
  {
    PRINTF("hops over:ignore this rrep\r\n");
    return;
  }

  // 2023/11/07 查找是否有已有的路由，如果有则比较跳数大小，选择跳数大的添加，后面要改成选择跳数小的
  rt = route_lookup(&msg->originator);
  // route_table_print();

  // 2025/12/23 判断是否是由mesh层的noack回调引起的route_discovery,是则固定将第一个rrep路由替换掉原有路由
  for (k = 0; k < NOACK_TABLE_SIZE; k++) 
  {
    if (noack_table[k].c == c && noack_table[k].target.u16 == msg->originator.u16) 
    { 
      j = k; 
      break; 
    }
  }
  if(j >= 0)
  {
     /* 如果第一次收到 RREP，则直接把该 RREP 的 from 作为候选路由并插入表，触发 new_route（found_route）。
       20260311：依赖序列号/跳数新鲜度进行环路避免，移除旧的 trigger_prevhop 过滤。 */
    if (!noack_table[j].first_received) 
    {
      noack_table[j].candidate_nexthop = *from;
      noack_table[j].candidate_hops = msg->hops;
      noack_table[j].first_received = 1;

      /* 替换/插入路由（即使原路由存在也替换为首次 RREP 提示的 next hop）*/
      oldrt = route_lookup(&msg->originator);
      if (oldrt) 
      {
        route_remove(oldrt);
      }
      insert_route(&msg->originator, from, msg->hops, msg->dest_seqno);
      insert_route(from, from, 0, 0);
      /* Note: we DO NOT return here; fall through to the normal 'rrep for us' handling
          so that session timeout is cleared and c->cb->new_route is invoked (found_route) */
    }
    else
    {
      if (msg->hops < noack_table[j].candidate_hops) 
      {
        /* 更优 -> 替换 */
        struct route_entry *oldrt2 = route_lookup(&msg->originator);
        if (oldrt2) 
        {
          route_remove(oldrt2);
        }
        insert_route(&msg->originator, from, msg->hops, msg->dest_seqno);
        insert_route(from, from, 0, 0);
        noack_table[j].candidate_hops = msg->hops;
        noack_table[j].candidate_nexthop = *from;
      }
    }   
  }
  else
  {
    if (rt != NULL)
    {
      /* 20260311调整：优先更高序列号，其次更小跳数 */
      if ((msg->dest_seqno > rt->seqno) ||
          (msg->dest_seqno == rt->seqno && compare_route(msg->hops, rt->cost)))
      {
        PRINTF("rrep_packet_received: update route by seq/hops (old seq %u cost %u, new seq %u cost %u)\r\n",
               rt->seqno, rt->cost, msg->dest_seqno, msg->hops);
        route_remove(rt);
        insert_route(&msg->originator, from, msg->hops, msg->dest_seqno);
        insert_route(from, from, 0, 0);
      }
      else
      {
        PRINTF("rrep_packet_received: drop older route (local seq %u cost %u, rrep seq %u cost %u)\r\n",
               rt->seqno, rt->cost, msg->dest_seqno, msg->hops);
        return;
      }
    }
    else
    {
      insert_route(&msg->originator, from, msg->hops, msg->dest_seqno); // 添加本次rreq目的地的路由，下一跳来源是rrep发送者
      insert_route(from, from, 0, 0);
    }
    // route_table_print();
  }
  
  if (linkaddr_cmp(&msg->dest, &linkaddr_node_addr))
  {
    PRINTF("rrep for us!\r\n");
    //20260312新增：按 originator 清理对应 discovery 会话
    rd_session_stop(c, &msg->originator);

    if (c->cb->new_route)
    {
      /* If the callback modifies the packet, the originator address
         will be lost. Therefore, we need to copy it into a local
         variable before calling the callback. */
      linkaddr_copy(&originator, &msg->originator);
      PRINTF("originator:%d.%d\r\n", originator.u8[0], originator.u8[1]);
      c->cb->new_route(c, &originator);
      /* 清理 noack 表中与该 route_discovery_conn + originator 对应的条目，避免残留 */
      route_discovery_clear_noack(c, &originator);
    }
  }
  else
  {
    PRINTF("rrep for someone else\r\n");
    linkaddr_copy(&dest, &msg->dest);

    rt = route_lookup(&msg->dest);
    if (rt != NULL)
    {
      PRINTF("forwarding to %d.%d\r\n", rt->nexthop.u8[0], rt->nexthop.u8[1]);
      msg->hops++; // 跳数增加
      unicast_send(&c->rrepconn, &rt->nexthop);
    }
    else
    {
      PRINTF("%d.%d: no route to %d.%d\r\n", linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1], msg->dest.u8[0], msg->dest.u8[1]);
    }
  }
}
/*---------------------------------------------------------------------------*/
static void
rerr_packet_received(struct unicast_conn *uc, const linkaddr_t *from)
{
  struct rerr_hdr *msg = packetbuf_dataptr();
  struct route_discovery_conn *c = (struct route_discovery_conn *)((char *)uc - offsetof(struct route_discovery_conn, rerrconn));
  linkaddr_t precursors[ROUTE_MAX_PRECURSORS];
  uint8_t pc;
  uint8_t i;
  uint16_t new_seq = 0;

  if (packetbuf_datalen() < sizeof(struct rerr_hdr) || msg->type != RD_MSG_TYPE_RERR)
  {
    return;
  }

  //20260312新增：RERR 去重抑制，避免重复RERR引发风暴
  if (rerr_seen_is_duplicate(from, &msg->unreachable_dest, msg->unreachable_seqno))
  {
    PRINTF("rerr_packet_received: duplicate suppressed from %d.%d for %d.%d seq %u\r\n",
           from->u8[0], from->u8[1],
           msg->unreachable_dest.u8[0], msg->unreachable_dest.u8[1],
           msg->unreachable_seqno);
    return;
  }

  PRINTF("%d.%d: rerr_packet_received from %d.%d unreachable %d.%d seq %u\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         from->u8[0], from->u8[1],
         msg->unreachable_dest.u8[0], msg->unreachable_dest.u8[1],
         msg->unreachable_seqno);

  pc = route_get_precursors(&msg->unreachable_dest, precursors, ROUTE_MAX_PRECURSORS);

  if (route_invalidate_by_dest_nexthop(&msg->unreachable_dest, from, &new_seq))
  {
    if (msg->unreachable_seqno > new_seq)
    {
      new_seq = msg->unreachable_seqno;
    }

    //20260311新增：沿前驱链继续传播 RERR
    for (i = 0; i < pc; i++)
    {
      if (linkaddr_cmp(&precursors[i], from) || linkaddr_cmp(&precursors[i], &linkaddr_node_addr))
      {
        continue;
      }
      send_rerr_single(c, &precursors[i], &msg->unreachable_dest, new_seq);
    }
  }
}
/*---------------------------------------------------------------------------*/
// 查找路由表中是否有该目的节点的路由
static int
check_route_exist(const linkaddr_t *dest)
{
  struct route_entry *rt;
  rt = route_lookup(dest);
  if (rt != NULL)
  {
    return 1;
  }
  else
  {
    return 0;
  }
}
static struct ctimer clear_last_rreq_timer;
void clear_last_rreq(struct route_discovery_conn *c)
{
  linkaddr_copy(&c->last_rreq_originator, &linkaddr_null);
  c->last_rreq_id = 0;
}
static int
rreq_packet_received(struct netflood_conn *nf, const linkaddr_t *from,
                     const linkaddr_t *originator, uint8_t seqno, uint8_t hops)
{
  struct route_msg *msg = packetbuf_dataptr();
  struct route_discovery_conn *c = (struct route_discovery_conn *)((char *)nf - offsetof(struct route_discovery_conn, rreqconn));

  // 打印msg的内容
  // PRINTF("MSG_DEST:%d.%d\r\n",msg->dest.u8[0],msg->dest.u8[1]);
  // PRINTF("MSG_PAD:%d\r\n",msg->pad);

  PRINTF("%d.%d: rreq_packet_received from %d.%d hops %d rreq_id %d last %d.%d/%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         from->u8[0], from->u8[1],
         hops, msg->rreq_id,
         c->last_rreq_originator.u8[0],
         c->last_rreq_originator.u8[1],
         c->last_rreq_id);

  // 20240425:添加路由深度控制，如果路由深度超过HOPS_DEPTH，则忽略该rreq
  if (hops > HOPS_DEPTH)
  {
    PRINTF("hops over:ignore this rreq\r\n");
    return 0;
  }

  if (!(linkaddr_cmp(&c->last_rreq_originator, originator) &&
        c->last_rreq_id == msg->rreq_id))
  {

    PRINTF("%d.%d: rreq_packet_received: request for %d.%d originator %d.%d / %d\r\n",
           linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
           msg->dest.u8[0], msg->dest.u8[1],
           originator->u8[0], originator->u8[1],
           msg->rreq_id);

    //在这里记录上一个rreq的发送者和rreq_id //20240515:过一段时间要清除这个last_rreq_originator和last_rreq_id
    linkaddr_copy(&c->last_rreq_originator, originator);
    c->last_rreq_id = msg->rreq_id;
    ctimer_reset(&clear_last_rreq_timer);
    ctimer_set(&clear_last_rreq_timer, CLOCK_SECOND * LAST_RREQ_CLEAR_TIME, clear_last_rreq, c);

    /* 20260311重构：按AODV序列号规则决定是否应答RREQ */
    {
      struct route_entry *rt_dest = route_lookup(&msg->dest);
      uint16_t reply_dest_seqno = 0;

      if (linkaddr_cmp(&msg->dest, &linkaddr_node_addr))
      {
        /* 目的节点：保证目的序列号不倒退 */
        if (msg->dest_seqno > node_dest_seqno)
        {
          node_dest_seqno = msg->dest_seqno;
        }
        node_dest_seqno++; //20260311新增：作为目的节点回复时递增自身序列号
        reply_dest_seqno = node_dest_seqno;
      }
      else if (rt_dest != NULL && rt_dest->seqno >= msg->dest_seqno)
      {
        /* 中继：只有拥有不旧于RREQ的路由才应答 */
        reply_dest_seqno = rt_dest->seqno;
      }

      if (reply_dest_seqno != 0)
      {
        PRINTF("%d.%d: route_packet_received: route request for our address\r\n",
               linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1]);
        PRINTF("from %d.%d hops %d rssi %d lqi %d\r\n",
               from->u8[0], from->u8[1],
               hops,
               packetbuf_attr(PACKETBUF_ATTR_RSSI),
               packetbuf_attr(PACKETBUF_ATTR_LINK_QUALITY));

        insert_route(originator, from, hops, msg->orig_seqno); //20260311调整：反向路由记录源序列号
        PRINTF("send_rrep: sending route reply to %d.%d (dest_seqno %u)\r\n",
               originator->u8[0], originator->u8[1], reply_dest_seqno);
        send_rrep(c, originator, &msg->dest, reply_dest_seqno); //给rreq发送者发送rrep
        return 0; /* Don't continue to flood the rreq packet. */
      }
    }
    /* 不满足应答条件则继续洪泛 */
    //20260312新增：去阻塞化，RREQ 接收回调中不再使用 os_delay_ms
    PRINTF("rreq_packet_received: non-blocking forward path\r\n");
    /*      PRINTF("route request for %d\n", msg->dest_id);*/
    PRINTF("from %d.%d hops %d rssi %d lqi %d\r\n",
      from->u8[0], from->u8[1],
      hops,
      packetbuf_attr(PACKETBUF_ATTR_RSSI),
      packetbuf_attr(PACKETBUF_ATTR_LINK_QUALITY));
    insert_route(originator, from, hops, msg->orig_seqno); //20260311调整：反向路由记录源序列号

    return 1;
  }
  else
  {
    PRINTF("rreq_packet_received: ignoring duplicate request\r\n");
  }
  return 0; /* Don't forward packet. */
}
/*---------------------------------------------------------------------------*/
static const struct unicast_callbacks rrep_callbacks = {rrep_packet_received};
static const struct unicast_callbacks rerr_callbacks = {rerr_packet_received};
//20260316新增：HELLO 单播接收回调
static const struct unicast_callbacks hello_callbacks = {hello_packet_received};
static const struct netflood_callbacks rreq_callbacks = {rreq_packet_received, NULL, NULL};
/*---------------------------------------------------------------------------*/
void route_discovery_explicit_open(struct route_discovery_conn *c,
                                   clock_time_t time,
                                   uint16_t netflood_channel,
                                   uint16_t unicast_channel,
                                   const struct route_discovery_callbacks *callbacks)
{
  netflood_open(&c->rreqconn, time, netflood_channel, &rreq_callbacks);
  unicast_open(&c->rrepconn, unicast_channel, &rrep_callbacks);
  //20260311新增：RERR 独立信道（在原 route-discovery 的基础上 +1）
  unicast_open(&c->rerrconn, unicast_channel + 1, &rerr_callbacks);
  //20260316新增：HELLO 独立信道（在 RERR 基础上 +1）
  unicast_open(&c->helloconn, unicast_channel + 2, &hello_callbacks);
  c->cb = callbacks;
  c->orig_seqno = 1; //20260311新增：初始化源序列号（显示打开时）
  c->hello_seqno = 1; //20260316新增：初始化 HELLO 序列号

  //20260316新增：启动 HELLO 周期发包和邻居检查定时器
  hello_schedule_tx(c);
  ctimer_set(&c->hello_check_timer,
             (ROUTE_DISCOVERY_HELLO_INTERVAL_SEC > 0 ? ROUTE_DISCOVERY_HELLO_INTERVAL_SEC : 1) * CLOCK_SECOND,
             hello_check_handler,
             c);
}
/*---------------------------------------------------------------------------*/
void route_discovery_open(struct route_discovery_conn *c,
                          clock_time_t time,
                          uint16_t channels,
                          const struct route_discovery_callbacks *callbacks)
{
  route_discovery_explicit_open(c, time, channels + 0, channels + 1, callbacks);
    c->orig_seqno = 1; //20260311新增：初始化源序列号
}
/*---------------------------------------------------------------------------*/
void route_discovery_close(struct route_discovery_conn *c)
{
  uint8_t i;
  /* 在关闭前清理与该 conn 相关的 noack 表项 */
  route_discovery_clear_all(c);
  //20260316新增：关闭前清理 HELLO 邻居状态与链路事件去抖缓存
  hello_neighbor_clear_all_for_conn(c);
  link_event_guard_clear_all_for_conn(c);
  //20260312新增：关闭时清理该 conn 的全部并发发现会话
  rd_session_stop_all(c);
  //20260316新增：停止 HELLO 定时器
  ctimer_stop(&c->hello_tx_timer);
  ctimer_stop(&c->hello_check_timer);
  //20260312新增：关闭时清理该 conn 的全部延迟RREP条目
  for (i = 0; i < ROUTE_DISCOVERY_ENTRIES; i++) {
    if (deferred_rrep[i].in_use && deferred_rrep[i].c == c) {
      ctimer_stop(&deferred_rrep[i].timer);
      deferred_rrep[i].in_use = 0;
      deferred_rrep[i].c = NULL;
      deferred_rrep[i].ts = 0;
      linkaddr_copy(&deferred_rrep[i].route_to, &linkaddr_null);
      linkaddr_copy(&deferred_rrep[i].msg_dest, &linkaddr_null);
      linkaddr_copy(&deferred_rrep[i].msg_originator, &linkaddr_null);
    }
  }
  unicast_close(&c->helloconn);
  unicast_close(&c->rerrconn);
  unicast_close(&c->rrepconn);
  netflood_close(&c->rreqconn);
}
/*---------------------------------------------------------------------------*/
static void
timeout_handler(void *ptr)
{
  struct rd_pending_session *s = (struct rd_pending_session *)ptr;
  struct route_discovery_conn *c;
  linkaddr_t dest;

  if (s == NULL || !s->in_use || s->c == NULL)
  {
    return;
  }
  c = s->c;
  linkaddr_copy(&dest, &s->dest);

  PRINTF("route_discovery: timeout, timed out\r\n");
  //20260312新增：仅清理该目的会话，避免影响其它并发 discovery
  rd_session_stop(c, &dest);
  route_discovery_clear_noack(c, &dest);
  if (c->cb->timedout)
  {
    c->cb->timedout(c); // 调用的是route_discovery_conn的回调函数
  }
}
/*---------------------------------------------------------------------------*/
int route_discovery_discover(struct route_discovery_conn *c, const linkaddr_t *addr,
                             clock_time_t timeout)
{
  int idx;
  clock_time_t jitter_ticks = 0;

  //20260312新增：同一 conn+dest 已有发现会话时，拒绝重复发起
  if (rd_session_find(c, addr) >= 0)
  {
    PRINTF("route_discovery_send: ignoring duplicate pending request for %d.%d\r\n",
           addr->u8[0], addr->u8[1]);
    return 0;
  }

  idx = rd_session_alloc(c, addr);
  if (idx < 0)
  {
    PRINTF("route_discovery_send: no free pending session slot\r\n");
    return 0;
  }

  PRINTF("route_discovery_send: sending route request\r\n");
  rd_sessions[idx].timeout_ticks = timeout;

  //20260312新增：RREQ 发起侧非阻塞 jitter（避免多源同步发起冲突）
  if (ROUTE_DISCOVERY_RREQ_JITTER_MAX_MS > 0) {
    jitter_ticks = (clock_time_t)((random_rand() % ROUTE_DISCOVERY_RREQ_JITTER_MAX_MS) * CLOCK_SECOND / 1000);
  }
  if (jitter_ticks < 1) {
    jitter_ticks = 1;
  }
  ctimer_set(&rd_sessions[idx].send_t, jitter_ticks, deferred_send_rreq, &rd_sessions[idx]);
  return 1;
}
/*---------------------------------------------------------------------------*/
/** @} */
