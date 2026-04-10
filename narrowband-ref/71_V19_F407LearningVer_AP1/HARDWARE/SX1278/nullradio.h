#ifndef NULLRADIO_H
#define NULLRADIO_H

#include "radio.h"
#include "stm32f4xx.h"
#include "contiki-net.h"
#include "packetbuf.h"
#include "rime.h"
#include "sys/clock.h"
#include "sys/timer.h"
#include <time.h>

#define CHANNEL_CLEAR_TIME 200

extern const struct radio_driver nullradio_driver;

void change_pending_packet_flag(u8 status);
void change_receiving_packet_flag(u8 status);

PROCESS_NAME(pending_packet_deal_process);

void ack_send(u16 *buffer);
int check_ack(u16 *buffer);

void change_waiting_ack_flag(u8 status);
u8 waiting_ack(void);

void change_hardware_ack_flag(int status);

struct pending
{
    u8 *buf;
    u16 *len;
};
struct pending_buflist_info
{
    u8 max_num;
    u8 used_num;
    struct pending pending_buflist;
};

void pending_buf_list_init(void);
struct pending allocate_pending_buf(void);
void free_pending_buf(void);
u8* get_pending_buf_list(u8 index);
u16 get_pending_buf_len(u8 index);
u8 get_pending_buf_list_used_num(void);

void show_snr_rssi_data(int8_t Snr, double Rssi);

#endif /* NULLRADIO_H */

/*
*学习注解
*底层NSM-U1状态驱动所需标志位逻辑:
*1.等待ack标志位:waiting_ack_flag
*2.正在检测信道并接收数据标志位:receiving_packet_flag
*3.正在处理接收数据标志位:pending_packet_flag
*4.等待发出数据后的ack回传标志位:waiting_ack_flag
*5.是否启用接收数据ack回传标志位:hardware_ack_flag
*/
