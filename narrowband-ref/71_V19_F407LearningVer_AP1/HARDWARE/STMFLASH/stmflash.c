#include "stmflash.h"
#include "delay.h"
#include "usart.h"
#define STM32F4XX
#if defined(STM32F4XX)
#include "stm32f4xx_flash.h"

FLASH_Status STMFLASH_ErasePage(uint32_t Page_Address)
{
	uint32_t sector;
	if (Page_Address < 0x08004000U) sector = FLASH_Sector_0;
	else if (Page_Address < 0x08008000U) sector = FLASH_Sector_1;
	else if (Page_Address < 0x0800C000U) sector = FLASH_Sector_2;
	else if (Page_Address < 0x08010000U) sector = FLASH_Sector_3;
	else if (Page_Address < 0x08020000U) sector = FLASH_Sector_4;
	else if (Page_Address < 0x08040000U) sector = FLASH_Sector_5;
	else if (Page_Address < 0x08060000U) sector = FLASH_Sector_6;
	else if (Page_Address < 0x08080000U) sector = FLASH_Sector_7;
	else if (Page_Address < 0x080A0000U) sector = FLASH_Sector_8;
	else if (Page_Address < 0x080C0000U) sector = FLASH_Sector_9;
	else if (Page_Address < 0x080E0000U) sector = FLASH_Sector_10;
	else sector = FLASH_Sector_11;

	return FLASH_EraseSector(sector, VoltageRange_3);
}
#endif
 
//////////////////////////////////////////////////////////////////////////////////	 
//本程序只供学习使用，未经作者许可，不得用于其它任何用途
//ALIENTEK精英STM32开发板
//STM32 FLASH 驱动代码	   
//正点原子@ALIENTEK
//技术论坛:www.openedv.com
//修改日期:2012/9/13
//版本：V1.0
//版权所有，盗版必究。
//Copyright(C) 广州市星翼电子科技有限公司 2009-2019
//All rights reserved									  
//////////////////////////////////////////////////////////////////////////////////
 
/*
读取指定地址的半字(16位数据)
faddr:读地址(此地址必须为2的倍数!!)
返回值:对应数据.
*/
u16 STMFLASH_ReadHalfWord(u32 faddr)
{
	return *(vu16*)faddr; 
}


#if STM32_FLASH_WREN	//如果使能了写

/*
不检查的写入
WriteAddr:起始地址
pBuffer:数据指针
NumToWrite:半字(16位)数  
*/ 
void STMFLASH_Write_NoCheck(u32 WriteAddr,u16 *pBuffer,u16 NumToWrite)   
{ 			 		 
	u16 i;
	for(i=0;i<NumToWrite;i++)
	{
		FLASH_ProgramHalfWord(WriteAddr,pBuffer[i]);
	    WriteAddr+=2;//地址增加2.
	}  
}

#if STM32_FLASH_SIZE < 256
#define STM_SECTOR_SIZE 1024 //字节
#else 
#define STM_SECTOR_SIZE	2048
#endif		 
u16 STMFLASH_BUF[STM_SECTOR_SIZE/2];//最多是2K字节
/*
从指定地址开始写入指定长度的数据
WriteAddr:起始地址(此地址必须为2的倍数!!)
pBuffer:数据指针
NumToWrite:半字(16位)数(就是要写入的16位数据的个数.)
PS:一个字是32位，一个字节是8位
*/
void STMFLASH_Write(u32 WriteAddr,u16 *pBuffer,u16 NumToWrite)	
{
	u32 secpos;	   //扇区地址
	u16 secoff;	   //扇区内偏移地址(16位字计算)
	u16 secremain; //扇区内剩余地址(16位字计算)	   
 	u16 i;    
	u32 offaddr;   //去掉0X08000000后的地址
	if(WriteAddr<STM32_FLASH_BASE||(WriteAddr>=(STM32_FLASH_BASE+1024*STM32_FLASH_SIZE)))
	return;//非法地址
	FLASH_Unlock();						//解锁
	offaddr=WriteAddr-STM32_FLASH_BASE;		//实际偏移地址.
	secpos=offaddr/STM_SECTOR_SIZE;			//扇区地址  0~127 for STM32F103RBT6
	secoff=(offaddr%STM_SECTOR_SIZE)/2;		//在扇区内的偏移(2个字节为基本单位)
	secremain=STM_SECTOR_SIZE/2-secoff;		//扇区剩余空间大小(2个字节为基本单位)   
	if(NumToWrite<=secremain)
	secremain=NumToWrite;//不大于该扇区范围
	while(1) 
	{	
		STMFLASH_Read(secpos*STM_SECTOR_SIZE+STM32_FLASH_BASE,STMFLASH_BUF,STM_SECTOR_SIZE/2);//读出整个扇区的内容
		for(i=0;i<secremain;i++)//校验数据
		{
			if(STMFLASH_BUF[secoff+i]!=0XFFFF)break;//需要擦除  	  //flash操作只能将1变为0
		}
		if(i<secremain)//需要擦除
		{
			/* On STM32F4, use sector erase wrapper; on F1 the macro maps to existing function */
#if defined(STM32F4XX)
			STMFLASH_ErasePage(secpos*STM_SECTOR_SIZE+STM32_FLASH_BASE);
#else
			FLASH_ErasePage(secpos*STM_SECTOR_SIZE+STM32_FLASH_BASE);//擦除这个扇区
#endif
			for(i=0;i<secremain;i++)//复制
			{
				STMFLASH_BUF[i+secoff]=pBuffer[i];	  
			}
			STMFLASH_Write_NoCheck(secpos*STM_SECTOR_SIZE+STM32_FLASH_BASE,STMFLASH_BUF,STM_SECTOR_SIZE/2);//写入整个扇区  
		}else STMFLASH_Write_NoCheck(WriteAddr,pBuffer,secremain);//写已经擦除了的,直接写入扇区剩余区间. 				   
		if(NumToWrite==secremain)break;//写入结束了
		else//写入未结束
		{
			secpos++;				//扇区地址增1
			secoff=0;				//偏移位置为0 	 
		   	pBuffer+=secremain;  	//指针偏移
			WriteAddr+=secremain;	//写地址偏移	   
		   	NumToWrite-=secremain;	//字节(16位)数递减
			if(NumToWrite>(STM_SECTOR_SIZE/2))secremain=STM_SECTOR_SIZE/2;//下一个扇区还是写不完
			else secremain=NumToWrite;//下一个扇区可以写完了
		}	 
	};	
	FLASH_Lock();//上锁
}
#endif

/*
从指定地址开始读出指定长度的数据
ReadAddr:起始地址
pBuffer:数据指针
NumToWrite:半字(16位)数
*/
void STMFLASH_Read(u32 ReadAddr,u16 *pBuffer,u16 NumToRead)   	
{
	u16 i;
	for(i=0;i<NumToRead;i++)
	{
		pBuffer[i]=STMFLASH_ReadHalfWord(ReadAddr);//读取2个字节.
		ReadAddr+=2;//偏移2个字节.	
	}
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
//WriteAddr:起始地址
//WriteData:要写入的数据
void Test_Write(u32 WriteAddr,u16 WriteData)   	
{
	STMFLASH_Write(WriteAddr,&WriteData,1);//写入一个字 //?这里应当是写入半个字吧?
}

//如果没有写入过，该地址默认值应该为0x0000
//数据固化的开始地址
u32 Data_storage_Startaddr=(u32)(0x08012000);
//地址固化的开始地址
u32 id_storage_Startaddr=(u32)(0x08012000+2);
//路由固化的开始地址
u32 route_storage_Startaddr=(u32)(0x08012000+4);
//数据固化的当前地址
static u32 Data_storage_Curaddr=(u32)(0x08012000+4);

/*
函数：将传进来的u16类型的指针根据size大小写入到Data_storage_addr地址
这里的size是指u16类型的数据个数
*/
void STMFLASH_WriteData(u16 *pBuffer,u16 size)
{
	STMFLASH_Write(Data_storage_Curaddr,pBuffer,size);
	Data_storage_Curaddr+=size*2;
	//打印curaddr
	//printf("curaddr=%x\r\n",Data_storage_Curaddr);
}
void STMFLASH_WriteID(u16 *pBuffer,u16 size)
{
	STMFLASH_Write(id_storage_Startaddr,pBuffer,size);
}
void STMFLASH_WriteStart(u16 *pBuffer,u16 size)
{
	STMFLASH_Write(Data_storage_Startaddr,pBuffer,size);
}

//预留2*2^3*2*10=16k字节给前面的信息，这里开始是root存储节点信息的地方
u32 root_storage_start_addr=(u32)(0x08014000);    //定义基准位置
u32 root_storage_addr=(u32)(0x08014000);         //定义当前写的位置
int route_nums=0;
void STMFLASH_RootWriteNode(u16 *nodeaddr,u16 status)
{
	root_storage_addr=(u32)(root_storage_start_addr+4*route_nums);
	STMFLASH_Write(root_storage_addr,nodeaddr,1);
	root_storage_addr=(u32)(root_storage_start_addr+4*route_nums+2);
	STMFLASH_Write(root_storage_addr,&status,1);
	route_nums++;
	printf("root_storage_addr=%x\r\n",root_storage_addr);
	printf("route_nums=%d\r\n",route_nums);
}
//从root_storage_start_addr开始搜索，如果搜索到与nodeaddr相同的地址，就用status替换掉原来的status，如果没有就在后面新增
void STMFLASH_RootUpdateNode(u16 *nodeaddr,u16 status)
{
	u32 temp_addr=root_storage_start_addr;
	u16 temp_nodeaddr[1];
	u16 temp_status[1];
	int i;
	for(i=0;i<route_nums;i++)
	{
		STMFLASH_Read(temp_addr,temp_nodeaddr,1);
		if(temp_nodeaddr[0]==nodeaddr[0])
		{
			temp_addr+=2;
			STMFLASH_Write(temp_addr,&status,1);
			return;
		}
		temp_addr+=4;
	}
	// //如果没有找到，就新增
	// STMFLASH_RootWriteNode(nodeaddr,status);	//!节点未找到新增的功能没有启用！
}
u16 start_tag[2+4*100]={0x0000};
void STMFLASH_Clear_tag(void)
{
	printf("clear tag\r\n");
	STMFLASH_Write(Data_storage_Startaddr,start_tag,2+4*100);
	STMFLASH_Write(root_storage_start_addr,start_tag,2+4*100);
}

/*
!改进建议（后续修复补丁参考）：
!1) 清除逻辑
   - 不要用写 0x0000 模拟“清除”。若想恢复为未编程状态，应对所属扇区调用 FLASH_ErasePage，
     或提供一个 STMFLASH_EraseRange(startAddr, length) 接口并在 Clear_tag 中调用它。
   - 如果确实想将标记置为 0（逻辑清零），应明确注释并保留擦除/编程两种接口供不同语义使用。

2) start_tag 大小与语义
   - start_tag 长度 402 半字 = 804 字节；含义应明确：
     - 前 2 半字: 区域头或标识字段（4 字节）
     - 后 100 条 * 4 半字/条: 为 100 条记录预留，每条 8 字节（便于未来扩展）
   - 在注释中注明每条记录布局（当前实现实际每条用了 2 半字，若要扩展请统一格式）。

!3) root 节点持久化与恢复
   - route_nums 目前是 RAM 中的临时计数，设备重启会丢失。应在系统启动时扫描 root_storage_start_addr，
     读取存储区并根据“未写标记（0xFFFF 或 0x0000 约定）”重建 route_nums 和 root_storage_addr。
   - 建议提供函数 STMFLASH_RootInitFromFlash(void) 在启动时调用，保证一致性。

4) 原子性与写性能
   - STMFLASH_RootWriteNode 先写 nodeaddr 再写 status，会导致两次写操作。若所在扇区需擦除，每次写都会触发扇区读-擦-写，
     建议将完整记录（nodeaddr+status 或整个 8 字节记录）放入临时缓冲一次性写入，减少擦写次数并保证原子性。
   - 提供一个写返回值（bool/错误码），让调用方感知失败。

5) 边界与安全检查
   - 在写入前检查写地址是否超出预留区（保证不会覆盖后续数据/其它分区）。
   - 限制 route_nums 最大值（例如 100），并在超限时返回错误。

6) RootUpdateNode 行为修正
   - 目前若未找到节点，新增行被注释掉，应根据需求：
     - 如果需要：取消注释并调用 RootWriteNode；
     - 如果不需要：文档中注明不会自动新增。
   - 添加并发/重入保护（如果可能在多个任务中访问 Flash）。

7) 错误处理与日志
   - 所有写函数应返回状态码（例如 0 成功，非 0 表示失败），不要一味 void。
   - 在关键失败点打印错误（或通过上层处理）。

8) 文档与常量化
   - 用宏定义或注释明确所有地址、大小（Data_storage_Startaddr、root_storage_start_addr、预留条数、每条大小等）。
   - 在文件头添加区域布局图（地址、大小、用途），便于维护。

示例待实现补丁清单（按优先级）：
 - 实现 STMFLASH_EraseRange(start, len) 并在 Clear_tag 中使用擦除而非写 0x0000。
 - 启动时实现 STMFLASH_RootInitFromFlash() 恢复 route_nums/root_storage_addr。
 - 将 RootWriteNode 改为一次性写完整记录并返回错误码。
 - 给所有 STMFLASH_* 写函数添加返回值，调用处处理错误。
*/













