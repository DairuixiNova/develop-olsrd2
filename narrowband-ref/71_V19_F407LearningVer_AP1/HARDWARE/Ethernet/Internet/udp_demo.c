/**
******************************************************************************
* @file   		udp_demo.c
* @author  		WIZnet Software Team
* @version 		V1.0
* @date    		2015-02-14
* @brief   		UDP???????
******************************************************************************
**/
#include <stdio.h>
#include <string.h>
#include "w5500_conf.h"
#include "w5500.h"
#include "socket.h"
#include "utility.h"
#include "udp_demo.h"

uint8 udp_RX_BUFF[2048]; // 2KB数据缓存
uint8 udp_TX_BUFF[2048]; // 2KB数据缓存

uint16 udp_RX_len;
uint16 udp_TX_len;

/**
*@brief		UDP测试程序
*@param		无
*@return	无
*/
uint8 do_udp(void)
{
	uint16 *len;
	uint16 rx_avail;
	uint16 recv_len;
	uint8 *buff; /*定义一个2KB的缓存*/	//?原来代码这里定义uint8 buff[2048]; 会出bug这里做了修正
	uint8 result;
	buff = udp_RX_BUFF;
	len = &udp_RX_len;
	result=0;
	switch (getSn_SR(SOCK_UDPS))
	{
	case SOCK_CLOSED:								 /*socket处于关闭状态*/
		socket(SOCK_UDPS, Sn_MR_UDP, local_port, 0); /*初始化socket*/
		result = udp_init_finished;
		break;

	case SOCK_UDP: /*socket初始化完成*/
		// delay_ms(10);
		os_delay_ms(10);
		if (getSn_IR(SOCK_UDPS) & Sn_IR_RECV)
		{
			setSn_IR(SOCK_UDPS, Sn_IR_RECV); /*清接收中断*/
		}
		result = udp_no_receive_data;
		rx_avail = getSn_RX_RSR(SOCK_UDPS);
		if (rx_avail > 0) /*接收到数据*/
		{
			if (rx_avail > sizeof(udp_RX_BUFF))
			{
				//20260319新增：接收长度保护，避免驱动报告长度超出本地缓存
				rx_avail = sizeof(udp_RX_BUFF);
			}
			recv_len = recvfrom(SOCK_UDPS, buff, rx_avail, remote_ip, &remote_port); /*W5500接收计算机发送来的数据*/
			*len = recv_len;
			if (recv_len > 0)
			{
				result = udp_receive_data;
			}
		}
		break;
	}
	return result;
}

void udp_send(uint8 *buf, uint16 len)
{
	sendto(SOCK_UDPS, buf, len, remote_ip, remote_port); /*W5500把接收到的数据发送给Remote*/
}
