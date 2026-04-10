#ifndef _NSM_U1_H_
#define _NSM_U1_H_

#include "stm32f4xx.h"
#include <stdio.h>
#include <stdlib.h>
#include "usart1.h"
#include "sys.h"
#include "contiki-net.h"

#define SETKEY 0
//20260319新增：统一NSM-U1接收payload上限，需与packetbuf扩容后的链路容量保持一致
#define NSM_U1_MAX_DATA_LEN 384

typedef enum
{
	RFs_IDLE,
    RFs_BUSY,
    RFs_RX_DONE,
    RFs_RX_TIMEOUT,
    RFs_TX_DONE,
    RFs_TX_TIMEOUT,
    RFs_LEN_ERROR,
    //RF_CHANNEL_EMPTY,
    //RF_CHANNEL_ACTIVITY_DETECTED,
}RFsprocessReturn;

typedef enum
{
    RF_STATE_IDLE,
    RF_STATE_RX_INIT,
    RF_STATE_RX_RUNNING,
    RF_STATE_RX_DONE,
    RF_STATE_RX_TIMEOUT,
    RF_STATE_TX_INIT,
    RF_STATE_TX_RUNNING,
    RF_STATE_TX_DONE,
    RF_STATE_TX_TIMEOUT,
    RF_STATE_CAD_INIT,
    RF_STATE_CAD_RUNNING,
    RF_STATE_CAD_DONE,
}tRFStates;

struct NSM_message
{
	u8 sender[5];
	u8 reciver;
	u8 RSSI[5];
	u8 noise[5];
	u16 len;
    //20260319新增：AT上报data字段为hex字符串，长度=2*len，需额外预留结束符
    u8 data[NSM_U1_MAX_DATA_LEN * 2 + 1];
};

PROCESS_NAME(Node_Receive_Datatrans_process);

u8 Find_char(char *a,char *b);
void NSM_U1_Init(u16 addr,u16 freq,u16 mode,u16 txpwr,u16 rate);
u8 Get_NSM_U1_init_flag(void);
void Set_NSM_U1_init_flag(u8 state);
//void NSM_U1_Init(char* addr,char* freq,char* mode,char* txpwr,char* rate);
uint8_t NSM_U1_send_message(char* dispbuf);
u8* NSM_U1_receive_message(u8 *buff,struct NSM_message *recv);
void ArrayToStr(u8* buff,u16 bufflen,char* outputstr,size_t outputsize);
void StrToBuff(char* str,u8* outputbuff,u16 len);
void NSM_U1_send(void);
void NSM_U1_SetRFstate(uint8_t state);
void NSM_U1_SetTxPacket(const void* buff,uint16_t size);
void NSM_U1_GetRxPacket(void* buff,uint16_t* size,u8* RSSI,u8* noise);
// void NSM_U1_send_Chinese_message(char *message,char *phonenumber);
u8 Usart1_Get_to(u8 i,u8* buf,size_t len);
uint32_t Get_result(void);
void Change_result(void);
uint32_t process(void);
void Receive_process(void);
#endif
