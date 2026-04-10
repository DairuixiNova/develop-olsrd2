#ifndef __MQTT_H__
#define __MQTT_H__

#include "sys.h"
#include "tcp.h"

#define TCP_SEND_MAX_RETRIES         3       // TCP层发送数据最大重试次数         


/*************************************************
 * MQTT协议控制报文类型定义（固定报头第1字节高4位）
 *************************************************/

// 客户端到服务端
#define MQTT_CONNECT_COMMAND          0x10    // 客户端请求连接服务端
#define MQTT_PUBLISH_MESSAGE_BASE     0x30    // 发布消息基址（低4位为标志位）
#define MQTT_SUBSCRIBE_REQUEST        0x82    // 客户端订阅请求
#define MQTT_UNSUBSCRIBE_REQUEST      0xA2    // 客户端取消订阅请求
#define MQTT_PING_REQUEST             0xC0    // 客户端心跳请求
#define MQTT_DISCONNECT_REQ           0xE0    // 客户端断开连接请求

// 服务端到客户端  
#define MQTT_CONNECT_ACK              0x20    // 服务端连接确认
#define MQTT_PUBLISH_ACK              0x40    // QoS 1消息发布确认
#define MQTT_PUBLISH_RECEIVED         0x50    // QoS 2消息流第一步：发布收到
#define MQTT_PUBLISH_RELEASE          0x62    // QoS 2消息流第二步：发布释放
#define MQTT_PUBLISH_COMPLETE         0x70    // QoS 2消息流第三步：发布完成
#define MQTT_SUBSCRIBE_ACK            0x90    // 服务端订阅确认
#define MQTT_UNSUBSCRIBE_ACK          0xB0    // 服务端取消订阅确认
#define MQTT_PING_RESPONSE            0xD0    // 服务端心跳响应

/*************************************************
 * PUBLISH报文标志位组合（固定报头第1字节低4位）
 *************************************************/
#define MQTT_PUBLISH_RETAIN           0x01    // RETAIN = 1 保留信息
#define MQTT_PUBLISH_QOS0             0x30    // QoS 0发布（DUP=0, QoS=00, RETAIN=0）
#define MQTT_PUBLISH_QOS0_RETAIN      0x31    // QoS 0发布+保留（DUP=0, QoS=00, RETAIN=1）
#define MQTT_PUBLISH_QOS1             0x32    // QoS 1发布（DUP=0, QoS=01, RETAIN=0）
#define MQTT_PUBLISH_QOS1_RETAIN      0x33    // QoS 1发布+保留（DUP=0, QoS=01, RETAIN=1）
#define MQTT_PUBLISH_QOS2             0x34    // QoS 2发布（DUP=0, QoS=10, RETAIN=0）
#define MQTT_PUBLISH_QOS2_RETAIN      0x35    // QoS 2发布+保留（DUP=0, QoS=10, RETAIN=1）
#define MQTT_PUBLISH_DUP_QOS1         0x3A    // QoS 1重发（DUP=1, QoS=01, RETAIN=0）
#define MQTT_PUBLISH_DUP_QOS2         0x3C    // QoS 2重发（DUP=1, QoS=10, RETAIN=0）

/*************************************************
 * CONNACK连接返回码定义
 *************************************************/
#define MQTT_CONNECTION_ACCEPTED      0x00    // 连接已接受
#define MQTT_UNACCEPTABLE_PROTOCOL    0x01    // 服务端不支持客户端请求的MQTT协议版本
#define MQTT_IDENTIFIER_REJECTED      0x02    // 客户端标识符不被服务端接受
#define MQTT_SERVER_UNAVAILABLE       0x03    // 网络连接已建立，但MQTT服务不可用
#define MQTT_BAD_CREDENTIALS          0x04    // 用户名或密码格式错误或数据无效
#define MQTT_NOT_AUTHORIZED           0x05    // 客户端未获得连接授权

/*************************************************
 * SUBACK订阅返回码定义
 *************************************************/
#define MQTT_SUBACK_QOS0              0x00    // 成功订阅 - 最大QoS级别0
#define MQTT_SUBACK_QOS1              0x01    // 成功订阅 - 最大QoS级别1  
#define MQTT_SUBACK_QOS2              0x02    // 成功订阅 - 最大QoS级别2
#define MQTT_SUBACK_FAILURE           0x80    // 订阅失败（无权限等）

/*************************************************
 * 协议级别和版本常量
 *************************************************/
#define MQTT_PROTOCOL_LEVEL_3         0x03    // MQTT 3.1协议级别
#define MQTT_PROTOCOL_LEVEL_4         0x04    // MQTT 3.1.1协议级别
#define MQTT_PROTOCOL_NAME            "MQTT"  // 协议名称

/*************************************************
 * 连接标志位定义（CONNECT报文可变报头）[使用时需要加上||符号代表混合状态]
 *************************************************/
#define MQTT_CONNECT_FLAG_CLEAN_SESSION   0x02    // 清理会话标志
#define MQTT_CONNECT_FLAG_WILL_FLAG       0x04    // 遗嘱消息标志
#define MQTT_CONNECT_FLAG_WILL_QOS1       0x08    // 遗嘱QoS级别1
#define MQTT_CONNECT_FLAG_WILL_QOS2       0x10    // 遗嘱QoS级别2
#define MQTT_CONNECT_FLAG_WILL_RETAIN     0x20    // 遗嘱保留标志
#define MQTT_CONNECT_FLAG_PASSWORD        0x40    // 密码标志
#define MQTT_CONNECT_FLAG_USERNAME        0x80    // 用户名标志

/*************************************************
 * 其他常用常量
 *************************************************/
#define MQTT_KEEP_ALIVE_DEFAULT         60      // 默认保活时间（秒）
#define MQTT_MAX_PACKET_SIZE            268435455 // 最大报文大小（256MB）
#define MQTT_SEND_BUFFER_SIZE           1024    // 发送缓冲区大小
#define MQTT_RECV_QUEUE_DEPTH           8       // 接收PUBLISH队列深度

/*************************************************
 * 连接配置常量
 *************************************************/
#define MQTT_CONNECT_TIMEOUT_MS         3000    // 单次等待CONNACK超时时间（毫秒）
#define MQTT_CONNECT_MAX_RETRIES        3       // 最大重试次数
#define MQTT_SUBSCRIBE_MAX_AMOUNT       10      // 单个客户端支持订阅的最多主题数      

/*************************************************
 * 心跳包配置常量
 *************************************************/
#define MQTT_PING_MAX_RETRIES           3       // 心跳包最大重试次数
#define MQTT_PING_TIMEOUT_MS            3000    // 等待PINGRESP超时时间（毫秒）

/*************************************************
 * 订阅配置常量
 *************************************************/
#define MQTT_SUBSCRIBE_MAX_RETRIES      3       // 订阅最大重试次数
#define MQTT_SUBSCRIBE_TIMEOUT_MS       3000    // 等待SUBACK超时时间（毫秒）

/*************************************************
 * DUP标志位定义
 *************************************************/
#define MQTT_PUBLISH_DUP_FLAG           0x08    // DUP标志位（固定报头第1字节第3位）

/*************************************************
 * 发布配置常量
 *************************************************/
#define MQTT_PUBLISH_MAX_RETRIES        3       // 发布最大重试次数
#define MQTT_PUBLISH_TIMEOUT_MS         3000    // 发布超时时间（毫秒）
#define MQTT_PUBACK_TIMEOUT_MS          3000    // 等待PUBACK超时时间（毫秒）

/*************************************************
 * QoS 2流程配置常量
 *************************************************/
#define MQTT_QOS2_PUBREC_MAX_RETRIES    3       // 等待PUBREC最大重试次数
#define MQTT_QOS2_PUBREC_TIMEOUT_MS     3000    // 等待PUBREC超时时间（毫秒）
#define MQTT_QOS2_PUBREL_MAX_RETRIES    3       // 发送PUBREL最大重试次数
#define MQTT_QOS2_PUBREL_TIMEOUT_MS     3000    // 发送PUBREL超时时间（毫秒）
#define MQTT_QOS2_PUBCOMP_MAX_RETRIES   3       // 等待PUBCOMP最大重试次数
#define MQTT_QOS2_PUBCOMP_TIMEOUT_MS    3000    // 等待PUBCOMP超时时间（毫秒）

/*************************************************
 * 自定义错误码定义（用于内部错误，非MQTT协议错误）
 *************************************************/
#define MQTT_ERR_ALL_RETRIES_FAILED     0xFB    // 所有重试都失败
#define MQTT_ERR_SEND_FAILED            0xFC    // 发送CONNECT失败
#define MQTT_ERR_INVALID_CONNACK        0xFD    // 无效的CONNACK报文
#define MQTT_ERR_NOT_CONNACK            0xFE    // 接收到的不是CONNACK
#define MQTT_ERR_PACKET_TOO_SHORT       0xFF    // 接收到的报文太短

typedef struct{
    char topic[64];                    // 订阅的主题名称
    uint8_t qos;                        // 服务质量等级 (0, 1, 或 2)
} MQTT_Client_Subscription;

/* 接收到的PUBLISH消息结构体 */
typedef struct {
    char topic[64];             /* 主题名 */
    uint16_t topic_len;         /* 主题长度 */
    uint8_t qos;                /* QoS级别 (0,1,2) */
    uint8_t retain;             /* 保留标志 */
    uint8_t dup;                /* 重发标志 */
    uint16_t packet_id;         /* 报文标识符（QoS>0时） */
    uint8_t payload[256];       /* 消息内容 */
    uint32_t payload_length;    /* 消息内容长度 */
    uint8_t valid;              /* 数据有效标志：1=有效，0=无效 */
} MQTT_RecvPublish;

/* PUBLISH消息队列 */
typedef struct {
    MQTT_RecvPublish messages[MQTT_RECV_QUEUE_DEPTH];  /* 接收PUBLISH环形队列 */
    uint8_t count;                 /* 当前消息数量 */
    uint8_t read_index;            /* 读取索引 */
    uint8_t write_index;           /* 写入索引 */
} MQTT_RecPubQueue;

typedef struct{   
    char client_id[20];         // 客户端标识符
    char username[20];          // 用户名
    char password[20];          // 密码 
    char will_topic[20];        // 遗嘱主题
    char will_message[50];      // 遗嘱消息
    uint8_t s;                  // 使用的socket编号
    uint16_t local_port;        // 本地端口
    uint8_t *dest_ip;           // 目标IP地址
    uint16_t keep_alive_time;   // 保活时间（秒）
    uint16_t packet_id;         // 报文标识符（用于QoS消息）
    MQTT_Client_Subscription subscriptions[MQTT_SUBSCRIBE_MAX_AMOUNT];  // 订阅的主题列表
    uint8_t subscription_count; // 当前订阅数量
    
    /* 新增：接收相关字段 */
    MQTT_RecPubQueue recv_queue;  // 接收到的PUBLISH消息队列
} MQTT_Client;

typedef enum {
    MQTT_QOS2_STATE_IDLE = 0,          // 空闲状态
    MQTT_QOS2_STATE_PUBLISH_SENT,      // PUBLISH已发送，等待PUBREC
    MQTT_QOS2_STATE_PUBREC_RECEIVED,   // PUBREC已收到，等待发送PUBREL
    MQTT_QOS2_STATE_PUBREL_SENT,       // PUBREL已发送，等待PUBCOMP
} MQTT_QOS2_State;

uint8_t mqtt_init(MQTT_Client mqtt_client);
uint8_t mqtt_ping(MQTT_Client mqtt_client);

uint8_t mqtt_add_subscription(MQTT_Client *mqtt_client, const char* topic, uint8_t qos);
void mqtt_clear_subscriptions(MQTT_Client *mqtt_client);
uint8_t mqtt_subreq(MQTT_Client *mqtt_client);

// 发布消息函数
uint8_t mqtt_publish(MQTT_Client *mqtt_client, const char* topic, 
                     const uint8_t* payload, uint16_t payload_len, 
                     uint8_t qos, uint8_t retain);

/* 报文解析结果枚举 */
typedef enum {
    MQTT_PARSE_OK = 0,
    MQTT_PARSE_INCOMPLETE,      /* 报文不完整 */
    MQTT_PARSE_INVALID_HEADER,  /* 无效的固定报头 */
    MQTT_PARSE_INVALID_LENGTH,  /* 无效的剩余长度 */
    MQTT_PARSE_BUFFER_TOO_SMALL,/* 缓冲区太小 */
    MQTT_PARSE_UNKNOWN_PACKET   /* 未知的报文类型 */
} MQTT_ParseResult;

/* 报文处理函数 */
uint8_t mqtt_process_packet(MQTT_Client* client);
uint8_t mqtt_parse_publish(const uint8_t* data, uint16_t len, MQTT_RecvPublish* publish);

/* 消息队列管理函数 */
uint8_t mqtt_store_publish_message(MQTT_Client* client, const MQTT_RecvPublish* publish);
uint8_t mqtt_get_publish_message(MQTT_Client* client, MQTT_RecvPublish* publish);
void mqtt_clear_publish_queue(MQTT_Client* client);
uint8_t mqtt_has_publish_message(MQTT_Client* client);

#endif
