#ifndef _DHT11_H_
#define _DHT11_H_

#include <etimer.h>
#include "sys.h"

/******************************************************************************************/
/* DHT11 引脚 定义 */

#define DHT11_DQ_GPIO_PORT                  GPIOG
#define DHT11_DQ_GPIO_PIN                   SYS_GPIO_PIN9
#define DHT11_DQ_GPIO_CLK_ENABLE()          do{ RCC->AHB1ENR |= 1 << 6; }while(0)   /* PG口时钟使能 */

//20260326新增：在多中断场景下放宽应答等待窗口，降低初始化误判失败概率
#define DHT11_CHECK_TIMEOUT_US              200

/******************************************************************************************/

/* IO操作函数 */
#define DHT11_DQ_OUT(x)         sys_gpio_pin_set(DHT11_DQ_GPIO_PORT, DHT11_DQ_GPIO_PIN, x)  /* 数据端口输出 */
#define DHT11_DQ_IN             sys_gpio_pin_get(DHT11_DQ_GPIO_PORT, DHT11_DQ_GPIO_PIN)     /* 数据端口输入 */


uint8_t dht11_init(void);   /* 初始化DHT11 */
uint8_t dht11_check(void);  /* 检测是否存在DHT11 */
uint8_t dht11_read_data(uint8_t *temp,uint8_t *humi);   /* 读取温湿度 */

#endif
