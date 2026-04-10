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
 *         A mesh routing protocol
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup rimemesh
 * @{
 */

#include "contiki.h"
#include "rime.h"
#include "route.h"
#include "mesh.h"

#include <stddef.h> /* For offsetof */

// rreq的超时时间
#define PACKET_TIMEOUT (CLOCK_SECOND * 40)
//在这里定义接收到rrep后等待其他rrep的窗口时间,单位是秒
#define RREP_WAITING_WINDOW 5

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

//20260304 新增并发pending中转处理逻辑
#define MESH_PENDING_TABLE_SIZE 16
#define MESH_DEST_TABLE_SIZE 16
//20260312新增：snapshot表按(conn,dest)隔离，支持多目的并发暂存
#define MESH_SNAPSHOT_TABLE_SIZE 16
//20260312新增：RREP等待窗口按(conn,dest)隔离，支持并发路由发现
#define MESH_RREP_WAIT_TABLE_SIZE 16
struct mesh_pending_entry {
  uint8_t in_use;
  struct mesh_conn *c;
  struct queuebuf *qb;
  linkaddr_t dest;
  uint32_t ts; //20260312新增：用于最老项淘汰
  struct ctimer timeout;
};
static struct mesh_pending_entry mesh_pending[MESH_PENDING_TABLE_SIZE];
struct mesh_dest_status {
  linkaddr_t dest;
  uint8_t scheduled; /* 1 if a packet to this dest is currently scheduled/sent */
  uint32_t ts;       /* 20260312新增：用于最老项淘汰 */
};
static struct mesh_dest_status mesh_dest_table[MESH_DEST_TABLE_SIZE];
//20260312新增：每个(conn,dest)独立RREP等待会话，替代全局first_found_flag/rrep_waiting/rrep_info_temp
struct mesh_rrep_wait_entry {
  uint8_t in_use;
  struct mesh_conn *c;
  linkaddr_t dest;
  uint32_t ts;
  struct ctimer t;
};
static struct mesh_rrep_wait_entry mesh_rrep_wait_table[MESH_RREP_WAIT_TABLE_SIZE];

//20260312新增：查找指定(conn,dest)的RREP等待会话
static int mesh_rrep_wait_find(struct mesh_conn *c, const linkaddr_t *dest) {
  int i;
  if (c == NULL || dest == NULL) {
    return -1;
  }
  for (i = 0; i < MESH_RREP_WAIT_TABLE_SIZE; i++) {
    if (mesh_rrep_wait_table[i].in_use &&
        mesh_rrep_wait_table[i].c == c &&
        linkaddr_cmp(&mesh_rrep_wait_table[i].dest, dest)) {
      return i;
    }
  }
  return -1;
}

//20260312新增：按槽位清理RREP等待会话
static void mesh_rrep_wait_clear_by_index(int idx) {
  if (idx < 0 || idx >= MESH_RREP_WAIT_TABLE_SIZE) {
    return;
  }
  ctimer_stop(&mesh_rrep_wait_table[idx].t);
  mesh_rrep_wait_table[idx].in_use = 0;
  mesh_rrep_wait_table[idx].c = NULL;
  mesh_rrep_wait_table[idx].ts = 0;
  linkaddr_copy(&mesh_rrep_wait_table[idx].dest, &linkaddr_null);
}

//20260312新增：分配RREP等待会话槽位（空槽优先，满时淘汰最老）
static int mesh_rrep_wait_alloc_slot(void) {
  int i;
  int free_idx = -1;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  for (i = 0; i < MESH_RREP_WAIT_TABLE_SIZE; i++) {
    if (!mesh_rrep_wait_table[i].in_use) {
      free_idx = i;
      break;
    }
    if (oldest_ts == 0 || mesh_rrep_wait_table[i].ts < oldest_ts) {
      oldest_ts = mesh_rrep_wait_table[i].ts;
      oldest_idx = i;
    }
  }
  if (free_idx >= 0) {
    return free_idx;
  }
  mesh_rrep_wait_clear_by_index(oldest_idx);
  return oldest_idx;
}

//20260312新增：清理指定(conn,dest)的RREP等待会话
static void mesh_rrep_wait_clear(struct mesh_conn *c, const linkaddr_t *dest) {
  int idx = mesh_rrep_wait_find(c, dest);
  if (idx >= 0) {
    mesh_rrep_wait_clear_by_index(idx);
  }
}

//20260312新增：关闭mesh conn时清理该conn全部RREP等待会话
static void mesh_rrep_wait_clear_all_for_conn(struct mesh_conn *c) {
  int i;
  if (c == NULL) {
    return;
  }
  for (i = 0; i < MESH_RREP_WAIT_TABLE_SIZE; i++) {
    if (mesh_rrep_wait_table[i].in_use && mesh_rrep_wait_table[i].c == c) {
      mesh_rrep_wait_clear_by_index(i);
    }
  }
}
void mesh_dest_set_scheduled(const linkaddr_t *dest) {
  uint8_t i;
  uint8_t oldest_idx = 0;
  uint32_t oldest_ts = 0;
  uint32_t now = (uint32_t)clock_seconds();
  for (i = 0; i < MESH_DEST_TABLE_SIZE; i++) {
    if (mesh_dest_table[i].dest.u16 == dest->u16) 
    { 
      mesh_dest_table[i].scheduled = 1; 
      mesh_dest_table[i].ts = now;
      return; 
    }
  }
  for (i = 0; i < MESH_DEST_TABLE_SIZE; i++) {
    if (mesh_dest_table[i].dest.u16 == 0) 
    { 
      mesh_dest_table[i].dest = *dest; 
      mesh_dest_table[i].scheduled = 1; 
      mesh_dest_table[i].ts = now;
      return; 
    }
    if (oldest_ts == 0 || mesh_dest_table[i].ts < oldest_ts) {
      oldest_ts = mesh_dest_table[i].ts;
      oldest_idx = i;
    }
  }
  //20260312新增：表满时淘汰最老项，避免固定覆盖槽0
  mesh_dest_table[oldest_idx].dest = *dest;
  mesh_dest_table[oldest_idx].scheduled = 1;
  mesh_dest_table[oldest_idx].ts = now;
}
static void mesh_dest_clear_scheduled(const linkaddr_t *dest) {
  uint8_t i;
  for (i = 0; i < MESH_DEST_TABLE_SIZE; i++) 
  {
    if (mesh_dest_table[i].dest.u16 == dest->u16)
    { 
      mesh_dest_table[i].scheduled = 0; 
      mesh_dest_table[i].dest.u16 = 0; 
      mesh_dest_table[i].ts = 0;
      return; 
    }
  }
}
uint8_t mesh_dest_is_scheduled(const linkaddr_t *dest) {
  uint8_t i;
  for (i = 0; i < MESH_DEST_TABLE_SIZE; i++) {
    if (mesh_dest_table[i].dest.u16 == dest->u16 && mesh_dest_table[i].scheduled) return 1;
  }
  return 0;
}
/* pending helpers */
static int mesh_pending_find_free(void) {
  int i;
  for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++) if (!mesh_pending[i].in_use) return i;
  return -1;
}
static int mesh_pending_find_oldest(void) {
  int i;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++) {
    if (!mesh_pending[i].in_use) continue;
    if (oldest_ts == 0 || mesh_pending[i].ts < oldest_ts) {
      oldest_ts = mesh_pending[i].ts;
      oldest_idx = i;
    }
  }
  return oldest_idx;
}
static void mesh_pending_free_entry(int idx) {
  if (idx < 0 || idx >= MESH_PENDING_TABLE_SIZE) return;
  if (mesh_pending[idx].qb) { queuebuf_free(mesh_pending[idx].qb); mesh_pending[idx].qb = NULL; }
  mesh_pending[idx].in_use = 0;
  linkaddr_copy(&mesh_pending[idx].dest, &linkaddr_null);
  mesh_pending[idx].c = NULL;
  mesh_pending[idx].ts = 0;
  ctimer_stop(&mesh_pending[idx].timeout);
}
static void mesh_pending_timeout(void *ptr) {
  int idx = (int)(intptr_t)ptr;
  if (idx < 0 || idx >= MESH_PENDING_TABLE_SIZE) return;
  if (!mesh_pending[idx].in_use) return;
  if (mesh_pending[idx].c && mesh_pending[idx].c->cb && mesh_pending[idx].c->cb->timedout)
    mesh_pending[idx].c->cb->timedout(mesh_pending[idx].c);
  mesh_pending_free_entry(idx);
}
int mesh_pending_add(struct mesh_conn *c, struct queuebuf *qb, const linkaddr_t *dest) {
  int idx = mesh_pending_find_free();
  if (idx < 0) {
    //20260312新增：表满时淘汰最老 pending 项，避免固定覆盖槽0
    idx = mesh_pending_find_oldest();
    mesh_pending_free_entry(idx);
  }
  mesh_pending[idx].in_use = 1;
  mesh_pending[idx].c = c;
  mesh_pending[idx].qb = qb;
  linkaddr_copy(&mesh_pending[idx].dest, dest);
  mesh_pending[idx].ts = (uint32_t)clock_seconds();
  ctimer_set(&mesh_pending[idx].timeout, 4*PACKET_TIMEOUT, mesh_pending_timeout, (void*)(intptr_t)idx);
  return idx;
}
/* schedule one pending entry (restore packetbuf and send using fresh route lookup) */
static void mesh_pending_schedule_entry(int idx) {
  struct route_entry *rt;
  struct mesh_pending_entry *e = &mesh_pending[idx];
  if (idx < 0 || idx >= MESH_PENDING_TABLE_SIZE) return;
  if (!mesh_pending[idx].in_use) return;

  /* restore packetbuf from queuebuf */
  queuebuf_to_packetbuf(e->qb);
  queuebuf_free(e->qb);
  e->qb = NULL;

  /* mark dest as scheduled */
  mesh_dest_set_scheduled(&e->dest);
  /* clear entry early to avoid reentrancy issues while sending */
  e->in_use = 0;
  ctimer_stop(&e->timeout);

  rt = route_lookup(&e->dest);
  if (rt != NULL) {
    packetbuf_set_addr(PACKETBUF_ADDR_RECEIVER, &e->dest);
    packetbuf_set_addr(PACKETBUF_ADDR_ERECEIVER, &rt->nexthop);
    packetbuf_set_addr(PACKETBUF_ADDR_SENDER, &linkaddr_node_addr);
    PRINTF("mesh_pending: schedule send to %d.%d via %d.%d\r\n",
           e->dest.u8[0], e->dest.u8[1], rt->nexthop.u8[0], rt->nexthop.u8[1]);
    multihop_resend(&e->c->multihop, &rt->nexthop);
    if (e->c->cb && e->c->cb->sent) e->c->cb->sent(e->c);
  } else {
    /* trigger discovery if route lost */
    route_discovery_discover(&e->c->route_discovery_conn, &e->dest, PACKET_TIMEOUT);
  }
}
/* find and schedule the first queued pending for dest (called after MAC_TX_OK) */
static void mesh_pending_schedule_next_for_dest(const linkaddr_t *dest) {
  int i;
  for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++) {
    if (mesh_pending[i].in_use && linkaddr_cmp(dest, &mesh_pending[i].dest)) {
      mesh_pending_schedule_entry(i);
      return; /* schedule only one next */
    }
  }
}
/* cancel queued pending entries for dest (called when NOACK triggers discovery) */
static void mesh_cancel_pending_for_dest(const linkaddr_t *dest) {
  int i;
  for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++) {
    if (mesh_pending[i].in_use && linkaddr_cmp(dest, &mesh_pending[i].dest)) {
      /* free queuebuf and notify upper layer if needed */
      if (mesh_pending[i].c && mesh_pending[i].c->cb && mesh_pending[i].c->cb->timedout)
        mesh_pending[i].c->cb->timedout(mesh_pending[i].c);
      mesh_pending_free_entry(i);
    }
  }
}

//2025/12/23 新增收到noack回调之后的相关处理参量及函数定义
/* 配置：route_discovery 后允许的最大重试次数（对每个目的） */
#ifndef MESH_ROUTE_DISCOVERY_RETRY_LIMIT
#define MESH_ROUTE_DISCOVERY_RETRY_LIMIT 1
#endif
/* retry 表容量（并发 pending 目的数） */
#define MESH_RETRY_TABLE_SIZE 16

static struct {
  linkaddr_t dest;
  uint8_t attempts;
  uint32_t ts; //20260312新增：用于最老项淘汰
} mesh_retry_table[MESH_RETRY_TABLE_SIZE];

static int mesh_retry_find_index(const linkaddr_t *a) {
  u8 i;
  for (i = 0; i < MESH_RETRY_TABLE_SIZE; i++) {
    if (mesh_retry_table[i].dest.u16 != 0 && mesh_retry_table[i].dest.u16 == a->u16) 
    return i;
  }
  return -1;
}
static void mesh_retry_reset(const linkaddr_t *a) {
  int i = mesh_retry_find_index(a);
  if (i >= 0) 
  { 
    mesh_retry_table[i].dest.u16 = 0; mesh_retry_table[i].attempts = 0; mesh_retry_table[i].ts = 0;
  }
}
static uint8_t mesh_retry_get(const linkaddr_t *a) {
  int i = mesh_retry_find_index(a);
  return i >= 0 ? mesh_retry_table[i].attempts : 0;
}
static void mesh_retry_inc(const linkaddr_t *a) {
  int i = mesh_retry_find_index(a);
  int j;
  uint32_t now = (uint32_t)clock_seconds();
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  if (i >= 0) { if (mesh_retry_table[i].attempts < 255) mesh_retry_table[i].attempts++; mesh_retry_table[i].ts = now; return; }
  for (j = 0; j < MESH_RETRY_TABLE_SIZE; j++) {
    if (mesh_retry_table[j].dest.u16 == 0) { mesh_retry_table[j].dest = *a; mesh_retry_table[j].attempts = 1; mesh_retry_table[j].ts = now; return; }
    if (oldest_ts == 0 || mesh_retry_table[j].ts < oldest_ts) {
      oldest_ts = mesh_retry_table[j].ts;
      oldest_idx = j;
    }
  }
  //20260312新增：表满时淘汰最老项，避免固定覆盖槽0
  mesh_retry_table[oldest_idx].dest = *a;
  mesh_retry_table[oldest_idx].attempts = 1;
  mesh_retry_table[oldest_idx].ts = now;
}

// 2026/01/22 新增 mesh 快照：使用 queuebuf 保存完整 packetbuf（包含 addr/attr）
//20260312新增：改为snapshot表，避免不同目的/不同conn并发时相互覆盖
struct mesh_snapshot_entry {
  uint8_t in_use;
  struct mesh_conn *c;
  struct queuebuf *qb;
  linkaddr_t dest;
  uint32_t ts;
};
static struct mesh_snapshot_entry mesh_snapshot_table[MESH_SNAPSHOT_TABLE_SIZE];

//20260312新增：查找指定(conn,dest)的snapshot
static int
mesh_snapshot_find(struct mesh_conn *c, const linkaddr_t *dest)
{
  int i;
  if (c == NULL || dest == NULL) {
    return -1;
  }
  for (i = 0; i < MESH_SNAPSHOT_TABLE_SIZE; i++) {
    if (mesh_snapshot_table[i].in_use &&
        mesh_snapshot_table[i].c == c &&
        linkaddr_cmp(&mesh_snapshot_table[i].dest, dest)) {
      return i;
    }
  }
  return -1;
}

//20260312新增：分配snapshot槽位（空槽优先，满时淘汰最老）
static int
mesh_snapshot_alloc_slot(void)
{
  int i;
  int free_idx = -1;
  int oldest_idx = 0;
  uint32_t oldest_ts = 0;
  for (i = 0; i < MESH_SNAPSHOT_TABLE_SIZE; i++) {
    if (!mesh_snapshot_table[i].in_use) {
      free_idx = i;
      break;
    }
    if (oldest_ts == 0 || mesh_snapshot_table[i].ts < oldest_ts) {
      oldest_ts = mesh_snapshot_table[i].ts;
      oldest_idx = i;
    }
  }
  if (free_idx >= 0) {
    return free_idx;
  }
  if (mesh_snapshot_table[oldest_idx].qb) {
    queuebuf_free(mesh_snapshot_table[oldest_idx].qb);
    mesh_snapshot_table[oldest_idx].qb = NULL;
  }
  mesh_snapshot_table[oldest_idx].in_use = 0;
  mesh_snapshot_table[oldest_idx].c = NULL;
  mesh_snapshot_table[oldest_idx].ts = 0;
  linkaddr_copy(&mesh_snapshot_table[oldest_idx].dest, &linkaddr_null);
  return oldest_idx;
}

void
mesh_snapshot_save(struct mesh_conn *c, const linkaddr_t *to)
{
  int idx;
  struct queuebuf *qb;

  if (c == NULL || to == NULL) {
    return;
  }

  qb = queuebuf_new_from_packetbuf();
  if (qb == NULL) {
    return;
  }

  idx = mesh_snapshot_find(c, to);
  if (idx < 0) {
    idx = mesh_snapshot_alloc_slot();
  }

  if (mesh_snapshot_table[idx].qb) {
    queuebuf_free(mesh_snapshot_table[idx].qb);
  }
  mesh_snapshot_table[idx].in_use = 1;
  mesh_snapshot_table[idx].c = c;
  mesh_snapshot_table[idx].qb = qb;
  mesh_snapshot_table[idx].ts = (uint32_t)clock_seconds();
  linkaddr_copy(&mesh_snapshot_table[idx].dest, to);
}

//20260312新增：判断指定(conn,dest)是否存在snapshot
static uint8_t
mesh_snapshot_exists(struct mesh_conn *c, const linkaddr_t *dest)
{
  return (mesh_snapshot_find(c, dest) >= 0) ? 1 : 0;
}

//20260312新增：恢复指定(conn,dest)的snapshot到packetbuf
static uint8_t
mesh_snapshot_restore_to_packetbuf(struct mesh_conn *c, const linkaddr_t *dest)
{
  int idx = mesh_snapshot_find(c, dest);
  if (idx < 0 || mesh_snapshot_table[idx].qb == NULL) {
    return 0;
  }
  queuebuf_to_packetbuf(mesh_snapshot_table[idx].qb);
  mesh_snapshot_table[idx].ts = (uint32_t)clock_seconds();
  return 1;
}

//20260312新增：清理指定(conn,dest)的snapshot
static void
mesh_snapshot_clear(struct mesh_conn *c, const linkaddr_t *dest)
{
  int idx = mesh_snapshot_find(c, dest);
  if (idx < 0) {
    return;
  }
  if (mesh_snapshot_table[idx].qb) {
    queuebuf_free(mesh_snapshot_table[idx].qb);
    mesh_snapshot_table[idx].qb = NULL;
  }
  mesh_snapshot_table[idx].in_use = 0;
  mesh_snapshot_table[idx].c = NULL;
  mesh_snapshot_table[idx].ts = 0;
  linkaddr_copy(&mesh_snapshot_table[idx].dest, &linkaddr_null);
}

//20260312新增：关闭mesh conn时清理该conn全部snapshot
static void
mesh_snapshot_clear_all_for_conn(struct mesh_conn *c)
{
  int i;
  if (c == NULL) {
    return;
  }
  for (i = 0; i < MESH_SNAPSHOT_TABLE_SIZE; i++) {
    if (mesh_snapshot_table[i].in_use && mesh_snapshot_table[i].c == c) {
      if (mesh_snapshot_table[i].qb) {
        queuebuf_free(mesh_snapshot_table[i].qb);
        mesh_snapshot_table[i].qb = NULL;
      }
      mesh_snapshot_table[i].in_use = 0;
      mesh_snapshot_table[i].c = NULL;
      mesh_snapshot_table[i].ts = 0;
      linkaddr_copy(&mesh_snapshot_table[i].dest, &linkaddr_null);
    }
  }
}

extern linkaddr_t link_root_addr;
extern u8 Chat_Type_Get(void);
extern u8 STA_Abnormal_Get(void);
extern void package_chatack_send(uint8_t *message, uint8_t len, const linkaddr_t *to);
//20260312新增：按(conn,dest)处理drop通知，避免并发目的相互污染
static void mesh_drop_and_notify_dest(struct mesh_conn *c, const linkaddr_t *dest) {
  uint8_t i;
  uint8_t chat_type = Chat_Type_Get();
  linkaddr_t orig_sender, orig_dest;
  linkaddr_t root_addr = link_root_addr;
  uint8_t first_notified = 0;

  //转发帧构造相关变量
  uint8_t *pdata;
  uint8_t plen;
  uint8_t seq, s_id, r_id;
  uint8_t ack[6];

  if (c == NULL || dest == NULL) {
    return;
  }

  PRINTF("mesh: drop and notify dest %d.%d\r\n", dest->u8[0], dest->u8[1]);
  if (mesh_snapshot_exists(c, dest) && mesh_snapshot_restore_to_packetbuf(c, dest))
  {
    if(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER))
    {
      linkaddr_copy(&orig_dest, packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
    }
    if (packetbuf_addr(PACKETBUF_ADDR_ESENDER))
    {
      linkaddr_copy(&orig_sender, packetbuf_addr(PACKETBUF_ADDR_ESENDER));
      if (chat_type == 1) 
      {
        if (dest->u16 != root_addr.u16) 
        {
          if (!first_notified) 
          {
            pdata = packetbuf_dataptr();
            plen = packetbuf_datalen();
            // PRINTF("pdata len=%u: ", plen);
            // for (i = 0; i < plen; i++) 
            // {
            //   PRINTF("%02x ", pdata[i]);
            // }
            PRINTF("\r\n");
            if (pdata && plen >= 6) 
            {
              seq = pdata[3];
              s_id = pdata[4];
              r_id = pdata[5];
              ack[0] = seq;
              ack[1] = s_id;             
              ack[2] = r_id;
              ack[3] = STA_Abnormal_Get();
              ack[4] = orig_dest.u8[0];
              ack[5] = orig_dest.u8[1];

              package_chatack_send(ack, 6, &orig_sender);
              PRINTF("mesh: (snapshot) notify src %d.%d seq=%u S_ID=%u R_ID=%u STA=ROUTE_ABNORMAL\r\n",
                    orig_sender.u8[0], orig_sender.u8[1], seq, s_id, r_id);
            }
            first_notified = 1;                
          }
        }
      }
    }
  }
  else
  {
    PRINTF("mesh: no snapshot for dest %d.%d\r\n", dest->u8[0], dest->u8[1]);
  }

  for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++) {
    struct mesh_pending_entry *e = &mesh_pending[i];
    if (!mesh_pending[i].in_use) continue;
    if (!linkaddr_cmp(dest, &mesh_pending[i].dest)) continue;
    if(e->qb) {
      /* 恢复以读取 ESENDER（注意会覆盖全局 packetbuf） */
      queuebuf_to_packetbuf(e->qb);
      /* 读取 ESENDER（若未设置则跳过反馈） */
      if (packetbuf_addr(PACKETBUF_ADDR_ESENDER)) {
        linkaddr_copy(&orig_sender, packetbuf_addr(PACKETBUF_ADDR_ESENDER));
        if(chat_type == 1) {
          if(e->dest.u16 != root_addr.u16) {
            /* 发送反馈给原始发送者，通知该 dest 无法到达 */   //!20260305待重点修改
            /* 对于第一个匹配项，解析 seq/S_ID/R_ID 并发送一次反馈；其余项仅丢弃 */
            if(!first_notified) {
              pdata = (uint8_t *)packetbuf_dataptr();
              plen = packetbuf_datalen();
              if(pdata && plen >= 6) {
                seq = pdata[3];
                s_id = pdata[4];
                r_id = pdata[5];
                ack[0] = seq;
                ack[1] = s_id;
                ack[2] = r_id;
                ack[3] = STA_Abnormal_Get();
                ack[4] = orig_dest.u8[0];
                ack[5] = orig_dest.u8[1];

                /* 发送回原始发送者，告知该 dest 路由异常 */
                package_chatack_send(ack, 6, &orig_sender);
                PRINTF("mesh: notify src %d.%d seq=%u S_ID=%u R_ID=%u STA=ROUTE_ABNORMAL\r\n",
                       orig_sender.u8[0], orig_sender.u8[1], seq, s_id, r_id);                
              }
              else 
              {
                /* 若没有足够数据则 fallback：通知上层 timedout（保留原行为） */
                if (e->c && e->c->cb && e->c->cb->timedout) {
                  e->c->cb->timedout(e->c);
                }          
              }
              first_notified = 1;
            }
          }
          else {
            /* 目的地址为网关：不反馈，直接丢弃 */
            if (e->c && e->c->cb && e->c->cb->timedout) {
            e->c->cb->timedout(e->c);
            }   
          }
        }
        else {
            /* CHAT_RELIABLE 未启用：不反馈 */
            if (e->c && e->c->cb && e->c->cb->timedout) {
            e->c->cb->timedout(e->c);
            }              
        }
      }
      else {
        /* 无 ESENDER：尝试调用上层 timedout 作为 fallback 通知 */
        if (e->c && e->c->cb && e->c->cb->timedout) {
          e->c->cb->timedout(e->c);    
        }    
      }
    }
    else {
      /* 没有 queuebuf 时也可直接通知上层 */
      if (e->c && e->c->cb && e->c->cb->timedout) {
        e->c->cb->timedout(e->c);
      }
    }
    /* 最后释放该 pending entry */
    mesh_pending_free_entry(i);
  }
  //20260312新增：仅清理当前(conn,dest)的snapshot
  mesh_snapshot_clear(c, dest);
}

static void mesh_noroute_notify_dest(const linkaddr_t *dest, struct mesh_conn *c)
{
  uint8_t i;
  uint8_t chat_type = Chat_Type_Get();
  linkaddr_t orig_sender, orig_dest;
  linkaddr_t root_addr = link_root_addr;
  uint8_t *pdata;
  uint8_t plen;
  uint8_t seq, s_id, r_id;
  uint8_t ack[6];

  if (mesh_snapshot_exists(c, dest))
  {
    mesh_drop_and_notify_dest(c, dest);
  }
  else
  {
    if(c -> queued_data != NULL && linkaddr_cmp(&c->queued_data_dest, dest))
    {
      queuebuf_to_packetbuf(c->queued_data);
      if (packetbuf_addr(PACKETBUF_ADDR_ERECEIVER))
      {
        linkaddr_copy(&orig_dest, packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
      }
      if (packetbuf_addr(PACKETBUF_ADDR_ESENDER)) 
      {
        linkaddr_copy(&orig_sender, packetbuf_addr(PACKETBUF_ADDR_ESENDER));
        if (chat_type == 1 && orig_dest.u16 != root_addr.u16) 
        {
          pdata = packetbuf_dataptr();
          plen = packetbuf_datalen();
          if (pdata && plen >= 6) 
          {
            seq = pdata[3]; 
            s_id = pdata[4]; 
            r_id = pdata[5];
            ack[0]=seq; 
            ack[1]=s_id; 
            ack[2]=r_id; 
            ack[3]=STA_Abnormal_Get();
            ack[4]=orig_dest.u8[0]; 
            ack[5]=orig_dest.u8[1];
            package_chatack_send(ack, 6, &orig_sender);
            PRINTF("mesh_notify: (queued_data) notify src %d.%d seq=%u S_ID=%u R_ID=%u STA=ROUTE_ABNORMAL\r\n",
                  orig_sender.u8[0], orig_sender.u8[1], seq, s_id, r_id);
          }
        }
      }      
    }
    for (i = 0; i < MESH_PENDING_TABLE_SIZE; i++)
    {
      if (!mesh_pending[i].in_use) continue;
      if (!linkaddr_cmp(dest, &mesh_pending[i].dest)) continue;
      /* 最后释放该 pending entry */
      mesh_pending_free_entry(i);
    }
  }
}


// 2023/09/28增加一个sent回调函数,之前mesh的回调是在mesh_send之后回调的，其他的是在调用完底层发送函数后逐层回调回来的，修改成一致的
// 20240409 根据multihop_callback函数的形式添加两个参数int status, int num_tx
// 其中status参数是用来标识mac层回传的传输状态的，比如MAC_TX_NOACK
void data_packet_sent(struct multihop_conn *multihop, int status, int num_tx)
{
  struct route_entry *rt;
  linkaddr_t receiver;
  linkaddr_t failed_nexthop;
  linkaddr_t alive_nexthop;
  uint8_t attempts;
  struct mesh_conn *c = (struct mesh_conn *)((char *)multihop - offsetof(struct mesh_conn, multihop));
  //20240409 如果状态是本次发送没有ack的话则对route做主动衰减
  if(status == MAC_TX_NOACK)
  {
    linkaddr_copy(&receiver, packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
    if(packetbuf_addr(PACKETBUF_ADDR_RECEIVER) != NULL) {
      linkaddr_copy(&failed_nexthop, packetbuf_addr(PACKETBUF_ADDR_RECEIVER));
    } else {
      rt = route_lookup(&receiver);
      if(rt != NULL) {
        linkaddr_copy(&failed_nexthop, &rt->nexthop);
      } else {
        linkaddr_copy(&failed_nexthop, &linkaddr_null);
      }
    }

    //20260316新增：NOACK 统一走链路事件入口（含去抖），避免与 HELLO 超时重复触发
    //20260311新增：按失效下一跳触发链路失效与RERR传播（AODV维护）
    if(!linkaddr_cmp(&failed_nexthop, &linkaddr_null)) {
      route_discovery_handle_link_event(&c->route_discovery_conn,
                                        ROUTE_DISCOVERY_LINK_EVENT_NOACK,
                                        &failed_nexthop,
                                        &receiver);
    }

    rt = route_lookup(&receiver);
    PRINTF("Route Decay!\r\n");
    if(rt) 
    {
      route_decay(rt);
    }
    /* 增加 attempt */
    mesh_retry_inc(&receiver);
    PRINTF("Attempt inc !\r\n");
    attempts = mesh_retry_get(&receiver);
    PRINTF("Current attempts for %d.%d: %d\r\n", receiver.u8[0], receiver.u8[1], attempts);
    if (attempts > MESH_ROUTE_DISCOVERY_RETRY_LIMIT) 
    {
      /* 最终失败 */
      PRINTF("mesh: FINAL FAIL to %d.%d after %d attempts\r\n", receiver.u8[0], receiver.u8[1], attempts);
      mesh_retry_reset(&receiver);

      /* 丢弃并通知 pending / snapshot / queued_data */
      mesh_drop_and_notify_dest(c, &receiver);
      // /* 清理 snapshot */
      // mesh_snapshot_clear();      

      if (c->queued_data) 
      { 
        queuebuf_free(c->queued_data); 
        c->queued_data = NULL; 
      }

      /* 清除该 dest 的 scheduled 标记，允许后续新数据（若有）进入 */      
      mesh_dest_clear_scheduled(&receiver);

      return;
    }

    // /* 当 NOACK 发生时，取消该 dest 的其它 queued 条目（业务要求） */
    // mesh_cancel_pending_for_dest(&receiver);
    // /* 可选：清除 dest 的 scheduled 标记（如果你希望 block 直到 route discovery 完成） */
    // mesh_dest_clear_scheduled(&receiver);

    //20260312新增：优先使用该(conn,dest)专属snapshot作为待发数据
    if (mesh_snapshot_exists(c, &receiver))
    {
      /* 保存目标以便后续 restore 时匹配（保持原有 queued_data_dest 语义） */
      linkaddr_copy(&c->queued_data_dest, &receiver);
      /* 标记为 noack 发起的 discovery */
      route_discovery_mark_noack(&c->route_discovery_conn, &receiver);
      route_discovery_discover(&c->route_discovery_conn, &receiver, PACKET_TIMEOUT);
      return;
    }
    /* 回退到原始 queuebuf 逻辑（如果没有 snapshot） */
    if (c->queued_data)
    {
      queuebuf_free(c->queued_data);
    }
    c->queued_data = queuebuf_new_from_packetbuf();
    linkaddr_copy(&c->queued_data_dest, &receiver);
    return;
  }
  else if(status==MAC_TX_OK)
  {
    linkaddr_copy(&receiver, packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
    rt = route_lookup(&receiver);
    if (rt)
    {
      route_refresh(rt);
    }
    mesh_retry_reset(&receiver);
    //20260312新增：仅清理当前(conn,dest)对应snapshot
    mesh_snapshot_clear(c, &receiver);
    if (c->queued_data) 
    { 
      queuebuf_free(c->queued_data); 
      c->queued_data = NULL; 
    }

    //20260316新增：发送成功后上报下一跳链路存活，帮助 HELLO 邻居状态快速收敛
    if(packetbuf_addr(PACKETBUF_ADDR_RECEIVER) != NULL) {
      linkaddr_copy(&alive_nexthop, packetbuf_addr(PACKETBUF_ADDR_RECEIVER));
      route_discovery_report_link_alive(&c->route_discovery_conn, &alive_nexthop);
    } else if (rt != NULL) {
      route_discovery_report_link_alive(&c->route_discovery_conn, &rt->nexthop);
    }
  }
  if (c->cb->sent != NULL)  //mesh回调
  {
    c->cb->sent(c);
  }
  /* 发送成功：允许该 dest 的下一个 pending 开始发送 */
  mesh_dest_clear_scheduled(&receiver);
  PRINTF("mesh: begin schedule next for %d.%d\r\n", receiver.u8[0], receiver.u8[1]);
  mesh_pending_schedule_next_for_dest(&receiver);
}
/*---------------------------------------------------------------------------*/
static void
data_packet_received(struct multihop_conn *multihop,
                     const linkaddr_t *from,
                     const linkaddr_t *prevhop, uint8_t hops)
{
  struct mesh_conn *c = (struct mesh_conn *)((char *)multihop - offsetof(struct mesh_conn, multihop));

  struct route_entry *rt;

  /* Refresh the route when we hear a packet from a neighbor. */
  rt = route_lookup(from);
  if (rt != NULL)
  {
    route_refresh(rt);
  }

  //20260316新增：收到来自邻居的数据也视作链路存活
  route_discovery_report_link_alive(&c->route_discovery_conn, from);

  if (c->cb->recv)
  {
    c->cb->recv(c, from, hops);
  }
}
/*---------------------------------------------------------------------------*/
static linkaddr_t *
data_packet_forward(struct multihop_conn *multihop,
                    const linkaddr_t *originator,
                    const linkaddr_t *dest,
                    const linkaddr_t *prevhop, uint8_t hops)
{
  struct route_entry *rt;
  struct mesh_conn *c = (struct mesh_conn *)((char *)multihop - offsetof(struct mesh_conn, multihop));

  rt = route_lookup(dest);

  /* 新增：保存触发 discovery 的 prevhop，供route_discovery使用 */
  if (prevhop) {
    linkaddr_copy(&c->queued_data_prevhop, prevhop);
  } else {
    linkaddr_copy(&c->queued_data_prevhop, &linkaddr_null);
  }

  if (rt == NULL){
    //20260312新增：即使当前无路由，也记录前驱，便于后续链路失效时RERR能回溯到上游
    if (prevhop != NULL && !linkaddr_cmp(prevhop, &linkaddr_null)) {
      route_add_precursor(dest, prevhop);
    }

    /* 若目标 dest 上已有 scheduled，则把当前包入 pending，并返回不立即发送 */
    if(mesh_dest_is_scheduled(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER))) 
    {
      struct queuebuf *qb = queuebuf_new_from_packetbuf();
      if(qb) {
        mesh_pending_add((struct mesh_conn *)((char *)c - offsetof(struct mesh_conn, multihop)), qb,
                          packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));
        PRINTF("data_packet_received: queued pending for dest %d.%d due to existing scheduled\r\n",
                packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[0],
                packetbuf_addr(PACKETBUF_ADDR_ERECEIVER)->u8[1]);
      }
    } 
    else 
    {
      //20240409 如果forward没查找到路由则会存下这个包然后发送一个路由查找
      if (c->queued_data != NULL)
      {
        queuebuf_free(c->queued_data);
      }
      PRINTF("data_packet_forward: queueing data, sending rreq\r\n");
      c->queued_data = queuebuf_new_from_packetbuf();
      linkaddr_copy(&c->queued_data_dest, dest);

      /* 标记 dest 为 scheduled（multihop 已入队 MAC） */
      mesh_dest_set_scheduled(packetbuf_addr(PACKETBUF_ADDR_ERECEIVER));

      route_discovery_discover(&c->route_discovery_conn, dest, PACKET_TIMEOUT);
    }
    
    return NULL;
  }
  else
  {
    //20260311新增：转发路径记录前驱（prevhop 依赖本节点到 dest 的路由）
    if (prevhop != NULL && !linkaddr_cmp(prevhop, &linkaddr_null)) {
      route_add_precursor(dest, prevhop);
    }
    //!20240409 这里不能进行route_refresh因为还不能确定能发送成功，只有received或者sent的时候可以refresh
    //route_refresh(rt);
  }

  return &rt->nexthop;
}
/*---------------------------------------------------------------------------*/
//20260312新增：移除全局单会话，改为mesh_rrep_wait_table并发会话
void deal_with_queued_data(void *ptr) //路由发现后（函数found_route）调用
{
  struct mesh_rrep_wait_entry *e = (struct mesh_rrep_wait_entry *)ptr;
  struct mesh_conn *c;
  const linkaddr_t *dest;
  struct route_entry *rt;
  u8 attempts;

  if (e == NULL || !e->in_use || e->c == NULL) {
    return;
  }

  PRINTF("deal_with_queued_data\r\n");

  c = e->c;
  dest = &e->dest;

  //打印条件比较信息
  PRINTF("dest:%d.%d c->queued_data_dest:%d.%d\r\n", dest->u8[0], dest->u8[1], c->queued_data_dest.u8[0], c->queued_data_dest.u8[1]);

  if (mesh_snapshot_exists(c, dest) && linkaddr_cmp(dest, &c->queued_data_dest))
  {
    if (!mesh_snapshot_restore_to_packetbuf(c, dest)) {
      if (c->cb->timedout) c->cb->timedout(c);
      //20260312新增：在每个返回路径显式清理会话
      mesh_rrep_wait_clear(c, dest);
      return;
    }
    // /* （不要忘了在 restore 后清理 snapshot 标记，避免重复） */
    // mesh_snapshot_clear();

    rt = route_lookup(dest);
    if (rt != NULL)
    {
      /* 检查 retries */
      attempts = mesh_retry_get(dest);
      if (attempts > MESH_ROUTE_DISCOVERY_RETRY_LIMIT)
      {
        PRINTF("mesh: final fail after discovery+retry, attempts=%d\r\n", attempts);
        if (c->queued_data)
        {
          queuebuf_free(c->queued_data);
          c->queued_data = NULL;
        }
        mesh_retry_reset(dest);

        /* 丢弃并通知 pending / snapshot / queued_data */
        mesh_drop_and_notify_dest(c, dest); 
        // /* 清理 snapshot */
        // mesh_snapshot_clear();               

        if (c->cb->timedout != NULL) 
        {
          c->cb->timedout(c);
        }
        /* 清除该 dest 的 scheduled 标记，允许后续新数据（若有）进入 */      
        mesh_dest_clear_scheduled(dest);        
        //20260312新增：在每个返回路径显式清理会话
        mesh_rrep_wait_clear(c, dest);
        return;
      }
      else
      {
        /* 设置下一跳并重发 */
        packetbuf_set_addr(PACKETBUF_ADDR_RECEIVER, &rt->nexthop);
        packetbuf_set_addr(PACKETBUF_ADDR_ERECEIVER, dest);
        packetbuf_set_addr(PACKETBUF_ADDR_SENDER, &linkaddr_node_addr);
        PRINTF("mesh: resending snapshot data to %d.%d via %d.%d\r\n",
               dest->u8[0], dest->u8[1],
               rt->nexthop.u8[0], rt->nexthop.u8[1]);
        multihop_resend(&c->multihop, &rt->nexthop);
        if (c->cb->sent != NULL) 
        {
          c->cb->sent(c);
        }
        //20260312新增：在每个返回路径显式清理会话
        mesh_rrep_wait_clear(c, dest);
        return;
      }
    }
    else
    {
      if (c->cb->timedout) c->cb->timedout(c);
      //20260312新增：在每个返回路径显式清理会话
      mesh_rrep_wait_clear(c, dest);
      return;
    }
  }
  else if(c->queued_data != NULL && linkaddr_cmp(dest, &c->queued_data_dest))  
  {
    queuebuf_to_packetbuf(c->queued_data);
    queuebuf_free(c->queued_data);
    c->queued_data = NULL;

    /* （原来的重发逻辑） */
    rt = route_lookup(dest);
    if (rt != NULL)
    {
      attempts = mesh_retry_get(dest);
      if (attempts > MESH_ROUTE_DISCOVERY_RETRY_LIMIT)
      {
        PRINTF("mesh: final fail after discovery+retry, attempts=%d\r\n", attempts);
        if (c->queued_data) { queuebuf_free(c->queued_data); c->queued_data = NULL; }
        mesh_retry_reset(dest);
        /* 丢弃并通知 pending / snapshot / queued_data */
        mesh_drop_and_notify_dest(c, dest);
        /* 清理 snapshot */
        // mesh_snapshot_clear();                
        if (c->cb->timedout) c->cb->timedout(c);
        /* 清除该 dest 的 scheduled 标记，允许后续新数据（若有）进入 */      
        mesh_dest_clear_scheduled(dest);                
        //20260312新增：在每个返回路径显式清理会话
        mesh_rrep_wait_clear(c, dest);
        return;
      }
      else
      {
        PRINTF("mesh: resending queued data to %d.%d via %d.%d\r\n",
               dest->u8[0], dest->u8[1],
               rt->nexthop.u8[0], rt->nexthop.u8[1]);
        multihop_resend(&c->multihop, &rt->nexthop);
        if (c->cb->sent) c->cb->sent(c);
        //20260312新增：在每个返回路径显式清理会话
        mesh_rrep_wait_clear(c, dest);
        return;
      }
    }
    else
    {
      if (c->cb->timedout) c->cb->timedout(c);
      //20260312新增：在每个返回路径显式清理会话
      mesh_rrep_wait_clear(c, dest);
      return;
    }    
  }
  else
  {
    //2023/11/13 接收到rrep发现新路径后却没有待发送的数据了，发送一个空的用于路由更新包
    packetbuf_clear();
    multihop_send(&c->multihop, dest);
  }

  //20260312新增：处理结束后清理本(conn,dest)等待会话
  mesh_rrep_wait_clear(c, dest);
}
void test(void *ptr)
{
  PRINTF("test\r\n");
}
static void
found_route(struct route_discovery_conn *rdc, const linkaddr_t *dest)
{
  int idx;
  struct mesh_conn *c = (struct mesh_conn *)((char *)rdc - offsetof(struct mesh_conn, route_discovery_conn));

  PRINTF("found_route\r\n");

  //20260312新增：按(conn,dest)并发维护RREP等待窗口，避免全局单timer相互覆盖
  idx = mesh_rrep_wait_find(c, dest);
  if (idx < 0) {
    idx = mesh_rrep_wait_alloc_slot();
  }
  mesh_rrep_wait_table[idx].in_use = 1;
  mesh_rrep_wait_table[idx].c = c;
  linkaddr_copy(&mesh_rrep_wait_table[idx].dest, dest);
  mesh_rrep_wait_table[idx].ts = (uint32_t)clock_seconds();

  ctimer_stop(&mesh_rrep_wait_table[idx].t);
  ctimer_set(&mesh_rrep_wait_table[idx].t,
             RREP_WAITING_WINDOW * CLOCK_SECOND,
             deal_with_queued_data,
             &mesh_rrep_wait_table[idx]);
}
/*---------------------------------------------------------------------------*/
static void
route_timed_out(struct route_discovery_conn *rdc)
{
  struct mesh_conn *c = (struct mesh_conn *)((char *)rdc - offsetof(struct mesh_conn, route_discovery_conn));
  uint8_t attempts;
  linkaddr_t saved_dest = c->queued_data_dest;

  PRINTF("route_timed_out\r\n");

    //20260312新增：按(conn,dest)检查snapshot是否存在
    if (mesh_snapshot_exists(c, &c->queued_data_dest))
  {
      /* 最终失败 */
      PRINTF("mesh: noack route_timed_out\r\n");
      mesh_retry_reset(&c->queued_data_dest);

      /* 丢弃并通知 pending / snapshot / queued_data */
      mesh_drop_and_notify_dest(c, &c->queued_data_dest);
      // /* 清理 snapshot */
      // mesh_snapshot_clear();      

      if (c->queued_data) 
      { 
        queuebuf_free(c->queued_data); 
        c->queued_data = NULL; 
      }

      /* 清除该 dest 的 scheduled 标记，允许后续新数据（若有）进入 */      
        mesh_dest_clear_scheduled(&c->queued_data_dest);

        //20260312新增：超时后清理该(conn,dest)的RREP等待会话
        mesh_rrep_wait_clear(c, &c->queued_data_dest);
  }

  if (c->queued_data != NULL)
  {
    /* 如果存在排队数据，则认为本次 route discovery 未成功，按策略直接丢弃该包并通知上层 */
    attempts = mesh_retry_get(&c->queued_data_dest);
    PRINTF("route_timed_out: dest %d.%d attempts=%d - dropping queued packet and notifying upper layer\r\n",
           c->queued_data_dest.u8[0], c->queued_data_dest.u8[1], attempts);

    mesh_noroute_notify_dest(&c->queued_data_dest, c);  
           
    /* 重置重试计数并释放排队数据，防止后续继续重试 */
    mesh_retry_reset(&c->queued_data_dest);
    queuebuf_free(c->queued_data);
    c->queued_data = NULL;
    linkaddr_copy(&c->queued_data_dest, &linkaddr_null);

    if (c->cb->timedout)
    {
      c->cb->timedout(c);
    }

    /* 解除 scheduled 标记（如果想允许后续恢复） */
    mesh_dest_clear_scheduled(&saved_dest);

    //20260312新增：超时后清理该(conn,dest)的RREP等待会话
    mesh_rrep_wait_clear(c, &saved_dest);

    return;
  }

  /* 没有排队数据的常规超时通知 */
  if (c->cb->timedout)
  {
    c->cb->timedout(c);
  }
}
/*---------------------------------------------------------------------------*/
static const struct multihop_callbacks data_callbacks = {data_packet_received,
                                                         data_packet_forward,
                                                         data_packet_sent};
static const struct route_discovery_callbacks route_discovery_callbacks =
    {found_route, route_timed_out};
/*---------------------------------------------------------------------------*/
void mesh_open(struct mesh_conn *c, uint16_t channels,
               const struct mesh_callbacks *callbacks)
{
  route_init();
  multihop_open(&c->multihop, channels, &data_callbacks);
  route_discovery_open(&c->route_discovery_conn,
                       CLOCK_SECOND * 2,
                       channels + 1,
                       &route_discovery_callbacks);
  c->cb = callbacks;
}
/*---------------------------------------------------------------------------*/
void mesh_close(struct mesh_conn *c)
{
  //20260312新增：关闭时清理该conn全部RREP等待会话，避免并发定时器遗留
  mesh_rrep_wait_clear_all_for_conn(c);
  //20260312新增：关闭时清理该conn全部snapshot，避免并发暂存泄漏
  mesh_snapshot_clear_all_for_conn(c);
  multihop_close(&c->multihop);
  route_discovery_close(&c->route_discovery_conn);
}
/*---------------------------------------------------------------------------*/
int mesh_send(struct mesh_conn *c, const linkaddr_t *to)
{
  int could_send;
  u16 i;

  PRINTF("%d.%d: mesh_send to %d.%d\r\n",
         linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1],
         to->u8[0], to->u8[1]);

  /* Debug: dump packetbuf (hdr ptr) first 32 bytes before any modification */
  PRINTF("DBG SEND-ORIG totlen=%d datalen=%d hdrptr=%p:\n", packetbuf_totlen(), packetbuf_datalen(), packetbuf_hdrptr());
  for(i = 0; i < packetbuf_totlen() && i < 32; i++) {
    PRINTF("%02x ", *((uint8_t *)packetbuf_hdrptr() + i));
  }
  PRINTF("\r\n");

  /* 保存当前 packetbuf payload 的快照
     仅当 ESENDER 尚未设置时，才把本节点写入为 ESENDER（originator）。
     这样避免中继节点在转发/触发路由发现时覆盖真正的源地址。 */
  if(linkaddr_cmp(packetbuf_addr(PACKETBUF_ADDR_ESENDER), &linkaddr_null)) {
    packetbuf_set_addr(PACKETBUF_ADDR_ESENDER, &linkaddr_node_addr);
  }
  //20260312新增：保存到(conn,dest)专属snapshot槽，避免并发目的覆盖
  mesh_snapshot_save(c, to);

  could_send = multihop_send(&c->multihop, to);

  if (!could_send)
  {
    PRINTF("mesh_send: could not send\r\n");
    return 0;
  }
  // mesh的回调是在mesh_send之后回调的，其他的是在调用完底层发送函数后逐层回调回来的
  //  if (c->cb->sent != NULL)
  //  {
  //    c->cb->sent(c);
  //  }
  return 1;
}
/*---------------------------------------------------------------------------*/
int mesh_ready(struct mesh_conn *c)
{
  return (c->queued_data == NULL);
}

/** @} */
