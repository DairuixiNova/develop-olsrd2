#ifndef __TCP_H__
#define __TCP_H__

#include "sys.h"
#include "sys/clock.h"
#include "w5500.h"
#include "socket.h"
#include "usart1.h"

//20260407新增：AP1中MQTT走W5500轮询路径，不依赖AP-Project专用wizchip_conf

#define TCP_SOCKET 1    // 定义与MQTT客户端连接的SOCKET

uint8_t w5500_tcp_socket_connect(SOCKET s, uint16_t local_port, uint8_t* dest_ip, uint16_t dest_port);
uint16_t w5500_tcp_senddata(SOCKET s, uint16_t local_port, uint8_t* dest_ip, 
                          uint16_t dest_port, uint8_t mode, const uint8_t* data, uint16_t data_len);
uint16_t w5500_tcp_senddata_format(SOCKET s, uint16_t local_port, uint8_t* dest_ip, 
                          uint16_t dest_port, uint8_t mode, const char* format, ...);

uint16_t w5500_tcp_receivedata(SOCKET s, uint8_t* buffer, uint16_t buffer_size);

#endif
