#include <stm32f4xx.h>
#include <stdint.h>
#include <stdio.h>
#include <debug-uart.h>
#include <sys/process.h>
#include <sys/procinit.h>
#include <etimer.h>
#include <sys/autostart.h>
#include <clock.h>
#include "sys.h"
#include "led.h"
#include "autostart.h"
#include "delay.h"
#include "key.h"
#include "lcd.h"
#include "usart1.h"	 
// #include "nrf24l01.h" 	 
//#include "TIM_timer.h"
// #include "platform.h"
#include "radio.h"
#include "modbus.h"
//#include "sx1276-LoRa.h"
#include "NSM_U1.h"
#include "nullradio.h"
#include "rime.h"
#include "random.h"
#include "netstack.h"
#include "list.h"
#include "memb.h"
#include "sys/timer.h"
#include "ethernet.h"
#include <locale.h>
#include "nullradio.h"

#include "wdg.h"
#include "stmflash.h"

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

#define LORA_ROOT 0
#define LORA_NODE 1

#define Contiki_etimer_DelayMS(MS) \
   etimer_set(&et, MS/(1000/CLOCK_SECOND)); \
    PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&et))

unsigned int idle_count = 0;
static char buf[100];

int
main()
{
	NVIC_PriorityGroupConfig(NVIC_PriorityGroup_2); //设置中断优先级分组为组2：2位抢占优先级，2位响应优先级
	//TIM3_Int_Init(9,7199);//1ms	//TIM模块已跟随lora去除
	Usart1_Init(115200);  //串口1初始化为115200
	
	//STMFLASH_Clear_tag();
	//20260407调整：保持UART2初始化流程不变
	Usart2_Init(115200);
	Usart3_Init(115200); // 串口3初始化为115200,把接收数据字段的基地址也传进去初始化串口3
	usmart_init(10000);//对usmart组件进行初始化
	rtimer_init();//初始化rtimer//rtimer初始化要在netstack初始化之前
	clock_init();//初始化系统时钟

	process_init();//初始化进程管理
	ctimer_init();//初始化ctimer，主要是用process_start ctimer的进程
	random_init(clock_time());//初始化随机数发生器
	
	process_start(&etimer_process, NULL);//开启etimer_process//这里要注意的是初始化MODBUS协议栈会用到ctimer，所以ctimer初始化必须在modbus前进行，ctimer会用到etimer，所以也要先开启etimer进程

	if(Node_Type_Get()==LORA_ROOT)
	{
		ethernet_init();
		process_start(&ethernet_process,NULL);
	}
	netstack_init();//初始化协议栈

	process_start(&pending_packet_deal_process,NULL);

	IWDG_Init(6,1250*3);    //预分频数为256,重载值为1250*3,溢出时间为24s
	Modbus_Init();//初始化私有协议
	//20240315 在这里加个看门狗，必须在这加，前面有其他初始化
	//ethernet_cycle_answer();
	PRINTF("Processes running\r\n");
	while (1)
	{
		do
		{
		} while (process_run() > 0);
		idle_count++;
	}
	return 0;
}
