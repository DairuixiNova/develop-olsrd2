#include "LED.h"
#include "stm32f4xx.h"

/* 库函数版本的跑马灯（已移植到 STM32F4） */

void LED_Init(void)
{
	GPIO_InitTypeDef GPIO_InitStructure; // 初始化结构体

	/* F4: GPIO 外设时钟在 AHB1 总线上 */
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOB, ENABLE); // GPIOB
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOE, ENABLE); // GPIOE

	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_5;
	GPIO_InitStructure.GPIO_Mode = GPIO_Mode_OUT;
	GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
	GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_NOPULL;
	GPIO_Init(GPIOB, &GPIO_InitStructure);
	GPIO_SetBits(GPIOB, GPIO_Pin_5);

	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_5;
	GPIO_Init(GPIOE, &GPIO_InitStructure);
	GPIO_SetBits(GPIOE, GPIO_Pin_5);
}

/* 寄存器版本的跑马灯（下列示例为 STM32F1 风格寄存器操作，仅作参考；
   若目标为 STM32F4，则需使用对应 F4 的寄存器位域，以下代码非 F4 可直接使用。）
void LED_Init(void)
{
 	 RCC->APB2ENR|=1<<3;//使能PB PE的时钟 (F1 风格示例，仅供参考)
 	 RCC->APB2ENR|=1<<6;

 	 //设置PB5
 	 GPIOB->CRL&=0xFF0FFFFF;//清楚原本位上的数值再写入
 	 GPIOB->CRL|=0x00300000;//设置为通用推挽输出
 	 GPIOB->ODR|=1<<5;

 	 //设置PE5
 	 GPIOE->CRL&=0xFF0FFFFF;//清楚原本位上的数值再写入
 	 GPIOE->CRL|=0x00300000;//设置为通用推挽输出
 	 GPIOE->ODR|=1<<5;

}
*/
