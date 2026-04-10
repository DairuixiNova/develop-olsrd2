#ifndef _ETHERNET_H
#define _ETHERNET_H
#include <stdio.h>
#include <string.h>
#include "stm32f4xx.h"
#include "w5500.h"
#include "W5500_conf.h"
#include "socket.h"
#include "utility.h"
#include "udp_demo.h"

#include <sys/process.h>
#include <time.h>
#include "sys/timer.h"
#include "sys/etimer.h"
#include "net/linkaddr.h"
#include "modbus.h"

/*function code*/
#define SENSOR_DATA_UPLOAD 0               // 传感器数据上�?? 0
#define NAVI_DATA_UPLOAD 1                 // 定位数据上传 1
#define STATUS_UPLOAD 2                    // 在线状态上�?? 2
#define STATUS_POLL 3                      // 在线状态轮询命�?? 3
#define SENSOR_DATA_POLL 4                 // 传感器数据轮询命�?? 4
#define NAVI_DATA_POLL 5                   // 定位数据轮询命令 5
#define SPECIFIED_NODE_STATUS_GET 6        // 指定节点在线状态获�?? 6
#define SPECIFIED_SENSOR_DATA_GET 7        // 指定节点传感器数据获�?? 7
#define SPECIFIED_NAVI_DATA_GET 8          // 指定节点定位数据获取 8
#define NETWORK_TOPOLOGY_POLL 9            // 全网节点拓扑轮询更新命令 9
#define SPECIFIED_NODE_TOPOLOGY_GET 10      // 指定节点拓扑获取命令 0x0A
#define SPECIFIED_NODE_TOPOLOGY_REBUILD 11 // 指定节点拓扑定制重建命令 0x0B   
#define TOPOLOGY_DATA_UPLOAD 12            // 拓扑数据上传 0x0C
#define NODE_INFO_LIST_GET  13             // 节点信息列表获取命令 0X0D
#define NODE_INFO_LIST_DOWNLOAD 14         // 节点信息列表下传 0X0E
#define NODE_INFO_LIST_UPLOAD 15           // 节点信息列表上传 0X0F

//20231031更新
/*command status*/
#define COMMAND_SUCCESS 16     //0X10
#define COMMAND_FAIL 17        //0X11
#define COMMAND_FREE 18        //0X12

//20231101更新
/*NAVI status*/
#define NAVI_DATA_START 19     ///0X13
#define NAVI_DATA_END 20       ///0X14
#define NAVI_DATA_ABNORMAL 21   ///0X15

//20231115更新:在socket初始化之后需要测试一下是否能够发送，root发送ask，上位机回答answer
/*UDP STATUS*/
#define UDP_STATUS_ASK       22
#define UDP_STATUS_ANSWER    23

//20240322 增加一个tower_id上传
#define TOWER_ID_IPLOAD 24

//20251208 增加ethernet控制STA命令
#define ETHERNET_CONTROL_STA 25     //0x19
#define ETHERNET_CONTROL_STA_ACK 26 //0x1a

typedef struct _Ethernet_Frame
{
    uint8_t functioncode;
    linkaddr_t root_addr;
    linkaddr_t node_addr;
    uint16_t len;//frame->len = data[5] | data[6] << 8;
    uint8_t *buffer;
    uint16_t tail;
} Ethernet_Frame;

PROCESS_NAME(ethernet_process);

void ethernet_Init(void);
void ethernet_cycle_answer(void);
void Ethernet_Frame_pack(Ethernet_Frame *frame, uint8 *data);
void Ethernet_Frame_unpack(Ethernet_Frame *frame, uint8 *data);
void ethernet_service(void);
void ethernet_send(uint8_t functioncode,linkaddr_t root_addr,const linkaddr_t node_addr,uint16_t len,uint8_t *buffer);

void ethernet_Status_Data_upload(uint8_t *buffer,uint16_t len, const linkaddr_t *from);
void ethernet_Sensor_Data_upload(uint8_t *buffer, uint16_t len,const linkaddr_t *from);
void ethernet_Navi_Data_upload(uint8_t *buffer, uint16_t len,const linkaddr_t *from);
void ethernet_topology_Data_upload(uint8_t *buffer, uint16_t len,const linkaddr_t *from);
void ethernet_Tower_id_ipload(uint8_t *buffer, const linkaddr_t *from);

void ethernet_Node_Info_List_Get(void);
void ethernet_Node_Info_List_Download(uint8_t *buffer, uint16_t len);
void ethernet_Node_Info_List_upload(linkaddr_t *from);

void ethernet_Command_Status_feedback(uint8_t functioncode,uint8_t command_status);
void ethernet_status_poll_command_free(void);
void ethernet_sensor_poll_command_free(void);
void ethernet_navi_poll_command_free(void);
void ethernet_topology_poll_command_free(void);

void ethernet_navi_status_feedback(uint8_t navi_status,linkaddr_t *from);
void ethernet_navi_data_start(linkaddr_t *from);
void ethernet_navi_data_end(linkaddr_t *from);
void ethernet_navi_data_abnormal(linkaddr_t *from);

void ethernet_send_status_ask(void);
void ethernet_send_status_answer(void);
void ethernet_control_ack_upload(uint8_t *message, uint8_t len, const linkaddr_t *from);

void set_udp_init_finished(void);
u8 get_udp_init_finished(void);
void set_udp_send_status_flag(void);
u8 get_udp_send_status_flag(void);

void udp_mutex_lock(void);
void udp_mutex_unlock(void);

#endif
