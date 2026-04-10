#ifndef _MODBUS_H
#define _MODBUS_H
#include "sys.h"
#include <stdint.h>
#include "radio.h"
#include "rime.h"
#include "netstack.h"
#include "string.h"
#include "usart1.h"
#include <stdlib.h>
#include <time.h>
// #include "sx1276-LoRa.h"
#include "nullradio.h"
#include "wifi_function.h"
#include"serial_control.h"
// #include "AES.h"
#include "ethernet.h"
// #include "NSM_U1.h"
#include "stmflash.h"
#include "batch_agg.h"

 
/*
**在这里定义节点的类型 LORA_NODE和LORA_ROOT
*/
#define LORA_ROOT 0
#define LORA_NODE 1
#define LORA_CMD 2
#define NODE_TYPE LORA_ROOT
// 20240406更新 增加一个roothead
#define collect_node 0  //是否是边缘汇聚节点
#define sensor_connect 0 //是否串口连接传感器模块的stm32进行数据聚合
#define ROOT_HEAD 0x30
//20260408新增：统一根节点地址宏，避免多处散落写死地址
#define ROOT_ADDR_U8_0 0x01
#define ROOT_ADDR_U8_1 ROOT_HEAD
#define ROOT_ADDR_INIT {ROOT_ADDR_U8_0, ROOT_ADDR_U8_1}
//20260409新增：Root MQTT区域与固定业务主题统一宏，避免各模块分散硬编码
#define ROOT_MQTT_REGION 1U
#define ROOT_MQTT_COLLECT_TOPIC "sensor/collect"
#define ROOT_MQTT_ACK_TOPIC "sensor/ack"
#define ROOT_MQTT_CONTROL_TOPIC_PREFIX "sensor/control/"

//20260324新增：UART2传感器直连模式，1=UART2接入下级STM32传感器聚合节点（原始WiFi帧直通）
#ifndef sensor_connect
#define sensor_connect 0
#endif

//20260407调整：UART2原始帧模式仅由sensor_connect控制
#define UART2_RAW_FRAME_MODE (sensor_connect)

#define MODBUS_MAX_TX 512 
#define MODBUS_MAX_RX 512 

#define MAX_Mount_NODE_NUM 100         //最大挂载节点数，考虑15分钟回传150个节点的情况

#define BLOCKSIZE 16

//20260401新增：Root以太网上传格式开关（0=binary, 1=json）
#define ROOT_UPLOAD_FORMAT_BINARY 0
#define ROOT_UPLOAD_FORMAT_JSON 1
#ifndef ROOT_UPLOAD_FORMAT
#define ROOT_UPLOAD_FORMAT ROOT_UPLOAD_FORMAT_JSON
#endif

//20260407新增：Root JSON上送是否启用MQTT（1=启用，0=仅UDP）
#ifndef ROOT_UPLOAD_MQTT_ENABLE
#define ROOT_UPLOAD_MQTT_ENABLE 1
#endif

//20260401新增：Root JSON payload长度阈值（soft超限降级binary）
#define ROOT_JSON_SOFT_LIMIT 320
#define ROOT_JSON_HARD_LIMIT 512
#define ROOT_JSON_BUF_SIZE ROOT_JSON_HARD_LIMIT

// struct _WIFI_Frame;     /* full type is defined in wifi_function.h */
// struct ESP_message;     /* full type defined in wifi_function.h */

/* 入网配网 消息类型:4�????????? 1节点入网请求 2根节点入网响�????????? 3入网命令 4入网命令回调响应
在线状态查�?????????? 消息类型:2�?????????  1根节点状态请�????????? 2节点状态询回（包含节点主动上传类型�?????????
传感器数�?????????? 消息类型:2�?????????  1传感器数据请�????????? 2传感器数据查询回复（响应包含节点主动上传类型�?????????
定位数据 消息类型:3�?????????  1数据请求 2数据上传 3结束上传 （定位数数据由于数据量大不进行主动上传）
拓扑数据 消息类型:4�?????????  1数据请求 2数据询回响应 3拓扑更新命令 4更新命令回复
链路质量评估 消息类型:4�?????????  1评估发起 2评估发起回复 3评估数据上报 4评估结果 
传感器控制命�????????? 消息类型:2�?????????  1传感器控制请�????????? 2传感器控制响�?????????*/
//service_type(业务类型)
#define NETWORK_CONFIG 1
#define STATUS_SERVICE 2
#define SENSOR_DATA_SERVICE 3
#define NAVIDATA_DATA_SERVICE 4
#define TOPOLOGY_SERVICE 5
#define LINK_QUALITY_EVALUATION 6
#define CMD_CONTROL_SERVICE 7
#define SENSOR_CONTROL_SERVICE 8
//NETWORK_CONFIG msg_type(消息类型)
#define NODE_ACCESS_REQUEST 1
#define ROOT_ACCESS_RESPONSE 2
#define NODE_CHECK 3
#define ROOT_CHECK_RESPONSE 4
//STATUS_SERVICE msg_type(消息类型)
#define ROOT_STATUS_REQUEST 1
#define NODE_STATUS_REQUEST 2
#define NODE_STATUS_RESPONSE 3
//SENSOR_DATA_SERVICE msg_type(消息类型)
#define SENSOR_DATA_REQUEST 1
#define SENSOR_DATA_RESPONSE 2
#define SENSOR_DATA_CHAT 3
#define SENSOR_CHAT_RESPONSE 4
#define SENSOR_DATA_BATCH 5
//SENSOR_CONTROL_SERVICE msg_type(消息类型)
#define ETHERNET_CONTROL_REQUEST 1
#define ETHERNET_CONTROL_RESPONSE 2
//NAVIDATA_DATA_SERVICE msg_type(消息类型)
#define NAVIDATA_DATA_REQUEST 1
#define NAVIDATA_DATA_START 2
#define NAVIDATA_DATA 3
#define NAVIDATA_DATA_FINISHED 4
//TOPOLOGY_SERVICE msg_type(消息类型)
#define ROOT_TOPOLOGY_REQUEST 1
#define NODE_TOPOLOGY_RESPONSE 2
#define ROOT_TOPOLOGY_UPDATE 3
#define NODE_TOPOLOGY_UPDATE_RESPONSE 4
//LINK_QUALITY_EVALUATION msg_type(消息类型)
#define LINK_QUALITY_EVALUATION_REQUEST 1
#define LINK_QUALITY_EVALUATION_TESTDATA 2
#define LINK_QUALITY_EVALUATION_RESULT 3
//CMD_CONTROL msg_type(消息类型)
#define CMD_CONTROL_REQUEST 1
#define CMD_CONTROL_RESPONSE 2
#define CMD_CONTROL_RESET 3
#define CMD_CONTROL_SETIP 4
#define CMD_CONTROL_SETSUCESS 5
#define CMD_CONTROL_REINITNET 6
#define CMD_CONTROL_REINITNET_SUCCESS 7
#define CMD_CONTROL_STATUS_UPLOAD 8
#define CMD_CONTROL_CLEARFLASH 9
#define CMD_CONTROL_SET_TRANSMODE 10
#define CMD_CONTROL_IGNORE_NODE 11
#define CMD_CONTROL_UNIGNORE_NODE 12
#define CMD_CONTROL_DATA_UPLOAD 13

//分配的节点可用起始地址
#define NODE_FIRST_AVALIABLE_ADDR 0X00ff 
//Node_status(节点状�?) 0: 未分�????????? 1: 分配�????????? 2: 已分配且在线 3: 已分配但离线 4: 传感器异�?????????
#define NODE_NOT_ASSIGNED 0
#define NODE_ASSIGNING 1
#define NODE_ONLINE 2
#define NODE_OFFLINE 3
#define NODE_SENSOR_ABNORMAL 4

//2025/12/11新增STA状态定�???? 0: 未分�???? 1: 未连�???? 2: 已连�???? 3：路由异�????
#define STA_NOT_ASSIGNED 0
#define STA_DISCONNECTED 1
#define STA_CONNECTED 2
#define STA_ROUTE_ABNORMAL 3
//定义AP节点间应用层可靠通信参数配置
#define CHAT_WINDOW_SIZE 4
#define CHAT_MAX_SEND_PEERS 4	// 并发目标数量上限
#define CHAT_SLOT_BUF 128	// 每槽缓冲大小�??????>= 最�?????? payload + 1�??????
#define CHAT_ACK_TIMOUT_SECONDS 360
#define CHAT_MAX_RETRIES 5

//定义检测超时时间，单位：秒
#define NODE_ADDR_SET_CHECK_TIME 60
#define NODE_STATUS_RESPONSE_CHECK_TIME 40
#define NODE_SENSOR_RESPONSE_CHECK_TIME 40
#define NODE_NAVI_RESPONSE_CHECK_TIME 150
#define NODE_TOPOLOGY_RESPONSE_CHECK_TIME 80//原来�?????????40

//定义节点定时回传在线状态的时间，单位：分钟
#define NODE_CYCLE_STATUS_RESPONSE 10

//定义等待串口数据时间,单位：秒
#define WAIT_SENSOR_DATA_FROM_UART 40
//定义节点定时回传传感器数据的时间，单位：�?????????
#define NODE_CYCLE_SENSOR_RESPONSE 60
//定义ROOT节点定时显示节点列表的时间，单位：秒
#define ROOT_NODE_INFO_LIST_SHOW_DATA 60

//定义相同初始随机地址的入网尝试次�?????????
#define MAX_RANDOM_ID_TRY_TIMES 5-

//定义不同业务的最大数线程�?????????
#define Thread_max_nums 8 

//定义一种线程状态类型，用来标识线程的状态，包括//包括：线程已创建、线程正在运行（不可访问）、线程已终止
typedef enum {
    THREAD_CREATED,
    THREAD_RUNNING,
    THREAD_TERMINATED
}ThreadStatus;

extern ThreadStatus *Root_topology_Polling_threadstatus;

typedef struct _Frame
{
	uint8_t service_type;
    uint8_t msg_type;
    uint16_t len;//20260318新增：支持扩展数据长度到uint16_t
    uint8_t *message;
} Frame;					//网络业务包的抽象（用于任意节点之间的通信�?????????

extern Frame *tF;
extern Frame *rF;

extern u8 Modbus_RX_BUFF[MODBUS_MAX_RX];
extern u8 Modbus_TX_BUFF[MODBUS_MAX_TX];

typedef struct _Node_Info		//每个挂载节点的状态结�?????????
{
	linkaddr_t Node_addr;
	u8 Sensor_data_len;
	u8 Sensor_data[200];
	uint8_t Node_status;	
	uint8_t ID0_status;		//2025/12/11新增STA信息，用于判断各个ID的连接状�????????
	uint8_t ID1_status;
	uint16_t Tower_id;
	unsigned long update_time;
	uint8_t cost;
}Node_Info;

extern Node_Info Mount_Node_Info_list[MAX_Mount_NODE_NUM];

typedef struct _Topology_collect		//拓扑信息收集结构
{
	linkaddr_t E_sender;
	linkaddr_t E_receiver;
	u8 hops;
	u8 *topology_message;
}Topology_collect;

#define RECV_SLOT_TIMEOUT_SECONDS 180
#define RECV_PEER_INACTIVITY_TIMEOUT_SECONDS 660
#define SEND_PEER_INACTIVITY_TIMEOUT_SECONDS 660
// ------------ reliable send structures ------------
typedef struct {
    uint8_t in_use;
    uint8_t seq;
    uint8_t buf[CHAT_SLOT_BUF];
    uint8_t len;
    uint8_t retries;
    uint8_t acked;
    struct etimer timer;
} chat_slot_t;

typedef struct {
    uint8_t in_use;
    linkaddr_t dest;
    uint8_t base_seq;   // smallest un-ACKed seq
    uint8_t next_seq;   // next seq to allocate
    chat_slot_t slots[CHAT_WINDOW_SIZE];
    uint32_t last_activity; // 260302新增：最近活动时间（clock_seconds）用于发送端超时重置
} send_peer_t;
typedef struct {
    uint8_t in_use;
    linkaddr_t src;
    uint8_t expected_seq; // 下一个期望序�??????
    chat_slot_t slots[CHAT_WINDOW_SIZE]; // 重用 chat_slot_t 结构作为 recv buffer �??????
    uint32_t last_activity; // 最后活动时间（clock_seconds�?????
} recv_peer_t;


//CHAT发送状态回�??????
#define CHAT_SEND_ERROR 0
#define CHAT_SEND_SUCCESS 1
#define CHAT_SEND_FULL 2

//Batch������ز���??
//20260401新增：batch长度扩展（2字节len）
#define BATCH_MTU  300
#define BATCH_MAX_PAYLOAD_LEN 300
#define BATCH_WINDOW_MS 22000


u8 Node_Type_Get(void);
u8 Chat_Type_Get(void);
u8 STA_Abnormal_Get(void);
void package_chatack_send(uint8_t *message, uint8_t len, const linkaddr_t *to);

void package_prepare(uint8_t service_type, uint8_t msg_type, uint8_t *message, uint8_t len);
void package_prepare_u16(uint8_t service_type, uint8_t msg_type, uint8_t *message, uint16_t message_len, uint16_t data_len);
void package_send(const linkaddr_t *to);
void Modbus_Init(void);
void Modbus_sent(void);

void Node_Info_list_init(void);
void Node_Info_list_old_show(void);
void format_status(char *status_buf, uint16_t status_buf_len, uint8_t status, uint8_t id0_status, uint8_t id1_status, unsigned long update_time, uint8_t cost);
void Node_Sensor_Data_upload(void); 
void Node_Status_Data_upload(void);
void Node_Info_debug(int index);
void Node_Info_list_debug(void);
void Node_delete(u16 node_addr);
void Node_delete_byindex(int index);
void Node_list_clear(void);
void Change_Node_Status_byindex(int index, uint8_t status);
void Mount_Node_Info_list_update_from_flash(void);
void Change_Node_Tower_id(linkaddr_t *addr, uint16_t* id);
void Node_status_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer);
void Node_status_response(uint8_t *message, uint8_t len, const linkaddr_t *from);

void Change_Node_Status(linkaddr_t *addr, uint8_t status);
void IDx_Status_update(uint8_t *message, uint8_t len, const linkaddr_t *from);
void Change_Node_Sensor_Data(linkaddr_t *addr, uint8_t *data, uint8_t data_len);
void Change_ID_Status(linkaddr_t *addr, uint8_t id_index, uint8_t id_status);
void ROOT_Addr_Set(void);
uint16_t Modbus_Get_STM32_ID(void);
int find_root_route(void);
void Modbus_Schedule_SensorUpload(uint32_t seconds);
int check_REQUEST_MESSAGE(uint8_t *message);
void ROOT_Addr_Assign(const linkaddr_t *from);
void ROOT_build_NETSKEY(int node_index);
void ROOT_build_APPSKEY(int node_index);
void Node_Get_info(u8 *buf);
void NODE_Addr_Check(void);
void change_waiting_root_check_response(u8 status);
u8 get_waiting_root_check_response(void);

int check_CHECK_MESSAGE(uint8_t *message,const linkaddr_t *from);
void ROOT_Addr_Check_Response(const linkaddr_t *from);
int check_CHECK_RESPONSE_MESSAGE(uint8_t *message);
void Root_Status_request(linkaddr_t *target);
void Node_Status_response(void);
void Node_Status_cycle_respnse(void);
void Status_poll_upload(void);
void Root_Sensor_request(linkaddr_t *target);
void Change_Send_Sensor_Data_Flag(uint8_t flag);
uint8_t Get_Send_Sensor_Data_Flag(void);
void Root_Set_Upload_Format(uint8_t mode);
uint8_t Root_Get_Upload_Format(void);

void Sensor_data_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer);
void Sensor_data_response(uint8_t *message, uint8_t len, const linkaddr_t *from);
void get_sensor_data(uint8_t *sensor_data, uint8_t *sensor_data_len);

void Root_Navi_request(linkaddr_t *target);
void set_beidou_transmode(void *ptr);
void set_normal_transmode(void *ptr);
void Node_Navi_start(void);
int Node_Navi_start_received(u8 *buf);
void Node_Navi_finished(void);
int Node_Navi_end_received(u8 *buf);
void Node_Navi_data_trans(uint8_t *data, uint8_t len);
void call_Node_Navi_Datatrans_process(void);

void Root_topology_request(linkaddr_t *target);
void Node_topology_response(void);
int topology_response_unpack(u8* buf,u8 len);
void Root_topology_update(linkaddr_t *dest_addr,uint8_t len, uint8_t *buffer);
void rebuild_route(linkaddr_t *dest_addr, linkaddr_t *nexthop);
void Node_topology_update(uint8_t *buffer);

void Root_LQ_evaluation_request(linkaddr_t *target);
void Ethernet_control_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer);
void Ethernet_control_response(uint8_t *message, uint8_t len, const linkaddr_t *from);

//2026/01/04新增：AP间端到端通信的可靠传输实�??????
#define CHAT_RELIABLE 0
void Chat_Reliable_Init(void);
void Chat_Reliable_Periodic(void); //? 待定，在某个进程中周期调�??????
send_peer_t* find_peer(const linkaddr_t *dest);
void Receive_Chat(uint8_t *message, uint8_t len, const linkaddr_t *from);
void Chat_Recv_Periodic(void);
void Handle_Chat_Ack(uint8_t *message, uint8_t len, const linkaddr_t *from);
void Receive_Batch(uint8_t *buf, uint16_t len, const linkaddr_t *from);

void Modbus_Service(u8 *buf, uint16_t len, const linkaddr_t *from);

PROCESS_NAME(NODE_Addr_Set_process);
PROCESS_NAME(Root_Status_Polling_process);
PROCESS_NAME(Root_Sensor_Polling_process);
PROCESS_NAME(Root_Navi_Polling_process);
PROCESS_NAME(ROOT_topology_Polling_process);
PROCESS_NAME(LQ_evaluation_process);
PROCESS_NAME(NODE_Navi_Datatrans_process);
PROCESS_NAME(Node_Sensor_Datatrans_process);
PROCESS_NAME(ESP8266_Send_Process);
PROCESS_NAME(ESP8266_Parser_Process);

void Mobbus_upload_data(uint8_t *base_addr);

void write_test_route_table(void);
void write_local_route_table(void);
void set_route(u16 dest_addr,u16 nexthop_addr,uint8_t hops);
void set_route_table(u16 local_addr);
void set_test_route_table(u16 local_addr);
int search_addr_table1(u16 addr);

void init_ThreadStatus_list(void);
ThreadStatus *alloc_ThreadStatus(void);
void free_ThreadStatus(ThreadStatus *ptr);
void change_ThreadStatus_to_running(ThreadStatus *ptr);
int check_ThreadStatus_running(void);
void change_ThreadStatus_to_created(ThreadStatus *ptr);

void LoraCmd_request(u16 addr);
void LoraCmd_reinit(u16 addr);
void LoraCmd_response(void);
void LoraCmd_reset(u16 addr);
void soft_reset(void);
void LoraCmd_setip(u16 addr,uint8_t type,uint8_t parm1,uint8_t parm2,uint8_t parm3,uint8_t parm4);
void LoraCmd_setip_success(void);
void LoraCmd_reinit_success(void);
void LoraCmd_status_upload(u16 addr);
void Set_Lora_mode(u8 mode);
void Set_Lora_mode1(u8 mode);
void LoraCmd_clearflash(u16 addr);
void LoraCmd_settransmode(u16 addr,u8 mode);

void root_led_init(void);

void LoraCmd_ignore_node(u16 dest_addr,u16 ignore_addr);
void LoraCmd_unignore_node(u16 dest_addr,u16 ignore_addr);
void LoraCmd_data_upload(void);
void broadcast_hello(void);

//transmode 0表示normal 1表示北斗
#define NORMAL_MODE 0
#define BEIDOU_MODE 1
#define LONG_DISTANCE_MODE 2
void set_transmode(u8 transmode);
void set_transmode1(u8 transmode);

// //56 45 81 42 74 53 44 33 43 73 54 18 19 4e 2a 1c 59 14 1f 16
// #define NODE1 0X0001
// #define NODE56 0X0056
// #define NODE45 0X0045
// #define NODE81 0X0081
// #define NODE42 0X0042
// #define NODE74 0X0074
// #define NODE53 0X0053
// #define NODE44 0X0044
// #define NODE33 0X0033
// #define NODE43 0X0043
// #define NODE73 0X0073
// #define NODE54 0X0054
// #define NODE18 0X0018
// #define NODE19 0X0019
// #define NODE4e 0X004e
// #define NODE2a 0X002a
// #define NODE1c 0X001c
// #define NODE59 0X0059
// #define NODE14 0X0014
// #define NODE1f 0X001f
// #define NODE16 0X0016

// //91 92 93 94 95 96 97 98 99 9a 9b 9c 9d 9e 9f a0 a1 a2 a3 a4
// #define NODE91 0X0091
// #define NODE92 0X0092
// #define NODE93 0X0093
// #define NODE94 0X0094
// #define NODE95 0X0095
// #define NODE96 0X0096
// #define NODE97 0X0097
// #define NODE98 0X0098
// #define NODE99 0X0099
// #define NODE9a 0X009a
// #define NODE9b 0X009b
// #define NODE9c 0X009c
// #define NODE9d 0X009d
// #define NODE9e 0X009e
// #define NODE9f 0X009f
// #define NODEa0 0X00a0
// #define NODEa1 0X00a1
// #define NODEa2 0X00a2
// #define NODEa3 0X00a3
// #define NODEa4 0X00a4

#define NODE1 0X3001
#define NODE2 0X3043
#define NODE3 0X304E
#define NODE4 0X30EE
#define NODE5 0X301B
#define NODE6 0X30C8
#define NODE7 0X30E9
#define NODE8 0X3047
#define NODE9 0X305E
#define NODEa 0X3011
#define NODEb 0X3075


#endif

