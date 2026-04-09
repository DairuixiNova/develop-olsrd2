#include <debug-uart.h>
#include <string.h>
#include <stm32f4xx.h>
#include <stm32f4xx_it.h>
#include <stdint.h>
#include <stdio.h>

void  
dbg_setup_uart(void)  
{  
    USART_InitTypeDef USART_InitStructure;  
    GPIO_InitTypeDef GPIO_InitStructure;  

    // Enable GPIOA (AHB1) and USART1 (APB2) clocks on F4
    RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOA, ENABLE);
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_USART1, ENABLE);

      //PA9 TX1 ??????  
    GPIO_InitStructure.GPIO_Pin= GPIO_Pin_9;  
    GPIO_InitStructure.GPIO_Speed= GPIO_Speed_50MHz;  
    GPIO_InitStructure.GPIO_Mode= GPIO_Mode_AF;  
    GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
    GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_NOPULL;
    GPIO_Init(GPIOA,&GPIO_InitStructure);  
    //PA10 RX1 ????  
    GPIO_InitStructure.GPIO_Pin= GPIO_Pin_10;  
    GPIO_InitStructure.GPIO_Speed= GPIO_Speed_50MHz;     
    GPIO_InitStructure.GPIO_Mode= GPIO_Mode_IN;  
    GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
    GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_UP;
    GPIO_Init(GPIOA,&GPIO_InitStructure);  

    USART_InitStructure.USART_BaudRate= 9600;  
    USART_InitStructure.USART_WordLength= USART_WordLength_8b;  
    USART_InitStructure.USART_StopBits= USART_StopBits_1;  
    USART_InitStructure.USART_Parity= USART_Parity_No;  
    USART_InitStructure.USART_HardwareFlowControl= USART_HardwareFlowControl_None;  
    USART_InitStructure.USART_Mode= USART_Mode_Rx | USART_Mode_Tx;  
    USART_Init(USART1,&USART_InitStructure);  

    //??USART1  
    USART_Cmd(USART1,ENABLE);  
  }  

int fputc(int ch, FILE* f)  
{
    USART_SendData(USART1,(uint8_t)ch);  
    while(USART_GetFlagStatus(USART1, USART_FLAG_TXE)== RESET );  
    return ch;  
}  