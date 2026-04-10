#ifndef __WIFI_FUNCTION_H
#define	__WIFI_FUNCTION_H 


#include "stm32f4xx.h"
#include "usart1.h"
#include <stdbool.h>
#include "modbus.h"
#include "batch_agg.h"

#define     ESP8266_Usart( fmt, ... )           USART2_printf ( USART2, fmt, ##__VA_ARGS__ ) 
#define IDx 1

#define     ESP8266_CH_HIGH_LEVEL()             GPIO_SetBits( GPIOC, GPIO_Pin_1 )
#define     ESP8266_CH_LOW_LEVEL()              GPIO_ResetBits( GPIOC, GPIO_Pin_1 )

#define     ESP8266_RST_HIGH_LEVEL()            GPIO_SetBits( GPIOC, GPIO_Pin_2 )
#define     ESP8266_RST_LOW_LEVEL()             GPIO_ResetBits( GPIOC, GPIO_Pin_2 )

#define     ESP_SEND_QUEUE_SIZE                8	 //8266串口发送队列大小
#define     ESP_SEND_MAX_PAYLOAD               320   //20260318新增：适配UART2原始帧透传

/* ========== 环形缓冲与 DMA 缓冲对外声明 ========== */
#define ESP_DMA_BUF_SIZE   512
#define ESP_RING_SIZE      1024

/* 在 usart1.c 中定义实际缓冲，wifi 层以 extern 访问 */
extern uint8_t esp_dma_buf[ESP_DMA_BUF_SIZE];
extern volatile uint16_t esp_ring_head;
extern volatile uint16_t esp_ring_tail;
extern uint8_t esp_ring_buf[ESP_RING_SIZE];

typedef struct {
    uint8_t target_id;             // 传入的是字符形式 '0'/'1'，或按协议约定
    uint16_t len;
    uint8_t data[ESP_SEND_MAX_PAYLOAD];
} EspSendItem;

struct ESP_message
{
	u8 sender[3];
	u8 receiver;		//2025/12/5拼写错误更正
	u16 len;
    u8 data[512];		//20260318新增：扩展接收缓冲，兼容大负载数据
};

/* 入网消息类型定义*/
#define WIFI_FRAME_START 	  0xFF
//service_type
#define CONTROL_SERVICE       1
#define CHAT_SERVICE          2
#define DATA_SERVICE          3
//CONTROL_SERVICE msg_type
#define CONTROL_REQUEST	      1
#define CONTROL_RESPONSE      2
//CHAT_SERVICE msg_type
#define CHAT_SEND	          1
#define CHAT_RECEIVE	      2
//DATA_SERVICE msg_type
#define DATA_UPLOAD	          1
#define DATA_UPLOAD_EMG	      2    //20260310 新增，用于读取并判定当前STA传来数据是否为紧急数据


typedef struct _WIFI_Frame
{
	uint8_t service_type;
    uint8_t msg_type;
    uint16_t len;//20260318新增：有效长度支持到uint16_t
    uint8_t *message;
} WIFI_Frame;		//WIFI业务包的抽象（用于STA与节点之间的通信）

void        ESP8266_AP_init                     ( void );
void        ESP8266_Choose                      ( FunctionalState enumChoose );
void        ESP8266_Rst                         ( void );
void        ESP8266_AT_Test                     ( void );
bool        ESP8266_Cmd                         ( char * cmd, char * reply1, char * reply2, u32 waittime );
bool        ESP8266_Net_Mode_Choose             ( ENUM_Net_ModeTypeDef enumMode );
bool        ESP8266_JoinAP                      ( char * pSSID, char * pPassWord );
bool        ESP8266_BuildAP                     ( char * pSSID, char * pPassWord, char * enunPsdMode );
bool        ESP8266_Enable_MultipleId           ( FunctionalState enumEnUnvarnishTx );
bool        ESP8266_Link_Server                 ( ENUM_NetPro_TypeDef enumE, char * ip, char * ComNum, ENUM_ID_NO_TypeDef id);
bool        ESP8266_Cmd_link                    ( char * cmd, char * reply1, char * reply2,char *reply3, u32 waittime );
bool        ESP8266_UnLink_Server               (void);
bool        ESP8266_StartOrShutServer           ( FunctionalState enumMode, char * pPortNum, char * pTimeOver );
bool        ESP8266_UnvarnishSend               ( void );
bool        ESP8266_SendString                  ( FunctionalState enumEnUnvarnishTx, char * pStr, u32 ulStrLength, ENUM_ID_NO_TypeDef ucId );
char *      ESP8266_ReceiveString               ( FunctionalState enumEnUnvarnishTx );

void        ESP8266_WebFetch_Test               ( void );
void        Web_To_ESP                          (void);
void        login                                (u8);
void        logout                               (u8);
void 		IDx_connect_check					(u8 ID);
u8          IDx_status_check                    (u8 ID);
void        Wifi_Package_Prepare                (uint8_t service_type, uint8_t msg_type, const uint8_t *message, uint8_t len);
u8          Wifi_Package_Send                   (uint8_t id);
u8 			ESP8266_SendData					(u8 id,int len,u8 *data);
void 		ESP8266_USART2_RECV					(u8* buff,struct ESP_message* msg);
u8 			ESP8266_Send_USART1 				(void);
//2025/12/8 新增，添加esp8266串口发送函数，用于向其发送数据
int         esp_enqueue_send                    (u8 id, const u8 *data, u16 len);
int         esp_get_next_send_item              (EspSendItem *out);
u8          esp_is_tx_in_progress               (void);
void        esp_set_tx_in_progress              (u8 v);
void        ESP8266_ParseAndPostFromGlobalBuf   (void);
//2025/12/26 新增，用于对WIFI数据包进行相应操作
u8          parse_wifi_frame                    (struct ESP_message *msg, WIFI_Frame *wifi_frame);
void        Wifi_Service                        (const WIFI_Frame *wifi_frame, struct ESP_message *msg);
void        Wifi_Free_Frame                     (WIFI_Frame *frame);
void        Wifi_Sensor_Datainit                (void);
void        Wifi_Sensor_DataClear               (void);
void        Wifi_SensorBuff_Clear               (void);
void        Wifi_data_response                  (const WIFI_Frame *frame, struct ESP_message *msg);
void        Wifi_data_response_emg              (const WIFI_Frame *frame, struct ESP_message *msg);
void        Wifi_data_repeat                    (void);
void        Wifi_control_response               (const WIFI_Frame *frame, struct ESP_message *msg);
void        Wifi_chat_receive                   (const WIFI_Frame *frame, struct ESP_message *msg);
void        Wifi_chat_response                  (uint8_t *message, uint16_t len, const linkaddr_t *from);
void        Wifi_chat_send                      (const WIFI_Frame *frame, struct ESP_message *msg);   
u8          Send_Chat                           (const WIFI_Frame *frame, struct ESP_message *msg);
/* 简单消息池接口（可选，用于避免频繁 malloc/free） */
struct ESP_message *esp_msg_alloc               (void);
void        esp_msg_free                        (struct ESP_message *msg);
/* IRQ / ring helper - 对外声明（供其它模块调用） */
void        lock_irq                            (void);
void        unlock_irq                          (void);
uint16_t    ring_available                      (volatile uint16_t head, volatile uint16_t tail);
int esp_wait_for_str                            (const char *needle, unsigned int timeout_ms, char *outbuf, size_t outbuf_size);
bool esp_cmd_send_and_wait                      (const char *cmd, const char *reply1, const char *reply2, unsigned int timeout_ms);
#endif    /* __WIFI_FUNCTION_H */





