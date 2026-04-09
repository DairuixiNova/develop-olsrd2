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
 *         Rime route table
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

/**
 * \addtogroup rimeroute
 * @{
 */

#include <stdio.h>

#include "list.h"
#include "memb.h"
#include "ctimer.h"
#include "route.h"
#include "contiki-conf.h"

// 路由表的最大条目数
// The maximum number of entries in the routing table
#ifdef ROUTE_CONF_ENTRIES
#define NUM_RT_ENTRIES ROUTE_CONF_ENTRIES
#else /* ROUTE_CONF_ENTRIES */
#define NUM_RT_ENTRIES 100
#endif /* ROUTE_CONF_ENTRIES */

#ifdef ROUTE_CONF_DECAY_THRESHOLD
#define DECAY_THRESHOLD ROUTE_CONF_DECAY_THRESHOLD
#else /* ROUTE_CONF_DECAY_THRESHOLD */
#define DECAY_THRESHOLD 2 //!默认值为4，这里更改为2方便数据测试
#endif /* ROUTE_CONF_DECAY_THRESHOLD */

#ifdef ROUTE_CONF_DEFAULT_LIFETIME
#define DEFAULT_LIFETIME ROUTE_CONF_DEFAULT_LIFETIME
#else /* ROUTE_CONF_DEFAULT_LIFETIME */
// 在这里设置路由表的最大生存时间
#define DEFAULT_LIFETIME 6000000
#endif /* ROUTE_CONF_DEFAULT_LIFETIME */

//20260311新增：失效路由保留窗口（秒）
#ifndef ROUTE_CONF_INVALID_LIFETIME
#define ROUTE_INVALID_LIFETIME 30
#else
#define ROUTE_INVALID_LIFETIME ROUTE_CONF_INVALID_LIFETIME
#endif

/*
 * List of route entries.
 */
LIST(route_table);
MEMB(route_mem, struct route_entry, NUM_RT_ENTRIES);

static struct ctimer t;

static int max_time = DEFAULT_LIFETIME;

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

/*---------------------------------------------------------------------------*/
static void
periodic(void *ptr)  //移除超过最大生存时间的路由节点？
{
  struct route_entry *e;
  struct route_entry *next;
  PRINTF("periodic\r\n");
  for (e = list_head(route_table); e != NULL; e = next)
  {
    next = list_item_next(e);
    // PRINTF("route CYCLE\r\n");
    if (e->valid)
    {
      e->time++;
    }
    else
    {
      e->invalid_time++;
    }
    if ((e->valid && e->time >= max_time) ||
        (!e->valid && e->invalid_time >= ROUTE_INVALID_LIFETIME))
    {
      PRINTF("route periodic: removing entry to %d.%d with nexthop %d.%d and cost %d\r\n",
             e->dest.u8[0], e->dest.u8[1],
             e->nexthop.u8[0], e->nexthop.u8[1],
             e->cost);
      list_remove(route_table, e);
      memb_free(&route_mem, e);
    }
  }

  ctimer_set(&t, CLOCK_SECOND, periodic, NULL);
}
/*---------------------------------------------------------------------------*/
void route_init(void)
{
  list_init(route_table);
  memb_init(&route_mem);
  PRINTF("route_init\r\n");
  ctimer_set(&t, CLOCK_SECOND, periodic, NULL);
}
/*---------------------------------------------------------------------------*/
u16 route_to_flash_nums=0;
int route_add(const linkaddr_t *dest, const linkaddr_t *nexthop,
              uint8_t cost, uint16_t seqno)
{
  struct route_entry *e, *oldest = NULL;
  struct route_entry *best_for_dest = NULL; //20260311新增：用于序列号比较
  struct route_entry *iter;
  struct route_entry *next;

  //20260311新增：清理同一目的的失效条目，避免旧失效表项挤占路由表
  for (iter = list_head(route_table); iter != NULL; iter = next)
  {
    next = list_item_next(iter);
    if (!iter->valid && linkaddr_cmp(dest, &iter->dest))
    {
      list_remove(route_table, iter);
      memb_free(&route_mem, iter);
    }
  }

  /* 20260311调整：优先保留更“新鲜”的路由。若已有更高序列号（或同序列号更优cost），直接复用旧路由而不写新条目。 */
  best_for_dest = route_lookup(dest);
  if (best_for_dest != NULL)
  {
    if ((best_for_dest->seqno > seqno) ||
        (best_for_dest->seqno == seqno && best_for_dest->cost <= cost))
    {
      PRINTF("route_add: keep newer/equal route to %d.%d (have seq %u cost %u, new seq %u cost %u)\r\n",
             dest->u8[0], dest->u8[1], best_for_dest->seqno, best_for_dest->cost, seqno, cost);
      return 0;
    }
    /* 新条目更新：移除旧的最佳路由，允许写入更高序列号或更短跳数 */
    //20260312新增：替换路由时必须释放 memb，避免 route_mem 泄漏
    route_remove(best_for_dest);
  }

  /* Allocate a new entry or reuse the oldest entry with最高time */
  e = memb_alloc(&route_mem);
  if (e == NULL)
  {
    for (e = list_head(route_table); e != NULL; e = list_item_next(e))
    {
      if (oldest == NULL || e->time >= oldest->time)
      {
        oldest = e;
      }
    }
    e = oldest;
    list_remove(route_table, e);
    PRINTF("route_add: removing entry to %d.%d with nexthop %d.%d and cost %d\r\n",
           e->dest.u8[0], e->dest.u8[1],
           e->nexthop.u8[0], e->nexthop.u8[1],
           e->cost);
  }

  linkaddr_copy(&e->dest, dest);
  linkaddr_copy(&e->nexthop, nexthop);
  e->cost = cost;
  e->seqno = (uint16_t)seqno;
  e->time = 0;
  e->decay = 0;
  e->valid = 1;
  e->invalid_time = 0;
  e->precursor_count = 0;

  /* New entry goes first. */
  list_push(route_table, e);

  PRINTF("route_add: new entry to %d.%d with nexthop %d.%d and cost %d\r\n",
         e->dest.u8[0], e->dest.u8[1],
         e->nexthop.u8[0], e->nexthop.u8[1],
         e->cost);

  // 20240315更新：每添加一条路由，就固化一条路由
  // STMFLASH_WriteData(&(e->dest.u16),1);
  // STMFLASH_WriteData(&(e->nexthop.u16),1);
  // STMFLASH_WriteData((u16*)&cost,1);
  // STMFLASH_WriteData((u16*)&seqno,1);
  return 0;     //!这个路由添加函数貌似只会返回0??是否有问题????
}
/*---------------------------------------------------------------------------*/
struct route_entry *
route_lookup(const linkaddr_t *dest) //查找最佳路径
{
  struct route_entry *e;
  struct route_entry *best_entry = NULL; //20260311: 选高序列号、低cost

  /* Find the freshest route: higher seq first, then lower cost */
  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    if (linkaddr_cmp(dest, &e->dest))
    {
      if (!e->valid)
      {
        continue;
      }
      if (best_entry == NULL ||
          e->seqno > best_entry->seqno ||
          (e->seqno == best_entry->seqno && e->cost < best_entry->cost))
      {
        best_entry = e;
      }
    }
  }
  if (best_entry == NULL)
  {
    PRINTF("route_lookup: no route found to %d.%d\r\n",
           dest->u8[0], dest->u8[1]);
  }
  else
  {
    PRINTF("route_lookup: found route to %d.%d via %d.%d with cost %d\r\n",
           best_entry->dest.u8[0], best_entry->dest.u8[1],
           best_entry->nexthop.u8[0], best_entry->nexthop.u8[1],
           best_entry->cost);
  }
  return best_entry;
}
/*---------------------------------------------------------------------------*/
void route_refresh(struct route_entry *e)
{
  if (e != NULL && e->valid)
  {
    /* Refresh age of route so that used routes do not get thrown
       out. */
    e->time = 0;
    e->decay = 0;

    PRINTF("route_refresh: time %d last %d decay %d for entry to %d.%d with nexthop %d.%d and cost %d\r\n",
           e->time, e->time_last_decay, e->decay,
           e->dest.u8[0], e->dest.u8[1],
           e->nexthop.u8[0], e->nexthop.u8[1],
           e->cost);
  }
}
/*---------------------------------------------------------------------------*/
void route_decay(struct route_entry *e)
{
  if (e == NULL || !e->valid)
  {
    return;
  }

  /* If routes are not refreshed, they decay over time. This function
     is called to decay a route. The route can only be decayed once
     per second. */
  PRINTF("route_decay: time %d last %d decay %d for entry to %d.%d with nexthop %d.%d and cost %d\r\n",
         e->time, e->time_last_decay, e->decay,
         e->dest.u8[0], e->dest.u8[1],
         e->nexthop.u8[0], e->nexthop.u8[1],
         e->cost);

  if (e->time != e->time_last_decay) //判断1s内是否已经衰减过一次
  {
    /* Do not decay a route too often - not more than once per second. */
    e->time_last_decay = e->time;
    e->decay++;
    PRINTF("Decay INC!!!\r\n");
    if (e->decay >= DECAY_THRESHOLD)
    {
      PRINTF("route_decay: removing entry to %d.%d with nexthop %d.%d and cost %d\r\n",
             e->dest.u8[0], e->dest.u8[1],
             e->nexthop.u8[0], e->nexthop.u8[1],
             e->cost);
      route_remove(e);
    }
  }
}
/*---------------------------------------------------------------------------*/
void route_remove(struct route_entry *e)
{
  if (e == NULL)
  {
    return;
  }
  list_remove(route_table, e);
  memb_free(&route_mem, e);
}
/*---------------------------------------------------------------------------*/
void route_invalidate(struct route_entry *e, uint16_t new_seqno)
{
  if (e == NULL)
  {
    return;
  }

  //20260311新增：将路由置为无效而非立即删除，留出RERR传播窗口
  e->valid = 0;
  e->seqno = new_seqno;
  e->invalid_time = 0;
  e->decay = 0;
  e->time_last_decay = 0;
}
/*---------------------------------------------------------------------------*/
void route_add_precursor(const linkaddr_t *dest, const linkaddr_t *precursor)
{
  struct route_entry *e;
  uint8_t i;

  if (dest == NULL || precursor == NULL)
  {
    return;
  }
  if (linkaddr_cmp(precursor, &linkaddr_null) || linkaddr_cmp(precursor, &linkaddr_node_addr))
  {
    return;
  }

  e = route_lookup(dest);
  if (e == NULL)
  {
    return;
  }

  for (i = 0; i < e->precursor_count; i++)
  {
    if (linkaddr_cmp(&e->precursors[i], precursor))
    {
      return;
    }
  }

  if (e->precursor_count < ROUTE_MAX_PRECURSORS)
  {
    linkaddr_copy(&e->precursors[e->precursor_count], precursor);
    e->precursor_count++;
  }
}
/*---------------------------------------------------------------------------*/
uint8_t route_get_precursors(const linkaddr_t *dest, linkaddr_t *out, uint8_t max_out)
{
  struct route_entry *e;
  struct route_entry *iter;
  uint8_t i;
  uint8_t n;

  if (dest == NULL || out == NULL || max_out == 0)
  {
    return 0;
  }

  e = route_lookup(dest);
  if (e == NULL)
  {
    //20260311新增：尝试从失效路由中读取前驱，便于RERR传播
    for (iter = list_head(route_table); iter != NULL; iter = list_item_next(iter))
    {
      if (linkaddr_cmp(dest, &iter->dest))
      {
        e = iter;
        break;
      }
    }
    if (e == NULL)
    {
      return 0;
    }
  }

  n = e->precursor_count < max_out ? e->precursor_count : max_out;
  for (i = 0; i < n; i++)
  {
    out[i] = e->precursors[i];
  }
  return n;
}
/*---------------------------------------------------------------------------*/
void route_clear_precursors(const linkaddr_t *dest)
{
  struct route_entry *iter;
  if (dest == NULL)
  {
    return;
  }
  for (iter = list_head(route_table); iter != NULL; iter = list_item_next(iter))
  {
    if (linkaddr_cmp(dest, &iter->dest))
    {
      iter->precursor_count = 0;
    }
  }
}
/*---------------------------------------------------------------------------*/
int route_invalidate_by_nexthop(const linkaddr_t *nexthop,
                                linkaddr_t *unreach_dest,
                                uint16_t *unreach_seqno,
                                uint8_t max_entries)
{
  struct route_entry *e;
  uint8_t count = 0;

  if (nexthop == NULL)
  {
    return 0;
  }

  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    if (!e->valid)
    {
      continue;
    }
    if (!linkaddr_cmp(nexthop, &e->nexthop))
    {
      continue;
    }

    e->seqno++;
    //20260323新增：打印按 nexthop 失效的具体路由项，便于定位 HELLO/NOACK 后的路由清理
    PRINTF("route_invalidate_by_nexthop: invalidate dest %d.%d via %d.%d new_seq %u\r\n",
           e->dest.u8[0], e->dest.u8[1],
           e->nexthop.u8[0], e->nexthop.u8[1],
           e->seqno);
    route_invalidate(e, e->seqno);

    if (unreach_dest != NULL && unreach_seqno != NULL && count < max_entries)
    {
      linkaddr_copy(&unreach_dest[count], &e->dest);
      unreach_seqno[count] = e->seqno;
      count++;
    }
  }

  return count;
}
/*---------------------------------------------------------------------------*/
int route_invalidate_by_dest_nexthop(const linkaddr_t *dest,
                                     const linkaddr_t *nexthop,
                                     uint16_t *new_seqno)
{
  struct route_entry *e;

  if (dest == NULL)
  {
    return 0;
  }

  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    if (!linkaddr_cmp(dest, &e->dest))
    {
      continue;
    }
    if (nexthop != NULL && !linkaddr_cmp(nexthop, &e->nexthop))
    {
      continue;
    }
    if (!e->valid)
    {
      if (new_seqno != NULL)
      {
        *new_seqno = e->seqno;
      }
      return 0;
    }

    e->seqno++;
        //20260323新增：打印按(dest,nexthop)失效的路由项，便于观察兜底失效路径
        PRINTF("route_invalidate_by_dest_nexthop: invalidate dest %d.%d via %d.%d new_seq %u\r\n",
          e->dest.u8[0], e->dest.u8[1],
          e->nexthop.u8[0], e->nexthop.u8[1],
          e->seqno);
    route_invalidate(e, e->seqno);
    if (new_seqno != NULL)
    {
      *new_seqno = e->seqno;
    }
    return 1;
  }

  return 0;
}
/*---------------------------------------------------------------------------*/
void route_flush_all(void)
{
  struct route_entry *e;

  while (1)
  {
    e = list_pop(route_table);
    if (e != NULL)
    {
      memb_free(&route_mem, e);
    }
    else
    {
      break;
    }
  }
}
/*---------------------------------------------------------------------------*/
void route_set_lifetime(int seconds)
{
  max_time = seconds;
}
/*---------------------------------------------------------------------------*/
int route_num(void)
{
  struct route_entry *e;
  int i = 0;

  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    i++;
  }
  return i;
}
/*---------------------------------------------------------------------------*/
struct route_entry *
route_get(int num)
{
  struct route_entry *e;
  int i = 0;

  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    if (i == num)
    {
      return e;
    }
    i++;
  }
  return NULL;
}
/*---------------------------------------------------------------------------*/
// 实现一个获取邻居列表的函数
void route_get_neighbor_list(linkaddr_t *neighbor_list, uint8_t *neighbor_num)
{
  struct route_entry *e;
  int i = 0;
  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    if (!e->valid)
    {
      continue;
    }
    neighbor_list[i] = e->nexthop;
    i++;
  }
  *neighbor_num = i;
}
// 实现一个打印当前路由表的函数
void route_table_print(void)
{
  struct route_entry *e;
  int i = 0;
  PRINTF("ROUTE_TABLE\r\n");
  for (e = list_head(route_table); e != NULL; e = list_item_next(e))
  {
    PRINTF("route %d: dest %d.%d nexthop %d.%d cost %d seq %u valid %u\r\n", i, e->dest.u8[0], e->dest.u8[1], e->nexthop.u8[0], e->nexthop.u8[1], e->cost, e->seqno, e->valid);
    i++;
  }
}

// 20240315更新：每次重启时，从flash中读取路由表
struct flash_route{
  u16 dest_addr;
  u16 nexthop_addr;
  u16 cost;
  u16 seqno;
};
struct flash_route flash_route_table[20];
int flash_route_num=0;
//写入flash_route_table
void route_table_write_to_flash(u16 dest_addr, u16 nexthop_addr, u16 cost, u16 seqno,int index){
  flash_route_table[index].dest_addr = dest_addr;
  flash_route_table[index].nexthop_addr = nexthop_addr;
  flash_route_table[index].cost = cost;
  flash_route_table[index].seqno = seqno;
}
//根据dest_addr搜索flash_route_table，出现过返回下标，否则返回0
int route_table_search_flash(u16 dest_addr){
  int i;
  for(i=0;i<flash_route_num;i++){
    if(flash_route_table[i].dest_addr == dest_addr){
      return i;
    }
  }
  return -1;
}
u16 start_tag1[2+4*30]={0x0000};
void route_table_init_from_flash(void)
{
  u16 dest_addr, nexthop_addr, cost, seqno;
  int index;
  int i=0;
  while (1)
  {
    STMFLASH_Read(route_storage_Startaddr + i * 8, &dest_addr, 1);
    STMFLASH_Read(route_storage_Startaddr + i * 8 + 2, &nexthop_addr, 1);
    STMFLASH_Read(route_storage_Startaddr + i * 8 + 4, &cost, 1);
    STMFLASH_Read(route_storage_Startaddr + i * 8 + 6, &seqno, 1);
    //打印route_storage_Startaddr + i * 8 + 6
    //PRINTF("%x\r\n", route_storage_Startaddr + i * 8 + 6);
    if (dest_addr == 0x0000)
    {
      break;
    }
    if((index=route_table_search_flash(dest_addr))==-1){
      route_table_write_to_flash(dest_addr, nexthop_addr, cost, seqno,flash_route_num);
      flash_route_num++;
    }else{
      route_table_write_to_flash(dest_addr, nexthop_addr, cost, seqno,index);
    }
    i++;
  }
  STMFLASH_Write(route_storage_Startaddr,start_tag1,2+4*30);
  for(i=0;i<flash_route_num;i++){
    route_add((linkaddr_t *)&flash_route_table[i].dest_addr, (linkaddr_t *)&flash_route_table[i].nexthop_addr, (uint8_t)flash_route_table[i].cost, (uint16_t)flash_route_table[i].seqno);
  }
}

/** @} */

// ...existing code...
