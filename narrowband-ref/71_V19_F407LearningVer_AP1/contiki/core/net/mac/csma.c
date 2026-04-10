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
 *         A Carrier Sense Multiple Access (CSMA) MAC layer
 * \author
 *         Adam Dunkels <adam@sics.se>
 */

#include "net/mac/csma.h"
#include "net/packetbuf.h"
#include "net/queuebuf.h"

#include "sys/ctimer.h"
#include "sys/clock.h"

#include "lib/random.h"

#include "net/netstack.h"

#include "lib/list.h"
#include "lib/memb.h"

#include <string.h>

#include <stdio.h>

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else /* DEBUG */
#define PRINTF(...)
#endif /* DEBUG */

/* IEEE 802.15.4 标准的常量 */

/* macMinBE：初始退避指数。范围 0--CSMA_MAX_BE */
#ifdef CSMA_CONF_MIN_BE
#define CSMA_MIN_BE CSMA_CONF_MIN_BE
#else
#define CSMA_MIN_BE 0
#endif

/* macMaxBE：最大退避指数。范围 3--8 */
#ifdef CSMA_CONF_MAX_BE
#define CSMA_MAX_BE CSMA_CONF_MAX_BE
#else
#define CSMA_MAX_BE 4
#endif

/* macMaxCSMABackoffs：在通道繁忙/冲突的情况下的最大回退次数。范围 0--5 */
#ifdef CSMA_CONF_MAX_BACKOFF
#define CSMA_MAX_BACKOFF CSMA_CONF_MAX_BACKOFF
#else
#define CSMA_MAX_BACKOFF 2
#endif

/* macMaxFrameRetries：最大重新传输次数。范围 0--5 */
#ifdef CSMA_CONF_MAX_FRAME_RETRIES
#define CSMA_MAX_MAX_FRAME_RETRIES CSMA_CONF_MAX_FRAME_RETRIES
#else
#define CSMA_MAX_MAX_FRAME_RETRIES 2    //!20260123修改，原来是4,用于更快进入路由查找逻辑
#endif

/* Packet metadata */ // 目前的理解是相当于是一种控制信息
struct qbuf_metadata
{
  mac_callback_t sent;  // 发送完成之后的回调函数
  void *cptr;           // 回调上下文指针
  uint8_t max_transmissions;  //最大传输次数
};

/* Every neighbor has its own packet queue */
struct neighbor_queue
{
  struct neighbor_queue *next;    //链表指针
  linkaddr_t addr;                //邻居地址
  struct ctimer transmit_timer;   //传输定时器
  uint8_t transmissions; // 描述当前发送的数据包是第几次发送
  uint8_t collisions;    //冲突次数
  LIST_STRUCT(queued_packet_list); // 一个rdc_buf_list类型的链表，用于存储待发送的数据包
};

/* 共存邻居队列的最大数量 */
#ifdef CSMA_CONF_MAX_NEIGHBOR_QUEUES
#define CSMA_MAX_NEIGHBOR_QUEUES CSMA_CONF_MAX_NEIGHBOR_QUEUES
#else
#define CSMA_MAX_NEIGHBOR_QUEUES 16
#endif /* CSMA_CONF_MAX_NEIGHBOR_QUEUES */

/* The maximum number of pending packet per neighbor */
#ifdef CSMA_CONF_MAX_PACKET_PER_NEIGHBOR
#define CSMA_MAX_PACKET_PER_NEIGHBOR CSMA_CONF_MAX_PACKET_PER_NEIGHBOR
#else
#define CSMA_MAX_PACKET_PER_NEIGHBOR MAX_QUEUED_PACKETS
#endif /* CSMA_CONF_MAX_PACKET_PER_NEIGHBOR */

#define MAX_QUEUED_PACKETS QUEUEBUF_NUM
MEMB(neighbor_memb, struct neighbor_queue, CSMA_MAX_NEIGHBOR_QUEUES);  //邻居队列信息
MEMB(packet_memb, struct rdc_buf_list, MAX_QUEUED_PACKETS); // 用于存储待发送的数据包   //每个邻居对应待发送的数据包
MEMB(metadata_memb, struct qbuf_metadata, MAX_QUEUED_PACKETS);  //控制信息
LIST(neighbor_list);

static void packet_sent(void *ptr, int status, int num_transmissions);
static void transmit_packet_list(void *ptr);
/*---------------------------------------------------------------------------*/
// 使用addr搜索邻居队列neighbor_list，一个邻居有一个neighbor_queue对象
static struct neighbor_queue *
neighbor_queue_from_addr(const linkaddr_t *addr)
{
  struct neighbor_queue *n = list_head(neighbor_list);
  while (n != NULL)
  {
    if (linkaddr_cmp(&n->addr, addr))
    {
      return n;
    }
    n = list_item_next(n);
  }
  return NULL;
}
/*---------------------------------------------------------------------------*/
// 返回退避期，单位是ticks    //这里的退避时间等于rdc层中定义的信道侦测时间
static clock_time_t
backoff_period(void)
{
  clock_time_t time;
  /* The retransmission time must be proportional to the channel
  check interval of the underlying radio duty cycling layer. */
  time = NETSTACK_RDC.channel_check_interval();

  /* If the radio duty cycle has no channel check interval,
  we use the default in IEEE 802.15.4: aUnitBackoffPeriod which is 20 symbols i.e. 320 usec.
  That is, 1/3125 second. */
  if (time == 0)
  {
    // 如果是使用nullrdc的话则time会是0，如果是别的则有另外设置
    time = MAX(CLOCK_SECOND / 3125, 1);
  }
  return time;
}
/*---------------------------------------------------------------------------*/
// 发送数据包列表
static void
transmit_packet_list(void *ptr)
{
  struct neighbor_queue *n = ptr;
  if (n)
  {
    struct rdc_buf_list *q = list_head(n->queued_packet_list);  //指向待发送的数据包的头指针
    //PRINTF("BEFORE send_list:%p\r\n",q);
    //PRINTF("BEFORE send_list:%p\r\n",q->buf);
    if (q != NULL)
    {
      PRINTF("csma: preparing number %d %p, queue len %d\r\n", n->transmissions, q,
             list_length(n->queued_packet_list));
      /* Send packets in the neighbor's list */
      NETSTACK_RDC.send_list(packet_sent, n, q); //发送前创建的帧会更新到queuebuf中，若再发送该数据包列表则无需再创建帧
    }
  }
}
/*---------------------------------------------------------------------------*/
// 调度发送，计算退避期，然后设置定时器
static void
schedule_transmission(struct neighbor_queue *n)
{
  clock_time_t delay;
  int backoff_exponent; /* BE in IEEE 802.15.4 */   //退避指数

  backoff_exponent = MIN(n->collisions, CSMA_MAX_BE); // n->collisions是退避指数刚初始化的时候是0

  /* 根据 IEEE 802.15.4 计算最大延迟：2^BE-1 退避期  */
  delay = ((1 << backoff_exponent) - 1) * backoff_period()/10; //!原来没有除以10，测试用 //退避最大时间默认是20个符号，即320us，或者是NETSTACK_RDC.channel_check_interval()的返回值
  if (delay > 0)
  {
    /* Pick a time for next transmission */
    // srand(clock_time());//设置随机数种子
    delay = random_rand() % delay; // 随机产生一个0-最大延迟的数
  }

  PRINTF("csma: scheduling transmission in %u ticks, NB=%u, BE=%u\r\n",
         (unsigned)delay, n->collisions, backoff_exponent);
  ctimer_set(&n->transmit_timer, delay, transmit_packet_list, n); // 设置定时器，执行退避期后发送数据包列表
}
/*---------------------------------------------------------------------------*/
static void
free_packet(struct neighbor_queue *n, struct rdc_buf_list *p, int status)
{
  if (p != NULL)
  {
    /* Remove packet from list and deallocate */
    list_remove(n->queued_packet_list, p);
    queuebuf_free(p->buf);//这里没有free成功
    memb_free(&metadata_memb, p->ptr);
    memb_free(&packet_memb, p);
    PRINTF("csma: free_queued_packet, queue length %d, free packets %d\r\n",
           list_length(n->queued_packet_list), memb_numfree(&packet_memb));
    if (list_head(n->queued_packet_list) != NULL)
    {
      /* There is a next packet. We reset current tx information */
      n->transmissions = 0;
      n->collisions = CSMA_MIN_BE;
      /* Schedule next transmissions */
      schedule_transmission(n);
    }
    else
    {
      /* This was the last packet in the queue, we free the neighbor */
      ctimer_stop(&n->transmit_timer);
      list_remove(neighbor_list, n);
      memb_free(&neighbor_memb, n);
    }
  }
}
/*---------------------------------------------------------------------------*/
// 这个函数在发送成功或者失败后都会被调用，作为最后的输出
//调用后，会释放该邻居对象已发送的rdc_buf_list，并执行退避期后发送数据包列表
static void
tx_done(int status, struct rdc_buf_list *q, struct neighbor_queue *n)
{
  mac_callback_t sent;
  struct qbuf_metadata *metadata;
  void *cptr;
  uint8_t ntx;

  metadata = (struct qbuf_metadata *)q->ptr;
  sent = metadata->sent;
  cptr = metadata->cptr;
  ntx = n->transmissions;

  // change_csma_sending_flag(0);//改变发送标志位
  switch (status)
  {
  case MAC_TX_OK:
    PRINTF("csma: rexmit ok %d\r\n", n->transmissions);
    break;
  case MAC_TX_COLLISION:
  case MAC_TX_NOACK:
    PRINTF("csma: drop with status %d after %d transmissions, %d collisions\n",
           status, n->transmissions, n->collisions);
    break;
  default:
    PRINTF("csma: rexmit failed %d: %d\n", n->transmissions, status);
    break;
  }

  free_packet(n, q, status);    //?上面的调试信息输出是否与mac_call_sent_callback中的内容重复？
  mac_call_sent_callback(sent, cptr, status, ntx); //sent函数在rime文件内
}
/*---------------------------------------------------------------------------*/
/*
*功能：数据重传
*/
static void
rexmit(struct rdc_buf_list *q, struct neighbor_queue *n)
{
  schedule_transmission(n);
  /* This is needed to correctly attribute energy that we spent transmitting this packet. */
  queuebuf_update_attr_from_packetbuf(q->buf);
}
/*---------------------------------------------------------------------------*/
static void
collision(struct rdc_buf_list *q, struct neighbor_queue *n,
          int num_transmissions)
{
  struct qbuf_metadata *metadata;

  metadata = (struct qbuf_metadata *)q->ptr;

  n->collisions += num_transmissions;

  if (n->collisions > CSMA_MAX_BACKOFF)//原来是CSMA_MAX_BACKOFF是5
  {
    // 如果回退次数超过最大回退次数，则会放弃当次发送，传输次数加1，退避指数重置为最小退避指数
    n->collisions = CSMA_MIN_BE;
    /* Increment to indicate a next retry */
    n->transmissions++;
  }

  if (n->transmissions >= metadata->max_transmissions)
  {
    // 如果重传次数超过最大重传次数，则会丢弃该数据包
    tx_done(MAC_TX_COLLISION, q, n);
  }
  else
  {
    // 如果没有超过最大重传次数，则会继续重传
    PRINTF("csma: rexmit collision %d\r\n", n->transmissions);
    rexmit(q, n);
  }
}
/*---------------------------------------------------------------------------*/
static void
noack(struct rdc_buf_list *q, struct neighbor_queue *n, int num_transmissions)
{
  struct qbuf_metadata *metadata;

  metadata = (struct qbuf_metadata *)q->ptr;

  n->collisions = CSMA_MIN_BE;
  n->transmissions += num_transmissions;

  if (n->transmissions >= metadata->max_transmissions)
  {
    //! 如果重传次数超过最大重传次数，则会丢弃该数据包
    PRINTF("No ACK out of bound!!!\r\n");
    tx_done(MAC_TX_NOACK, q, n);
  }
  else
  {
    // 如果没有超过最大重传次数，则会继续重传
    PRINTF("csma: rexmit noack %d\r\n", n->transmissions);
    rexmit(q, n);
  }
}
/*---------------------------------------------------------------------------*/
static void
tx_ok(struct rdc_buf_list *q, struct neighbor_queue *n, int num_transmissions)
{
  n->collisions = CSMA_MIN_BE;
  n->transmissions += num_transmissions;
  tx_done(MAC_TX_OK, q, n);
}
/*---------------------------------------------------------------------------*/
/*
*功能流程:根据匹配序列号方法找到刚传输完成的数据包->根据传输status进行不同处理（包括打印调试信息、判断是否要重传、是否释放等）
*/
static void
packet_sent(void *ptr, int status, int num_transmissions)
{
  struct neighbor_queue *n;
  struct rdc_buf_list *q;

  n = ptr;
  if (n == NULL)
  {
    return;
  }

  /* 找出此回调所指的数据包 通过比较PACKETBUF_ATTR_MAC_SEQNO属性 */
  for (q = list_head(n->queued_packet_list);
       q != NULL; q = list_item_next(q))
  {
    if (queuebuf_attr(q->buf, PACKETBUF_ATTR_MAC_SEQNO) ==
        packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO)) //根据缓冲区的序列号和数据链表中的序列号匹配来确定链表中哪个数据包刚刚完成了传输
    {
      break;
    }
  }

  if (q == NULL)
  {
    PRINTF("csma: seqno %d not found\n",
           packetbuf_attr(PACKETBUF_ATTR_MAC_SEQNO));
    return;
  }
  else if (q->ptr == NULL)
  {
    PRINTF("csma: no metadata\n");
    return;
  }
  // 看contikimac里面qsend函数的回调发现 num_transmissions回传的一直是1
  switch (status)
  {
  case MAC_TX_OK:
    PRINTF("csma: tx_ok %d\r\n", n->transmissions);
    tx_ok(q, n, num_transmissions); // 发送成功，会开始发送队列里的下一个数据包（从队列的表头算起）
    break;
  case MAC_TX_NOACK:
    PRINTF("csma: tx_noack %d\r\n", n->transmissions);
    noack(q, n, num_transmissions); // 发送失败，会继续重传，直到达到最大重传次数
    break;
  case MAC_TX_COLLISION:
    PRINTF("csma: tx_collision %d\r\n", n->transmissions);
    collision(q, n, num_transmissions);
    break;
  case MAC_TX_DEFERRED:
    break;
  default:
    tx_done(status, q, n);
    break;
  }
}
/*---------------------------------------------------------------------------*/
// u8 csma_sending_flag;
// void change_csma_sending_flag(u8 status)
// {
//   csma_sending_flag = status;
// }
// u8 Get_csma_sending_flag(u8 status)
// {
//   return csma_sending_flag;
// }

/*
*功能：CSMA MAC层对外提供的发送数据包接口。当上层需要发送数据时，会调用这个函数
*参数：sent: 发送完成后的回调函数 
?      ptr: 回调函数的参数
*/
static void
send_packet(mac_callback_t sent, void *ptr)
{
  struct rdc_buf_list *q;
  struct neighbor_queue *n;
  static uint8_t initialized = 0;
  static uint16_t seqno;
  const linkaddr_t *addr = packetbuf_addr(PACKETBUF_ADDR_RECEIVER);
  struct qbuf_metadata *metadata;

  if (!initialized)
  {
    initialized = 1;
    /* Initialize the sequence number to a random value as per 802.15.4. */
    seqno = random_rand();    //序列号初始化
  }

  //在这里设定PACKETBUF_ATTR_MAC_SEQNO属性，在contikimac收到后会进行验证mac_sequence_is_duplicate()
  // 设定seqno
  if (seqno == 0)
  {
    /* PACKETBUF_ATTR_MAC_SEQNO cannot be zero, due to a pecuilarity
       in framer-802154.c. */
    seqno++;  //检查序列号是否为0，因为framer-802154.c模块不能处理0序列号
  }
  packetbuf_set_attr(PACKETBUF_ATTR_MAC_SEQNO, seqno++);

  /* Look for the neighbor entry 用接受节点地址搜索邻居队列，一个邻居有一个neighbor_queue对象*/
  n = neighbor_queue_from_addr(addr); // 如果还不存在该邻居，则设置为NULL
  if (n == NULL)
  {
    /* Allocate a new neighbor entry 如果该邻居没有neighbor_queue对象，则新建一个*/
    n = memb_alloc(&neighbor_memb);
    if (n != NULL)
    {
      /* Init neighbor entry */
      linkaddr_copy(&n->addr, addr);
      n->transmissions = 0;
      n->collisions = CSMA_MIN_BE;
      /* Init packet list for this neighbor */
      LIST_STRUCT_INIT(n, queued_packet_list);  //初始化该邻居的数据包队列
      /* Add neighbor to the list */
      list_add(neighbor_list, n);   //添加到全局邻居列表中
    }
  }
  // 分配空间或者读取空间成功后就进入主要的发送逻辑
  if (n != NULL)
  {
    /* Add packet to the neighbor's queue 每个邻居同时最多只能存在CSMA_MAX_PACKET_PER_NEIGHBOR个包 */
    if (list_length(n->queued_packet_list) < CSMA_MAX_PACKET_PER_NEIGHBOR)
    {
      q = memb_alloc(&packet_memb); //&packet_memb是一个rdc_buf_list类型的指针，所以会为q分配一个rdc_buf_list类型的内存块
      if (q != NULL)
      {
        // 内存分配成功
        q->ptr = memb_alloc(&metadata_memb); //&metadata_memb是一个qbuf_metadata类型的指针，所以会为q->ptr分配一个qbuf_metadata类型的内存块
        if (q->ptr != NULL)
        {
          // 内存分配成功
          q->buf = queuebuf_new_from_packetbuf(); // 为q->buf分配一个queuebuf类型的内存块，并将packetbuf中的数据拷贝到queuebuf中
          if (q->buf != NULL)
          {
            metadata = (struct qbuf_metadata *)q->ptr;
            /* Neighbor and packet successfully allocated */
            // =============================================================================================================
            // 这里关于PACKETBUF_ATTR_MAX_MAC_TRANSMISSIONS属性以及max_transmissions的设置，是为了实现最大传输次数的设置
            // 如果有指定最大重传次数的话则用用户指定的，否则用默认的CSMA_MAX_MAX_FRAME_RETRIES + 1
            if (packetbuf_attr(PACKETBUF_ATTR_MAX_MAC_TRANSMISSIONS) == 0)  //?这里的packetbuf_attr可以由用户指定
            {
              /* Use default configuration for max transmissions */
              metadata->max_transmissions = CSMA_MAX_MAX_FRAME_RETRIES + 1;
            }
            else
            {
              metadata->max_transmissions = packetbuf_attr(PACKETBUF_ATTR_MAX_MAC_TRANSMISSIONS);
            }
            // =============================================================================================================
            metadata->sent = sent;
            metadata->cptr = ptr;
#if PACKETBUF_WITH_PACKET_TYPE
            if (packetbuf_attr(PACKETBUF_ATTR_PACKET_TYPE) ==
                PACKETBUF_ATTR_PACKET_TYPE_ACK)   //ack包则排在队头，否则排在队尾
            {
              list_push(n->queued_packet_list, q);
            }
            else
#endif
            {
              //2023/10/01 这里的list_add会把q->buf置零，问题是因为rdc_buf_list定义有问题，我们给rdc_buf_list加一个成员试一下
              list_add(n->queued_packet_list, q); //啥时候会发送？
            }
            PRINTF("csma: send_packet, queue length %d, free packets %d\r\n",
                   list_length(n->queued_packet_list), memb_numfree(&packet_memb));
            /* If q is the first packet in the neighbor's queue, send asap(As Soon As Possible) */
            if (list_head(n->queued_packet_list) == q)    //是第一个·1包则立刻安排传输
            {
              schedule_transmission(n);
              // 在这里增加一个标志位
              // change_csma_sending_flag(1);
            }
            return; // 正常情况下到这就return了
          }
          memb_free(&metadata_memb, q->ptr); // 如果q->buf分配失败，则释放q->ptr
          PRINTF("csma: could not allocate queuebuf, dropping packet\r\n");
        }
        memb_free(&packet_memb, q);// 如果q->ptr分配失败，则释放q
        PRINTF("csma: could not allocate queuebuf, dropping packet\r\n");
      }
      /* The packet allocation failed. Remove and free neighbor entry if empty. */
      if (list_length(n->queued_packet_list) == 0)
      {
        list_remove(neighbor_list, n);
        memb_free(&neighbor_memb, n);
      }
    }
    else
    {
      PRINTF("csma: This Neighbor packet queue full\r\n");
    }
    PRINTF("csma: could not allocate packet, dropping packet\r\n");
  }
  else
  {
    PRINTF("csma: could not allocate neighbor, dropping neighbor\r\n");
  }
  mac_call_sent_callback(sent, ptr, MAC_TX_ERR, 1);
}
/*---------------------------------------------------------------------------*/
static void
input_packet(void)
{
  NETSTACK_LLSEC.input();
}
/*---------------------------------------------------------------------------*/
static int
on(void)
{
  return NETSTACK_RDC.on();
}
/*---------------------------------------------------------------------------*/
static int
off(int keep_radio_on)
{
  return NETSTACK_RDC.off(keep_radio_on);
}
/*---------------------------------------------------------------------------*/
static unsigned short
channel_check_interval(void)
{
  if (NETSTACK_RDC.channel_check_interval)
  {
    return NETSTACK_RDC.channel_check_interval();
  }
  return 0;
}
/*---------------------------------------------------------------------------*/
static void
init(void)
{
  memb_init(&packet_memb);
  memb_init(&metadata_memb);
  memb_init(&neighbor_memb);
}
/*---------------------------------------------------------------------------*/
const struct mac_driver csma_driver = {
    "CSMA",
    init,
    send_packet,
    input_packet,
    on,
    off,
    channel_check_interval,
};
/*---------------------------------------------------------------------------*/
