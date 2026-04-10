#ifndef _USART_H_
#define _USART_H_


#include "stm32f4xx.h"
#include <stdio.h>
#include <string.h>

#if defined ( __CC_ARM   )
#pragma anon_unions
#endif

#define UartSend( fmt, ... )           Usart_SendString2( USART1, fmt, ##__VA_ARGS__ )
#define USART_DEBUG		USART1		
#define RX_USART1_LEN   64
//20260319新增：USART3缓存扩容，确保+NNMI整行可覆盖到顶层data=280B场景
#define RX_USART3_LEN   1024

//20260325新增：UART2 DMA与环形缓冲容量，统一采用中性命名
#define UART2_DMA_BUF_SIZE  512
#define UART2_RING_SIZE     1024

//新增
#define EN_USART1_RX 			1
#define USART_REC_LEN  			200

extern u8 Usart1_buff[RX_USART1_LEN];
extern u8 Usart3_buff[RX_USART3_LEN];
extern char Usart4_RxPacket[100];

extern uint8_t uart2_ring_buf[UART2_RING_SIZE];
extern uint8_t uart2_dma_rx_buf[UART2_DMA_BUF_SIZE];

extern volatile uint16_t uart2_ring_head;
extern volatile uint16_t uart2_ring_tail;

//* 数据类型 */
typedef enum{
	STA,
  	AP,
  	STA_AP  
} ENUM_Net_ModeTypeDef;


typedef enum{
	enumTCP,
	enumUDP,
} ENUM_NetPro_TypeDef;
	

typedef enum{
	Multiple_ID_0 = 0,
	Multiple_ID_1 = 1,
	Multiple_ID_2 = 2,
	Multiple_ID_3 = 3,
	Multiple_ID_4 = 4,
	Single_ID     = 5,
} ENUM_ID_NO_TypeDef;
	

typedef enum{
	OPEN = 0,
	WEP = 1,
	WPA_PSK = 2,
	WPA2_PSK = 3,
	WPA_WPA2_PSK = 4,
} ENUM_AP_PsdMode_TypeDef;

//extern char buffer[64];

#define RX_BUF_MAX_LEN     200     
//extern u16 Usart3_RX_STA;

extern struct  STRUCT_USARTx_Fram                                  //串口2数据帧的处理结构体
{
	u8  Data_RX_BUF[ RX_BUF_MAX_LEN ];
	
  union {
    __IO u16 InfAll;
    struct {
		  __IO u16 FramLength       :15;                               // 14:0 
		  __IO u16 FramFinishFlag   :1;                                // 15 
	  } InfBit;
  }; 
	
} strPc_Fram_Record, strUart2_Fram_Record;


//extern char Usart4_RxPacket[];
 
 
u8* Get_point_recv(u8 *buff,u8 t,u8 *data);
u8* Get_point_recv_limit(u8 *buff,u8 t,u8 *data,u16 maxlen);

void Usart1_Init(unsigned int baud);

void Usart2_Init(unsigned int baud);

void Usart3_Init(unsigned int baud);

void Uart4_Init(unsigned int baud);

void Usart_SendString(USART_TypeDef *USARTx, unsigned char *str, unsigned short len);

void Usart_SendString2( USART_TypeDef * pUSARTx, char *str);

void UsartPrintf(USART_TypeDef *USARTx, char *fmt,...);

void USART2_printf( USART_TypeDef* USARTx, char *Data, ... );

static char *itoaa( int value, char *string, int radix );

void Usart_SendHalfWord( USART_TypeDef * pUSARTx, uint16_t ch);

void Usart_SendByte( USART_TypeDef * pUSARTx, uint8_t ch);

void Disable_USART2(void);
void Enable_USART2(void);
void Disable_USART3(void);
void Enable_USART3(void);
u8 Usart2_GetRXFlag(void);
uint8_t Usart1_GetRxFlag(void);
uint8_t Usart1_GetRxData(void);
uint8_t Usart3_GetRxFlag(void);
void Usart3_ChangeRxBeginFlag(uint8_t flag);
//void Usart3_ResetRX_STA(void);
uint8_t Usart3_GetRxBeginFlag(void);
uint8_t Usart4_GetRxFlag(void);


#endif
