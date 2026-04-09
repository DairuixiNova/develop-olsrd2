#include "sys.h"
// #include "bsp_SysTick.h"
#include "clock.h"
#include <string.h>
#include "NSM_U1.h"
//#include "radio.h"

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF( fmt, ... )    printf ( fmt, ##__VA_ARGS__ )
#else
#define PRINTF(...)
#endif

//20260319����������ATָ������ݣ����ⳤ֡����>255�ֽڣ�ƴ��Խ��
char dispbuf[896];
char nsmu1init[64];
char password[64];
//20260319�����������������ַ������棬���⽫����hexƴ�ӵ�64�ֽڻ��������Խ��
static char screenprintf[192];//����
//20260319������hex�ַ����������ݣ�֧�ָ���payload��2��hex�ַ�+������
static u8 Txbuff[800];
static u16 TxPacketSize=0;
//20260319���������սṹ��Ϊ��̬�洢�������ṹƵ��malloc���¶���Ƭ/����ʧ��
static struct NSM_message RecvStorage;
struct NSM_message* Recv = NULL;
static u8 RFstate=RF_STATE_IDLE;
static u8 dest[5]="0000";
static u8 wake='0';
static u8 QOS='0';
static u8 TTL='0';

//20260323新增：放宽发送应答等待窗口，降低中转高并发场景误判SEND_ERROR概率
#ifndef NSM_U1_CONF_SEND_WAIT_RETRY_COUNT
#define NSM_U1_SEND_WAIT_RETRY_COUNT 120
#else
#define NSM_U1_SEND_WAIT_RETRY_COUNT NSM_U1_CONF_SEND_WAIT_RETRY_COUNT
#endif

//20260323新增：统一发送成功关键字判断，兼容模块不同回包格式（+SEND:AT,OK / +SEND:OK / AT,OK）
static u8 nsm_send_reply_is_ok(const char *buf)
{
	if (buf == NULL) {
		return 0;
	}

	if (strstr(buf, "+SEND:AT,OK") != NULL ||
		strstr(buf, "+SEND:OK") != NULL ||
		strstr(buf, "AT,OK") != NULL) {
		return 1;
	}

	return 0;
}

PROCESS(Node_Receive_Datatrans_process, "Node_Receive_Datatrans");

/*
*�������ã��ַ���ƥ�Ժ���
*�������ƣ�Find_char(char *a,char *b) ;
*�ڲ�����������a   ����b  ��bΪ�Ӵ���
*����ֵ: 0��ʾƥ��ɹ���1��ʾƥ��ʧ��
*�޸����ڣ�2022��1��26��  �賿2��40
*���ߣ�(CSDN��)��ƨ��
*/
u8 Find_char(char *a,char *b) 
{ 

  if(strstr(a,b)!=NULL)
	    return 0;
	else
		return 1;
}

/*
*�������ã���Ѱ�����г��֡�/�����ŵ�λ��
*�ڲ�������i������¼ buf������� len���鳤��
*��⣺�ҵ�/֮������bufָ��Usart1_buff�е�ʣ�ಿ��
*����ֵ: i;���س��֡�/���ַ�����һ��������λ��
*/
u8 Usart1_Get_to(u8 i,u8* buf,size_t len) 
{
	//����TPUNB��������1���ͽ�32��һ���ַ����ֿ�
	u8 i0=0;
	memset(buf,0,sizeof(char)*len);
	while(Usart1_buff[i]!='/')
	{
		buf[i0]=Usart1_buff[i];
		i++;
		i0++;
	}
	i++;
	return i;
}

/*
*�������ã���ʼ��NSM-U1ģ��
*�������ڵ��ַ��Ƶ��ţ��ڵ�ģʽ��0=typeA��2=typeC��3=typeD�������书�ʣ�dBm�����տ����ʣ�1=2.4kbps,2=19.2kbps,3=76.8kbps��
*���̣���ʼ��NSM-U1�������ò�ͨ�����Դ������������Ϣ
!�����ָ��ش�
*�޸����ڣ�2024.10.29
*/
static u8 NSM_U1_init_flag=0;
void NSM_U1_Init(u16 addr,u16 freq,u16 mode,u16 txpwr,u16 rate) 
{
	Usart_SendString2(USART3,"+++\r\n");
	os_delay_ms(30);
	PRINTF("%s",(char*)Usart3_buff);
	sprintf(nsmu1init,"AT+NCONFIG=D2D,%x,%u,%u,%u,%u\r\n",addr,freq,mode,txpwr,rate);
	Usart_SendString2(USART3,nsmu1init);                            //��������
	memset(nsmu1init,0,sizeof(nsmu1init));
	os_delay_ms(500);
	PRINTF("%s",(char*)Usart3_buff);
	Usart_SendString2(USART3,"+++\r\n");
	os_delay_ms(20);
	Usart_SendString2(USART3,"AT+NCONFIG?\r\n");                    //nsm-u1�Ƿ����óɹ�
	os_delay_ms(200);
	PRINTF("%s",(char*)Usart3_buff);
	
	
	//while(Find_char((char*)Usart3_buff,"OK"));                      
	
	if(SETKEY)  //�Ƿ�������Կ
	{
		sprintf(password,"AT+SETKEY=ADD,012345678901234567890123456789AA,D6F3233F\r\n");
		Usart_SendString2(USART3,password);                            //nsm-u1�Ƿ��뵥Ƭ�������ӳɹ�
		os_delay_ms(200);	
		//printf("SET_KEY\r\n");
		//while(Find_char((char*)Usart3_buff,"OK"));                      
		PRINTF("SET_KEY_OK\r\n");
	}
	else
	{
		Usart_SendString2(USART3,"AT+SETKEY=DEL\r\n");
		PRINTF("RESET_KEY_OK\r\n");
	}
	memset(Usart3_buff,0,sizeof(Usart3_buff));
	Usart3_GetRxFlag();
	process_start(&Node_Receive_Datatrans_process, NULL);
	NSM_U1_init_flag=1;
	printf("NCONFIG_INIT_OK\r\n");
	//UsartPrintf(USART1,(char*)Usart3_buff);
}

u8 Get_NSM_U1_init_flag(void)
{
	return NSM_U1_init_flag;
}

void Set_NSM_U1_init_flag(u8 state)
{
	NSM_U1_init_flag=state;
}

/*
*�ڲ����������ȣ�С��400�������ݣ�Ŀ�ĵ�ַ���Ƿ��ѣ��ش��ȼ������ת������
*�޸����ڣ�2024.10.29
*ע�⣺���Է������ݣ����50�μ��ش�������Ϊ����ʧ��
*����ֵ��1���ͳɹ���0����ʧ��
*/
uint8_t NSM_U1_send_message(char* dispbuf)
{
	uint8_t ret=1;
	uint8_t i=0;
	//Delay_ms(10);
	Usart_SendString2(USART3,dispbuf);                            //����
	//os_delay_ms(10);	
	for(i=0;(i<NSM_U1_SEND_WAIT_RETRY_COUNT) && ret;i++)     //20260323调整：等待窗口可配置，默认120*10ms
	{
		os_delay_ms(10);		//?Ƶ������RF_RXTIMEOUT���ڽ��в�������debug����
								//!251222 ԭ������ʱ10ms 
		ret = nsm_send_reply_is_ok((char *)Usart3_buff) ? 0 : 1;
	}	
	//PRINTF("%s",(char*)Usart3_buff);
	//os_delay_ms(2);
	//Usart3_GetRxFlag();
	//Usart3_ResetRX_STA();
	//memset(Usart3_buff,0,sizeof(Usart3_buff));
	if(ret) 
	{
		PRINTF("SEND_ERROR\r\n");
		return 0;
	}
	else 
	{
		PRINTF("SEND_OK\r\n");
		return 1;
	}
	
} 

/*
*��������NSM_U1_send
*�������ܣ��Ӵ���1�յ�һ���ַ����󣬽��д���������(�磺003/112233/0002/000)
*���飺������ָ����͵�����1������1��Usart1_buff�յ����ݺ󣬵��øú������д���������
!�ú������͵�ATָ��Ŀ�ĵ�ַ��д��Ϊ�㲥��ַ0x0000
*����1����ָ���ʽ������/����/Ŀ�ĵ�ַ/�Ƿ���+QOS�ȼ�+���ת������
*/
void NSM_U1_send(void)
{
	u16 len1;
	unsigned int parsed_len;
	u8 len[4]="005";
	u8 data1[128]="1122334455";
	u8 dest1[5]="0002";
	u8 wake1=1;
	u8 QOS1=0;
	u8 TTL1=0;
	uint8_t i=0;
			PRINTF("%s",(char*)Usart1_buff);
			if(Usart1_buff[0]=='0')
			{
				memset(len,0,sizeof(len));
				if(Usart1_buff[1]=='0') len[0]=Usart1_buff[2];
				else 
				{
					len[0]=Usart1_buff[1];
					len[1]=Usart1_buff[2];
				}
				i=4;
			}
			else
			{
				i=Usart1_Get_to(i,len,sizeof(len));
			}
			parsed_len = 0;
			if (sscanf((char*)len, "%u", &parsed_len) != 1)
			{
				parsed_len = 0;
			}
			if (parsed_len > 0xFFFFu)
			{
				parsed_len = 0xFFFFu;
			}
			len1 = (u16)parsed_len;	//ȡ��ָ���е����ݳ���(u16��ʽ)
			i=Usart1_Get_to(i,data1,sizeof(data1));
			i=Usart1_Get_to(i,dest1,sizeof(dest1));
			wake1=Usart1_buff[i];
			QOS1=Usart1_buff[i+1];
			TTL1=Usart1_buff[i+2];
			
			GPIO_SetBits(GPIOB,GPIO_Pin_1);
			printf("USART1_Instruction_ready_to_send\r\n");			//ָ�������ɺ�׼��ͨ��NSM-U1����STָ��
			os_delay_ms(10);
			sprintf(dispbuf,"AT+SEND=%u,%s,%s,%c,%c,%c\r\n",len1,(char*)data1,"0000",wake1,QOS1,TTL1);
			NSM_U1_send_message(dispbuf); //�ѵ�ַ�̶���0000���㲥��ַ��
			GPIO_ResetBits(GPIOB,GPIO_Pin_1);
}

/*
*�������ã����մ�������
*���ܣ��������������еĸ����������Ҵ���NSM_message����
*�޸����ڣ�2024.11.1
*/
u8* NSM_U1_receive_message(u8 *buff,struct NSM_message *recv)
{
	u8 i=3;
	char lenn[8];
	unsigned int parsed_len;
	size_t data_hex_len;
	//UsartPrintf(USART1,(char*)buff);
	if(buff == NULL || recv == NULL)
	{
		return NULL;
	}
	while(i--)
	{
		buff++;
	}
	//����
	memset(screenprintf, 0, sizeof(screenprintf));
	//20260319���������ƴ���������������ȣ����ⳤ������ջ/ȫ�ֻ���
	(void)snprintf(screenprintf,sizeof(screenprintf),"DCV24(20,55,'recv:%.80s...',0);\r\n",buff);
	UartSend(screenprintf);
	//
	PRINTF("%s",(char*)buff);

	buff=Get_point_recv_limit(buff,',',recv->sender,sizeof(recv->sender));
	buff=Get_point_recv_limit(buff,',',recv->RSSI,sizeof(recv->RSSI));
	buff=Get_point_recv_limit(buff,',',recv->noise,sizeof(recv->noise));
	buff=Get_point_recv_limit(buff,',',(u8 *)lenn,sizeof(lenn));
	parsed_len = 0;
	if (sscanf(lenn, "%u", &parsed_len) != 1)
	{
		memset(Usart3_buff,0,sizeof(Usart3_buff));
		return NULL;
	}
	if (parsed_len > 0xFFFFu)
	{
		parsed_len = 0xFFFFu;
	}
	recv->len = (u16)parsed_len;
	if(recv->len > NSM_U1_MAX_DATA_LEN)
	{
		//20260319���������������ް�������������Խ����Ⱦ״̬��
		PRINTF("NSM_RX_LEN_TOO_LONG:%u\r\n", recv->len);
		memset(Usart3_buff,0,sizeof(Usart3_buff));
		return NULL;
	}
	//recv->reciver=*buff; 
	//buff++;
	buff=Get_point_recv_limit(buff,',',recv->data,sizeof(recv->data));
	data_hex_len = strlen((char *)recv->data);
	if(data_hex_len < ((size_t)recv->len * 2u))
	{
		//20260319����������hex�ֶ��볤�Ȳ�һ��ʱֱ�Ӷ�������ֹStrToBuff��Խ��
		PRINTF("NSM_RX_HEX_MISMATCH:len=%u hex=%u\r\n", recv->len, (unsigned int)data_hex_len);
		memset(Usart3_buff,0,sizeof(Usart3_buff));
		return NULL;
	}

	memset(Usart3_buff,0,sizeof(Usart3_buff));
	return buff;
	//buff=NULL;
}

void NSM_U1_SetRFstate(uint8_t state)
{
	RFstate=state;
}
/*********/
//�������ܣ���ʮ����������ת��ֵͬ���ַ���
//�ڲ�������buff��ʮ����������  bufflen�����鳤��  outputstr��������ַ���
//���أ���
//�޸����ڣ�2025.3.13
 /*******/
void ArrayToStr(u8* buff,u16 bufflen,char* outputstr,size_t outputsize)
{
	u16 i=0;
	size_t pos = 0;

	if(outputstr == NULL || outputsize == 0)
	{
		return;
	}

	outputstr[0] = '\0';
	for(i=0;i<bufflen;i++)
	{
		if((pos + 2) >= outputsize)
		{
			//20260319�����������������ʱ�ضϲ���֤�ַ�����β
			break;
		}
		(void)snprintf(outputstr + pos, outputsize - pos, "%02x", buff[i]);
		pos += 2;
	}
}
/*********/
//�������ܣ����ַ���ת��ֵͬ��ʮ����������
//�ڲ�������str���ַ���  bufflen���ַ�������  outputstr�����������
//���أ���
//�޸����ڣ�2025.3.13
 /*******/
void StrToBuff(char* str,u8* outputbuff,u16 len)
{
	char* p=NULL;
	char high=0;
	char low=0;
	u16 count=0;
	
	p=str;
	while(count<len)
	{
		high=((*p>'9')&&((*p<='F')||(*p<='f')))? *p-48-7:*p-48;
		low=((*(++p)>'9')&&((*p<='F')||(*p<='f')))? *p-48-7:*p-48;
		outputbuff[count]=((high & 0x0f)<<4 | (low & 0x0f));
		p++;
		count++;
	}
}

/*
*�������ܣ����÷������ݰ�
*�ڲ�������buff����Ҫ���͵İ�  size������С(����u8��ʽ��buff)
*���أ���
*���ܣ�������ķ��Ͳ���ת�����ַ��������뷢�ͻ�������
*�޸����ڣ�2025.2.27
*/
void NSM_U1_SetTxPacket(const void* buff,uint16_t size)
{
    TxPacketSize=size;
    //memcpy((void *)Txbuff, buff, (size_t)size);
	memset(Txbuff,0,sizeof(Txbuff));
	ArrayToStr((u8*)buff,size,(char*)Txbuff,sizeof(Txbuff));
	RFstate=RF_STATE_TX_INIT;
}

/*
*�������ܣ���ȡ���յ����ݰ�
*�ڲ�������buff���ⲿ��������ָ�������������ݰ�  size������С��ָ��
*���ܣ������ղ��ҽ�������������ݴ���ú������ڲ������У���ս����໺����
*���أ���
*�޸����ڣ�2025.2.27
*/
void NSM_U1_GetRxPacket(void* buff,uint16_t* size,u8* RSSI,u8* noise)
{
	if(Recv == NULL || buff == NULL || size == NULL || RSSI == NULL || noise == NULL)
	{
		return;
	}
	if(Recv->len > NSM_U1_MAX_DATA_LEN)
	{
		//20260319�����������Զ��ף������쳣���ȼ����´�
		*size = 0;
		Recv = NULL;
		return;
	}
	*size=Recv->len;
	StrToBuff((char *)Recv->data,buff,Recv->len);
	//memcpy((void *)buff, (void *)Recv->data, (size_t)*size);
	memcpy((void *)RSSI, (void *)Recv->RSSI, sizeof(Recv->RSSI));
	memcpy((void *)noise, (void *)Recv->noise, sizeof(Recv->noise));
	Recv = NULL;
}

/*
*�������ܣ��շ�״̬��
*�ڲ���������
*���أ����н��
*�޸����ڣ�2025.2.27
*/
uint32_t process(void)
{
	uint32_t results=RFs_BUSY;
	//u16 i=0;
	switch(RFstate)
	{
		case RF_STATE_IDLE:
			break;
		case RF_STATE_TX_INIT:
			(void)snprintf(dispbuf,sizeof(dispbuf),"AT+SEND=%u,%s,%s,%c,%c,%c\r\n",TxPacketSize,Txbuff,dest,wake,QOS,TTL);
			//����
			memset(screenprintf, 0, sizeof(screenprintf));
			//20260319������������ֻ��ʾǰ80��hex�ַ�����������ַ������
			(void)snprintf(screenprintf,sizeof(screenprintf),"DCV24(20,55,'send:%u,%.80s...',0);\r\n",TxPacketSize,Txbuff);
			UartSend(screenprintf);
			//
			PRINTF("%s",dispbuf);
			RFstate=RF_STATE_TX_RUNNING;
			break;
		case RF_STATE_TX_RUNNING:
			if(!NSM_U1_send_message(dispbuf))
			{
			    RFstate=RF_STATE_IDLE;
				results=RFs_TX_TIMEOUT;//collision
			}
			else
			{
				RFstate=RF_STATE_TX_DONE;
			}
			memset(dispbuf,0,sizeof(dispbuf));
			break;
		case RF_STATE_TX_DONE:
			RFstate=RF_STATE_RX_INIT;
			results=RFs_TX_DONE;
			break;
	}
	return results;
}

static u32 result=RFs_BUSY;
uint32_t Get_result(void)
{
	return result;
}

void Change_result(void)
{
	result=RFs_BUSY;
}

void Receive_process(void)
{
	if(!strrchr((char*)Usart3_buff,'M'))
			{
				//RFstate=RF_STATE_IDLE;
				result=RFs_IDLE;
				//Usart3_GetRxFlag();
				PRINTF("no NNMI drop!\r\n");
				PRINTF("%s\r\n",(char*)Usart3_buff);
				//Usart3_ResetRX_STA();
				//memset(Usart3_buff,0,sizeof(Usart3_buff));
			}
	else{
			memset(&RecvStorage, 0, sizeof(RecvStorage));
			Recv = &RecvStorage;
			//PRINTF("%s\r\n",(char*)Usart3_buff);
			if(NSM_U1_receive_message(strrchr((char*)Usart3_buff,'M'),Recv))
			//Usart3_ResetRX_STA();
			{
				//RFstate=RF_STATE_RX_DONE;
				result=RFs_RX_DONE;
				NETSTACK_RADIO.channel_clear();
			}
			else 
			{
				//20260319����������ʧ��ʱ��ʽ��λ���������ģ�������ָ��Ӱ�����֡
				Recv = NULL;
				//RFstate=RF_STATE_IDLE;
				result=RFs_IDLE;
			}
		}
}

PROCESS_THREAD(Node_Receive_Datatrans_process, ev, date)
//static int Node_Receive_Datatrans_process(struct pt *pt)
{
	//static struct etimer Node_Receive_Datatrans_et;
	//u16 i;

	PROCESS_BEGIN();

	while (1)
	{
		Enable_USART3();
		PRINTF("Node_Receive_Datatrans_process Ready!\r\n");
		PROCESS_WAIT_EVENT();
		Disable_USART3();
		Receive_process();
		//i=0;
			/*** 
			etimer_set(&Node_Receive_Datatrans_et, CLOCK_SECOND /10 * WAIT_DATA_FROM_UART3); // 等待传感终�??的传感器数据，超时就发送历史数�?
			Enable_USART3();
			PROCESS_WAIT_EVENT_UNTIL(ev == PROCESS_EVENT_TIMER || ev == PROCESS_EVENT_POLL);
			if(ev == PROCESS_EVENT_TIMER)
			{
				RFstate=RF_STATE_IDLE;
				result=RFs_RX_TIMEOUT;
				PROCESS_YIELD();
				//Usart3_ChangeRxBeginFlag(0);
				//PRINTF("%s\r\n",(char*)Usart3_buff);
				//memset(Usart3_buff,0,sizeof(Usart3_buff));
			}
			else
			{
				etimer_stop(&Node_Receive_Datatrans_et);
				RFstate=RF_STATE_RX_RUNNING;
			}
			//Disable_USART3();
			
			if(!strrchr((char*)Usart3_buff,'M'))
			{
				//RFstate=RF_STATE_IDLE;
				result=RFs_IDLE;
				//Usart3_GetRxFlag();
				PRINTF("no NNMI drop!\r\n");
				PRINTF("%s\r\n",(char*)Usart3_buff);
				//Usart3_ResetRX_STA();
				//memset(Usart3_buff,0,sizeof(Usart3_buff));
			}
			else{
			Recv=(struct NSM_message*)malloc(sizeof(struct NSM_message));
			//PRINTF("%s\r\n",(char*)Usart3_buff);
			if(NSM_U1_receive_message(strrchr((char*)Usart3_buff,'M'),Recv))
			//Usart3_ResetRX_STA();
			{
				//RFstate=RF_STATE_RX_DONE;
				result=RFs_RX_DONE;
				NETSTACK_RADIO.channel_clear();
			}
			else 
			{
				//RFstate=RF_STATE_IDLE;
				result=RFs_IDLE;
			}
			}
	***/
		//return result;

	}
	PROCESS_END();
}

/**************************************************************************/
//�������ã��������Ķ��ź���
//�������ƣ�sim900a_send_Chinese_message(char *message,char *phonenumber)(uint8_t number);
//�ڲ�������message phonenumber
//�޸����ڣ�2022��1��26��  �賿2��40
/**************************************************************************/
// void NSM_U1_send_Chinese_message(char *message,char *phonenumber)
// { 
	
// 	Usart_SendString2(USART3,"AT\r\n");                           //SIM900A�Ƿ��뵥Ƭ�������ӳɹ�
// 	Delay_ms(200);	
// 	while(Find_char((char*)Usart3_buff,"OK"));                     //�ַ���ƥ�Ժ���   
// 	printf("Chinese_message_OK1\r\n");	
	
// 	Usart_SendString2(USART3,"AT+CSCS=\"UCS2\"\r\n");               //���Ķ���ָ��1
// 	Delay_ms(200);	
// 	while(Find_char((char*)Usart3_buff,"OK"));                       
// 	printf("Chinese_message_OK4\r\n");
	
// 	Usart_SendString2(USART3,"AT+CMGF=1\r\n");                     //���Ķ���ָ��2
// 	Delay_ms(200);	
// 	while(Find_char((char*)Usart3_buff,"OK"));  
// 	printf("Chinese_message_OK3\r\n");
	
// 	Usart_SendString2(USART3,"AT+CSCA?\r\n");                     //���Ķ���ָ��2
// 	Delay_ms(200);	
// 	while(Find_char((char*)Usart3_buff,"OK"));  
// 	printf("Chinese_message_OK5\r\n");
	
// 	Usart_SendString2(USART3,"AT+CSMP=17,167,0,25\r\n");            //���Ķ���ָ��2
// 	Delay_ms(200);	
// 	while(Find_char((char*)Usart3_buff,"OK"));  
// 	printf("Chinese_message_OK6\r\n");
	
// 	sprintf(Txbuff,"AT+CMGS=\"%s\"\r\n",phonenumber);
// 	Usart_SendString2(USART3,Txbuff);                             //���Ķ���ָ��3
// 	Delay_ms(200);
// 	while(Find_char((char*)Usart3_buff,"OK")); 
// 	printf("Chinese_message_OK7\r\n");
	
// 	Usart_SendString2(USART3,message);                              //���Ķ���ָ��4
// 	Delay_ms(200);
// 	while(Find_char((char*)Usart3_buff,"OK"));  
// 	printf("Chinese_message_OK8\r\n");
	
// 	Usart_SendHalfWord(USART3,0x1A);                                //���Ľ���ָ��
// 	Delay_ms(2000);  //��ʱ����
// 	while(Find_char((char*)Usart3_buff,"OK"));  
// 	printf("Chinese_message_OK9\r\n");
// } 
