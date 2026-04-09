#ifndef __UDP_DEMO_H
#define __UDP_DEMO_H

#include "stm32f4xx.h"
#include "types.h"
#include "sys/clock.h"

#define udp_init_finished 0
#define udp_no_receive_data 1
#define udp_receive_data 2

extern uint16 udp_port;/*定义UDP的一个端口并初始�?*/

extern uint8 udp_RX_BUFF[2048]; // 2KB发送缓�?
extern uint8 udp_TX_BUFF[2048]; // 2KB接收缓存

extern uint16 udp_RX_len;
extern uint16 udp_TX_len;

uint8 do_udp(void);
void udp_send(uint8 *buf, uint16 len);
#endif 


