#ifndef __STMFLASH_H__
#define __STMFLASH_H__
#include "sys.h"  
//////////////////////////////////////////////////////////////////////////////////	 
//锟斤拷锟斤拷锟斤拷只锟斤拷学习使锟矫ｏ拷未锟斤拷锟斤拷锟斤拷锟斤拷锟缴ｏ拷锟斤拷锟斤拷锟斤拷锟斤拷锟斤拷锟斤拷锟轿猴拷锟斤拷途
//ALIENTEK战锟斤拷STM32锟斤拷锟斤拷锟斤拷
//STM32 FLASH 锟斤拷锟斤拷锟斤拷锟斤拷	   
//锟斤拷锟斤拷原锟斤拷@ALIENTEK
//锟斤拷锟斤拷锟斤拷坛:www.openedv.com
//锟睫革拷锟斤拷锟斤拷:2012/9/13
//锟芥本锟斤拷V1.0
//锟斤拷权锟斤拷锟叫ｏ拷锟斤拷锟斤拷鼐锟斤拷锟?
//Copyright(C) 锟斤拷锟斤拷锟斤拷锟斤拷锟斤拷锟斤拷锟接科硷拷锟斤拷锟睫癸拷司 2009-2019
//All rights reserved									  
//////////////////////////////////////////////////////////////////////////////////

//////////////////////////////////////////////////////////////////////////////////////////////////////
//锟矫伙拷锟斤拷锟斤拷锟皆硷拷锟斤拷锟斤拷要锟斤拷锟斤拷
#define STM32_FLASH_SIZE 512 	 		 // STM32 FLASH大小为512KB
#define STM32_FLASH_WREN 1               // 使能FLASH写入
//////////////////////////////////////////////////////////////////////////////////////////////////////

//FLASH基地址
#define STM32_FLASH_BASE 0x08000000 	//STM32 FLASH基地址
//FLASH锟斤拷锟斤拷锟斤拷值
 

u16 STMFLASH_ReadHalfWord(u32 faddr);		 
void STMFLASH_WriteLenByte(u32 WriteAddr,u32 DataToWrite,u16 Len);	
u32 STMFLASH_ReadLenByte(u32 ReadAddr,u16 Len);						
void STMFLASH_Write(u32 WriteAddr,u16 *pBuffer,u16 NumToWrite);		
void STMFLASH_Read(u32 ReadAddr,u16 *pBuffer,u16 NumToRead);   		

//锟斤拷锟斤拷写锟斤拷
void Test_Write(u32 WriteAddr,u16 WriteData);		

void STMFLASH_WriteData(u16 *pBuffer,u16 size);
void STMFLASH_WriteID(u16 *pBuffer,u16 size);
void STMFLASH_WriteStart(u16 *pBuffer,u16 size);
void STMFLASH_Clear_tag(void);

// 存储区域地址定义
extern u32 Data_storage_Startaddr;      // 数据存储起始地址
extern u32 id_storage_Startaddr;        // ID存储起始地址
extern u32 route_storage_Startaddr;     // 路由存储起始地址


void STMFLASH_RootWriteNode(u16 *nodeaddr,u16 status);
void STMFLASH_RootUpdateNode(u16 *nodeaddr,u16 status);
extern u32 root_storage_start_addr;

extern int route_nums;
#endif

















