#include "usart1.h"
#include "bsp_SysTick.h"
#include <stdarg.h>
#include "modbus.h"
#include "NSM_U1.h"
//20260319新增：ACK等待期间不关闭USART3接收中断，避免漏收ACK回传
extern u8 waiting_ack(void);
/* 声明外部进程 */
// extern struct process ESP8266_Parser_Process;
/* DMA / Ring buffer for ESP8266 RX (USART2) */
uint8_t esp_dma_buf[ESP_DMA_BUF_SIZE];              /* DMA 写目标，DMA Channel6 */
/* 注意: 原为 STM32F1 使用 DMA1_Channel6；在 STM32F4 上已改为
	DMA1_Stream5 + DMA_Channel_4（见 Usart2_Init 中的配置） */
uint8_t esp_ring_buf[ESP_RING_SIZE];                /* 软件环形缓冲 */
volatile uint16_t esp_ring_head = 0;                /* 写指针（ISR 更新） */
volatile uint16_t esp_ring_tail = 0;                /* 读指针（parser 更新） */


uint8_t Usart1_RxData; //串口1接收数据
u8 Usart1_buff[RX_USART1_LEN]="9";//串口1接收数组
u8 Usart3_buff[RX_USART3_LEN]="0"; //串口3接收数组
char Usart4_RxPacket[100]; //串口4接收数组
static uint8_t Usart1_RxFlag; //串口1接收标志位
static uint8_t Usart3_RxFlag;//串口3接收标志位
static uint8_t Usart3_Rx_beginFlag=0;//串口3接收开始标志位，配合rdc层的接收函数
static uint8_t Usart4_RxFlag; //串口4接收标志位
static uint8_t ESP8266_init_flag=0; //ESP8266初始化标志位

struct  STRUCT_USARTx_Fram strEsp8266_Fram_Record = { 0 };

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF( fmt, ... )    printf ( fmt, ##__VA_ARGS__ )
#else
#define PRINTF(...)
#endif

//兼容性代码
#if EN_USART1_RX // 如果使能了接收
// 串口1中断服务程序
// 注意,读取USARTx->SR能避免莫名其妙的错误
u8 USART_RX_BUF[USART_REC_LEN]; // 接收缓冲,最大USART_REC_LEN个字节.
// 接收状态
//  bit15，	接收完成标志
//  bit14，	接收到0x0d
//  bit13~0，	接收到的有效字节数目
u16 USART_RX_STA = 0; // 接收状态标记
#endif

//以下代码,支持printf函数,而不需要选择use MicroLIB
#if 1
#pragma import(__use_no_semihosting)
// 标准库需要的支持函数
struct __FILE
{
	int handle;
};

FILE __stdout;
// 定义_sys_exit()以避免使用半主机模式
void _sys_exit(int x)
{
	x = x;
}
/***************************????????*****************************/
//__use_no_semihosting was requested, but _ttywrch was
_ttywrch(int ch)
{
	ch = ch;
}
/***************************????????*****************************/
// 需要勾选use MicroLIB
//重定义fputc函数
int fputc(int ch, FILE *f)
{
	while ((USART1->SR & 0X40) == 0)
		; // 循环发送,直到发送完毕
	USART1->DR = (u8)ch;
	return ch;
}
#endif

/***
//重定向printf到USART1，勾选Use MicroLIB
int fputc(int ch, FILE *f)
{      
	while((USART1->SR&0X40)==0); 
    USART1->DR = (u8) ch;      
	return ch;
}
***/
//重定向scanf到USART1
/***
int fgetc(FILE *f)
{

		while (USART_GetFlagStatus(USART1, USART_FLAG_RXNE) == RESET);

		return (int)USART_ReceiveData(USART1);
}
***/
/***
 * 函数名：Get_point_recv
 * 功能：把接收到的字符串分片（拆包函数）
 * 参数：buff-接收到的字符串，t-字符串中分隔符，data-拆分后的字符串
 */

u8* Get_point_recv_limit(u8 *buff,u8 t,u8 *data,u16 maxlen)
{
	u16 i=0;

	if(buff == NULL || data == NULL || maxlen == 0)
	{
		return buff;
	}

	while(buff && *buff != '\0' && *buff != t)
	{
		if(i < (u16)(maxlen - 1))
		{
			data[i++] = *buff;
		}
		buff++;
	}
	data[i] = '\0';
	if(buff && *buff == t)
	{
		buff++;
	}
	return buff;
}

u8* Get_point_recv(u8 *buff,u8 t,u8 *data)
{
	//20260319新增：兼容旧接口，内部转到限长版本避免无界写
	return Get_point_recv_limit(buff, t, data, 0xFFFFu);
}

/**************************************************************************/
//Usart1_Init();
/*TX-PA9		RX-PA10*/
/**************************************************************************/
void Usart1_Init(unsigned int baud)
{
    GPIO_InitTypeDef gpioInitStruct;
    USART_InitTypeDef usartInitStruct;
    NVIC_InitTypeDef nvicInitStruct;

    /* GPIOA 时钟 (AHB1)，USART1 时钟 (APB2) */
    RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOA, ENABLE);
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_USART1, ENABLE);

    /* TX PA9 */
    gpioInitStruct.GPIO_Pin = GPIO_Pin_9;
    gpioInitStruct.GPIO_Mode = GPIO_Mode_AF;
    gpioInitStruct.GPIO_Speed = GPIO_Speed_50MHz;
    gpioInitStruct.GPIO_OType = GPIO_OType_PP;
    gpioInitStruct.GPIO_PuPd = GPIO_PuPd_UP;
    GPIO_Init(GPIOA, &gpioInitStruct);
    GPIO_PinAFConfig(GPIOA, GPIO_PinSource9, GPIO_AF_USART1);

    /* RX PA10 */
    gpioInitStruct.GPIO_Pin = GPIO_Pin_10;
    gpioInitStruct.GPIO_Mode = GPIO_Mode_AF;
    gpioInitStruct.GPIO_OType = GPIO_OType_PP;
    gpioInitStruct.GPIO_PuPd = GPIO_PuPd_UP;
    GPIO_Init(GPIOA, &gpioInitStruct);
    GPIO_PinAFConfig(GPIOA, GPIO_PinSource10, GPIO_AF_USART1);

    usartInitStruct.USART_BaudRate = baud;
    usartInitStruct.USART_WordLength = USART_WordLength_8b;
    usartInitStruct.USART_StopBits = USART_StopBits_1;
    usartInitStruct.USART_Parity = USART_Parity_No;
    usartInitStruct.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
    usartInitStruct.USART_Mode = USART_Mode_Rx | USART_Mode_Tx;
    USART_Init(USART1, &usartInitStruct);

    /* NVIC 设置 */
    nvicInitStruct.NVIC_IRQChannel = USART1_IRQn;
    nvicInitStruct.NVIC_IRQChannelPreemptionPriority = 3;
    nvicInitStruct.NVIC_IRQChannelSubPriority = 3;
    nvicInitStruct.NVIC_IRQChannelCmd = ENABLE;
    NVIC_Init(&nvicInitStruct);

    USART_ITConfig(USART1, USART_IT_RXNE, ENABLE);
    USART_ITConfig(USART1, USART_IT_IDLE, ENABLE);
    USART_Cmd(USART1, ENABLE);
}

/**************************************************************************/
//Usart3_Init();
/*TX-PB10		RX-PB11*/
/**************************************************************************/
void Usart3_Init(unsigned int baud)
{
    GPIO_InitTypeDef gpioInitStruct;
    USART_InitTypeDef usartInitStruct;
    NVIC_InitTypeDef nvicInitStruct;

    RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOB, ENABLE);
    RCC_APB1PeriphClockCmd(RCC_APB1Periph_USART3, ENABLE);

    /* PB10 TX AF7, PB11 RX AF7 */
    gpioInitStruct.GPIO_Pin = GPIO_Pin_10;
    gpioInitStruct.GPIO_Mode = GPIO_Mode_AF;
    gpioInitStruct.GPIO_Speed = GPIO_Speed_50MHz;
    gpioInitStruct.GPIO_OType = GPIO_OType_PP;
    gpioInitStruct.GPIO_PuPd = GPIO_PuPd_UP;
    GPIO_Init(GPIOB, &gpioInitStruct);
    GPIO_PinAFConfig(GPIOB, GPIO_PinSource10, GPIO_AF_USART3);

    gpioInitStruct.GPIO_Pin = GPIO_Pin_11;
    GPIO_Init(GPIOB, &gpioInitStruct);
    GPIO_PinAFConfig(GPIOB, GPIO_PinSource11, GPIO_AF_USART3);

    /* 若需要一个控制引脚 PB1（示例），初始化为推挽 */
    gpioInitStruct.GPIO_Pin = GPIO_Pin_1;
    gpioInitStruct.GPIO_Mode = GPIO_Mode_OUT;
    GPIO_Init(GPIOB, &gpioInitStruct);

    usartInitStruct.USART_BaudRate = baud;
    usartInitStruct.USART_WordLength = USART_WordLength_8b;
    usartInitStruct.USART_StopBits = USART_StopBits_1;
    usartInitStruct.USART_Parity = USART_Parity_No;
    usartInitStruct.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
    usartInitStruct.USART_Mode = USART_Mode_Rx | USART_Mode_Tx;
    USART_Init(USART3, &usartInitStruct);

    nvicInitStruct.NVIC_IRQChannel = USART3_IRQn;
    nvicInitStruct.NVIC_IRQChannelPreemptionPriority = 3;
    nvicInitStruct.NVIC_IRQChannelSubPriority = 2;
    nvicInitStruct.NVIC_IRQChannelCmd = ENABLE;
    NVIC_Init(&nvicInitStruct);

    USART_ITConfig(USART3, USART_IT_RXNE, ENABLE);
    USART_ITConfig(USART3, USART_IT_IDLE, ENABLE);

    USART_Cmd(USART3, ENABLE);
}

/**************************************************************************/
//串口2初始化函数
//baud:波特率
//TX-PA2		RX-PA3*/
/**************************************************************************/
void Usart2_Init(unsigned int baud)
{
	GPIO_InitTypeDef GPIO_InitStructure;
	USART_InitTypeDef USART_InitStructure;
	NVIC_InitTypeDef NVIC_InitStructure;
	DMA_InitTypeDef DMA_InitStructure;

	/* config USART2 clock: GPIOA 在 AHB1，USART2 在 APB1 */
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOA, ENABLE);
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOC, ENABLE);
	RCC_APB1PeriphClockCmd(RCC_APB1Periph_USART2, ENABLE);

	/* RST/CH GPIO config */
	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_1 | GPIO_Pin_2;
	GPIO_InitStructure.GPIO_Mode = GPIO_Mode_OUT;
	GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
	GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_UP;
	GPIO_Init(GPIOC, &GPIO_InitStructure);
	GPIO_SetBits(GPIOC, GPIO_Pin_1); 
	GPIO_SetBits(GPIOC, GPIO_Pin_2);

	/* USART2 GPIO config */
	/* Configure USART2 Tx (PA2) as AF push-pull and Rx (PA3) as AF with pull-up for F4 */
	/* TX PA2 */
	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_2;
	GPIO_InitStructure.GPIO_Mode = GPIO_Mode_AF;
	GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
	GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_UP;
	GPIO_Init(GPIOA, &GPIO_InitStructure);
	GPIO_PinAFConfig(GPIOA, GPIO_PinSource2, GPIO_AF_USART2);

	/* RX PA3 */
	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_3;
	GPIO_InitStructure.GPIO_Mode = GPIO_Mode_AF;
	GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
	GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_UP;
	GPIO_Init(GPIOA, &GPIO_InitStructure);
	GPIO_PinAFConfig(GPIOA, GPIO_PinSource3, GPIO_AF_USART2);

	/* USART2 mode config */
	USART_InitStructure.USART_BaudRate = baud;               
	USART_InitStructure.USART_WordLength = USART_WordLength_8b;
	USART_InitStructure.USART_StopBits = USART_StopBits_1;
	USART_InitStructure.USART_Parity = USART_Parity_No ;
	USART_InitStructure.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
	USART_InitStructure.USART_Mode = USART_Mode_Rx | USART_Mode_Tx;
	USART_Init(USART2, &USART_InitStructure); 

	NVIC_InitStructure.NVIC_IRQChannel = USART2_IRQn;         
	NVIC_InitStructure.NVIC_IRQChannelPreemptionPriority = 3; 
	NVIC_InitStructure.NVIC_IRQChannelSubPriority = 3;       
	NVIC_InitStructure.NVIC_IRQChannelCmd = ENABLE;         
	NVIC_Init(&NVIC_InitStructure);          

	USART_Cmd(USART2, ENABLE);
	/* 使能串口2接收/IDLE 中断
	注意：USART2 在此处使用 DMA 接收，开启 RXNE 中断会与 DMA 冲突并导致持续中断。
	因此在 DMA 模式下应禁用 RXNE，仅使用 IDLE 事件触发数据搬移处理。 */
	 USART_ITConfig(USART2, USART_IT_RXNE, DISABLE);
	 USART_ITConfig(USART2, USART_IT_IDLE, ENABLE);

	/* enable DMA1 clock (F4 在 AHB1) */
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_DMA1, ENABLE);

	/* 使用 F4 DMA Stream/Channel: 推荐 USART2_RX -> DMA1_Stream5, Channel 4 */
	DMA_DeInit(DMA1_Stream5);

 	while (DMA_GetCmdStatus(DMA1_Stream5) != DISABLE){}//等待DMA可配置

	DMA_InitStructure.DMA_Channel = DMA_Channel_4;
	DMA_InitStructure.DMA_PeripheralBaseAddr = (uint32_t)&USART2->DR;
	DMA_InitStructure.DMA_Memory0BaseAddr = (uint32_t)esp_dma_buf;
	DMA_InitStructure.DMA_DIR = DMA_DIR_PeripheralToMemory; /* peripheral -> memory */
	DMA_InitStructure.DMA_BufferSize = ESP_DMA_BUF_SIZE;
	DMA_InitStructure.DMA_PeripheralInc = DMA_PeripheralInc_Disable;
	DMA_InitStructure.DMA_MemoryInc = DMA_MemoryInc_Enable;
	DMA_InitStructure.DMA_PeripheralDataSize = DMA_PeripheralDataSize_Byte;
	DMA_InitStructure.DMA_MemoryDataSize = DMA_MemoryDataSize_Byte;
	DMA_InitStructure.DMA_Mode = DMA_Mode_Circular;
	DMA_InitStructure.DMA_Priority = DMA_Priority_High;
	DMA_InitStructure.DMA_FIFOMode = DMA_FIFOMode_Disable;
    DMA_InitStructure.DMA_FIFOThreshold = DMA_FIFOThreshold_Full;      /* 无效当 FIFO 关闭，但显式设定 */
    DMA_InitStructure.DMA_MemoryBurst = DMA_MemoryBurst_Single;
    DMA_InitStructure.DMA_PeripheralBurst = DMA_PeripheralBurst_Single;

	DMA_Init(DMA1_Stream5, &DMA_InitStructure);
	DMA_Cmd(DMA1_Stream5, ENABLE);

	/* 使能 USART2 的 DMA 接收请求 */
	USART_DMACmd(USART2, USART_DMAReq_Rx, ENABLE);

	/* 开启 USART IDLE 中断（用于检测帧间空闲） */
	USART_ITConfig(USART2, USART_IT_IDLE, ENABLE);
	NVIC_EnableIRQ(USART2_IRQn);
}


/**************************************************************************/
//串口3中断接收函数
/**************************************************************************/

u16 i3=0;
//20260319新增：记录USART3单帧是否溢出，避免索引回卷覆盖已接收内容
static uint8_t Usart3_RxOverflowFlag = 0;
void USART3_IRQHandler(void)
{
	u8 ch;
	
	if(USART_GetITStatus(USART3, USART_IT_RXNE) != RESET)
	{
		//Usart3_Rx_beginFlag=1;
//		USART_ClearITPendingBit(USART2,USART_IT_RXNE);
		
		ch  = USART_ReceiveData( USART3 );
		
		if( i3< ( RX_USART3_LEN - 1 ) )  
		{
				Usart3_buff [ i3++ ]  = ch;
		}
		else
		{
			//20260319新增：缓冲满时丢弃后续字节，等待IDLE后统一丢弃整帧
			Usart3_RxOverflowFlag = 1;
		}
	}
	 	 
	if ( USART_GetITStatus( USART3, USART_IT_IDLE ) == SET )                                     
	{

		USART_ClearFlag(USART3,USART_FLAG_ORE);  //??SR 
		USART_ReceiveData(USART3); //??DR 

		ch = USART_ReceiveData( USART3 );                                                        
//		//??SR???DR???Idle
//		i = USART2->SR;
//		i = USART2->DR;
		Usart3_buff[i3]='\0';
		if(Usart3_RxOverflowFlag)
		{
			//20260319新增：溢出帧直接置空，避免解析残帧触发no NNMI误判
			Usart3_buff[0] = '\0';
			Usart3_RxOverflowFlag = 0;
		}
		i3=0;
		//Usart3_Rx_beginFlag=1;
		Usart3_RxFlag=1;
		PRINTF("USART3 RECV!\r\n");
		if(Get_NSM_U1_init_flag())
		process_poll(&Node_Receive_Datatrans_process);
  }
}

// 用于关闭串口3
void Disable_USART3(void)
{
	if(waiting_ack())
	{
		//20260319新增：ACK等待窗口内保持RXNE开启，防止短ACK帧在窗口切换时丢失
		return;
	}
	USART_Cmd(USART3, DISABLE);
	USART_ITConfig(USART3, USART_IT_RXNE, DISABLE); // 关闭串口接受中断
}
// 用于打开串口3
void Enable_USART3(void)
{
	USART_Cmd(USART3, DISABLE);
	USART_ITConfig(USART3, USART_IT_RXNE, ENABLE); // 开启串口接受中断
	USART_Cmd(USART3, ENABLE);					   // 使能串口3
}
/***
u16 Usart3_RX_STA=0;//串口3接收状态标记
u8 RX_twice=0;
void USART3_IRQHandler(void) // 串口3中断服务程序
{
	u8 Res3;
#if SYSTEM_SUPPORT_OS // 如果SYSTEM_SUPPORT_OS为真，则需要支持OS.
	OSIntEnter();
#endif

	if (USART_GetITStatus(USART3, USART_IT_RXNE) != RESET) // 接收中断(接收到的数据必须是0x0d 0x0a结尾)
	{
		Res3 = USART_ReceiveData(USART3); // 读取接收到的数据
		//printf("%x\r\n",Res2);
		if ((Usart3_RX_STA & 0x8000) == 0) // 接收未完成
		{
			if (Usart3_RX_STA & 0x4000) // 接收到了0x0d
			{
				if (Res3 != 0x0a)
					Usart3_RX_STA = 0; // 接收错误,重新开始
				else
				{
					Usart3_buff[Usart3_RX_STA & 0X3FFF] = Res3;
					
					Usart3_RX_STA++;
					Usart3_RX_STA |= 0x8000;
					//PRINTF("接收完成\r\n");
					if(Usart3_RX_STA & 0x3FFF > 3)
					{
						Usart3_Rx_beginFlag=1;
						Usart3_RxFlag=1;
						
					}
					Usart3_RX_STA = 0;
				}
			}
			else // 还没收到0X0D
			{
				if (Res3 == 0x0d)
				{
					Usart3_RX_STA |= 0x4000;
				}
				else
				{
					if (Usart3_RX_STA &0x3FFF > (RX_USART3_LEN - 1))
						Usart3_RX_STA = 0; // 接收数据错误,重新开始接收
				}
				Usart3_buff[Usart3_RX_STA & 0X3FFF] = Res3;
				Usart3_RX_STA++;
			}
		}
	}

#if SYSTEM_SUPPORT_OS // 如果SYSTEM_SUPPORT_OS为真，则需要支持OS.
	OSIntExit();
#endif

	// 串口接收到信息后轮询sender进程把数据发送出去
	//		 process_poll(&sender_process);
}
***/

//串口常用函数

/***************** 发送一个16位数 **********************/
void Usart_SendHalfWord( USART_TypeDef * pUSARTx, uint16_t ch)
{
	uint8_t temp_h, temp_l;
	
	/* 取出高八位 */
	temp_h = (ch&0XFF00)>>8;
	/* 取出低八位 */
	temp_l = ch&0XFF;
	
	/* 发送高八位 */
	USART_SendData(pUSARTx,temp_h);	
	while (USART_GetFlagStatus(pUSARTx, USART_FLAG_TXE) == RESET);
	
	/* 发送低八位 */
	USART_SendData(pUSARTx,temp_l);	
	while (USART_GetFlagStatus(pUSARTx, USART_FLAG_TXE) == RESET);	
}
/*****************  发送一个字符 **********************/
void Usart_SendByte( USART_TypeDef * pUSARTx, uint8_t ch)
{
	USART_SendData(pUSARTx,ch);
		
	while (USART_GetFlagStatus(pUSARTx, USART_FLAG_TXE) == RESET);	
}

/*
*函数名称：	Usart_SendString
*函数功能：	串口数据发送
*入口参数：	USARTx：串口组
*		   str：要发送的数据
*		   len：数据长度
*使用场合：发送固定长度的二进制数据
*返回参数：	无		
*/
void Usart_SendString(USART_TypeDef *USARTx, unsigned char *str, unsigned short len)
{

	unsigned short count = 0;
	
	for(; count < len; count++)
	{
		USART_SendData(USARTx, *str++);									//发送数据
		while(USART_GetFlagStatus(USARTx, USART_FLAG_TC) == RESET);		//等待发送完毕
	}

}

/*
*函数名称：	Usart_SendString2
*函数功能：	串口数据发送
*入口参数：	pUSARTx：串口组
*		   str：要发送的数据
*使用场合：发送以 \0 结尾的文本数据
*返回参数：	无		
*/
void Usart_SendString2( USART_TypeDef * pUSARTx, char *str)
{
	unsigned int k=0;
  do 
  {
      Usart_SendByte( pUSARTx, *(str + k) );
      k++;
  } while(*(str + k)!='\0');
  
  while(USART_GetFlagStatus(pUSARTx,USART_FLAG_TC)==RESET)
  {}
}

/*
************************************************************
*	函数名称：	UsartPrintf
*
*	函数功能：	格式化打印
*
*	入口参数：	USARTx：串口组
*				fmt：不定长参
*
*	返回参数：	无		
************************************************************
*/
void UsartPrintf(USART_TypeDef *USARTx, char *fmt,...)
{

	unsigned char UsartPrintfBuf[296];
	va_list ap;
	unsigned char *pStr = UsartPrintfBuf;
	
	va_start(ap, fmt);
	vsnprintf((char *)UsartPrintfBuf, sizeof(UsartPrintfBuf), fmt, ap);							
	va_end(ap);
	
	while(*pStr != 0)
	{
		USART_SendData(USARTx, *pStr++);
		while(USART_GetFlagStatus(USARTx, USART_FLAG_TC) == RESET);
	}

}
/*
 * 函数名：itoa
 * 描述  ：将整形数据转换成字符串
 * 输入  ：-radix =10 表示10进制，其他结果为0
 *         -value 要转换的整形数
 *         -buf 转换后的字符串
 *         -radix = 10
 * 输出  ：无
 * 返回  ：无
 * 调用  ：被USART2_printf()调用
 */
static char *itoaa( int value, char *string, int radix )
{
    int     i, d;
    int     flag = 0;
    char    *ptr = string;

    /* This implementation only works for decimal numbers. */
    if (radix != 10)
    {
        *ptr = 0;
        return string;
    }

    if (!value)
    {
        *ptr++ = 0x30;
        *ptr = 0;
        return string;
    }

    /* if this is a negative value insert the minus sign. */
    if (value < 0)
    {
        *ptr++ = '-';

        /* Make the value positive. */
        value *= -1;
    }

    for (i = 10000; i > 0; i /= 10)
    {
        d = value / i;

        if (d || flag)
        {
            *ptr++ = (char)(d + 0x30);
            value -= (d * i);
            flag = 1;
        }
    }

    /* Null terminate the string. */
    *ptr = 0;

    return string;

} /* NCL_Itoa */


/*
 * 函数名：USART2_printf
 * 描述  ：格式化输出，类似于C库中的printf，但这里没有用到C库
 * 输入  ：-USARTx 串口通道，这里只用到了串口2，即USART2
 *		     -Data   要发送到串口的内容的指针
 *			   -...    其他参数
 * 输出  ：无
 * 返回  ：无 
 * 调用  ：外部调用
 *         典型应用USART2_printf( USART2, "\r\n this is a demo \r\n" );
 *            		 USART2_printf( USART2, "\r\n %d \r\n", i );
 *            		 USART2_printf( USART2, "\r\n %s \r\n", j );
 */
void USART2_printf( USART_TypeDef* USARTx, char *Data, ... )
{
	const char *s;
 	int d;   
  	char buf[16];

  	va_list ap;
  	va_start(ap, Data);

	while ( *Data != 0)     // 判断是否到达字符串结束符
	{				                          
		if ( *Data == 0x5c )  //'\'
		{									  
			switch ( *++Data )
			{
				case 'r':							          //回车符
					USART_SendData(USARTx, 0x0d);
					Data ++;
					break;

				case 'n':							          //换行符
					USART_SendData(USARTx, 0x0a);	
					Data ++;
					break;
				
				default:
					Data ++;
				    break;
			}			 
		}
		else if ( *Data == '%')
		{									  //
			switch ( *++Data )
			{				
				case 's':										  //字符串
					s = va_arg(ap, const char *);
          for ( ; *s; s++) 
					{
						USART_SendData(USARTx,*s);
						while( USART_GetFlagStatus(USARTx, USART_FLAG_TXE) == RESET );
          }
					Data++;
          break;

        case 'd':										//十进制
          d = va_arg(ap, int);
          itoaa(d, buf, 10);
          for (s = buf; *s; s++) 
					{
						USART_SendData(USARTx,*s);
						while( USART_GetFlagStatus(USARTx, USART_FLAG_TXE) == RESET );
          }
					Data++;
          break;
				 default:
						Data++;
				    break;
			}		 
		} /* end of else if */
		else USART_SendData(USARTx, *Data++);
		while( USART_GetFlagStatus(USARTx, USART_FLAG_TXE) == RESET );
	}
}
/*
************************************************************
*串口1中断函数	
************************************************************
*/
u16 i1=0;
void USART1_IRQHandler( void ) 
{	
	u8 ch;
	
	if(USART_GetITStatus(USART1, USART_IT_RXNE) != RESET)//读数据寄存器非空
	{
//		USART_ClearITPendingBit(USART2,USART_IT_RXNE); 
		ch  = USART_ReceiveData( USART1 );
		
		if( i1< ( RX_USART1_LEN - 1 ) )                       //预留1个字节写结束符
		{
				Usart1_buff [ i1++ ]  = ch;
		}
	}
	 	 
	if ( USART_GetITStatus( USART1, USART_IT_IDLE ) == SET )    //数据帧接收完毕
	{
		USART_ClearFlag(USART1,USART_FLAG_ORE);  //??SR 
		USART_ReceiveData(USART1); //??DR 
        Usart1_RxFlag=1;

		
		ch = USART_ReceiveData( USART1 );                        //由软件序列清除中断标志位(先读USART_SR，然后读USART_DR)
//		//??SR???DR???Idle
//		i = USART2->SR;
//		i = USART2->DR;
		Usart1_buff[i1]='\0';
		i1=0;
  }
}

void USART2_IRQHandler(void)
{
	//2025/12/11修正，要点：
    static uint16_t last_dma_pos = 0;
    volatile uint32_t tmp;
    uint16_t dma_pos;
    uint16_t cnt;

    uint16_t src_off;
    uint16_t old_occ;
    uint16_t overwritten;
    uint16_t first_part;
    uint16_t second_part;
    uint16_t remaining;
    uint16_t to_copy;
    uint16_t dst_space;
    uint32_t src_ptr_idx;
	uint16_t _i;

    if (USART_GetITStatus(USART2, USART_IT_IDLE) != RESET)
    {
        /* 读 SR/DR 清除 IDLE 标志（参考手册顺序）*/
        tmp = USART2->SR;
        tmp = USART2->DR;
        /* 计算 DMA 当前写入位置（从 0 增长到 ESP_DMA_BUF_SIZE-1）*/
		dma_pos = ESP_DMA_BUF_SIZE - DMA_GetCurrDataCounter(DMA1_Stream5);

        if (dma_pos != last_dma_pos)
        {
            /* 新到字节数（考虑 dma 环绕）*/
            if (dma_pos > last_dma_pos)
                cnt = dma_pos - last_dma_pos;
            else
                cnt = ESP_DMA_BUF_SIZE - last_dma_pos + dma_pos;

            /* 如果新增数据大于环形缓冲容量，只保留最新 ESP_RING_SIZE 字节 */
            if (cnt >= ESP_RING_SIZE) {
                src_off = (uint16_t)((dma_pos + ESP_DMA_BUF_SIZE - ESP_RING_SIZE) % ESP_DMA_BUF_SIZE);
                cnt = ESP_RING_SIZE;
            } else {
                src_off = last_dma_pos;
            }

            /* 计算当前环缓冲已占用字节数 */
            if (esp_ring_head >= esp_ring_tail)
                old_occ = esp_ring_head - esp_ring_tail;
            else
                old_occ = esp_ring_head + ESP_RING_SIZE - esp_ring_tail;

            /* 计算此次写入会覆盖的字节（需推进 tail） */
            if ((uint32_t)old_occ + (uint32_t)cnt > ESP_RING_SIZE)
                overwritten = (uint16_t)((uint32_t)old_occ + (uint32_t)cnt - ESP_RING_SIZE);
            else
                overwritten = 0;

            /* 源缓冲可能在 src_off 处到尾部有一段连续数据，其余为第二段 */
            first_part = (uint16_t)( (cnt <= (ESP_DMA_BUF_SIZE - src_off)) ? cnt : (ESP_DMA_BUF_SIZE - src_off) );
            second_part = cnt - first_part;

            /* 复制第一段（可能需要分多次复制到目标以处理目标环绕） */
            remaining = first_part;
            src_ptr_idx = src_off;
            while (remaining)
            {
                dst_space = (uint16_t)(ESP_RING_SIZE - esp_ring_head);
                to_copy = (remaining <= dst_space) ? remaining : dst_space;
                memcpy(&esp_ring_buf[esp_ring_head], &esp_dma_buf[src_ptr_idx], to_copy);
                esp_ring_head = (esp_ring_head + to_copy) % ESP_RING_SIZE;
                src_ptr_idx = (src_ptr_idx + to_copy) % ESP_DMA_BUF_SIZE;
                remaining -= to_copy;
            }

            /* 复制第二段（如果有） */
            remaining = second_part;
            while (remaining)
            {
                dst_space = (uint16_t)(ESP_RING_SIZE - esp_ring_head);
                to_copy = (remaining <= dst_space) ? remaining : dst_space;
                memcpy(&esp_ring_buf[esp_ring_head], &esp_dma_buf[src_ptr_idx], to_copy);
                esp_ring_head = (esp_ring_head + to_copy) % ESP_RING_SIZE;
                src_ptr_idx = (src_ptr_idx + to_copy) % ESP_DMA_BUF_SIZE;
                remaining -= to_copy;
            }

            /* 如果覆盖了旧数据，推进 tail 以丢弃被覆盖的最旧字节 */
            if (overwritten)
            {
                esp_ring_tail = (esp_ring_tail + overwritten) % ESP_RING_SIZE;
            }

            /* 更新上次 DMA 位置并唤醒解析进程（解析放到进程上下文） */
            last_dma_pos = dma_pos;
            process_poll(&ESP8266_Parser_Process);
        }

        USART_ClearITPendingBit(USART2, USART_IT_IDLE);
    }

    /* 其它中断处理保持原有逻辑（若需为 TXE/RXNE 等加入处理请保留） */
}

// 用于关闭串口2，提供给外界调用
void Disable_USART2(void)
{
	USART_Cmd(USART2, DISABLE);
	USART_ITConfig(USART2, USART_IT_RXNE, DISABLE); // 关闭串口接受中断
}
// 用于打开串口2，提供给外界调用
void Enable_USART2(void)
{
	USART_Cmd(USART2, DISABLE);
	USART_ITConfig(USART2, USART_IT_RXNE, ENABLE); // 开启串口接受中断
	USART_Cmd(USART2, ENABLE);					   // 使能串口2
}

u8 Usart2_GetRXFlag(void) //串口2中断标志，接收到STA给AP发送数据
{
	if(strstr(strEsp8266_Fram_Record .Data_RX_BUF,"+IPD"))
	{
		//strEsp8266_Fram_Record .InfBit .FramFinishFlag =0;
		return 1;
	}
	return 0;
}



void UART4_IRQHandler(void)
{
	static uint8_t RxState=0;
	static uint8_t pRxPacket=0;
	if(USART_GetITStatus(UART4, USART_IT_RXNE) != RESET) 
	{
		uint8_t RxData=USART_ReceiveData(UART4);
		if(RxState==0)  //接收可变长度文本数据包状态机
		{
			if(RxData=='@')
			{
				RxState=1;
				pRxPacket=0;
			}
		}
		else if(RxState==1)
		{
			if(RxData=='(')
			{
				RxState=2;
			}
			else
			{
				Usart4_RxPacket[pRxPacket]=RxData;
				pRxPacket++;
			}
		}
		else if(RxState==2)
		{
			if(RxData==')')
			{
				RxState=0;
				Usart4_RxPacket[pRxPacket]='\0';
				Usart4_RxFlag=1;
			}
		}
		USART_ClearFlag(UART4, USART_FLAG_RXNE);
	}
	
}


uint8_t Usart1_GetRxFlag(void)  //串口1中断标志
{
	if(Usart1_RxFlag==1)
	{
		Usart1_RxFlag=0;
		return 1;
	}
	return 0;
}

void Set_ESP8266_init_flag(void)
{
	ESP8266_init_flag=1;
}

void Usart3_ChangeRxBeginFlag(uint8_t flag)
{
	Usart3_Rx_beginFlag= flag;
}

/**
void Usart3_ResetRX_STA(void)
{
    Usart3_RX_STA=0;
}
**/

uint8_t Usart3_GetRxFlag(void)  
{
	if(Usart3_RxFlag==1)
	{
		Usart3_RxFlag=0;
		Usart3_Rx_beginFlag=0;
		return 1;
	}
	return 0;
}

uint8_t Usart4_GetRxFlag(void) 
{
	if(Usart4_RxFlag==1)
	{
		Usart4_RxFlag=0;
		return 1;
	}
	return 0;
}

uint8_t Usart3_GetRxBeginFlag(void)  
{
	return Usart3_Rx_beginFlag;
}

uint8_t Usart1_GetRxData(void)
{
	return Usart1_RxData;
}


