#include <stm32f4xx.h>
#include <stdint.h>
#include <stdio.h>
#include <debug-uart.h>
#include <sys/process.h>
#include <sys/procinit.h>
#include <etimer.h>
#include <sys/ctimer.h>
#include <sys/autostart.h>
#include <clock.h>
#include "sys.h"
#include "autostart.h"
#include "delay.h"
#include "usart1.h"	 
#include "../HARDWARE/SENSOR_FUNCTION/sensor_function.h"
#include "random.h"
#include "list.h"
#include "memb.h"
#include "sys/timer.h"
#include <locale.h>

#define DEBUG 1
#if DEBUG
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

//20260325新增：显式声明UART2解析/分发进程，避免工程索引下符号不可见
extern struct process sensor_uart2_parser_process;
extern struct process sensor_uart2_datatrans_process;


int main(void)
{
	NVIC_PriorityGroupConfig(NVIC_PriorityGroup_2);

	Usart1_Init(115200);
	Usart2_Init(115200);

	clock_init();
	process_init();
	ctimer_init();
	process_start(&etimer_process, NULL);

	//20260325新增：启动UART2接收解析与服务分发框架
	process_start(&sensor_uart2_parser_process, NULL);
	process_start(&sensor_uart2_datatrans_process, NULL);

	PRINTF("SENSOR_OUTPUT UART2 framework running\r\n");
	while (1)
	{
		do
		{
		} while (process_run() > 0);
	}
}
