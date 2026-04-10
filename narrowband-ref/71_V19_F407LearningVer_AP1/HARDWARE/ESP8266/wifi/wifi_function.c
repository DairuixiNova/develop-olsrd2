#include <string.h> 
#include <stdio.h>  
#include <stdlib.h>
#include "bsp_SysTick.h"
#include "clock.h"
#include "usart1.h"
#include "wifi_function.h"
#include "core_cm4.h"


#define DEBUG 1
#if DEBUG
#define PC_Usart( fmt, ... )      printf ( fmt, ##__VA_ARGS__ )
#else
#define PC_Usart( fmt, ... )
#endif

extern linkaddr_t link_root_addr;


/* ========== 消息池配置 ========== */
/* 根据内存与并发需要调整数量 */
#ifndef ESP_MSG_POOL_SIZE
#define ESP_MSG_POOL_SIZE 8
#endif
/* short lock to prevent parser/consumer race during active AT queries */
static volatile uint8_t esp_parser_busy = 0;    /* 请求占用解析器（1 表示请求） */
static volatile uint8_t esp_parser_running = 0; /* 解析器实际在运行（1 表示正在运行） */
/* 线性化时使用的最大临时缓冲（应 >= 最大可能单帧大小） */
#define PARSE_LINEAR_BUF_SIZE 512
static struct ESP_message esp_msg_pool[ESP_MSG_POOL_SIZE];
static uint8_t esp_msg_pool_inuse[ESP_MSG_POOL_SIZE]; /* 0 free, 1 used */
/* 简短的临界区保护（在无 RTOS 下用禁中断保护即可） */
void lock_irq(void)   { __disable_irq(); }
void unlock_irq(void) { __enable_irq(); }

//传感器数据临时存储
static uint8_t sensor_data[150];
static uint16_t sensor_data_len;

//20260320新增：调试输出原始HEX，避免将二进制payload按字符串打印导致乱码/误判
static void debug_print_hex_line(const char *tag, const uint8_t *data, uint16_t len)
{
    uint16_t i;
    if (tag == NULL)
    {
        tag = "HEX";
    }
    if (data == NULL)
    {
        PC_Usart("%s len=0 (null)\n", tag);
        return;
    }

    PC_Usart("%s len=%u hex=", tag, (unsigned)len);
    for (i = 0; i < len; i++)
    {
        PC_Usart("%02X", data[i]);
        if (i + 1 < len)
        {
            PC_Usart(" ");
        }
    }
    PC_Usart("\n");
}

/* parser 优先从池分配；若池空则退回 malloc */
struct ESP_message *esp_msg_alloc(void)
{
	struct ESP_message *m = NULL;
	int i;
	lock_irq();
	for (i = 0; i < ESP_MSG_POOL_SIZE; i++) {
		if (!esp_msg_pool_inuse[i]) {
			esp_msg_pool_inuse[i] = 1;
			m = &esp_msg_pool[i];
			break;
		}
	}
	unlock_irq();

    if (m) {
        memset(m, 0, sizeof(struct ESP_message));
        return m;
    }
    /* 池空：尝试堆分配（慎用） */
    m = (struct ESP_message *)malloc(sizeof(struct ESP_message));
    if (m) memset(m, 0, sizeof(struct ESP_message));
    return m;
}

// ---- ESP8266 send queue implementation ----
static EspSendItem esp_send_queue[ESP_SEND_QUEUE_SIZE];
static volatile uint8_t esp_q_head = 0;
static volatile uint8_t esp_q_tail = 0;
static volatile uint8_t esp_tx_in_progress = 0;

/* --- 统计变量（便于调试） */
volatile uint32_t esp_stats_cmd_timeouts = 0;
volatile uint32_t esp_stats_cmd_matches = 0;
volatile uint32_t esp_stats_alloc_fail = 0;
/* 临时线性化缓冲，用于等待命令响应（长度与 PARSE_LINEAR_BUF_SIZE 保持一致） */
static char esp_linear_temp[PARSE_LINEAR_BUF_SIZE];
/* 在环形缓冲中线性化并返回当前可见字节数（不改变 tail） */
static uint16_t esp_linearize_from_tail(char *out, uint16_t max_len)
{
    uint16_t head, tail, avail, copy_len, first;
    lock_irq();
    head = esp_ring_head;
    tail = esp_ring_tail;
    unlock_irq();
    avail = ring_available(head, tail);
    if (avail == 0) return 0;
    copy_len = (avail > (max_len - 1)) ? (max_len - 1) : avail;
    if (tail + copy_len <= ESP_RING_SIZE) {
        memcpy(out, &esp_ring_buf[tail], copy_len);
    } else {
        first = ESP_RING_SIZE - tail;
        memcpy(out, &esp_ring_buf[tail], first);
        memcpy(out + first, &esp_ring_buf[0], copy_len - first);
    }
    out[copy_len] = '\0';
    return copy_len;
}

/* 等待环形缓冲中出现 needle（会消费匹配到位置以前的所有字节）
   返回已消费字节数（>0）表示匹配并消费，-1 表示超时未匹配 */
int esp_wait_for_str(const char *needle, unsigned int timeout_ms, char *outbuf, size_t outbuf_size)
{
    /*
     * The system tick in this project is 10ms (CLOCK_SECOND = 100),
     * so sleeping for 1ms using os_delay_ms(1) does not actually wait.
     * Convert timeout_ms to 10ms ticks to avoid busy-looping and
     * ensure accurate timeout behavior.
     */
    unsigned int ticks = (timeout_ms + 9) / 10; /* number of 10ms ticks */
    size_t needle_len = strlen(needle);

    if (!needle || needle_len == 0) return -1;

    while (ticks > 0) {
        uint16_t found_pos = 0;
        uint16_t consume = 0;
        uint16_t copy_len = esp_linearize_from_tail(esp_linear_temp, PARSE_LINEAR_BUF_SIZE);
        if (copy_len) {
            char *p = strstr(esp_linear_temp, needle);
            if (p) {
                /* 计算要消费的字节数 = p - temp + needle_len */
                found_pos = (uint16_t)(p - esp_linear_temp);
                consume = (uint16_t)(found_pos + needle_len);
                /* 读取要返回的数据（可选） */
                if (outbuf && outbuf_size) {
                    size_t tocopy = (consume < (int)outbuf_size - 1) ? consume : (outbuf_size - 1);
                    /* 需要从环形缓冲把这 consume 字节实际复制出来 */
                    uint16_t head, tail;
                    lock_irq();
                    head = esp_ring_head;
                    tail = esp_ring_tail;
                    unlock_irq();
                    if (tail + tocopy <= ESP_RING_SIZE) {
                        memcpy(outbuf, &esp_ring_buf[tail], tocopy);
                    } else {
                        uint16_t first = ESP_RING_SIZE - tail;
                        if (first > tocopy) first = tocopy;
                        memcpy(outbuf, &esp_ring_buf[tail], first);
                        if (tocopy > first) memcpy(outbuf + first, &esp_ring_buf[0], tocopy - first);
                    }
                    outbuf[tocopy] = '\0';
                }
                /* 推进 tail */
                lock_irq();
                esp_ring_tail = (esp_ring_tail + consume) % ESP_RING_SIZE;
                unlock_irq();
                esp_stats_cmd_matches++;
                return (int)consume;
            }
        }
        /* wait one tick (10ms) */
        os_delay_ms(10);
        ticks--;
    }
    esp_stats_cmd_timeouts++;
    return -1;
}

/* 发送命令并等待匹配 reply1 或 reply2（若其中一个为 NULL 则只检查另一个） */
bool esp_cmd_send_and_wait(const char *cmd, const char *reply1, const char *reply2, unsigned int timeout_ms)
{
    /* 发送命令（不再清理旧 Data_RX_BUF） */
    ESP8266_Usart("%s\r\n", cmd);

    /* 若两者都为 NULL，立即认为成功 */
    if (!reply1 && !reply2) return true;

    /* 若需要等待响应，则请求解析器独占后再等待（避免后台 parser 消费响应） */
    if (reply1 || reply2) {
        unsigned int wait = 0;
        esp_parser_busy = 1;
        while (esp_parser_running && (wait < 50)) { os_delay_ms(10); wait++; }

        if (reply1) {
            if (esp_wait_for_str(reply1, timeout_ms, esp_linear_temp, sizeof(esp_linear_temp)) >= 0) {
                esp_parser_busy = 0;
                return true;
            }
        }
        if (reply2) {
            if (esp_wait_for_str(reply2, timeout_ms, esp_linear_temp, sizeof(esp_linear_temp)) >= 0) {
                esp_parser_busy = 0;
                return true;
            }
        }
        esp_parser_busy = 0;
    }
    return false;
}

/*
 * 函数名：ESP8266_Cmd
 * 描述  ：对WF-ESP8266模块发送AT指令
 * 输入  ：cmd，待发送的指令
 *         reply1，reply2，期待的响应，为NULL表不需响应，两者为或逻辑关系
 *         waittime，固定的等待响应的时间
 * 返回  : 1，指令发送成功
 *         0，指令发送失败
 * 调用  ：被外部调用
 */
bool ESP8266_Cmd ( char * cmd, char * reply1, char * reply2, u32 waittime )
{
    /* 发送并等待 ring-buffer 中的响应（不再依赖 Data_RX_BUF） */
    return esp_cmd_send_and_wait(cmd, reply1, reply2, (unsigned int)waittime);
}

void IDx_connect_check(u8 ID) //wifi初始化使用，检测IDx的STA连接
{
    char buff[16];
	int r  = 0;
    sprintf(buff, "%d,CONNECT", ID);
    /* 使用 esp_wait_for_str 等待连接消息，超时后继续重试 */
    while (1) {
		PC_Usart("%d,CONNECT\r\n", ID);
        /* 占用解析器并等待消息，避免后台 parser 抢占 */
        {
            unsigned int wait = 0;
            esp_parser_busy = 1;
            while (esp_parser_running && (wait < 500)) { os_delay_ms(1); wait++; }
            r = esp_wait_for_str(buff, 1000, esp_linear_temp, sizeof(esp_linear_temp)); // 等 1s
            esp_parser_busy = 0;
        }
        if (r >= 0) {
            PC_Usart("\r\nID%d:连接成功\r\n", ID);
            break;
        }
		os_delay_ms(1000);
    }
}

u8 IDx_status_check(u8 ID)
{
    int wait_ms = 0;
    u8 wait = 0;
    int r;
    u8 target = ID;
    const char *needle = "+CIPSTATUS:";
    char *p = esp_linear_temp;
    int found_id = -1;
    /* 等待发送进程释放串口，避免并发发送冲突 */
    while (esp_is_tx_in_progress() && (wait_ms < 5000)) {
        os_delay_ms(10);
        wait_ms += 10;
    }

    /* 请求解析器空闲，并等待当前运行的解析器退出（短超时保护） */
    esp_parser_busy = 1;
    while (esp_parser_running && (wait < 500)) { os_delay_ms(1); wait++; }
    /* 现在安全进行主动查询（esp_wait_for_str 会推进 tail 并把回显写入 esp_linear_temp） */

    ESP8266_Usart("AT+CIPSTATUS\r\n");
    r = esp_wait_for_str("OK", 5000, esp_linear_temp, sizeof(esp_linear_temp));

    /* 解析完成后立即释放解析锁，尽量缩短占用时间 */
    esp_parser_busy = 0;

    if (r < 0) {
        /* 超时或无返回 */
        return STA_DISCONNECTED;
    }

    /* 兼容 ID 以字符或数值形式传入 */
    if (ID >= '0' && ID <= '9') target = ID - '0';

    /* 在 esp_linear_temp 中查找所有 +CIPSTATUS: 行 */
    while ((p = strstr(p, needle)) != NULL) {
        p += strlen(needle);
        while (*p == ' ' || *p == '\t') p++;
        if (sscanf(p, "%d", &found_id) == 1) {
            if ((u8)found_id == target) 
            {
            return STA_CONNECTED;
            }
        }
        /* 继续扫描下一个 +CIPSTATUS: */
    }
    return STA_DISCONNECTED;
}

/* Wifi 帧缓冲（参考大小，按需调整） */
#define WIFI_TX_BUF_MAX 512
static uint8_t Wifi_TX_BUFF[WIFI_TX_BUF_MAX];
static uint16_t Wifi_TX_LEN = 0;
void Wifi_Package_Prepare(uint8_t service_type, uint8_t msg_type, const uint8_t *message, uint8_t len)
{
    u16 need_len;
    need_len = len + 4;
    if(need_len > WIFI_TX_BUF_MAX)
    {
        /*数据过多，截断*/
        //20260318新增：len为uint8_t，避免常量截断告警
        len = (uint8_t)(((WIFI_TX_BUF_MAX - 4) > 0xFF) ? 0xFF : (WIFI_TX_BUF_MAX - 4));
        need_len = WIFI_TX_BUF_MAX;
    }
    Wifi_TX_BUFF[0] = WIFI_FRAME_START;   /* 0xFF - 和 wifi_function.h 保持一致 */
    Wifi_TX_BUFF[1] = service_type;
    Wifi_TX_BUFF[2] = msg_type;
    Wifi_TX_BUFF[3] = len; /* 若需要支持大于255可扩展格式 */
    if(len > 0)
    {
        memcpy(&Wifi_TX_BUFF[4], message, len);
    }
    Wifi_TX_LEN = need_len;
}

u8 Wifi_Package_Send(uint8_t id)
{
    uint8_t dest_id;
    uint8_t ret;
    if(Wifi_TX_LEN == 0)
    {
        return 0;   /* 无数据可发 */
    }
#if UART2_RAW_FRAME_MODE
    //20260324新增：UART2原始帧模式统一走二进制直发，不经过AT+CIPSEND
    Usart_SendString(USART2, Wifi_TX_BUFF, (unsigned short)Wifi_TX_LEN);
    return 1;
#else
    dest_id = id;
     /* 兼容 ID 传入 ASCII 字符 '0'..'9' 的情况 */
    if (dest_id >= '0' && dest_id <= '9') dest_id = (uint8_t)(dest_id - '0');   
    ret = ESP8266_SendData(dest_id, (int)Wifi_TX_LEN, Wifi_TX_BUFF);
    return ret;
#endif
}

void Sensor_chat_response(uint8_t *message, uint16_t len, const linkaddr_t *from)
{



}


/*
* 函数名：ESP8266_SendData
* 描述  ：WIFI AP向STA模块发送数据
* 输入  ：id,len,data，待发送的数据
!后期注意网关向最底层某个STA发送数据时如何打通整体逻辑
!函数的发送返回判断和id判断存在一定缺陷，后期修正
!目前连接的id数量只允许为2个
*/
u8 ESP8266_SendData(u8 id,int len,u8 *data)
{
	char command[32];
    if(data == NULL || len <= 0)
    {
        return 0;
    }
	sprintf(command,"AT+CIPSEND=%d,%d",(int)id,len);
	//PC_Usart("%s",command);
    if(!ESP8266_Cmd(command,">",NULL,1000))
    {
        return 0;
    }
    //20260319新增：按声明长度发送原始字节，禁止附加"\r\n"破坏业务帧
    Usart_SendString(USART2, data, (unsigned short)len);
	os_delay_ms(500);
	switch(id){
		case 0:
			/***
			ESP8266_Cmd ( "AT+CIPSEND=0,17",">", NULL, 500 );  //向已连接的设备0发送数据
			ESP8266_Usart ( "%s\r\n", msg );	
			delay_ms(1200);
			***/
			break;
		case 1:
			/***
			ESP8266_Cmd ( "AT+CIPSEND=1,17",">", NULL, 500 );  //向已连接的设备1发送数据
			ESP8266_Usart ( "%s\r\n", msg );
			delay_ms(1200);
			***/
			break;
		default:
			PC_Usart("\r\n没有该设备ID!\r\n");
			return 0;
		}
	return 1;
}
/*
** 函数名：ESP8266_AP_init
*  描述  ：初始化ESP8266模块为AP模式
*/
void ESP8266_AP_init ( void ) //AP模式初始化
{
	u8 i=0;
	u8 ret = 0;
    PC_Usart("\r\nESP8266 AP Init Start\r\n");                            //打印测试例程提示信息
	ret += ESP8266_Cmd ( "AT", "OK", NULL, 1000 );
	ret += ESP8266_Cmd ( "AT+CWMODE=2", "OK", NULL, 1000 );   //设置为AP模式，即主机模式
	// ret += ESP8266_Cmd ( "AT+RST", "OK", "ready", 5000 );	  //复位后生效
	// PC_Usart("Connect before:ret = %d\r\n",ret);
	// PC_Usart("\r\n Available after RST\r\n"); 
	//创建热点
	ESP8266_Cmd ( "AT+CWSAP=\"ESP2\",\"22222222\",1,4","OK", NULL, 5000 );  //设置wifi名称和密码等
	os_delay_ms ( 2000 ); 
	//设置多路连接方式
	ret += ESP8266_Cmd ( "AT+CIPMUX=1","OK", NULL, 5000 );
	os_delay_ms ( 2000 ); 

	//设置服务器
	ret += ESP8266_Cmd ( "AT+CIPSERVER=1,8086","OK", NULL, 5000 );  
	//此时用手机或PC机连上wifi,并连上模块创建的服务器，默认ip为192.168.4.1，端口号8086
	ret += ESP8266_Cmd ( "AT+CIFSR","OK", NULL, 5000 );
	if(ret != 5)
	{
		PC_Usart("Connect error!!!\r\n");		
	}
	else
	{
		PC_Usart("Connect OK!!!\r\n");
	}
	for(;i<IDx;i++)		//代码中IDx定义为2，说明直到连接上了两个STA才会退出循环
	{
		PC_Usart("Connect test\r\n");
		IDx_connect_check(i);
	}

//设置服务器超时时间为2000s，单位s
	ESP8266_Cmd ( "AT+CIPSTO=2000","OK", NULL, 1000 );
	Set_ESP8266_init_flag();
	// Disable_USART2();		//2025/12/10更改，保持后续USARt2串口常开
}

/*
 * 函数名：ESP8266_Choose
 * 描述  ：使能/禁用WF-ESP8266模块
 * 输入  ：enumChoose = ENABLE，使能模块
 *         enumChoose = DISABLE，禁用模块
 * 返回  : 无
 * 调用  ：被外部调用
 */
void ESP8266_Choose ( FunctionalState enumChoose )
{
	if ( enumChoose == ENABLE )
		ESP8266_CH_HIGH_LEVEL();
	
	else
		ESP8266_CH_LOW_LEVEL();
	
}


/*
 * 函数名：ESP8266_Rst
 * 描述  ：重启WF-ESP8266模块
 * 输入  ：无
 * 返回  : 无
 * 调用  ：被ESP8266_AT_Test调用
 */
void ESP8266_Rst ( void )
{
	#if 0
	 ESP8266_Cmd ( "AT+RST", "OK", "ready", 2500 );   	
	
	#else
	 ESP8266_RST_LOW_LEVEL();
	 os_delay_ms ( 500 ); 
	 ESP8266_RST_HIGH_LEVEL();
	 
	#endif

}


/*
 * 函数名：ESP8266_AT_Test
 * 描述  ：对WF-ESP8266模块进行AT测试启动
 * 输入  ：无
 * 返回  : 无
 * 调用  ：被外部调用
 */
void ESP8266_AT_Test ( void )
{
	ESP8266_RST_HIGH_LEVEL();
	
	os_delay_ms ( 1500 ); 
	
	while ( ! ESP8266_Cmd ( "AT", "OK", NULL, 200 ) ) ESP8266_Rst ();  	

}


/*
** 函数名：ESP8266_Send_USART1
*  描述  ：处理串口1的字符串，向WF-ESP8266模块发送一个字符串（如：0$15$Test Message!）
*  输入  ：无
*  返回  : 1，发送成功，0，发送失败
*/
u8 ESP8266_Send_USART1 (void)
{
	u8 i=2;
	u8 id;
	int len;
	u8* lenn;
	u8* msg;
			
	ESP8266_Cmd ( "AT+CIPSTATUS","OK", NULL, 200 );		  //查看连接状态
	//msg=Usart1_buff+1;
	id=Usart1_buff[0];
	lenn=Usart1_buff+2;
	while(Usart1_buff[i]!='$') i++;
	Usart1_buff[i]='\0';
	sscanf(lenn,"%d",&len);
	i++;
	msg=Usart1_buff+i;
	//PC_Usart("%s",len);
	//PC_Usart("%s",msg);
	return ESP8266_SendData(id,len,msg);

}
/*
 * 函数名：ESP8266_Net_Mode_Choose
 * 描述  ：选择WF-ESP8266模块的工作模式
 * 输入  ：enumMode，工作模式
 * 返回  : 1，选择成功
 *         0，选择失败
 * 调用  ：被外部调用
 */
bool ESP8266_Net_Mode_Choose ( ENUM_Net_ModeTypeDef enumMode )
{
	switch ( enumMode )
	{
		case STA:
			return ESP8266_Cmd ( "AT+CWMODE=1", "OK", "no change", 2500 ); 
		
	  case AP:
		  return ESP8266_Cmd ( "AT+CWMODE=2", "OK", "no change", 2500 ); 
		
		case STA_AP:
		  return ESP8266_Cmd ( "AT+CWMODE=3", "OK", "no change", 2500 ); 
		
	  default:
		  return false;
  }
	
}


/*
 * 函数名：ESP8266_JoinAP
 * 描述  ：WF-ESP8266模块连接外部WiFi
 * 输入  ：pSSID，WiFi名称字符串
 *       ：pPassWord，WiFi密码字符串
 * 返回  : 1，连接成功
 *         0，连接失败
 * 调用  ：被外部调用
 */
bool ESP8266_JoinAP ( char * pSSID, char * pPassWord )
{
	char cCmd [120];

	sprintf ( cCmd, "AT+CWJAP=\"%s\",\"%s\"", pSSID, pPassWord );
	
	return ESP8266_Cmd ( cCmd, "OK", NULL, 7000 );
	
}


/*
 * 函数名：ESP8266_BuildAP
 * 描述  ：WF-ESP8266模块创建WiFi热点
 * 输入  ：pSSID，WiFi名称字符串
 *       ：pPassWord，WiFi密码字符串
 *       ：enunPsdMode，WiFi加密方式代号字符串
 * 返回  : 1，创建成功
 *         0，创建失败
 * 调用  ：被外部调用
 */
bool ESP8266_BuildAP ( char * pSSID, char * pPassWord, char * enunPsdMode )
{
	char cCmd [120];

	sprintf ( cCmd, "AT+CWSAP=\"%s\",\"%s\",1,%s", pSSID, pPassWord, enunPsdMode );
	
	return ESP8266_Cmd ( cCmd, "OK", 0, 1000 );
	
}


/*
 * 函数名：ESP8266_Enable_MultipleId
 * 描述  ：WF-ESP8266模块启动多连接
 * 输入  ：enumEnUnvarnishTx，配置是否多连接
 * 返回  : 1，配置成功
 *         0，配置失败
 * 调用  ：被外部调用
 */
bool ESP8266_Enable_MultipleId ( FunctionalState enumEnUnvarnishTx )
{
	char cStr [20];
	
	sprintf ( cStr, "AT+CIPMUX=%d", ( enumEnUnvarnishTx ? 1 : 0 ) );
	
	return ESP8266_Cmd ( cStr, "OK", 0, 500 );
	
}


/*
 * 函数名：ESP8266_Link_Server
 * 描述  ：WF-ESP8266模块连接外部服务器
 * 输入  ：enumE，网络协议
 *       ：ip，服务器IP字符串
 *       ：ComNum，服务器端口字符串
 *       ：id，模块连接服务器的ID
 * 返回  : 1，连接成功
 *         0，连接失败
 * 调用  ：被外部调用
 */
bool ESP8266_Link_Server ( ENUM_NetPro_TypeDef enumE, char * ip, char * ComNum, ENUM_ID_NO_TypeDef id)
{
	char cStr [100] = { 0 }, cCmd [120];

  switch (  enumE )
  {
		case enumTCP:
		  sprintf ( cStr, "\"%s\",\"%s\",%s", "TCP", ip, ComNum );
		  break;
		
		case enumUDP:
		  sprintf ( cStr, "\"%s\",\"%s\",%s", "UDP", ip, ComNum );
		  break;
		
		default:
			break;
  }

  if ( id < 5 )//多连接
    sprintf ( cCmd, "AT+CIPSTART=%d,%s", id, cStr);    ///AT+CIPSTART="TCP","ip","80"

  else
	  sprintf ( cCmd, "AT+CIPSTART=%s", cStr );//单连接

	return ESP8266_Cmd ( cCmd, "OK", "ALREAY CONNECT", 500 );
	
}

/*
 * 函数名：ESP8266_StartOrShutServer
 * 描述  ：WF-ESP8266模块开启或关闭服务器模式
 * 输入  ：enumMode，开启/关闭
 *       ：pPortNum，服务器端口号字符串
 *       ：pTimeOver，服务器超时时间字符串，单位：秒
 * 返回  : 1，操作成功
 *         0，操作失败
 * 调用  ：被外部调用
 */
bool ESP8266_StartOrShutServer ( FunctionalState enumMode, char * pPortNum, char * pTimeOver )
{
	char cCmd1 [120], cCmd2 [120];

	if ( enumMode )
	{
		sprintf ( cCmd1, "AT+CIPSERVER=%d,%s", 1, pPortNum );
		
		sprintf ( cCmd2, "AT+CIPSTO=%s", pTimeOver );

		return ( ESP8266_Cmd ( cCmd1, "OK", 0, 500 ) &&
						 ESP8266_Cmd ( cCmd2, "OK", 0, 500 ) );
	}
	
	else
	{
		sprintf ( cCmd1, "AT+CIPSERVER=%d,%s", 0, pPortNum );

		return ESP8266_Cmd ( cCmd1, "OK", 0, 500 );
	}
	
}


/*
 * 函数名：ESP8266_UnvarnishSend
 * 描述  ：配置WF-ESP8266模块进入透传发送
 * 输入  ：无
 * 返回  : 1，配置成功
 *         0，配置失败
 * 调用  ：被外部调用
 */
bool ESP8266_UnvarnishSend ( void )
{
	return (
	  ESP8266_Cmd ( "AT+CIPMODE=1", "OK", 0, 500 ) &&
	  ESP8266_Cmd ( "AT+CIPSEND", "\r\n", ">", 500 ) );
	
}


/*
 * 函数名：ESP8266_SendString
 * 描述  ：WF-ESP8266模块发送字符串
 * 输入  ：enumEnUnvarnishTx，声明是否已使能了透传模式
 *       ：pStr，要发送的字符串
 *       ：ulStrLength，要发送的字符串的字节数
 *       ：ucId，哪个ID发送的字符串
 * 返回  : 1，发送成功
 *         0，发送失败
 * 调用  ：被外部调用
 */
bool ESP8266_SendString ( FunctionalState enumEnUnvarnishTx, char * pStr, u32 ulStrLength, ENUM_ID_NO_TypeDef ucId )
{
	char cStr [20];
	bool bRet = false;
		
	if ( enumEnUnvarnishTx )
		ESP8266_Usart ( "%s", pStr );

	
	else
	{
		if ( ucId < 5 )
			sprintf ( cStr, "AT+CIPSEND=%d,%d", ucId, ulStrLength + 2 );

		else
			sprintf ( cStr, "AT+CIPSEND=%d", ulStrLength + 2 );
		
		ESP8266_Cmd ( cStr, "> ", 0, 1000 );

		bRet = ESP8266_Cmd ( pStr, "SEND OK", 0, 1000 );
  }
	
	return bRet;		//!透传模式下这样返回是否存在问题？

}


/*
 * 函数名：ESP8266_ReceiveString
 * 描述  ：WF-ESP8266模块接收字符串
 * 输入  ：enumEnUnvarnishTx，声明是否已使能了透传模式
 * 返回  : 接收到的字符串首地址
 * 调用  ：被外部调用
 */
char * ESP8266_ReceiveString ( FunctionalState enumEnUnvarnishTx )
{
    static char rspbuf[PARSE_LINEAR_BUF_SIZE];
    rspbuf[0] = '\0';

    if (enumEnUnvarnishTx) {
        /* 等待 '>' 提示符（占用解析器以避免后台 parser 抢占） */
        {
            unsigned int wait = 0;
            esp_parser_busy = 1;
            while (esp_parser_running && (wait < 500)) { os_delay_ms(1); wait++; }
            if (esp_wait_for_str(">", 5000, rspbuf, sizeof(rspbuf)) >= 0) {
                esp_parser_busy = 0;
                return rspbuf;
            }
            esp_parser_busy = 0;
            return NULL;
        }
    } else {
        /* 等待 +IPD 到达（占用解析器以避免后台 parser 抢占） */
        {
            unsigned int wait = 0;
            esp_parser_busy = 1;
            while (esp_parser_running && (wait < 500)) { os_delay_ms(1); wait++; }
            if (esp_wait_for_str("+IPD", 5000, rspbuf, sizeof(rspbuf)) >= 0) {
                esp_parser_busy = 0;
                return rspbuf;
            }
            esp_parser_busy = 0;
            return NULL;
        }
    }
}
/*
函数：向8266串口依次发送队列中存在的所有数据
*/
int esp_enqueue_send(uint8_t id, const uint8_t *data, uint16_t len)
{
    uint8_t next = (esp_q_tail + 1) % ESP_SEND_QUEUE_SIZE;
	uint8_t idx = esp_q_head;
    if (len > ESP_SEND_MAX_PAYLOAD) return -1;

    // 检查队列中是否存在相同条目（target_id + len + data）
    while (idx != esp_q_tail) {
        if ((esp_send_queue[idx].target_id == id) && (esp_send_queue[idx].len == len)) {
            if ((len == 0) || (memcmp(esp_send_queue[idx].data, data, len) == 0)) {
                // 已存在相同待发送项，视为成功（避免重复入队）
                return 0;
            }
        }
        idx = (idx + 1) % ESP_SEND_QUEUE_SIZE;
    }

    if (next == esp_q_head) {
        // 队列满
        return -1;
    }

    esp_send_queue[esp_q_tail].target_id = id;
    esp_send_queue[esp_q_tail].len = len;
    if (len && data) memcpy(esp_send_queue[esp_q_tail].data, data, len);
    esp_q_tail = next;
    return 0;
}

int esp_get_next_send_item(EspSendItem *out)
{
    if (esp_q_head == esp_q_tail) 
	return -1; // 空
    if (out) 
	*out = esp_send_queue[esp_q_head];
    esp_q_head = (esp_q_head + 1) % ESP_SEND_QUEUE_SIZE;
    return 0;
}

u8 esp_is_tx_in_progress(void) 
{ 
	return esp_tx_in_progress; 		//判断是否在向8266串口发送数据
}

void esp_set_tx_in_progress(u8 v) 
{ 
	esp_tx_in_progress = v; 
}

/* consumer（Node_Sensor_Datatrans_process）应调用此函数释放消息 */
void esp_msg_free(struct ESP_message *msg)
{
	ptrdiff_t idx;
	if (!msg) return;
	idx = msg - &esp_msg_pool[0];
	if (idx >= 0 && idx < ESP_MSG_POOL_SIZE) {
        lock_irq();
        esp_msg_pool_inuse[idx] = 0;
        unlock_irq();
        memset(msg, 0, sizeof(struct ESP_message));
    } else {
        /* 堆分配的，直接 free */
        free(msg);
    }
}

/* 辅助：计算环形缓冲内可读字节数（head, tail 为 volatile） */
uint16_t ring_available(volatile uint16_t head, volatile uint16_t tail)
{
    if (head >= tail) return head - tail;
    else return ESP_RING_SIZE - tail + head;
}

/* 解析并把完整帧 post 给 Node 进程（parser 负责分配 msg） */
void ESP8266_ParseAndPostFromGlobalBuf(void)
{
    uint16_t head, tail, avail;
    uint16_t copy_len;
    uint16_t first;
    uint16_t ipd_offset;
    uint16_t header_len;
    uint16_t payload_len;
    uint32_t total_need;
    struct ESP_message *msg;
    char *p_ipd;
    char *colon;
    char *scan;
    char *last_comma;
    char len_buf[16];
    static uint8_t temp[PARSE_LINEAR_BUF_SIZE];

    /* 如果有主动查询占用解析器，快速返回（不消费环形缓冲） */
    if (esp_parser_busy) return;

    /* 标记解析器正在运行 */
    esp_parser_running = 1;

    /* 快照 head/tail（短禁中断保护，避免与 ISR 冲突） */
    lock_irq();
    head = esp_ring_head;
    tail = esp_ring_tail;
    unlock_irq();

    avail = ring_available(head, tail);
    if (avail == 0) {
        esp_parser_running = 0;
        return;
    }

    /* 限制线性化长度（留一个字节给 '\0'） */
    copy_len = avail;
    if (copy_len > (PARSE_LINEAR_BUF_SIZE - 1)) copy_len = (PARSE_LINEAR_BUF_SIZE - 1);

    /* 线性化环形缓冲内容到 temp[] */
    if (tail + copy_len <= ESP_RING_SIZE) {
        memcpy(temp, &esp_ring_buf[tail], copy_len);
    } else {
        first = ESP_RING_SIZE - tail;
        memcpy(temp, &esp_ring_buf[tail], first);
        memcpy(temp + first, &esp_ring_buf[0], copy_len - first);
    }
    temp[copy_len] = '\0';

    /* 在 temp[] 中查找 +IPD（支持分段 +IPD 前缀） */
    p_ipd = strstr((char *)temp, "IPD");
    if (!p_ipd) {
        /* 没有 +IPD：若已线性化全部可见数据，则丢弃这段不可解析数据；否则等待更多字节 */
        if (avail <= copy_len) {
            lock_irq();
            esp_ring_tail = (esp_ring_tail + copy_len) % ESP_RING_SIZE;
            unlock_irq();
        }
        esp_parser_running = 0;
        return;
    }

    /* ipd_offset：相对于 temp 的索引 */
    ipd_offset = (uint16_t)(p_ipd - (char *)temp);

    /* 查找 header 中的 ':'（表示 header 结束） */
    colon = strchr(p_ipd, ':');
    if (!colon) {
        esp_parser_running = 0;
        return;
    }

    /* 寻找 len 字段的开始：通常在最后一个逗号之后（例如 +IPD,<id>,<len>:） */
    scan = colon;
    last_comma = NULL;
    while (scan > p_ipd) {
        if (*scan == ',') { last_comma = scan; break; }
        scan--;
    }
    if (!last_comma) {
        /* 格式异常：推进 tail 以跳过坏数据的一字节，避免死循环 */
        lock_irq();
        esp_ring_tail = (esp_ring_tail + 1) % ESP_RING_SIZE;
        unlock_irq();
        esp_parser_running = 0;
        return;
    }

    /* 解析 payload 长度字符串 */
    {
        uint16_t len_chars = (uint16_t)(colon - (last_comma + 1));
        if (len_chars >= (uint16_t)sizeof(len_buf)) {
            /* 长度字段异常，丢弃这帧头以跳过错误数据 */
            lock_irq();
            esp_ring_tail = (esp_ring_tail + ipd_offset + 1) % ESP_RING_SIZE;
            unlock_irq();
            esp_parser_running = 0;
            return;
        }
        memcpy(len_buf, last_comma + 1, len_chars);
        len_buf[len_chars] = '\0';
    }

    payload_len = atoi(len_buf);
    if (payload_len < 0) {
        /* 非法长度，推进 tail 并等待 */
        lock_irq();
        esp_ring_tail = (esp_ring_tail + 1) % ESP_RING_SIZE;
        unlock_irq();
        esp_parser_running = 0;
        return;
    }

    /* 计算整帧需要的字节数（从 temp 开始计）: ipd_offset + header_len + 1 + payload_len */
    header_len = (uint16_t)(colon - p_ipd); /* 不包含 ':' */
    total_need = (uint32_t)ipd_offset + (uint32_t)header_len + 1U + (uint32_t)payload_len;

    /* 若当前线性化长度不足，等待更多字节 */
    if (copy_len < total_need) {
        esp_parser_running = 0;
        return;
    }

    /* 分配消息结构（优先来自池） */
    msg = esp_msg_alloc();
    if (!msg) {
        /* 分配失败：记录并推进 tail 跳过这帧（避免阻塞） */
        lock_irq();
        esp_ring_tail = (esp_ring_tail + (uint16_t)total_need) % ESP_RING_SIZE;
        unlock_irq();
        esp_stats_alloc_fail++;
        esp_parser_running = 0;
        return;
    }
    memset(msg, 0, sizeof(struct ESP_message));

    /* 调用已有解析函数：让其从线性化缓冲的 +IPD 处解析并填充 msg */
    /* ESP8266_USART2_RECV 需要指向 +IPD 开始的缓冲 */
    ESP8266_USART2_RECV((u8 *)p_ipd, msg);

    /* 将消息交给 Node_Sensor_Datatrans_process，后者负责调用 esp_msg_free(msg) */
    process_post(&Node_Sensor_Datatrans_process, PROCESS_EVENT_POLL, msg);

    /* 推进环形缓冲 tail，释放已消费字节 */
    lock_irq();
    esp_ring_tail = (esp_ring_tail + (uint16_t)total_need) % ESP_RING_SIZE;
    unlock_irq();

    esp_parser_running = 0;
    return;
}

/* 初始化 sensor_data 缓存 */
void Wifi_Sensor_Datainit(void)
{
    sensor_data_len = 0;
    memset(sensor_data, 0, sizeof(sensor_data));
}

/* 清空data缓存*/
void Wifi_Sensor_DataClear(void)
{
    memset(sensor_data, 0, sizeof(sensor_data));
}

/* 清空缓存（data和len）*/
void Wifi_SensorBuff_Clear(void)
{
    Wifi_Sensor_Datainit();
}

void Wifi_data_response(const WIFI_Frame *frame, struct ESP_message *msg)
{
    u16 STM32_ID = Modbus_Get_STM32_ID();
    uint8_t ret, ret2;
    uint16_t payload_copy_len;
    /* 仅当 DATA_UPLOAD 时把data视为传感器数据并按原逻辑上传到 root */
    if (frame->len == 0 || frame->message == NULL) {
        PC_Usart("data upload empty\r\n");
        return;
    }

    /* 20260326新增：sensor直连模式下，payload已含ID，禁止再次前插sender导致31 31/30 30重复 */
#if sensor_connect
    (void)msg;
    if (frame->len > sizeof(sensor_data)) {
        PC_Usart("sensor data too large, truncating\r\n");
        payload_copy_len = (uint16_t)sizeof(sensor_data);
    } else {
        payload_copy_len = frame->len;
    }
    sensor_data_len = payload_copy_len;
#else
    /* 20260320新增：按原始字节透传，禁止将WiFi原始payload按ASCII-HEX再转码 */
    if (frame->len > (sizeof(sensor_data) - 1)) {
        PC_Usart("sensor data too large, truncating\r\n");
        payload_copy_len = (uint16_t)(sizeof(sensor_data) - 1);
    } else {
        payload_copy_len = frame->len;
    }
    sensor_data_len = (uint16_t)(payload_copy_len + 1);
#endif

    //20260320新增：调试打印改为HEX原文，便于与WiFi帧逐字节对照
    debug_print_hex_line("Node_Sensor: recv", frame->message, payload_copy_len);

    Wifi_Sensor_DataClear(); //清空旧数据
#if sensor_connect
    memcpy(sensor_data, frame->message, payload_copy_len);
#else
    memcpy(sensor_data + 1, frame->message, payload_copy_len);
    sensor_data[0] = msg->sender[0];
#endif

    /* 将日常上报提交给聚合器：使用 batch_msg_type = SENSOR_DATA_RESPONSE（与原单发类型一致） */
    ret = batch_agg_add(SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len, clock_seconds(), &link_root_addr);
    if (ret == 0) 
    {
        /* 已加入聚合缓冲，按原逻辑调度下次上传（延时可与原保持一致） */
        if (find_root_route()) 
        {
            Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
        } 
        else 
        {
            Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
        }
    }
    else if (ret == 1 || ret == 3) 
    {
        /* 缓冲已满或类型不匹配：先强制 flush，再重试一次；重试失败则退回即时发送 */
        PC_Usart("batch agg: need flush (code=%u), flushing now\n", ret);
        batch_agg_flush_now(&link_root_addr);
        /* 重试加入 */
        ret2 = batch_agg_add(SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len, clock_seconds(), &link_root_addr);
        if (ret2 == 0) 
        {
            if (find_root_route()) 
            {
                Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
            } 
            else 
            {
                Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
            }
        } 
        else 
        {
            /* 重试仍失败：退回原有即时发送（保证不丢数据） */
            PC_Usart("batch agg retry failed (code=%u), fallback to immediate send\n", ret2);
            package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len);
            package_send(&link_root_addr);
            if (find_root_route()) 
            {
                Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
            } 
            else 
            {
                Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
            }
        }
    }
    else if (ret == 2) 
    {
        /* 单条消息过大：直接使用即时发送或实现分片（此处退回即时发送） */
        PC_Usart("batch agg: single msg too large, immediate send\n");
        package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len);
        package_send(&link_root_addr);
        if (find_root_route()) 
        {
            Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
        } 
        else 
        {
            Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
        }
    }
    else 
    {
        /* 未知返回码，安全退回即时发送 */
        PC_Usart("batch agg: unknown return %u, immediate send\n", ret);
        package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len);
        package_send(&link_root_addr);
        if (find_root_route()) 
        {
            Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
        } 
        else 
        {
            Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
        }
    }   
    /* 可选：立即检查聚合器 etimer（若在此上下文合适）并触发 flush */
    batch_agg_poll(&link_root_addr);
}

void Wifi_data_response_emg(const WIFI_Frame *frame, struct ESP_message *msg)
{
    u16 STM32_ID = Modbus_Get_STM32_ID();
    uint16_t payload_copy_len;
    /* 仅当 DATA_UPLOAD 时把data视为传感器数据并按原逻辑上传到 root */
    if (frame->len == 0 || frame->message == NULL) {
        PC_Usart("data upload empty\r\n");
        return;
    }

    /* 20260326新增：sensor直连模式下，payload已含ID，禁止再次前插sender导致31 31/30 30重复 */
#if sensor_connect
    (void)msg;
    if (frame->len > sizeof(sensor_data)) {
        PC_Usart("sensor data too large, truncating\r\n");
        payload_copy_len = (uint16_t)sizeof(sensor_data);
    } else {
        payload_copy_len = frame->len;
    }
    sensor_data_len = payload_copy_len;
#else
    /* 20260320新增：按原始字节透传，禁止将WiFi原始payload按ASCII-HEX再转码 */
    if (frame->len > (sizeof(sensor_data) - 1)) {
        PC_Usart("sensor data too large, truncating\r\n");
        payload_copy_len = (uint16_t)(sizeof(sensor_data) - 1);
    } else {
        payload_copy_len = frame->len;
    }
    sensor_data_len = (uint16_t)(payload_copy_len + 1);
#endif

    //20260320新增：调试打印改为HEX原文，便于与WiFi帧逐字节对照
    debug_print_hex_line("Node_Sensor: recv", frame->message, payload_copy_len);

    Wifi_Sensor_DataClear(); //清空旧数据
#if sensor_connect
    memcpy(sensor_data, frame->message, payload_copy_len);
#else
    memcpy(sensor_data + 1, frame->message, payload_copy_len);
    sensor_data[0] = msg->sender[0];
#endif
    package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len);
    package_send(&link_root_addr);

    if(find_root_route())
    {
        Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
        // etimer_set(&Node_Sensor_Dataupload_et, CLOCK_SECOND * (NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30)));
    }
    else
    {
        Modbus_Schedule_SensorUpload(30 + (int)STM32_ID % 60);
        // etimer_set(&Node_Sensor_Dataupload_et, CLOCK_SECOND * (30 + (int)STM32_ID % 60));
    }
}

void Wifi_data_repeat(void)
{
    u16 STM32_ID = Modbus_Get_STM32_ID();

    package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_RESPONSE, sensor_data, sensor_data_len);
    package_send(&link_root_addr);

    if(find_root_route())
    {
        Modbus_Schedule_SensorUpload(NODE_CYCLE_SENSOR_RESPONSE + ((int)STM32_ID % 3) * 60 + (int)(clock_time() % 30));
    }
    else
    {
        Modbus_Schedule_SensorUpload(10 + (int)STM32_ID % 60);
    }    
} 

void Wifi_control_response(const WIFI_Frame *frame, struct ESP_message *msg)
{
    uint8_t response_len;
    uint8_t response_buf[127];
    memset(response_buf, 0, sizeof(response_buf));
    if(frame->len == 0 || frame->message == NULL) {
        PC_Usart("control response empty\r\n");
        return;
    }
    response_len = frame->len + 1;
    /* 防护：避免超出 package 最大期望长度（保守取 127）*/
    if (response_len > 127) {
        PC_Usart("Wifi_control_response: payload too large, truncating\r\n");
        response_len = 127;
    }
    response_buf[0] = msg->sender[0];
    memcpy(&response_buf[1], frame->message, response_len - 1);
    package_prepare(SENSOR_CONTROL_SERVICE, ETHERNET_CONTROL_RESPONSE, response_buf, response_len);
    package_send(&link_root_addr);
}

void Wifi_chat_send(const WIFI_Frame *frame, struct ESP_message *msg)
{
    linkaddr_t dest_addr;
    uint8_t buf[127];
    uint8_t msg_len;
    uint8_t buf_len;
    if (!frame || !msg) 
    {
        return;
    }
    /* 需要至少 6 字节头部（发送方AP:2, 发送方STA:1, 接收方AP:2, 接收方STA:1） */
    if (frame->len < 6 || frame->message == NULL) {
        PC_Usart("Wifi_chat_send: frame too short len=%u\n", (unsigned)frame->len);
        return;
    }
    dest_addr.u8[0] = frame->message[3];
    dest_addr.u8[1] = frame->message[4];

    memset(buf, 0, sizeof(buf));
    msg_len = (frame->len > 6) ? (frame->len - 6) : 0;
    buf_len = msg_len + 2;
    if(buf_len > sizeof(buf)) 
    {
        PC_Usart("Wifi_chat_send: truncating payload %u->%u\n", (unsigned)buf_len, (unsigned)sizeof(buf));
        buf_len = sizeof(buf);
        msg_len = buf_len - 2;        
    }
    buf[0] = msg->sender[0];
    buf[1] = frame->message[5];
    if(msg_len > 0) 
    {
        memcpy(&buf[2], &frame->message[6], msg_len);
    }
    package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_CHAT, buf, buf_len);
    package_send(&dest_addr);
    
    PC_Usart("Wifi_chat_send: forward len=%u to AP %02x.%02x dstSTA=%x fromSTA=%x\n",
            (unsigned)buf_len, dest_addr.u8[0], dest_addr.u8[1], buf[1], buf[0]);
}

u8 Send_Chat(const WIFI_Frame *frame, struct ESP_message *msg)
{	
	linkaddr_t dest_addr;
    uint8_t buf[127];
    uint8_t msg_len;
    uint8_t buf_len;

	uint8_t used_num;
	uint8_t seq;
	chat_slot_t *slot;
	send_peer_t *p;

    if (!frame || !msg) 
    {
        return CHAT_SEND_ERROR;
    }
    /* 需要至少 6 字节头部（发送方AP:2, 发送方STA:1, 接收方AP:2, 接收方STA:1） */
    if (frame->len < 6 || frame->message == NULL) 
	{
        PC_Usart("Wifi_chat_send: frame too short len=%u\n", (unsigned)frame->len);
        return CHAT_SEND_ERROR;
    }
    dest_addr.u8[0] = frame->message[3];
    dest_addr.u8[1] = frame->message[4];

    memset(buf, 0, sizeof(buf));
    msg_len = (frame->len > 6) ? (frame->len - 6) : 0;
    buf_len = msg_len + 2;
    if(buf_len > sizeof(buf)) 
    {
        PC_Usart("Wifi_chat_send: truncating payload %u->%u\n", (unsigned)buf_len, (unsigned)sizeof(buf));
        buf_len = sizeof(buf);
        msg_len = buf_len - 2;        
    }
    buf[0] = msg->sender[0];
    buf[1] = frame->message[5];
    if(msg_len > 0) 
    {
        memcpy(&buf[2], &frame->message[6], msg_len);
    }

	//实现可靠通信的进一步seq封装
	if(buf_len + 1 > CHAT_SLOT_BUF)
	{
		return CHAT_SEND_ERROR; // 消息过长，无法发送
	}
	p = find_peer(&dest_addr);
	if(!p)
	{
		return CHAT_SEND_ERROR;
	}
	used_num = (uint8_t)(p->next_seq - p->base_seq);
	if(used_num >= CHAT_WINDOW_SIZE)
	{
		return CHAT_SEND_FULL; // 发送窗口已满，无法发送
	}
	seq = p->next_seq++;
	slot = &p->slots[seq % CHAT_WINDOW_SIZE];

	slot -> in_use = 1;
	slot -> acked = 0;
	slot -> seq = seq;
	slot -> len = buf_len + 1; // 包含序号字节
	slot -> retries = 0;
	slot -> buf[0] = seq; // 序号字节
	memcpy(&slot -> buf[1], buf, buf_len);
	//发送
	package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_CHAT, slot->buf, slot->len);
	package_send(&p->dest);
	etimer_set(&slot->timer, CLOCK_SECOND * CHAT_ACK_TIMOUT_SECONDS);
	PC_Usart("Chat_Reliable: sent msg seq %u to %x.%x len %u\r\n",
		   slot->seq, p->dest.u8[0], p->dest.u8[1], slot->len);
	return CHAT_SEND_SUCCESS;
}

void Wifi_chat_receive(const WIFI_Frame *frame, struct ESP_message *msg)
{
//属于远端WIFI STA的结尾后处理过程，暂不定义
    return;
}

void Wifi_chat_response(uint8_t *message, uint16_t len, const linkaddr_t *from)
{
    uint8_t send_id;
    uint8_t recv_id;
    uint8_t *data;
    uint8_t data_len;
    uint8_t buf[127];
    uint8_t buf_len;
    memset(buf, 0, sizeof(buf));
    if (!message || len < 2 || !from) {
        PC_Usart("Wifi_chat_response: invalid args len=%u\n", (unsigned)len);
        return;
    }
    send_id = message[0];
    recv_id = message[1];
    data_len = (len > 2) ? (len - 2) : 0;
    data = (len > 2) ? &message[2] : NULL;

    /* 头部：发送方 AP = from, 发送方 STA = send_id, 接收方 AP = 本节点 linkaddr_node_addr, 接收方 STA = recv_id */    
    buf[0] = from->u8[0];
    buf[1] = from->u8[1];
    buf[2] = send_id;
    buf[3] = linkaddr_node_addr.u8[0];
    buf[4] = linkaddr_node_addr.u8[1];
    buf[5] = recv_id;
    buf_len = 6 + data_len;
    if (buf_len > sizeof(buf)) {
        PC_Usart("Wifi_chat_response: truncating payload %u->%u\n", (unsigned)buf_len, (unsigned)sizeof(buf));
        buf_len = sizeof(buf);
        data_len = buf_len - 6;
    }
    if (data_len > 0 && data) {
        memcpy(&buf[6], data, data_len);
    }

    Wifi_Package_Prepare(CHAT_SERVICE, CHAT_SEND, buf, buf_len);
    Wifi_Package_Send(recv_id);

    PC_Usart("Wifi_chat_response: to STA %x via AP %02x.%02x len=%u\n",
             recv_id, linkaddr_node_addr.u8[0], linkaddr_node_addr.u8[1], (unsigned)buf_len);    
}


/*
 * 函数名：ESP8266_WebFetch_Test
 * 描述  ：WF-ESP8266模块进行抓取网页测试
 * 输入  ：无
 * 返回  : 无
 * 调用  ：被外部调用
 */
void ESP8266_WebFetch_Test( void )
{
	char cStrInput [100] = { 0 }, * pStrDelimiter [2], * pBuf, * pStr;
	u8 uc = 0;

	ESP8266_Choose ( ENABLE );	


	ESP8266_AT_Test ();
	

	ESP8266_Net_Mode_Choose ( STA );
  

	ESP8266_Cmd ( "AT+CWLAP", "OK", 0, 5000 );


  do
	{
		PC_Usart ( "\r\n请输入能连接到Internet的WiFi名称和密钥，输入格式为：名称字符+英文逗号+密钥字符+空格，点击发送\r\n" );

		scanf ( "%s", cStrInput );

		PC_Usart ( "\r\n稍等片刻 ……\r\n" );

		pBuf = cStrInput;
		uc = 0;
		while ( ( pStr = strtok ( pBuf, "," ) ) != NULL )
		{
			pStrDelimiter [ uc ++ ] = pStr;
			pBuf = NULL;
		} 
		
  } while ( ! ESP8266_JoinAP ( pStrDelimiter [0], pStrDelimiter [1] ) );
//	ESP8266_Cmd ( "AT+CIPMUX=0", "OK", 0, 500 );            //单连接 
//  do
//	{
//		PC_Usart ( "\r\n连接到WiFi\r\n" );

//  } while ( ! ESP8266_JoinAP ( "LieBao", "12345678") );

}
/*****************************************************************************************************/
/*从服务器下载数据*/
void Web_To_ESP(void)
{ 	
	u16 i;
	bool state;
//	ESP8266_Cmd ( "AT", "OK", NULL, 200 );
	ESP8266_Cmd ( "AT+CIPMUX=0", "OK", 0, 500 );            //单连接 
	os_delay_ms(1000);
	do
	{
		strEsp8266_Fram_Record .InfBit .FramLength = 0;               //从新开始接收新的数据包
		for(i=0;i<2048;i++)
			strEsp8266_Fram_Record .Data_RX_BUF[i]=0;                //清空数组	
		ESP8266_Usart ( "%s\r\n", "AT+CIPSTART=\"TCP\",\"192.168.191.2\",8080" );	
		os_delay_ms ( 1000);                 //延时	
		strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ]  = '\0';
		PC_Usart ( "%s", strEsp8266_Fram_Record .Data_RX_BUF );
      state= (( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "OK" )|( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ALREAY CONNECT" ));
		if(( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ERROR" ))
			state=false; 		
	}
	while(state==false);
    ESP8266_Cmd ( "AT+CIPMODE=1", "OK", 0, 500 );            //0,非透传；1，透传
	ESP8266_Cmd ( "AT+CIPSEND", "\r\n", ">", 500 );
	ESP8266_SendString ( ENABLE, "GET /LibrarySeatServer/seatInfo?room=1 HTTP/1.1\r\n",     NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "Host: 192.168.191.2:8080\r\n",                            NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "User-Agent: abc\r\n",                                     NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "Connection: close\r\n",                                   NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "\r\n",                                                    NULL, Single_ID );
	strEsp8266_Fram_Record .InfBit .FramLength = 0;
	os_delay_ms(1200);
	strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ] = '\0';
	PC_Usart ("%s",strEsp8266_Fram_Record .Data_RX_BUF);
}	
///***************************************************************************************/
////登陆或下线函数，第一次刷登陆，第二次刷下线
////参数：usr_Id             如1,2,3,4,5,.......
void login(u8 usr_Id)
{
	char cStr[100]={0};
	u16 i;
	bool state;
	switch(usr_Id)
	{
		case 1:
			sprintf ( cStr, "GET /LibrarySeatServer/usrInfo?%s HTTP/1.1\r\n", "usr=june&password=19920211&req_type=SWIPE" );//用户june
			break;
		case 2:
			sprintf ( cStr, "GET /LibrarySeatServer/usrInfo?%s HTTP/1.1\r\n", "usr=solar&password=19920211&req_type=SWIPE" );//用户solar
			break;
		default:
			break;
	}
	
	ESP8266_Cmd ( "AT+CIPMUX=0", "OK", 0, 500 );//单连接
	os_delay_ms(500);
	do
	{
		strEsp8266_Fram_Record .InfBit .FramLength = 0;               //从新开始接收新的数据包
		for(i=0;i<1024;i++)
			strEsp8266_Fram_Record .Data_RX_BUF[i]=0;                //清空数组
		ESP8266_Usart ( "%s\r\n", "AT+CIPSTART=\"TCP\",\"192.168.191.3\",8080");		
		os_delay_ms ( 1000);                 //延时	
		strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ]  = '\0';
		PC_Usart ( "%s", strEsp8266_Fram_Record .Data_RX_BUF );
      state= ( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "OK" )||( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ALREAY CONNECT" );
		if(( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ERROR" ))
			state=false; 
	
	}
	while(state==false);
    ESP8266_Cmd ( "AT+CIPMODE=1", "OK", 0, 500 );            //0,非透传；1，透传
	ESP8266_Cmd ( "AT+CIPSEND", "\r\n", ">", 500 );
	ESP8266_SendString ( ENABLE, cStr,                                NULL, Single_ID );//请求行
	ESP8266_SendString ( ENABLE, "Host: 192.168.191.3:8080\r\n",      NULL, Single_ID );//以下为请求头
	ESP8266_SendString ( ENABLE, "User-Agent: abc\r\n",               NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "Content-Length: 38\r\n",            NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "Connection: close\r\n",             NULL, Single_ID );
	ESP8266_SendString ( ENABLE, "\r\n",                              NULL, Single_ID );
	strEsp8266_Fram_Record .InfBit .FramLength = 0;
	os_delay_ms(3000);
	strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ] = '\0';
	PC_Usart ("%s",strEsp8266_Fram_Record .Data_RX_BUF);
	PC_Usart ("\r\n");
	if((strstr(strEsp8266_Fram_Record .Data_RX_BUF,"OK"))!=NULL)
	PC_Usart ("log in successfully\r\n");
}	



void ESP8266_USART2_RECV(u8* buff,struct ESP_message* msg) //WiFi接收处理函数，将wifiSTA发送的字符串处理后发给TPUNB
{
	u8 i=4;
    char lenn[12];
    unsigned int parsed_len;
    uint16_t copy_len;
    if(buff == NULL || msg == NULL)
    {
        return;
    }
    //20260319新增：仅打印IPD头，不把二进制payload当字符串输出
    PC_Usart("IPD recv header\r\n");
	while(i--)
	{
		buff++;
	}
    //20260327新增：按目标缓冲区长度限长拆包，防止异常IPD头字段越界写
    buff = Get_point_recv_limit(buff, ',', msg->sender, (u16)sizeof(msg->sender)); //拆包处理
    buff = Get_point_recv_limit(buff, ':', (u8 *)lenn, (u16)sizeof(lenn));

    parsed_len = 0;
    if (sscanf(lenn, "%u", &parsed_len) != 1)
    {
        msg->len = 0;
        return;
    }

    if (parsed_len > (unsigned int)0xFFFFu)
    {
        parsed_len = (unsigned int)0xFFFFu;
    }

    copy_len = (uint16_t)parsed_len;
    if(copy_len > sizeof(msg->data))
    {
        //20260319新增：避免超长IPD写越界，保留前512字节并继续流程
        copy_len = sizeof(msg->data);
    }
    msg->len = copy_len;
	//msg->reciver=*buff; //数据的第一个字符为接收者，*为TPUNB，数字为对应ID的STA
	//buff++;
    //20260319新增：严格按IPD长度复制payload，允许数据内包含\r\n和\0
    if(copy_len > 0)
    {
        memcpy(msg->data, buff, copy_len);
    }
	//buff=NULL;
	//strEsp8266_Fram_Record .InfBit .FramLength = 0;               //从新开始接收新的数据包
	//strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ] = '\0';
}

///*************************************************************************************************************/
////reqType：请求类型，1直接请求某张桌子座位信息，2发送占座请求
////desk：桌子ID
////room：馆ID 
////seat：座位ID
////actionType：动作类型，直接等于occupy。
////usr：用户ID
//void occupy(char desk_ID,char room_ID,char seat_ID,char usr_ID)
//{
//	char cStr[100]={0};
//	u16 i;
//	bool state;
//	sprintf ( cStr, "GET /LibraryDeskServer/deskInfo?reqType=2&desk=%d&room=%d&seat=%d&actionType=occupy&usr=%d HTTP/1.1\r\n",desk_ID,room_ID,seat_ID,usr_ID);			
//	ESP8266_Cmd ( "AT+CIPMUX=0", "OK", 0, 500 );//单连接
//	delay_ms(500);
//	do
//	{
//		strEsp8266_Fram_Record .InfBit .FramLength = 0;               //从新开始接收新的数据包
//		for(i=0;i<1024;i++)
//			strEsp8266_Fram_Record .Data_RX_BUF[i]=0;                //清空数组
//		sprintf(array,"AT+CIPSTART=\"TCP\",\"%s\",8080",IP);
//		ESP8266_Usart ( "%s\r\n", array );		
//		delay_ms ( 1000);                 //延时	
//		strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ]  = '\0';
//		PC_Usart ( "%s", strEsp8266_Fram_Record .Data_RX_BUF );
//      state= ( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "OK" )||( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ALREAY CONNECT" );
//		if(( bool ) strstr ( strEsp8266_Fram_Record .Data_RX_BUF, "ERROR" ))
//			state=false; 
//	
//	}
//	while(state==false);
//	sprintf(array,"Host: %s:8080\r\n",IP);
//    ESP8266_Cmd ( "AT+CIPMODE=1", "OK", 0, 500 );            //0,非透传；1，透传
//	ESP8266_Cmd ( "AT+CIPSEND", "\r\n", ">", 500 );
//	ESP8266_SendString ( ENABLE, cStr,                                NULL, Single_ID );//请求行
//  ESP8266_SendString ( ENABLE, array,                               NULL, Single_ID );//以下为请求头
//	ESP8266_SendString ( ENABLE, "User-Agent: abc\r\n",               NULL, Single_ID );
//	ESP8266_SendString ( ENABLE, "Content-Length: 38\r\n",            NULL, Single_ID );
//	ESP8266_SendString ( ENABLE, "Connection: close\r\n",             NULL, Single_ID );
//	ESP8266_SendString ( ENABLE, "\r\n",                              NULL, Single_ID );
//	strEsp8266_Fram_Record .InfBit .FramLength = 0;
//	delay_ms(1500);
//	strEsp8266_Fram_Record .Data_RX_BUF [ strEsp8266_Fram_Record .InfBit .FramLength ] = '\0';
//	if((strstr(strEsp8266_Fram_Record .Data_RX_BUF,"[{"))!=NULL)
//		PC_Usart ("occupy successfully\r\n");
//	else 
//		PC_Usart ("failed\r\n");


//}





