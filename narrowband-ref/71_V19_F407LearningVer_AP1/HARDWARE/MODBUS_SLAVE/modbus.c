#include "modbus.h"
#include "../SENSOR_UART/sensor_uart2_receiver.h"
#include "../SENSOR_UART/sensor_protocol.h"
#include "../Ethernet/MQTT/mqtt_upload.h"
//20260408新增：补齐GPIO/RCC外设类型声明，避免root_led_init处标识符解析失败
#include "stm32f4xx_gpio.h"
#include "stm32f4xx_rcc.h"

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

#define SET_ROUTE_TABLE 0
#if SET_ROUTE_TABLE
#endif

//20260121更新：用于特定路由的设置与测试
#define SPECIFIED_ROUTE_TEST 0

#define ETH_CTRL_STAGE_QUEUED 0U
#define ETH_CTRL_STAGE_DUPLICATE 1U
#define ETH_CTRL_STAGE_INVALID 2U
#define ETH_CTRL_STAGE_QUEUE_FULL 3U

// 20240315更新：用于固化数据，写入在固化数据的第一个地址，用于判断是否已经固化过
u16 Node_addr_set_tag = 0xfefe;

// 用于串口屏输出的数组
static char printfbuf[100];

//用于AP间可靠通信的并发数组
static send_peer_t send_peers[CHAT_MAX_SEND_PEERS];
static recv_peer_t recv_peers[CHAT_MAX_SEND_PEERS];

#define IF_ROOT !NODE_TYPE
#define IF_NODE NODE_TYPE
u8 node_type = NODE_TYPE;
u8 Node_Type_Get(void)
{
	return node_type;
}
u8 Chat_Type_Get(void)
{
	return CHAT_RELIABLE;
}

PROCESS(NODE_Addr_Set_process, "NODE_Addr_Set");
PROCESS(ROOT_topology_Polling_process, "ROOT_topology_Polling");
PROCESS(LQ_evaluation_process, "LQ_evaluation");
PROCESS(Node_Sensor_Datatrans_process, "Node_Sensor_Datatrans");
PROCESS(ESP8266_Send_Process, "ESP8266_Send_Process");
PROCESS(ESP8266_Parser_Process, "ESP8266 Parser");
PROCESS(ROOT_Sensor_Upload_Send_process, "ROOT_Sensor_Upload_Send");

Frame *tF, TX_Frame;
Frame *rF, RX_Frame;
u8 Modbus_RX_BUFF[MODBUS_MAX_RX];
u8 Modbus_TX_BUFF[MODBUS_MAX_TX];

#if 1
Node_Info Mount_Node_Info_list[MAX_Mount_NODE_NUM];
#endif
#if 1
linkaddr_t link_root_addr = ROOT_ADDR_INIT;
#endif

//20260327新增：Root端传感上送异步发送队列，降低同步上传导致的主流程阻塞
#define ROOT_UPLOAD_QUEUE_DEPTH 8
#define ROOT_UPLOAD_MAX_LEN 200
#define ROOT_UPLOAD_TICK_MS 150
#define ROOT_UPLOAD_BUDGET_PER_TICK 1

typedef struct
{
	linkaddr_t from;
	uint8_t sid;
	uint16_t len;
	uint8_t payload[ROOT_UPLOAD_MAX_LEN];
} root_upload_item_t;

static root_upload_item_t g_root_upload_q[ROOT_UPLOAD_QUEUE_DEPTH];
static uint8_t g_root_upload_q_head;
static uint8_t g_root_upload_q_tail;
static uint8_t g_root_upload_q_depth;
static uint8_t g_root_upload_q_peak;
static uint32_t g_root_upload_drop_old;
static uint32_t g_root_upload_push_ok;
static uint32_t g_root_upload_send_ok;
//20260401新增：Root侧上送格式运行时开关（0=binary,1=json）
static uint8_t g_root_upload_format = ROOT_UPLOAD_FORMAT;
//20260401新增：Root侧JSON上送临时缓冲（仅发送前构建，不入队）
static uint8_t g_root_json_payload_buf[ROOT_JSON_BUF_SIZE];

static void root_upload_queue_init(void)
{
	g_root_upload_q_head = 0;
	g_root_upload_q_tail = 0;
	g_root_upload_q_depth = 0;
	g_root_upload_q_peak = 0;
	g_root_upload_drop_old = 0;
	g_root_upload_push_ok = 0;
	g_root_upload_send_ok = 0;
}

void Root_Set_Upload_Format(uint8_t mode)
{
	if ((mode == ROOT_UPLOAD_FORMAT_BINARY) || (mode == ROOT_UPLOAD_FORMAT_JSON))
	{
		g_root_upload_format = mode;
	}
}

uint8_t Root_Get_Upload_Format(void)
{
	return g_root_upload_format;
}

//20260401新增：轻量digit判断，避免引入额外ctype依赖
static uint8_t root_is_digit(uint8_t ch)
{
	return (uint8_t)((ch >= '0') && (ch <= '9'));
}

//20260401新增：从文本中提取如 temp:/humi:/light: 后的整数值
static uint8_t root_try_parse_metric_i16(const uint8_t *text, uint16_t text_len, const char *key, int *out_val)
{
	uint16_t i;
	uint16_t j;
	uint16_t key_len;
	int sign;
	int value;

	if ((text == NULL) || (key == NULL) || (out_val == NULL) || (text_len == 0))
	{
		return 0;
	}

	key_len = (uint16_t)strlen(key);
	if ((key_len == 0) || (text_len < key_len))
	{
		return 0;
	}

	for (i = 0; i + key_len <= text_len; i++)
	{
		if (memcmp(text + i, key, key_len) != 0)
		{
			continue;
		}

		j = (uint16_t)(i + key_len);
		sign = 1;
		if (j < text_len && text[j] == '-')
		{
			sign = -1;
			j++;
		}

		if ((j >= text_len) || !root_is_digit(text[j]))
		{
			return 0;
		}

		value = 0;
		while ((j < text_len) && root_is_digit(text[j]))
		{
			value = value * 10 + (int)(text[j] - '0');
			j++;
		}

		*out_val = value * sign;
		return 1;
	}

	return 0;
}

//20260401新增：Root发送前将旧binary payload转换为JSON（失败返回0并由上层降级binary）
static uint16_t root_build_sensor_json_payload(const root_upload_item_t *item, uint8_t *out, uint16_t out_size)
{
	uint8_t sid;
	const uint8_t *raw;
	uint16_t raw_len;
	int has_temp;
	int has_humi;
	int has_light;
	int temp;
	int humi;
	int light;
	int n;
	int used;
	char metrics[96];
	int metrics_used;

	if ((item == NULL) || (out == NULL) || (out_size == 0) || (item->len == 0))
	{
		return 0;
	}

	//20260408新增：JSON构建阶段改为sid与payload分离，不再复用payload首字节承载sid
	sid = item->sid;
	has_temp = 0;
	has_humi = 0;
	has_light = 0;
	temp = 0;
	humi = 0;
	light = 0;
	raw = NULL;
	raw_len = 0;

	if (item->len > 0)
	{
		raw = item->payload;
		raw_len = item->len;
		has_temp = root_try_parse_metric_i16(raw, raw_len, "temp:", &temp);
		has_humi = root_try_parse_metric_i16(raw, raw_len, "humi:", &humi);
		has_light = root_try_parse_metric_i16(raw, raw_len, "light:", &light);
	}

	metrics[0] = '\0';
	metrics_used = 0;
	if (has_temp)
	{
		n = snprintf(metrics + metrics_used, (size_t)(sizeof(metrics) - metrics_used), "\"temp\":%d", temp);
		if ((n < 0) || (n >= (int)(sizeof(metrics) - metrics_used)))
		{
			return 0;
		}
		metrics_used += n;
	}
	if (has_humi)
	{
		n = snprintf(metrics + metrics_used, (size_t)(sizeof(metrics) - metrics_used), "%s\"humi\":%d",
			(metrics_used > 0) ? "," : "", humi);
		if ((n < 0) || (n >= (int)(sizeof(metrics) - metrics_used)))
		{
			return 0;
		}
		metrics_used += n;
	}
	if (has_light)
	{
		n = snprintf(metrics + metrics_used, (size_t)(sizeof(metrics) - metrics_used), "%s\"light\":%d",
			(metrics_used > 0) ? "," : "", light);
		if ((n < 0) || (n >= (int)(sizeof(metrics) - metrics_used)))
		{
			return 0;
		}
		metrics_used += n;
	}

	//20260401调整：上送JSON精简字段，去除ver/root_addr/tail_hex/payload_len/raw
	n = snprintf((char *)out, out_size,
		"{\"ts\":%lu,\"fc\":%u,\"region\":%u,\"node_addr\":\"%u.%u\",\"sid\":%u,\"metrics\":{%s}}",
		(unsigned long)clock_seconds(),
		(unsigned)SENSOR_DATA_UPLOAD,
		(unsigned)ROOT_MQTT_REGION,
		(unsigned)item->from.u8[0],
		(unsigned)item->from.u8[1],
		(unsigned)sid,
		metrics);

	if (n <= 0)
	{
		return 0;
	}

	used = n;
	if ((uint16_t)used >= out_size)
	{
		return 0;
	}

	return (uint16_t)used;
}

//20260408新增：将上行原始帧拆分为sid与纯payload，避免后续JSON阶段依赖payload[0]
static uint8_t root_split_sensor_sid_payload(const uint8_t *raw_payload,
	uint16_t raw_len,
	uint8_t *out_sid,
	const uint8_t **out_payload,
	uint16_t *out_len)
{
	uint8_t sid_byte;

	if ((raw_payload == NULL) || (out_sid == NULL) || (out_payload == NULL) || (out_len == NULL))
	{
		return 0;
	}

	if (raw_len < 1)
	{
		return 0;
	}

	sid_byte = raw_payload[0];
	if ((sid_byte >= '0') && (sid_byte <= '9'))
	{
		*out_sid = (uint8_t)(sid_byte - '0');
	}
	else
	{
		*out_sid = sid_byte;
	}

	*out_len = (uint16_t)(raw_len - 1U);
	if (*out_len > 0U)
	{
		*out_payload = raw_payload + 1;
	}
	else
	{
		*out_payload = NULL;
	}

	return 1;
}

static uint8_t root_upload_queue_push(const linkaddr_t *from, uint8_t sid, const uint8_t *payload, uint16_t len)
{
	root_upload_item_t *item;
	uint16_t safe_len;

	if (from == NULL)
	{
		return 0;
	}

	if ((len > 0U) && (payload == NULL))
	{
		return 0;
	}

	safe_len = len;
	if (safe_len > ROOT_UPLOAD_MAX_LEN)
	{
		//20260327新增：队列单项最大200B，超长截断避免越界
		safe_len = ROOT_UPLOAD_MAX_LEN;
	}

	if (g_root_upload_q_depth >= ROOT_UPLOAD_QUEUE_DEPTH)
	{
		//20260327新增：拥塞时丢弃最旧数据，优先保证系统活性
		g_root_upload_q_head = (uint8_t)((g_root_upload_q_head + 1) % ROOT_UPLOAD_QUEUE_DEPTH);
		g_root_upload_q_depth--;
		g_root_upload_drop_old++;
	}

	item = &g_root_upload_q[g_root_upload_q_tail];
	item->from = *from;
	item->sid = sid;
	item->len = safe_len;
	if (safe_len > 0U)
	{
		memcpy(item->payload, payload, safe_len);
	}

	g_root_upload_q_tail = (uint8_t)((g_root_upload_q_tail + 1) % ROOT_UPLOAD_QUEUE_DEPTH);
	g_root_upload_q_depth++;
	g_root_upload_push_ok++;
	if (g_root_upload_q_depth > g_root_upload_q_peak)
	{
		g_root_upload_q_peak = g_root_upload_q_depth;
	}
	return 1;
}

static uint8_t root_upload_queue_pop(root_upload_item_t *out)
{
	if ((out == NULL) || (g_root_upload_q_depth == 0))
	{
		return 0;
	}

	*out = g_root_upload_q[g_root_upload_q_head];
	g_root_upload_q_head = (uint8_t)((g_root_upload_q_head + 1) % ROOT_UPLOAD_QUEUE_DEPTH);
	g_root_upload_q_depth--;
	return 1;
}

static void root_sensor_upload_dispatch(const uint8_t *payload, uint16_t len, const linkaddr_t *from)
{
	uint8_t sid;
	const uint8_t *sensor_payload;
	uint16_t sensor_len;

	if ((payload == NULL) || (from == NULL) || (len == 0))
	{
		return;
	}

	if (Node_Type_Get() == LORA_ROOT)
	{
		if (!root_split_sensor_sid_payload(payload, len, &sid, &sensor_payload, &sensor_len))
		{
			PRINTF("ROOT_UPLOAD_DROP: bad sensor payload len=%u\r\n", (unsigned)len);
			return;
		}
		(void)root_upload_queue_push(from, sid, sensor_payload, sensor_len);
	}
	else
	{
		ethernet_Sensor_Data_upload((uint8_t *)payload, len, from);
	}
}

static struct mesh_conn mesh;
static void sent(struct mesh_conn *c)  //mesh的回调函数
{
	int i;
	PRINTF("\r\n");
	PRINTF("packet sent DATA:");
	for (i = 0; i < packetbuf_datalen(); i++)
	{
		PRINTF("%x ", *((uint8_t *)packetbuf_dataptr() + i));
	}
	PRINTF("\r\n");
	Modbus_sent();
}

static void timedout(struct mesh_conn *c)
{
	PRINTF("packet timedout\r\n");
}
static void meshrecv(struct mesh_conn *c, const linkaddr_t *from, uint8_t hops)
{
	// 打印通过mesh链接接收到的数据
	int i;
	PRINTF("Data received from %d.%d hop:%x: \r\n", from->u8[0], from->u8[1], hops);
	for (i = 0; i < packetbuf_datalen(); i++)
	{
		PRINTF("%x ", *((uint8_t *)packetbuf_dataptr() + i));
	}
	PRINTF("\r\n");
	Modbus_Service(packetbuf_dataptr(), packetbuf_datalen(), from);
}
const static struct mesh_callbacks callbacks = {meshrecv, sent, timedout};

// 20240325更新：增加一条广播信道用来收集附近的节点信息
static void broadcast_recv(struct broadcast_conn *c, const linkaddr_t *from)
{
	printf("broadcast message received from %d.%d: '%s'\n",
		   from->u8[0], from->u8[1], (char *)packetbuf_dataptr());
	LoraCmd_data_upload();
}
static const struct broadcast_callbacks broadcast_call = {broadcast_recv};
static struct broadcast_conn broadcast;
void broadcast_hello(void)
{
	packetbuf_copyfrom("Hello", 6);
	broadcast_send(&broadcast);
	printf("broadcast message sent\n");
}

//20260310新增：批量发送回调
static int batch_send_cb(const uint8_t *buf, uint16_t len, const linkaddr_t *to)
{
    // 简单保护：当前实现要求 len <= 255（package_prepare 接口用 u8 len）
    if (!buf || len == 0 || !to) return -1;
    if (len > 255) return -1;

    // 使用已有的 package_prepare / package_send 直接发送
    package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_BATCH, (uint8_t*)buf, (uint8_t)len);
    package_send(to);
    return 0;
}

void package_prepare(uint8_t service_type, uint8_t msg_type, uint8_t *message, uint8_t len)
{
	int i;
	tF = &TX_Frame;
	memset(tF, 0, sizeof(Frame));
	memset(Modbus_TX_BUFF, 0, MODBUS_MAX_TX);
	tF->service_type = service_type;
	tF->msg_type = msg_type;
	tF->len = len;
	tF->message = message;
	memcpy(Modbus_TX_BUFF, &(tF->service_type), 1);
	memcpy(Modbus_TX_BUFF + 1, &(tF->msg_type), 1);
	memcpy(Modbus_TX_BUFF + 2, &(tF->len), 1);
	if (len > 0)
	{
		memcpy(Modbus_TX_BUFF + 3, tF->message, tF->len);
	}
	packetbuf_clear();
	packetbuf_copyfrom(Modbus_TX_BUFF, 3 + tF->len);
}

void package_send(const linkaddr_t *to)
{
	mesh_send(&mesh, to);
}
void Modbus_sent(void)
{
	PRINTF("Modbus_sent\r\n");
	switch (tF->service_type)
	{
	case NAVIDATA_DATA_SERVICE:
	{
		switch (tF->msg_type)
		{
		case NAVIDATA_DATA:
			// process_poll(&Navidata_Sender_process);
			break;
		}
	}
	break;
	}
}
static char buf[100];
void oled_init(void)
{
	sprintf(buf, "BL(4);\r\n");
	Usart_SendString2(USART1,buf);
	os_delay_ms(300);
	sprintf(buf, "CLR(15);\r\n");
	Usart_SendString2(USART1,buf);
	os_delay_ms(300);
}

linkaddr_t Lora_cmd_addr = {0x0001};
void Modbus_Init(void)
{
	linkaddr_t temp;
	oled_init();
	Chat_Reliable_Init();
	// 20240325更新：增加一条广播信道用来收集附近的节点信息
	broadcast_open(&broadcast, 129, &broadcast_call);

	mesh_open(&mesh, 132, &callbacks);
	route_set_lifetime(43200); // 设置route的生存时间为12h

	if (Node_Type_Get() == LORA_ROOT)
	{
		PRINTF("LORA_ROOT\r\n");
		//20260401新增：Root上送格式在启动时打印，便于现场核对模式
		PRINTF("ROOT_UPLOAD_FORMAT=%s\r\n", (Root_Get_Upload_Format() == ROOT_UPLOAD_FORMAT_JSON) ? "json" : "binary");
		root_upload_queue_init();
		process_start(&ROOT_Sensor_Upload_Send_process, NULL);
		init_ThreadStatus_list(); // 初始化线程状态列表
		// 20240315更新：说明没有固化过
		root_led_init();
		ROOT_Addr_Set();
		Node_Info_list_init(); // 初始化节点信息列表
#if SET_ROUTE_TABLE
		write_local_route_table(); // 写死本地路由表
#endif
#if SPECIFIED_ROUTE_TEST
		write_test_route_table(); // 写死特定路由表用于测试
#endif
	#if !SET_ROUTE_TABLE
		#if !SPECIFIED_ROUTE_TEST
		process_start(&ROOT_topology_Polling_process, NULL); // 启动ROOT拓扑轮询线程
		#else
		PRINTF("SPECIFIED_ROUTE_TEST=1: skip starting ROOT_topology_Polling_process\r\n");
		#endif
	#else
		PRINTF("SET_ROUTE_TABLE=1: skip starting ROOT_topology_Polling_process\r\n");
	#endif
		//进程内ethernet_topology_poll_command_free()函数内有ethernet_send被注释掉了，加上W5500后记得恢复
	}
	if (Node_Type_Get() == LORA_NODE)
	{
#if collect_node
		//20260407调整：仅在非sensor_connect时初始化ESP8266 AP
		if(!sensor_connect)
		{
			ESP8266_AP_init(); // 初始化ESP8266，设置为AP模式
		}
		// 初始化 batch 聚合器（MTU 估计值按实际调整）
		batch_agg_init(BATCH_MTU); // mtu_estimate，按实际网络 MTU 调整
		batch_agg_set_window_ms(BATCH_WINDOW_MS); // 可选：聚合时间窗口 ms
		batch_agg_set_send_cb(batch_send_cb); // 注册回调
		process_start(&ESP8266_Parser_Process, NULL);
		//20260324新增：sensor_connect=1时也启动UART2发送队列线程，确保esp_enqueue_send路径可发送
		process_start(&ESP8266_Send_Process, NULL); // 启动ESP8266串口数据发送线程	//?这个start放在后面一个的前面，不然时序出问题？
		process_start(&Node_Sensor_Datatrans_process, NULL); // 启动NODE传感器数据传输线程
#endif
		process_start(&NODE_Addr_Set_process, NULL); // 启动NODE地址设置线程
		PRINTF("LORA_NODE\r\n");
	}
	// 20240315更新：增加一种新的节点类型
	if (Node_Type_Get() == LORA_CMD)
	{
		linkaddr_set_node_addr(&Lora_cmd_addr);
		PRINTF("LORA_CMD\r\n");
	}
	// 20240315更新：统一添加通往LORA_CMD的路由
	// route_add(&Lora_cmd_addr, &Lora_cmd_addr, 0, 0);
}

// 利用PA2引脚控制ROOT的电源灯
void root_led_init(void)
{
	// GPIO端口设置
	GPIO_InitTypeDef GPIO_InitStructure;
	PRINTF("root_led_init\r\n");
	RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIOA, ENABLE); // 使能GPIOA时钟
	GPIO_InitStructure.GPIO_Pin = GPIO_Pin_2;			  // PA2
	GPIO_InitStructure.GPIO_Mode = GPIO_Mode_OUT;	  // 通用输出
	GPIO_InitStructure.GPIO_OType = GPIO_OType_PP;
	GPIO_InitStructure.GPIO_PuPd = GPIO_PuPd_NOPULL;
	GPIO_InitStructure.GPIO_Speed = GPIO_Speed_50MHz;	  // IO口速度为50MHz
	GPIO_Init(GPIOA, &GPIO_InitStructure);				  // 根据设定参数初始化GPIOA.11
	GPIO_SetBits(GPIOA, GPIO_Pin_2);					  // PA11 输出高
}

static struct ctimer node_list_show_et;
void Node_Info_list_init(void)
{
	memset(Mount_Node_Info_list, 0, sizeof(Node_Info) * MAX_Mount_NODE_NUM);
	ctimer_set(&node_list_show_et,ROOT_NODE_INFO_LIST_SHOW_DATA*CLOCK_SECOND,Node_Info_list_old_show,NULL);
}
void Node_Info_list_old_show(void)
{
	int i;
	struct route_entry *rt;
	int col = 80;
	oled_init();
	memset(printfbuf, 0, sizeof(printfbuf));
	sprintf(printfbuf, "DCV24(20,55,'NODE_INFO_LIST',0);\r\n");
	UartSend(printfbuf);
	os_delay_ms(250);
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 != 0x0000)
		{
			memset(printfbuf, 0, sizeof(printfbuf));
			col=(col+25)%300;
			sprintf(printfbuf, "DCV24(20,%d,'%x',0);\r\n", col, Mount_Node_Info_list[i].Node_addr.u16);
			UartSend(printfbuf);
			os_delay_ms(250);
			rt=route_lookup(&Mount_Node_Info_list[i].Node_addr);
			memset(printfbuf, 0, sizeof(printfbuf));
			//col=(col+25)%300;
			sprintf(printfbuf, "DCV24(100,%d,'cost:%d',0);\r\n", col,rt->cost);
			UartSend(printfbuf);
			os_delay_ms(250);
		}
	}
	ctimer_set(&node_list_show_et,ROOT_NODE_INFO_LIST_SHOW_DATA*CLOCK_SECOND,Node_Info_list_old_show,NULL);

}
// 写一个打印节点信息的函数，包括节点地址，节点状态，节点Devnonce，节点Netskey，节点Appskey
void Node_Info_debug(int index)
{
	int i;
	PRINTF("Node_Info_list[%d]:\r\n", index);
	PRINTF("Node_addr:");
	for (i = 0; i < 2; i++)
	{
		PRINTF("%d ", Mount_Node_Info_list[index].Node_addr.u8[i]);
	}
	PRINTF("\r\n");
	PRINTF("Node_status:%d\r\n", Mount_Node_Info_list[index].Node_status);
}
void Node_Info_list_debug(void)
{
	int i;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		Node_Info_debug(i);
	}
}
void Node_delete(u16 node_addr)
{
	int i;
	struct route_entry *e;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 == node_addr)
		{
			// 删除路由信息
			e = route_lookup(&Mount_Node_Info_list[i].Node_addr);
			route_remove(e);
			// 删除节点信息
			Mount_Node_Info_list[i].Node_addr.u16 = 0;
			Mount_Node_Info_list[i].Node_status = NODE_NOT_ASSIGNED;
			memset(Mount_Node_Info_list[i].Sensor_data, 0, 100);
			break;
		}
	}
}
void Node_delete_byindex(int index)
{
	struct route_entry *e;
	// 删除路由信息
	e = route_lookup(&Mount_Node_Info_list[index].Node_addr);
	route_remove(e);
	// 删除节点信息
	// Mount_Node_Info_list[index].Node_addr.u16 = 0;
	Mount_Node_Info_list[index].Node_status = NODE_NOT_ASSIGNED;
	memset(Mount_Node_Info_list[index].Sensor_data, 0, 100);
}
void Node_list_clear(void)
{
	int i;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		Node_delete_byindex(i);
	}
}
void format_status(char *status_buf, uint16_t status_buf_len, uint8_t status, uint8_t id0_status, uint8_t id1_status, unsigned long update_time, uint8_t cost) 
{
	//20260326新增：状态文本使用有界snprintf，避免栈缓冲区溢出导致异常复位
	if ((status_buf == NULL) || (status_buf_len == 0))
	{
		return;
	}
	snprintf(status_buf, status_buf_len,
		"status:%u, id0_status:%u, id1_status:%u, update_time:%lu, cost:%u ",
		status, id0_status, id1_status, update_time, cost);
}
void Change_Node_Status(linkaddr_t *addr, uint8_t status)
{
	int i;
	int j;
	struct route_entry *e;
	uint8_t status_buf[96];
	memset(status_buf, 0, sizeof(status_buf));
	status_buf[0] = status;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 == addr->u16)
		{
			Mount_Node_Info_list[i].Node_status = status;
			PRINTF("Node %d.%d status change to %d\r\n", addr->u8[0], addr->u8[1], status);
			e = route_lookup(&Mount_Node_Info_list[i].Node_addr);
			if (e) {
				Mount_Node_Info_list[i].cost = e->cost;
			} else {
				Mount_Node_Info_list[i].cost = 0;
			}
			Mount_Node_Info_list[i].update_time = clock_seconds();
			format_status((char *)(status_buf + 1), (uint16_t)(sizeof(status_buf) - 1), status,
				Mount_Node_Info_list[i].ID0_status, Mount_Node_Info_list[i].ID1_status,
				Mount_Node_Info_list[i].update_time, Mount_Node_Info_list[i].cost);
			break;
		}
	}
	// 如果没有该节点则添加该节点
	if (i == MAX_Mount_NODE_NUM)
	{
		for (j = 0; j < MAX_Mount_NODE_NUM; j++)
		{
			if (Mount_Node_Info_list[j].Node_addr.u16 == 0x0000)
			{
				Mount_Node_Info_list[j].Node_addr.u16 = addr->u16;
				Mount_Node_Info_list[j].Node_status = status;
				PRINTF("Node %d.%d status change to %d\r\n", addr->u8[0], addr->u8[1], status);
				e = route_lookup(&Mount_Node_Info_list[j].Node_addr);
				if (e) {
					Mount_Node_Info_list[j].cost = e->cost;
				} else {
					Mount_Node_Info_list[j].cost = 0;
				}
				Mount_Node_Info_list[j].update_time = clock_seconds();
				format_status((char *)(status_buf + 1), (uint16_t)(sizeof(status_buf) - 1), status,
					Mount_Node_Info_list[j].ID0_status, Mount_Node_Info_list[j].ID1_status,
					Mount_Node_Info_list[j].update_time, Mount_Node_Info_list[j].cost);
				break;
			}
		}
	}
	//ethernet_Status_Data_upload(&status,1,addr); // 改变一次状态就会上传一次状态
	//ethernet_Status_Data_upload((uint8_t *)status_buf, strlen(status_buf), addr);//记得恢复
}

void IDx_Status_update(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
    uint8_t id_index;
    uint8_t id_status;
    uint8_t id_status_num;
	linkaddr_t temp;

	if (message == NULL || from == NULL) {
		PRINTF("IDx_Status_update: NULL message or from\r\n");
		return;
	}
	if (len < 2) {
		PRINTF("IDx_Status_update: invalid len=%d\r\n", len);
		return;
	}
	// /* diagnostic: print pointer and validate it lies in RAM to avoid busfault on deref */
	// PRINTF("IDx_Status_update: from_ptr=%p len=%d\r\n", (void *)from, len);
	//  {
	//  uint32_t p = (uint32_t)from;
	//  if (p < 0x20000000UL || p >= 0x20040000UL) {
	//      PRINTF("IDx_Status_update: from_ptr out-of-RAM (0x%08x) - aborting\r\n", (unsigned)p);
	// }\t\t//2025/12/17 用于诊断指针调用是否越界，前期在temp = *from;处出问题
    /* 将 message[0]、message[1] 作为 ASCII 数字 '0'..'9' 处理（若不是 ASCII 数字则保留原字节） */
    if ((message[0] >= '0') && (message[0] <= '9')) {
        id_index = (uint8_t)(message[0] - '0');
    } else {
        id_index = message[0];
    }
	/* safe copy after pointer validated above */
	temp = *from;
    if ((message[1] >= '0') && (message[1] <= '9')) {
        id_status_num = (uint8_t)(message[1] - '0');
    } else {
        id_status_num = message[1];
    }
	/* 将数值映射为内部常量：0 -> DISCONNECTED, 非0 -> CONNECTED */
    id_status = ((id_status_num == 2) ? STA_CONNECTED : STA_DISCONNECTED);
    /* 更新对应节点的 ID 状态（只支持 ID0/ID1） */
    if (id_index == 0 || id_index == 1) {
        Change_ID_Status(&temp, id_index, id_status);
    }	
}


void Change_ID_Status(linkaddr_t *addr, uint8_t id_index, uint8_t id_status)
{
	int i;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 == addr->u16)
		{
			if (id_index == 0)
			{
				Mount_Node_Info_list[i].ID0_status = id_status;
			}
			else if (id_index == 1)
			{
				Mount_Node_Info_list[i].ID1_status = id_status;
			}
			break;
		}
	}
}

void Change_Node_Sensor_Data(linkaddr_t *addr, uint8_t *data, uint8_t data_len)
{
	int i;
	uint8_t copy_len;
	if ((addr == NULL) || (data == NULL))
	{
		return;
	}
	//20260326新增：防止异常长度导致越界写入，避免节点信息区被破坏引发卡死或看门狗复位
	copy_len = data_len;
	if (copy_len > sizeof(Mount_Node_Info_list[0].Sensor_data))
	{
		copy_len = (uint8_t)sizeof(Mount_Node_Info_list[0].Sensor_data);
	}
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 == addr->u16)
		{
			memcpy(Mount_Node_Info_list[i].Sensor_data, data, copy_len);
			memcpy(&Mount_Node_Info_list[i].Sensor_data_len, &copy_len, 1);
			Mount_Node_Info_list[i].update_time = clock_seconds();
			break;
		}
	}
}
void Node_Status_Data_upload(void)
{
	int i;
	//20260327新增：状态文本缓冲扩展并统一走有界格式化
	uint8_t status_buf[96];
	memset(status_buf, 0, sizeof(status_buf));
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 != 0x0000)
		{
			if ((Mount_Node_Info_list[i].Node_status == NODE_ONLINE)||(Mount_Node_Info_list[i].Node_status == NODE_SENSOR_ABNORMAL))
			{
				status_buf[0] = Mount_Node_Info_list[i].Node_status;
				format_status((char *)(status_buf + 1), (uint16_t)(sizeof(status_buf) - 1),
					Mount_Node_Info_list[i].Node_status, Mount_Node_Info_list[i].ID0_status,
					Mount_Node_Info_list[i].ID1_status, Mount_Node_Info_list[i].update_time,
					Mount_Node_Info_list[i].cost);
				//ethernet_Status_Data_upload(&Mount_Node_Info_list[i].Node_status,1,&Mount_Node_Info_list[i].Node_addr);
				ethernet_Status_Data_upload((uint8_t *)status_buf, strlen(status_buf), &Mount_Node_Info_list[i].Node_addr);
				os_delay_ms(500);
			}
		}
	}
}

void Node_Sensor_Data_upload(void)
{
	int i;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 != 0x0000)
		{
			if ((Mount_Node_Info_list[i].Node_status == NODE_ONLINE)||(Mount_Node_Info_list[i].Node_status == NODE_SENSOR_ABNORMAL))
			{
				if (Mount_Node_Info_list[i].Sensor_data_len != 0)
				{
					//20260327新增：Root端改为入队异步发送，避免每节点1000ms阻塞主流程
					root_sensor_upload_dispatch(Mount_Node_Info_list[i].Sensor_data, Mount_Node_Info_list[i].Sensor_data_len, &Mount_Node_Info_list[i].Node_addr);
				}
			}
		}
	}
}

PROCESS_THREAD(ROOT_Sensor_Upload_Send_process, ev, data)
{
	static struct etimer root_upload_et;
	static root_upload_item_t item;
	static uint8_t legacy_payload_buf[ROOT_UPLOAD_MAX_LEN + 1];
	static uint16_t json_len;
	uint16_t legacy_len;
	uint8_t sent_budget;
	uint32_t tick;
	static uint32_t last_report_send_ok;

	PROCESS_BEGIN();

	tick = (uint32_t)((CLOCK_SECOND * ROOT_UPLOAD_TICK_MS) / 1000U);
	if (tick == 0U)
	{
		tick = 1U;
	}
	etimer_set(&root_upload_et, (clock_time_t)tick);

	while (1)
	{
		PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&root_upload_et));
		sent_budget = ROOT_UPLOAD_BUDGET_PER_TICK;
		while (sent_budget > 0)
		{
			if (!root_upload_queue_pop(&item))
			{
				break;
			}
			if (Root_Get_Upload_Format() == ROOT_UPLOAD_FORMAT_JSON)
			{
				json_len = root_build_sensor_json_payload(&item, g_root_json_payload_buf, (uint16_t)sizeof(g_root_json_payload_buf));
				if ((json_len > 0) && (json_len <= ROOT_JSON_HARD_LIMIT))
				{
					//20260402调整：Root JSON模式严格仅上送JSON，不再降级二进制帧
					ethernet_Sensor_Data_upload(g_root_json_payload_buf, json_len, &item.from);
				}
				else
				{
					//20260402调整：JSON构建失败或超硬阈值时丢弃，保证上送格式严格为JSON
					if (json_len > ROOT_JSON_HARD_LIMIT)
					{
						PRINTF("ROOT_JSON_DROP: oversize json_len=%u\r\n", (unsigned)json_len);
					}
					else
					{
						PRINTF("ROOT_JSON_DROP: build failed\r\n");
					}
				}
			}
			else
			{
				//20260408新增：binary模式下按旧协议重组[sid][payload]，保持历史接收端兼容
				legacy_len = item.len;
				if ((uint16_t)(legacy_len + 1U) > (uint16_t)sizeof(legacy_payload_buf))
				{
					legacy_len = (uint16_t)(sizeof(legacy_payload_buf) - 1U);
				}
				legacy_payload_buf[0] = item.sid;
				if (legacy_len > 0U)
				{
					memcpy(legacy_payload_buf + 1, item.payload, legacy_len);
				}
				ethernet_Sensor_Data_upload(legacy_payload_buf, (uint16_t)(legacy_len + 1U), &item.from);
			}
			g_root_upload_send_ok++;
			sent_budget--;
		}

		//20260327新增：低频输出队列健康度，便于现场判断拥塞与稳定性
		if ((g_root_upload_send_ok != 0U) &&
			(g_root_upload_send_ok != last_report_send_ok) &&
			((g_root_upload_send_ok % 32U) == 0U))
		{
			PRINTF("ROOT_UPLOAD_Q: depth=%u peak=%u drop_old=%lu push=%lu send=%lu\r\n",
				   (unsigned)g_root_upload_q_depth,
				   (unsigned)g_root_upload_q_peak,
				   (unsigned long)g_root_upload_drop_old,
				   (unsigned long)g_root_upload_push_ok,
				   (unsigned long)g_root_upload_send_ok);
			last_report_send_ok = g_root_upload_send_ok;
		}
		etimer_reset(&root_upload_et);
	}

	PROCESS_END();
}

static uint8_t Sensor_data_flag = 0;
void Change_Send_Sensor_Data_Flag(uint8_t flag)
{
	Sensor_data_flag = flag;
}
uint8_t Get_Send_Sensor_Data_Flag(void)
{
	return Sensor_data_flag;
}
void Change_Node_Tower_id(linkaddr_t *addr, uint16_t *id)
{
	int i;
	for (i = 0; i < MAX_Mount_NODE_NUM; i++)
	{
		if (Mount_Node_Info_list[i].Node_addr.u16 == addr->u16)
		{
			Mount_Node_Info_list[i].Tower_id = *id;
			break;
		}
	}
	ethernet_Tower_id_ipload((uint8_t *)id, addr);
}

void Node_status_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer)
{
	package_prepare(STATUS_SERVICE, NODE_STATUS_REQUEST, buffer, len);
	package_send(dest_addr);
}
void Node_status_response(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
	uint8_t id_byte;
	uint8_t id_index = 0xFF;
	uint8_t ret;
	uint8_t buf[2];
	uint8_t i;
	linkaddr_t temp;
	temp = *from;
	id_byte = message[0];
	/* 将 ASCII 数字字符 '0'..'9' 转为数值，否则按原始字节值使用 */
	if ((id_byte >= '0') && (id_byte <= '9')) {
		id_index = (uint8_t)(id_byte - '0');
	} else {
	if (Node_Type_Get() == LORA_ROOT)
	{
		Change_Node_Status(&temp, NODE_ONLINE);
		IDx_Status_update(message, len, &temp);
	}
	}
	if(id_index == 9)
	{
		for(i=0;i<IDx;i++)
		{
			ret = IDx_status_check(i);
			buf[0] = (i == 0)? '0': '1';
			buf[1] = (ret == STA_CONNECTED) ? '2' : '1';
			// sprintf((char *)buf,"%d%d",i,ret);
			package_prepare(STATUS_SERVICE, NODE_STATUS_RESPONSE, buf, 2);
			package_send(&link_root_addr);
			os_delay_ms(500);
		}
	}
	else
	{
		ret = IDx_status_check(id_index);
		buf[0] = '0'+(uint8_t)id_index;
		buf[1] = (ret == STA_CONNECTED) ? '2' : '1';
		// sprintf((char *)buf,"%d%d",i,ret);
		package_prepare(STATUS_SERVICE, NODE_STATUS_RESPONSE, buf, 2);
		package_send(&link_root_addr);		
	}
}


void Change_Node_Status_byindex(int index, uint8_t status)
{
	//20260327新增：状态文本缓冲扩展并统一走有界格式化
	uint8_t status_buf[96];
	Mount_Node_Info_list[index].Node_status = status;
	PRINTF("Node %d.%d status change to %d\r\n", Mount_Node_Info_list[index].Node_addr.u8[0], Mount_Node_Info_list[index].Node_addr.u8[1], status);
	status_buf[0] = Mount_Node_Info_list[index].Node_status;
	format_status((char *)(status_buf + 1), (uint16_t)(sizeof(status_buf) - 1), status,
		Mount_Node_Info_list[index].ID0_status, Mount_Node_Info_list[index].ID1_status,
		Mount_Node_Info_list[index].update_time, Mount_Node_Info_list[index].cost);
	//ethernet_Status_Data_upload(&status,1,&Mount_Node_Info_list[index].Node_addr); // 改变一次状态就会上传一次状态
	ethernet_Status_Data_upload((uint8_t *)status_buf, strlen(status_buf), &Mount_Node_Info_list[index].Node_addr);
}

void ROOT_Addr_Set(void)
{
	linkaddr_t addr;
	//20260408调整：根地址统一取自ROOT_ADDR_*宏，避免与MQTT/路由侧定义不一致
	addr.u8[0] = ROOT_ADDR_U8_0;
	addr.u8[1] = ROOT_ADDR_U8_1;
	PRINTF("ROOT_Addr_Set:%d.%d\r\n", addr.u8[0], addr.u8[1]);
	linkaddr_set_node_addr(&addr);
}

linkaddr_t addr;
static uint16_t STM32_ID;
uint16_t Modbus_Get_STM32_ID(void) 
{
    return STM32_ID;
}
static struct ctimer Node_response_ct;
PROCESS_THREAD(NODE_Addr_Set_process, ev, data)
{
	static int i;
	static int firsttime_comein;
	static int This_ID_retry_times;
	static u8 buf[BLOCKSIZE];
	static linkaddr_t addr;
	static struct etimer netconfig_et;
	int loop;
	PROCESS_BEGIN();
	firsttime_comein = 0;
	This_ID_retry_times = 0;
	loop = 1;
	STM32_ID = *((vu16 *)(0x1FFF7A10)); // 读取stm32产品唯一身份标识符
	// 打印STM32_ID
	PRINTF("STM32_ID:%x\r\n", STM32_ID);
	while ((loop) && (loop < 6))
	{
		STM32_ID ^= *((vu16 *)((0x1FFF7A10) + 2 * loop));
		loop++;
	}
	PRINTF("STM32_ID:%x\r\n", STM32_ID);
	// srand(STM32_ID);
	addr.u16 = (STM32_ID) % (NODE_FIRST_AVALIABLE_ADDR - 1) + 2;
	addr.u8[1] = ROOT_HEAD;
	PRINTF("NODE_Addr_Set:%d.%d\r\n", addr.u8[0], addr.u8[1]);
	linkaddr_set_node_addr(&addr);
#if SET_ROUTE_TABLE
	write_local_route_table(); // 写死本地路由表
#endif
#if SPECIFIED_ROUTE_TEST
		write_test_route_table(); // 写死特定路由表用于测试
#endif
	PROCESS_END();
}

//查找自己是否有通往root节点的路由，有的话返回1
int find_root_route(void)
{
	struct route_entry *rt;
	rt = route_lookup(&link_root_addr);
	if (rt != NULL)
	{
		return 1;
	}
	else
	{
		return 0;
	}
}


static uint8_t abnormal_nums;
static struct ESP_message* msg;
//20251229修正：将静态变量Node_Sensor_Dataupload_et的作用域移至全局，便于wifi_function.c相关文件调用处理
static struct etimer Node_Sensor_Dataupload_et;
/* 由外部模块请求重设上传定时（以秒为单位）-- 实际执行 etimer_set */
void Modbus_Schedule_SensorUpload(uint32_t seconds)
{
    /* 注意：etimer_set 会将定时器关联到当前执行的 process（调用者的上下文）。 */
    etimer_set(&Node_Sensor_Dataupload_et, CLOCK_SECOND * seconds);
}
PROCESS_THREAD(Node_Sensor_Datatrans_process, ev, data)
{
	struct ESP_message *msg;
    WIFI_Frame wifi_frame;
	PROCESS_BEGIN();

	abnormal_nums = 0;
	memset(&wifi_frame, 0, sizeof(wifi_frame));
	Wifi_Sensor_Datainit();

	while (1)
	{
		// 如果在发送中，短等待避免并发竞争
		while (esp_is_tx_in_progress())
		{
			etimer_set(&Node_Sensor_Dataupload_et, CLOCK_SECOND / 10); // 100ms
			PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&Node_Sensor_Dataupload_et));
		}

		// 等待：外部解析器 post 的消息（PROCESS_EVENT_POLL）或超时定时器触发
		etimer_set(&Node_Sensor_Dataupload_et, CLOCK_SECOND * WAIT_SENSOR_DATA_FROM_UART);
		PROCESS_WAIT_EVENT_UNTIL(ev == PROCESS_EVENT_TIMER || ev == PROCESS_EVENT_POLL);

		if (ev == PROCESS_EVENT_POLL)
		{
			// 新逻辑要求：解析器必须 post 一个 malloc'ed struct ESP_message *
			if (data == NULL)
			{
				// 没有数据指针 —— 忽略（避免再去读全局缓冲）
				PRINTF("Node_Sensor: POLL with NULL data, ignoring\n");
				continue;
			}

			msg = (struct ESP_message *)data;

            // 基本安全检查
            if (msg == NULL)
            {
                PRINTF("Node_Sensor: received NULL msg ptr\n");
                continue;
            }
            if (msg->len == 0 || msg->len > sizeof(msg->data))
            {
                PRINTF("Node_Sensor: invalid length %u\n", (unsigned)msg->len);
                 esp_msg_free(msg); // 遵循“谁 malloc 谁 free”的策略：此处我们释放
                continue;
            }

            if(parse_wifi_frame(msg, &wifi_frame) != 0)
			{
				Wifi_Service(&wifi_frame, msg);
				Wifi_Free_Frame(&wifi_frame);
			}
			else
			{
				PRINTF("Node_Sensor: parse_wifi_frame failed\n");
			}

             esp_msg_free(msg);
        }
        else if (ev == PROCESS_EVENT_TIMER)
        {
			if(etimer_expired(&Node_Sensor_Dataupload_et))
			{
				// 周期性上报历史/空数据（保留原逻辑）
				PRINTF("Node_Sensor: timer - no new data\n");
				abnormal_nums++;
				if (abnormal_nums > 5)		//20251225 修改上传旧数据的数量固定为5
				{
					Wifi_SensorBuff_Clear();
					abnormal_nums = 0;
				}
				//Wifi_data_repeat(); //20250115暂时屏蔽重发数据
			}
			//处理batch的超时flush
			batch_agg_poll(&link_root_addr);
			// 处理 chat 重传超时
			Chat_Reliable_Periodic();
        }
    }

    PROCESS_END();
}

//2025/12/6新增，向ESP8266串口发送数据的进程
PROCESS_THREAD(ESP8266_Send_Process, ev, data)
{
    static EspSendItem item;
    PROCESS_BEGIN();
    while (1) {
        // 等待被唤醒（使用 PROCESS_EVENT_CONTINUE 发起）
        PROCESS_WAIT_EVENT_UNTIL(ev == PROCESS_EVENT_CONTINUE);
        // 标记占用串口
        esp_set_tx_in_progress(1);
        // 打开 USART2（发送期间保持开启）
        Enable_USART2();
        // 逐条发送直到队列空
        while (esp_get_next_send_item(&item) == 0) {
            // 调用 wifi 模块现有的发送函数
            // ESP8266_SendData(item.target_id, (int)item.len, item.data);
			Wifi_Package_Prepare(CONTROL_SERVICE,CONTROL_REQUEST,item.data, (uint8_t)item.len);
			Wifi_Package_Send(item.target_id);
            // 视需要延时，给模块处理时间
            os_delay_ms(50);
        }
        // 发送完毕
        esp_set_tx_in_progress(0);
    }
    PROCESS_END();
}

PROCESS_THREAD(ESP8266_Parser_Process, ev, data)
{
    PROCESS_BEGIN();

    while (1) {
        /* 等待被 poll 或其它事件唤醒 */
        PROCESS_WAIT_EVENT();

        /* 仅在收到 poll 事件时进行解析（也可根据需要支持更多事件） */
		if (ev == PROCESS_EVENT_POLL) {
            /* 反复解析，直到没有可完整解析的帧为止（短暂停留，避免 busy-loop） */
            while (1) {
                uint16_t head, tail, new_tail;

                /* 快照 head/tail（短禁中断保护） */
                lock_irq();
                head = esp_ring_head;
                tail = esp_ring_tail;
                unlock_irq();

                if (ring_available(head, tail) == 0) break;

				/* 20260324新增：UART2原始帧模式从独立模块解析，ESP模式保留+IPD解析 */
#if UART2_RAW_FRAME_MODE
				Sensor_UART2_ParseAndPostFromGlobalBuf();
#else
				ESP8266_ParseAndPostFromGlobalBuf();
#endif

                /* 检查是否推进 tail（短禁中断保护） */
                lock_irq();
                new_tail = esp_ring_tail;
                unlock_irq();

                /* 没推进：说明当前无法再解析完整帧，退出解析循环 */
                if (new_tail == tail) break;
            }
        }
    }

    PROCESS_END();
}

void Sensor_data_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer)
{
	package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_REQUEST, buffer, len);
	package_send(dest_addr);
}

void Sensor_data_response(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
    uint8_t target_id;
    uint16_t i;
    uint16_t checksum = 0;
    int req_len;
    static const char req_str[] = "Sensor_data_request\r\n";
    static uint16_t last_from_u16 = 0;
    static uint16_t last_checksum = 0;
    static unsigned long last_time = 0;
    unsigned long now;

    /* 基本合法性检查 */
    if (message == NULL || len < 1) {
        PRINTF("Sensor_data_response: invalid message/len=%d from=%x.%x\r\n", len, from->u8[0], from->u8[1]);
        return;
    }

    /* 解析 target id（约定为 message[0]） */
    target_id = message[0];

    /* 调试输出 */
    PRINTF("Sensor_data_request received: from=%x.%x target_id=%c len=%d\r\n",
           from->u8[0], from->u8[1], target_id, len);

    /* 计算简单校验和用于去重判断（包含整个 message） */
    for (i = 0; i < len; i++) {
        checksum += message[i];
    }

    /* 去重：同一来源、相同校验和、阈值时间内忽略（阈值 3 秒，可调整） */
    now = clock_seconds();
    if ((from->u16 == last_from_u16) && (checksum == last_checksum)) {
        if ((now >= last_time) && ((now - last_time) < 3)) {
            PRINTF("Sensor_data_response: duplicate ignored from=%x checksum=%u\r\n", from->u16, checksum);
            return;
        }
    }

    /* 要发送的固定字符串长度（避免依赖 strlen） */
    req_len = (int)(sizeof(req_str) - 1);

    /* 入队发送到 ESP8266（由 ESP8266_Send_Process 通过 USART2 发送） */
    if (esp_enqueue_send(target_id, (uint8_t *)req_str, req_len) != 0) {
        PRINTF("Sensor_data_response: esp_enqueue_send FAILED (full) target=%c len=%d\r\n", target_id, req_len);
        /* 可选：在此处向请求方发送失败告知包 */
    } else {
        process_post(&ESP8266_Send_Process, PROCESS_EVENT_CONTINUE, NULL);
        PRINTF("Sensor_data_response: enqueued to ESP target=%c len=%d\r\n", target_id, req_len);
    }

    /* 记录此请求以便后续去重判断 */
    last_from_u16 = from->u16;
    last_checksum = checksum;
    last_time = now;
}

// 输入一个u8类型的数组，对该数组进行数值提取
void get_sensor_data(uint8_t *sensor_data, uint8_t *sensor_data_len)
{
	// 检索"temp:",提取后面的float数据
	float temperature;
	float humi;
	float water;
	float smog;
	float power;
	float brightness;
	float speed;
	char *temp_start;
	struct route_entry *rt;
	oled_init();
	temp_start = strstr((const char *)sensor_data, "temp:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("temp:") - 1;			  // 这里要-1是因为字符串有'0'字符
		temperature = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,65,'TEMPERATURE:%.1f',0);\r\n", temperature);
		UartSend(printfbuf);
		os_delay_ms(250);
	}
	temp_start = strstr((const char *)sensor_data, "humi:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("humi:") - 1;	   // 这里要-1是因为字符串有'0'字符
		humi = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,90,'HUMIDITY:%.1f',0);\r\n", humi);
		UartSend(printfbuf);
		os_delay_ms(250);
	}
	temp_start = strstr((const char *)sensor_data, "Water:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("Water:") - 1;		// 这里要-1是因为字符串有'0'字符
		water = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,115,'WATER:%.1f',0);\r\n", water);
		UartSend(printfbuf);
		os_delay_ms(250);
	}

	temp_start = strstr((const char *)sensor_data, "Smog:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("Smog:") - 1;	   // 这里要-1是因为字符串有'0'字符
		smog = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,140,'SMOG:%.1f',0);\r\n", smog);
		UartSend(printfbuf);
		os_delay_ms(250);
	}

	temp_start = strstr((const char *)sensor_data, "volA:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("M_0:") - 1;		// 这里要-1是因为字符串有'0'字符
		power = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,165,'M[0]::%.1f',0);\r\n", power);
		UartSend(printfbuf);
		os_delay_ms(250);
	}

	temp_start = strstr((const char *)sensor_data, "brightness:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("F_0:") - 1;	 // 这里要-1是因为字符串有'0'字符
		brightness = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,190,'F[0]:%.1f',0);\r\n", brightness);
		UartSend(printfbuf);
		os_delay_ms(250);
	}

	temp_start = strstr((const char *)sensor_data, "speed:");
	if (temp_start != NULL)
	{
		temp_start += sizeof("W_0:") - 1;		// 这里要-1是因为字符串有'0'字符
		speed = atof((const char *)temp_start); // 提取temp_start开始的float数据
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(20,215,'W[0]:%.1f',0);\r\n", speed);
		UartSend(printfbuf);
		os_delay_ms(250);
	}
	// 打印STM32_ID
	memset(printfbuf, 0, sizeof(printfbuf));
	sprintf(printfbuf, "DCV24(50,260,'LOCAL_ADDRRESS:%x',0);\r\n", linkaddr_node_addr.u16);
	UartSend(printfbuf);
	os_delay_ms(250);
	rt = route_lookup(&link_root_addr);
	if (rt != NULL)
	{
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(50,285,'TO_ROOT_NEXTHOP:%x',0);\r\n", rt->nexthop.u16);
		UartSend(printfbuf);
		os_delay_ms(250);
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(50,310,'TO_ROOT_COST:%d',0);\r\n", rt->cost);
		UartSend(printfbuf);
		os_delay_ms(250);
	}
	else
	{
		memset(printfbuf, 0, sizeof(printfbuf));
		sprintf(printfbuf, "DCV24(50,285,'TO_ROOT_NEXTHOP:NULL',0);\r\n");
		UartSend(printfbuf);
		os_delay_ms(250);
	}
}
ThreadStatus *Root_topology_Polling_threadstatus;
static uint8_t topology_waiting;
static linkaddr_t topology_waiting_addr;
PROCESS_THREAD(ROOT_topology_Polling_process, ev, data)
{
	static int i;
	static struct etimer topology_et;

	PROCESS_BEGIN();
	topology_waiting = 0;
	topology_waiting_addr.u16 = 0;
	Root_topology_Polling_threadstatus = alloc_ThreadStatus(); // 分配业务状态量
	while (1)
	{
		change_ThreadStatus_to_created(Root_topology_Polling_threadstatus); // 标识线程为可访问状态
		ethernet_topology_poll_command_free();
		PROCESS_WAIT_EVENT();
		change_ThreadStatus_to_running(Root_topology_Polling_threadstatus);			// 标识线程为运行状态
		etimer_set(&topology_et, CLOCK_SECOND * NODE_TOPOLOGY_RESPONSE_CHECK_TIME); // 1s检测一次是否有状态回复
		for (i = 0; i < MAX_Mount_NODE_NUM; i++)
		{
			if ((Mount_Node_Info_list[i].Node_status != NODE_NOT_ASSIGNED) && (Mount_Node_Info_list[i].Node_status != NODE_ASSIGNING))
			{
				Root_topology_request(&Mount_Node_Info_list[i].Node_addr);
				topology_waiting = 1; // 表示有节点正在等待回复
				linkaddr_copy(&topology_waiting_addr, &Mount_Node_Info_list[i].Node_addr);
				etimer_restart(&topology_et); // 重启定时器
				PROCESS_YIELD(); //等待定时器超时或进程被调用
				// PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&topology_et));
				if (topology_waiting == 1)
				{
					Mount_Node_Info_list[i].Node_status = NODE_OFFLINE;
					topology_waiting = 0;
					topology_waiting_addr.u16 = 0;
					PRINTF("Node %d.%d offline\r\n", Mount_Node_Info_list[i].Node_addr.u8[0], Mount_Node_Info_list[i].Node_addr.u8[1]);
					Change_Node_Status(&Mount_Node_Info_list[i].Node_addr, NODE_OFFLINE);
				}
				else
				{
					etimer_stop(&topology_et);
				}
			}
		}
	}
	free_ThreadStatus(Root_topology_Polling_threadstatus); // 标识线程为结束状态
	PROCESS_END();
}
void Root_topology_request(linkaddr_t *target)
{
	package_prepare(TOPOLOGY_SERVICE, ROOT_TOPOLOGY_REQUEST, NULL, 0);
	package_send(target);
}
void Node_topology_response(void)
{
	u8 *buf;
	Topology_collect Tp;
	struct route_entry *rt;
	rt = route_lookup(&link_root_addr);
	Tp.E_receiver = link_root_addr;
	Tp.E_sender = linkaddr_node_addr;
	Tp.hops = 1;
	Tp.topology_message = calloc(Tp.hops, sizeof(u8) * 2);
	if (NULL == tF->message)
	{
		PRINTF("MALLOC FAILED!\r\n"); // sth went wrong
	}														//!这个判断是哪里来的?
	memcpy(Tp.topology_message + Tp.hops - 1, &(rt->nexthop.u16), 2);//!偏移是否出错？
	//memcpy(Tp.topology_message + (Tp.hops - 1) * 2, &(rt->nexthop.u16), 2);	//!理解中的正确处理代码
	buf = calloc(5 + Tp.hops * 2, sizeof(u8));
	if (NULL == buf)
	{
		PRINTF("MALLOC FAILED!\r\n"); // sth went wrong
	}
	memcpy(buf, &Tp.E_sender, 5);			//紧接着的5个字节都被复制过去
	memcpy(buf + 5, Tp.topology_message, Tp.hops * 2);
	package_prepare(TOPOLOGY_SERVICE, NODE_TOPOLOGY_RESPONSE, buf, 5 + Tp.hops * 2);
	package_send(&(rt->nexthop));
	free(Tp.topology_message);
	Tp.topology_message = NULL;
	free(buf);
	buf = NULL;
}
int topology_response_unpack(u8 *buf, u8 len)
{
	u8 *buffer;
	u8 *temp;
	struct route_entry *rt;
	Topology_collect *rp, tp;
	temp = calloc(len, sizeof(u8));
	if (temp == NULL)
	{
		PRINTF("MALLOC FAILED!\r\n"); // sth went wrong
	}
	memcpy(temp, buf, len);
	rp = (Topology_collect *)temp;
	if (rp->E_receiver.u16 == linkaddr_node_addr.u16)
	{
		PRINTF("This topology collect is for us!/r/n");
		free(temp);
		temp = NULL;
		return 1;
	}
	else
	{
		PRINTF("This topology collect is not for us!/r/n");
		tp.E_sender = rp->E_sender;
		tp.E_receiver = rp->E_receiver;
		tp.hops = rp->hops + 1;
		tp.topology_message = calloc(tp.hops, sizeof(u8) * 2);
		if (NULL == tp.topology_message)
		{
			PRINTF("MALLOC FAILED!\r\n"); // sth went wrong
		}
		// 此时rp->topology_message是具体的值，并不是地址
		memcpy(tp.topology_message, temp + 5, rp->hops * 2);
		rt = route_lookup(&tp.E_receiver);
		memcpy(tp.topology_message + (tp.hops - 1) * 2, &(rt->nexthop.u16), 2);
		buffer = calloc(5 + tp.hops * 2, sizeof(u8));
		if (NULL == buffer)
		{
			PRINTF("MALLOC FAILED!\r\n"); // sth went wrong
		}
		memcpy(buffer, &tp.E_sender, 5);
		memcpy(buffer + 5, tp.topology_message, tp.hops * 2);
		package_prepare(TOPOLOGY_SERVICE, NODE_TOPOLOGY_RESPONSE, buffer, 5 + tp.hops * 2);
		package_send(&(rt->nexthop));
		free(tp.topology_message);
		tp.topology_message = NULL;
		free(buffer);
		buf = NULL;
		free(temp);
		temp = NULL;
		return 0;
	}
}

// buffer里的内容是
//{
//      u16 dest_addr;目标地址
//      u16 next_node_addr;下一跳地址
//  }
void Root_topology_update(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer)
{
	package_prepare(TOPOLOGY_SERVICE, ROOT_TOPOLOGY_UPDATE, buffer, len);
	package_send(dest_addr);
}
void rebuild_route(linkaddr_t *dest_addr, linkaddr_t *nexthop)
{
	struct route_entry *rt;
	rt = route_lookup(dest_addr);
	if (rt != NULL)
	{
		route_remove(rt);
	}
	route_add(dest_addr, nexthop, 0, 0);
}
void Node_topology_update(uint8_t *buffer)
{
	rebuild_route((linkaddr_t *)buffer, (linkaddr_t *)(buffer + 2));
	PRINTF("Node_topology_update success\r\n");
	package_prepare(TOPOLOGY_SERVICE, NODE_TOPOLOGY_UPDATE_RESPONSE, NULL, 0);
	package_send(&link_root_addr);
}

static uint8_t LQ_evaluation_waiting;
static linkaddr_t LQ_evaluation_waiting_addr;
PROCESS_THREAD(LQ_evaluation_process, ev, data)
{
	static int i;
	static struct etimer LQ_evaluation_et;
	static linkaddr_t neighbor_list[10];
	static uint8_t neighbor_num;

	PROCESS_BEGIN();
	LQ_evaluation_waiting = 0;
	LQ_evaluation_waiting_addr.u16 = 0;
	while (1)
	{
		PROCESS_WAIT_EVENT();
		route_get_neighbor_list(neighbor_list, &neighbor_num);
		etimer_set(&LQ_evaluation_et, CLOCK_SECOND * 5); // 1s检测一次是否有状态回复
		for (i = 0; i < 10; i++)
		{
			Root_LQ_evaluation_request(&neighbor_list[i]);
			LQ_evaluation_waiting = 1; // 表示有节点正在等待回复
			linkaddr_copy(&LQ_evaluation_waiting_addr, &neighbor_list[i]);
			etimer_restart(&LQ_evaluation_et); // 重启定时器
			PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&LQ_evaluation_et));
			if (LQ_evaluation_waiting == 1)
			{
				// 没有接收到邻居回复
				LQ_evaluation_waiting = 0;
				LQ_evaluation_waiting_addr.u16 = 0;
			}
			else
			{
				// 接收到邻居回复
			}
		}
	}
	PROCESS_END();
}

void Root_LQ_evaluation_request(linkaddr_t *target)
{
	package_prepare(LINK_QUALITY_EVALUATION, LINK_QUALITY_EVALUATION_REQUEST, NULL, 0);
	package_send(target);
}

void Ethernet_control_request(linkaddr_t *dest_addr, uint8_t len, uint8_t *buffer)
{
	package_prepare(SENSOR_CONTROL_SERVICE, ETHERNET_CONTROL_REQUEST, buffer, len);
	package_send(dest_addr);
}

/*
函数：接收到远端控制命令请求的回传
功能：向STA串口发送指令信息，并向控制端返回确认包
要点：加入重复判断，防止10s内重复执行同一指令
*/
void Ethernet_control_response(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
	//20260408新增：按 from + req_id 去重，避免重传命令重复下发到UART2
	static uint16_t last_from_u16 = 0;
	static uint16_t last_req_id = 0;
	static unsigned long last_time = 0;
	uint8_t target_raw;
	uint8_t target_id;
	uint8_t *payload;
	uint16_t payload_len;
	uint16_t req_id;
	uint8_t req_sensor_id;
	uint8_t req_cmd;
	uint16_t req_value;
	uint8_t ack_payload[4];
	uint8_t stage_code;
	unsigned long now;

	stage_code = ETH_CTRL_STAGE_INVALID;
	target_raw = 0;
	req_id = 0;
	req_sensor_id = 0;
	req_cmd = 0;
	req_value = 0;

	if ((from == NULL) || (message == NULL) || (len < 3))
	{
		PRINTF("Ethernet_control_response: invalid msg len=%d\r\n", len);
		ack_payload[0] = 0;
		ack_payload[1] = 0;
		ack_payload[2] = 0;
		ack_payload[3] = ETH_CTRL_STAGE_INVALID;
		package_prepare(SENSOR_CONTROL_SERVICE, ETHERNET_CONTROL_RESPONSE, ack_payload, sizeof(ack_payload));
		package_send(&link_root_addr);
		return;
	}

	target_raw = message[0];
	req_id = (uint16_t)(((uint16_t)message[1] << 8) | message[2]);
	payload = message + 1;
	payload_len = (uint16_t)(len - 1);
	now = clock_seconds();

	if (payload_len >= 6U)
	{
		req_sensor_id = payload[2];
		req_cmd = payload[3];
        req_value = (uint16_t)(((uint16_t)payload[4] << 8) | payload[5]);
        //20260408新增：边缘侧打印收到的控制参数，确认命令值下发已到边
        PRINTF("20260408新增 EDGE_CTRL_REQ: from=%x req=%u sid=%c cmd=%u value=%u\r\n",
			   from->u16,
			   (unsigned)req_id,
			   req_sensor_id,
			   (unsigned)req_cmd,
			   (unsigned)req_value);
	}

	if ((from->u16 == last_from_u16) && (req_id == last_req_id))
	{
		if ((now >= last_time) && ((now - last_time) < 10UL))
		{
			stage_code = ETH_CTRL_STAGE_DUPLICATE;
			PRINTF("Ethernet_control_response: duplicate req from=%x req_id=%u\r\n",
				   from->u16,
				   (unsigned)req_id);

			ack_payload[0] = target_raw;
			ack_payload[1] = (uint8_t)((req_id >> 8) & 0xFFU);
			ack_payload[2] = (uint8_t)(req_id & 0xFFU);
			ack_payload[3] = stage_code;
			package_prepare(SENSOR_CONTROL_SERVICE, ETHERNET_CONTROL_RESPONSE, ack_payload, sizeof(ack_payload));
			package_send(&link_root_addr);
			return;
		}
	}

	target_id = target_raw;
	if ((target_id >= '0') && (target_id <= '9'))
	{
		target_id = (uint8_t)(target_id - '0');
	}
	else if (target_id == (uint8_t)'*')
	{
		//20260408新增：整边缘节点控制沿用下级传感聚合板默认STA(0)转发
		target_id = 0U;
	}

	if (esp_enqueue_send(target_id, (payload_len > 0U) ? payload : NULL, payload_len) != 0)
	{
		stage_code = ETH_CTRL_STAGE_QUEUE_FULL;
		PRINTF("esp enqueue failed (full) destid=%d req_id=%u len=%d\r\n",
			   target_id,
			   (unsigned)req_id,
			   payload_len);
	}
	else
	{
		stage_code = ETH_CTRL_STAGE_QUEUED;
		process_post(&ESP8266_Send_Process, PROCESS_EVENT_CONTINUE, NULL);
		PRINTF("esp enqueued destid=%d req_id=%u len=%d\r\n",
			   target_id,
			   (unsigned)req_id,
			   payload_len);

		last_from_u16 = from->u16;
		last_req_id = req_id;
		last_time = now;
	}

	ack_payload[0] = target_raw;
	ack_payload[1] = (uint8_t)((req_id >> 8) & 0xFFU);
	ack_payload[2] = (uint8_t)(req_id & 0xFFU);
	ack_payload[3] = stage_code;
	package_prepare(SENSOR_CONTROL_SERVICE, ETHERNET_CONTROL_RESPONSE, ack_payload, sizeof(ack_payload));
	package_send(&link_root_addr);
}

//2026/01/04新增：AP间端到端通信的可靠传输实现
void Chat_Reliable_Init(void)
{
    memset(send_peers, 0, sizeof(send_peers));
	memset(recv_peers,0,sizeof(recv_peers));
}

void Chat_Reliable_Periodic(void)
{
	u8 i, s;
	send_peer_t *p;
	chat_slot_t *slot;
    uint32_t now = (uint32_t)clock_seconds();	
    for (i = 0; i < CHAT_MAX_SEND_PEERS; i++) {
        if (!send_peers[i].in_use) 
		{
			continue;
		}
        p = &send_peers[i];

        /* 若 peer 长时间不活跃（与接收端相同阈值），释放该 send_peer */
        if ((now >= p->last_activity) && ((now - p->last_activity) >= SEND_PEER_INACTIVITY_TIMEOUT_SECONDS)) {
            /* 停止并清理所有槽 */
            for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
                if (p->slots[s].in_use) {
                    etimer_stop(&p->slots[s].timer);
                    p->slots[s].in_use = 0;
                    p->slots[s].len = 0;
                    p->slots[s].retries = 0;
                    p->slots[s].acked = 0;
                }
            }
            p->in_use = 0;
            PRINTF("Chat_Reliable: send_peer %x.%x inactive, freed\n", p->dest.u8[0], p->dest.u8[1]);
            continue; /* 已释放，跳过后续重传处理 */
        }

        for (s = 0; s < CHAT_WINDOW_SIZE; s++) {
            slot = &p->slots[s];
            if (!slot->in_use || slot->acked) 
			{
				continue;
			}
            if (etimer_expired(&slot->timer)) 
			{
                if (slot->retries >= CHAT_MAX_RETRIES) 
				{
					uint8_t wifi_buf[8];
					uint8_t src_sta = 0, dst_sta = 0;
					src_sta = slot->buf[1]; 
                    dst_sta = slot->buf[2];
					wifi_buf[0] = linkaddr_node_addr.u8[0];
					wifi_buf[1] = linkaddr_node_addr.u8[1];
					wifi_buf[2] = dst_sta; /* sender STA 字段（对端原始接收方） */
					wifi_buf[3] = linkaddr_node_addr.u8[0];
					wifi_buf[4] = linkaddr_node_addr.u8[1];
					wifi_buf[5] = src_sta; /* recv STA 字段：通知回给原始发送者 */
					wifi_buf[6] = STA_ROUTE_ABNORMAL;
					Wifi_Package_Prepare(CHAT_SERVICE, CHAT_RECEIVE, wifi_buf, 7);		
					//发送和接收的AP地址相同，代表本地发送超时次数达到上限
					/* 通过 WiFi 把这条“路由异常”通知发到本机的 STA（src_sta）*/
					Wifi_Package_Send(wifi_buf[5]);			
					PRINTF("Chat_Reliable: notify local STA %u of route abnormal for seq %u to %x.%x\n",
                               wifi_buf[5], slot->seq, p->dest.u8[0], p->dest.u8[1]);

                    // give up: free slot, slide base if needed, trigger route refresh
					etimer_stop(&slot->timer); 
					slot->in_use=0; 
					slot->len=0; 
					slot->acked=0; 
					slot->retries=0;
                    // slide base_seq
                    while ((p->base_seq != p->next_seq) && (p->slots[p->base_seq % CHAT_WINDOW_SIZE].in_use == 0)) 
					{
                        p->base_seq++;
                    }
					PRINTF("Chat_Reliable: msg seq %u to %x.%x dropped after %u retries\r\n",
						   slot->seq, p->dest.u8[0], p->dest.u8[1], slot->retries);
					//!端到端通信建立达到final fail，后续完善，需要给STA发送错误信息
                } 
				else 
				{
                    // retransmit
                    package_prepare(SENSOR_DATA_SERVICE, SENSOR_DATA_CHAT, slot->buf, slot->len);
                    package_send(&p->dest);
                    slot->retries++;
                    etimer_reset(&slot->timer);
					/* 发起重传，视为一次活动：刷新 last_activity */
                    p->last_activity = (uint32_t)clock_seconds();
                }
            }
        }
    }
	Chat_Recv_Periodic();		
}

send_peer_t* find_peer(const linkaddr_t *dest)
{
    u8 i;
    for (i = 0; i < CHAT_MAX_SEND_PEERS; i++) {
        if (send_peers[i].in_use && send_peers[i].dest.u16 == dest->u16) return &send_peers[i];
    }
    for (i = 0; i < CHAT_MAX_SEND_PEERS; i++) {
        if (!send_peers[i].in_use) {
            send_peers[i].in_use = 1;
            send_peers[i].dest = *dest;
            send_peers[i].base_seq = 0;
            send_peers[i].next_seq = 0;
            memset(send_peers[i].slots, 0, sizeof(send_peers[i].slots));
			send_peers[i].last_activity = (uint32_t)clock_seconds(); // 初始化为当前时间
            return &send_peers[i];
        }
    }
    return NULL;
}

// 查找或分配接收 peer
static recv_peer_t *find_recv_peer(const linkaddr_t *from) {
    u8 i,s;
    for (i = 0; i < CHAT_MAX_SEND_PEERS; ++i) {
        if (recv_peers[i].in_use && recv_peers[i].src.u16 == from->u16) return &recv_peers[i];
    }
    for (i = 0; i < CHAT_MAX_SEND_PEERS; ++i) {
        if (!recv_peers[i].in_use) {
            recv_peers[i].in_use = 1;
            recv_peers[i].src = *from;
            recv_peers[i].expected_seq = 0;
			for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
				recv_peers[i].slots[s].in_use = 0;
				/* 确保任何可能遗留的定时器停止 */
				etimer_stop(&recv_peers[i].slots[s].timer);
			}
			/* 记录最后活动时间，防止长期占用 */
			recv_peers[i].last_activity = clock_seconds();
            return &recv_peers[i];
        }
    }
    return NULL; 
}

// 将槽的数据按序投递到本地 STA（将 buf 的 payload 构造成 Wifi CHAT 帧并发送）
static void deliver_chat_to_local_sta(const linkaddr_t *from, uint8_t sender_sta, uint8_t recv_sta, uint8_t *payload, uint8_t payload_len) {
    uint8_t wifi_buf[127];
    uint8_t wifi_len;
    // 头部：发送方 AP = from, 发送方 STA = sender_sta, 接收方 AP = 本节点, 接收方 STA = recv_sta
    wifi_buf[0] = from->u8[0];
    wifi_buf[1] = from->u8[1];
    wifi_buf[2] = sender_sta;
    wifi_buf[3] = linkaddr_node_addr.u8[0];
    wifi_buf[4] = linkaddr_node_addr.u8[1];
    wifi_buf[5] = recv_sta;
    wifi_len = 6;
    if (payload_len > 0 && payload) {
        if ((wifi_len + payload_len) > sizeof(wifi_buf)) payload_len = sizeof(wifi_buf) - wifi_len;
        memcpy(&wifi_buf[wifi_len], payload, payload_len);
        wifi_len += payload_len;
    }
    Wifi_Package_Prepare(CHAT_SERVICE, CHAT_SEND, wifi_buf, wifi_len);
    Wifi_Package_Send(recv_sta);
    PRINTF("Receive_Chat: delivered seq to STA %02x (via AP %02x.%02x) len=%u\n",
             recv_sta, from->u8[0], from->u8[1], payload_len);
}

//接收到端到端的通信信息后的处理以及ACK回调
void Receive_Chat(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
    uint8_t send_id;
    uint8_t recv_id;
	uint8_t seq;
    uint8_t *data;
    uint8_t data_len;
	uint8_t ack[4];
	recv_peer_t *p;
	uint8_t expected_seq;
	uint8_t next_idx;
	uint8_t *bufptr;
	uint8_t buflen;
	uint8_t sb, rb;
	uint8_t *ptr;
	uint8_t ptrlen;

	uint8_t idx;
	uint8_t idx_status;
	uint8_t store_len;
    if (!message || len < 3 || !from) 
	{
        PRINTF("Wifi_chat_response: invalid args len=%u\n", (unsigned)len);
        return;
    }
	seq = message[0];
	send_id = message[1];
	recv_id = message[2];
    data_len = (len > 3) ? (len - 3) : 0;
    data = (len > 3) ? &message[3] : NULL;	

    //准备要发送的 ACK 回给发送方（ACK 格式: [seq][recv_sta]）	
	ack[0] = seq;
	ack[1] = send_id;
	ack[2] = recv_id;
	idx_status = IDx_status_check(recv_id);
	ack[3] = idx_status;

    //找到或分配 recv_peer	
	p = find_recv_peer(from);
    if (!p) {
        PRINTF("Receive_Chat: no recv_peer available for %02x.%02x\n", from->u8[0], from->u8[1]);
        // 仍然直接投递以防丢消息（可根据内存策略选择丢弃）
        deliver_chat_to_local_sta(from, send_id, recv_id, data, data_len);
        return;
    }
	
	// 按序/缓冲处理
	expected_seq = p->expected_seq;
	if (seq == expected_seq) 
	{
		PRINTF("Receive_Chat: received expected seq %u from %x.%x\n", seq, from->u8[0], from->u8[1]);
		// 正好是期待的序号：直接投递
		deliver_chat_to_local_sta(from, send_id, recv_id, data, data_len);
		/* 更新活动时间 */
		p->last_activity = clock_seconds();
		p -> expected_seq = expected_seq + 1;
		// 检查后续缓冲槽是否仍旧有序号可以释放
		for (;;) 
		{
			next_idx = p -> expected_seq % CHAT_WINDOW_SIZE;
			if (p -> slots[next_idx].in_use && (p -> slots[next_idx].seq == p -> expected_seq)) 
			{
				bufptr = p -> slots[next_idx].buf;
				buflen = p -> slots[next_idx].len;
				sb = bufptr[0];
				rb = bufptr[1];
				ptr = (buflen > 2) ? &bufptr[2] : NULL;
				ptrlen = (buflen > 2) ? (buflen - 2) : 0;
				/* 释放前停止该槽定时器 */
				etimer_stop(&p->slots[next_idx].timer);
				deliver_chat_to_local_sta(from, sb, rb, ptr, ptrlen);
				/* 释放该槽并更新活动时间 */
				p -> slots[next_idx].in_use = 0;
				p -> slots[next_idx].len = 0;
				p->last_activity = clock_seconds();
				p -> expected_seq++;

			} 
			else 
			{
				break;
			}
		}
	}
	else if((uint8_t)(seq - expected_seq) < CHAT_WINDOW_SIZE) 
	{
		PRINTF("Receive_Chat: received early seq %u (expected %u) from %x.%x\n", seq, expected_seq, from->u8[0], from->u8[1]);
        // 早到且在窗口内：缓冲（避免重复缓冲）
		idx = seq % CHAT_WINDOW_SIZE;
		if (!p -> slots[idx].in_use) 
		{
			p -> slots[idx].in_use = 1;
			p -> slots[idx].seq = seq;
			store_len = data_len + 2;
			if(store_len > CHAT_SLOT_BUF)
			{
				store_len = CHAT_SLOT_BUF;
			}
			p -> slots[idx].len = store_len;
			p -> slots[idx].buf[0] = send_id;
			p -> slots[idx].buf[1] = recv_id;
			if(data_len > 0) 
			{
				memcpy(&p -> slots[idx].buf[2], data, store_len - 2);
			}
			/* 为该早到槽设置超时以便自动回收 */
			etimer_set(&p->slots[idx].timer, CLOCK_SECOND * RECV_SLOT_TIMEOUT_SECONDS);
			/* 更新 peer 活动时间 */
			p->last_activity = clock_seconds();
		} 
		else 
		{
			// 重复消息，忽略
			PRINTF("Receive_Chat: received duplicate seq %u from %x.%x, ignoring\n", seq, from->u8[0], from->u8[1]);
		}
	} 
	else 
	{
		PRINTF("Receive_Chat: received old seq %u (expected %u) from %x.%x, ignoring\n", seq, expected_seq, from->u8[0], from->u8[1]);
        // 太旧或超出窗口：重复或无效，忽略（但已发 ACK）
	}

	package_prepare(SENSOR_DATA_SERVICE, SENSOR_CHAT_RESPONSE, ack, 4);
    package_send(from);
}

void Handle_Chat_Ack(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
	uint8_t ack_seq;
	uint8_t ack_send_sta;
	uint8_t ack_recv_sta;
	uint8_t ack_sta_status;
	uint8_t ack_abnormal;
	uint16_t ack_dest;
	uint8_t i, s;
	send_peer_t *p;
	uint8_t wifi_buf[7];

	if (!message || len < 4 || !from) {
		PRINTF("Handle_Chat_Ack: invalid args len=%u\n", len);
		return;
	}

	ack_seq = message[0];
	ack_send_sta = message[1];
	ack_recv_sta = message[2];
	ack_sta_status = message[3];
	if(ack_sta_status == STA_ROUTE_ABNORMAL)
	{
		//20260312新增：路由异常ACK需要携带dest(2B)，否则拒绝解析防止越界读
		if (len < 6) {
			PRINTF("Handle_Chat_Ack: abnormal ack too short len=%u\n", len);
			return;
		}
		ack_abnormal = 1;
		ack_dest = message[4] | (message[5] << 8); /* 目的地址在 ACK 中的格式 */
	}
	else
	{
		ack_abnormal = 0;
	}

	for (i = 0; i < CHAT_MAX_SEND_PEERS; ++i) {
		if (!send_peers[i].in_use) continue;
		if (ack_abnormal)
		{
			if (send_peers[i].dest.u16 != ack_dest) continue;
		}
		else
		{    
			if (send_peers[i].dest.u16 != from->u16) continue;
		}
		p = &send_peers[i];

        /* 20260305新增：若远端显式返回路由异常（STA_ROUTE_ABNORMAL），则清理该 dest 下所有发送槽并通知本地 STA */		
		if (ack_abnormal) {
			 for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
				if (p->slots[s].in_use) {
                    wifi_buf[0] = from->u8[0]; /* sender AP high */
                    wifi_buf[1] = from->u8[1]; /* sender AP low */
                    wifi_buf[2] = ack_recv_sta; /* sender STA id (S_ID) */
                    wifi_buf[3] = linkaddr_node_addr.u8[0]; /* recv AP high (本节点) */
                    wifi_buf[4] = linkaddr_node_addr.u8[1]; /* recv AP low */
                    wifi_buf[5] = ack_send_sta;     /* recv STA id (R_ID, 本地 STA) */
                    wifi_buf[6] = STA_ROUTE_ABNORMAL;
                    Wifi_Package_Prepare(CHAT_SERVICE, CHAT_RECEIVE, wifi_buf, 7);
					PRINTF("Send to STA_ID = %u ", wifi_buf[5]);
                    Wifi_Package_Send(wifi_buf[5]);										
					/* 清理该槽 */
					etimer_stop(&p->slots[s].timer);
					p->slots[s].in_use = 0;
					p->slots[s].len = 0;
					p->slots[s].retries = 0;
					p->slots[s].acked = 0;
				}
			 }
            /* 滑动 base_seq，释放窗口 */
            while ((p->base_seq != p->next_seq) && (p->slots[p->base_seq % CHAT_WINDOW_SIZE].in_use == 0)) {
                p->base_seq++;
            }
            PRINTF("Handle_Chat_Ack: route abnormal from %x.%x, cleared all send slots and notified local STAs\n",
                   from->u8[0], from->u8[1]);
            return;			 
		}

		for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
			if (p->slots[s].in_use && p->slots[s].seq == ack_seq) {
				/* 验证 ACK 的第二字节（send_sta）与发送槽中记录的一致性 */
				if (ack_send_sta != p->slots[s].buf[1]) {
					PRINTF("Handle_Chat_Ack: ack %u from %x.%x send_id mismatch (%u!=%u), skipping slot\n",
						   ack_seq, from->u8[0], from->u8[1], ack_send_sta, p->slots[s].buf[1]);
					continue; /* skip this slot, check others */
				}
				/* 验证 recv_id 是否也匹配槽中记录，若不匹配也跳过该槽 */
				if (ack_recv_sta != p->slots[s].buf[2]) {
					PRINTF("Handle_Chat_Ack: ack %u from %x.%x recv_id mismatch (%u!=%u), skipping slot\n",
						   ack_seq, from->u8[0], from->u8[1], ack_recv_sta, p->slots[s].buf[2]);
					continue;
				}
				etimer_stop(&p->slots[s].timer);
				/* 若远端报告该 STA 未分配或断连，则通知本地 STA */
				if ((ack_sta_status == STA_NOT_ASSIGNED) || (ack_sta_status == STA_DISCONNECTED)) {
					/* 构造与 CHAT_SEND 类似的头部：
					   [senderAP(0)] [senderAP(1)] [sender_sta] [recvAP(0)] [recvAP(1)] [recv_sta] [payload: STA_Status]
					   这里尽量使用槽中已有字段作为 sender/recv STA（基于现有 buf 布局） */
					wifi_buf[0] = from->u8[0];
					wifi_buf[1] = from->u8[1];
					/* 槽中 buf[2] 为远端 STA id */
					wifi_buf[2] = ack_recv_sta;
					wifi_buf[3] = linkaddr_node_addr.u8[0];
					wifi_buf[4] = linkaddr_node_addr.u8[1];
					/* 通知目标 STA 使用同一个本地 STA id*/
					wifi_buf[5] = ack_send_sta;
					wifi_buf[6] = ack_sta_status;
					Wifi_Package_Prepare(CHAT_SERVICE, CHAT_RECEIVE, wifi_buf, 7);
					Wifi_Package_Send(wifi_buf[5]);
					PRINTF("Handle_Chat_Ack: notified local STA %u of remote STA %u status %u (ack %u from %x.%x)\n",
						   wifi_buf[5], wifi_buf[2], ack_sta_status, ack_seq, from->u8[0], from->u8[1]);
				}

				p->slots[s].in_use = 0;
				p->slots[s].acked = 1;
				p->slots[s].len = 0;
				p->slots[s].retries = 0;
				// 向前滑动 base_seq 跳过已释放的槽
				while ((p->base_seq != p->next_seq) && (p->slots[p->base_seq % CHAT_WINDOW_SIZE].in_use == 0)) {
					p->base_seq++;
				}
				/* 刷新 peer 活动时间：收到 ACK 表示对端仍活跃 */
                p->last_activity = (uint32_t)clock_seconds();

				PRINTF("Handle_Chat_Ack: ack %u from %x.%x processed\n", ack_seq, from->u8[0], from->u8[1]);
				return;
			}
		}
		// 未在显式槽中找到对应 seq：尝试滑动窗口（防护性处理）
		while ((p->base_seq != p->next_seq) && (p->slots[p->base_seq % CHAT_WINDOW_SIZE].in_use == 0)) {
			p->base_seq++;
		}
		return;
	}
	// 未找到对应的 send_peer
	PRINTF("Handle_Chat_Ack: ack %u from %x.%x has no matching send_peer\n", ack_seq, from->u8[0], from->u8[1]);
}

void Receive_Batch(uint8_t *buf, uint16_t len, const linkaddr_t *from)
{
	uint8_t batch_type;
    uint8_t batch_count;
    uint8_t *p;
	uint16_t remaining;
    uint8_t i;
	uint16_t item_len;
	uint8_t *payload;

	linkaddr_t temp;
	uint8_t id_byte;
    uint8_t id_index;

    if (!buf || len < BATCH_HEADER_LEN) return;
    // 检查 batch magic
    if (buf[0] != BATCH_MAGIC) return;

    batch_type = buf[2];
    batch_count = buf[5];
    p = &buf[BATCH_HEADER_LEN];
    remaining = len - BATCH_HEADER_LEN;

    for (i = 0; i < batch_count; i++) {
		//20260401修正：batch子项长度字段为2字节小端 [len_lo][len_hi]
		if (remaining < BATCH_ITEM_LEN_BYTES) break;
		item_len = (uint16_t)p[0] | ((uint16_t)p[1] << 8);
		if (remaining < (uint16_t)(BATCH_ITEM_LEN_BYTES + item_len)) break;
		payload = &p[BATCH_ITEM_LEN_BYTES];

        // 根据 batch_type 分发处理
        if (batch_type == SENSOR_DATA_RESPONSE) 
		{
			temp = *from;
			if(payload && item_len > 0){
				//20260327新增：Root端batch拆包后改为入队，避免循环内同步上送阻塞
				root_sensor_upload_dispatch(payload, (uint16_t)item_len, from);
				PRINTF("SENSOR_DATA_RESPONSE\r\n");
				Change_Node_Status(&temp, NODE_ONLINE);
				Change_Node_Sensor_Data(&temp, payload, (uint16_t)item_len);
                id_byte = payload[0];
				/* 将 ASCII 数字字符 '0'..'9' 转为数值，否则按原始字节值使用 */
				if ((id_byte >= '0') && (id_byte <= '9')) {
					id_index = (uint8_t)(id_byte - '0');
				} else {
					id_index = id_byte;
				}
				/* 目前仅支持 ID0/ID1 两个 STA（0 或 1），符合时置为 CONNECTED */
				if ((id_index == 0) || (id_index == 1)) {
					Change_ID_Status(&temp, id_index, STA_CONNECTED);
				}
			}
			else{
				Change_Node_Status(&temp, NODE_SENSOR_ABNORMAL);
			}            
        } 
		else if (batch_type == SENSOR_DATA_CHAT) 
		{
            // 可扩展：如有 chat 批量处理
            // Chat_data_response(payload, item_len, from);
        } 
		else 
		{
            // 其他类型可扩展
        }

		p += BATCH_ITEM_LEN_BYTES + item_len;
		remaining -= BATCH_ITEM_LEN_BYTES + item_len;
    }    
}

/* 周期性清理接收端早到/失效槽与不活跃 peer
   可在已有的周期函数中调用（如 Chat_Reliable_Periodic） */
void Chat_Recv_Periodic(void)
{
	uint8_t i, s;
	recv_peer_t *p;
	uint32_t now = (uint32_t)clock_seconds();
	for (i = 0; i < CHAT_MAX_SEND_PEERS; ++i) {
		p = &recv_peers[i];
		if (!p->in_use) continue;
		for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
			if (p->slots[s].in_use) {
				if (etimer_expired(&p->slots[s].timer)) {
					PRINTF("Recv: slot seq %u from %x.%x expired, freeing\n",
						   p->slots[s].seq, p->src.u8[0], p->src.u8[1]);
					etimer_stop(&p->slots[s].timer);
					p->slots[s].in_use = 0;
					p->slots[s].len = 0;
				}
			}
		}
		/* 检查 peer 不活跃 */
		if ((now >= p->last_activity) && ((now - p->last_activity) >= RECV_PEER_INACTIVITY_TIMEOUT_SECONDS)) {
			/* 释放整个 peer */
			for (s = 0; s < CHAT_WINDOW_SIZE; ++s) {
				if (p->slots[s].in_use) {
					etimer_stop(&p->slots[s].timer);
					p->slots[s].in_use = 0;
					p->slots[s].len = 0;
				}
			}
			p->in_use = 0;
			PRINTF("Recv: peer %x.%x inactive, freed\n", p->src.u8[0], p->src.u8[1]);
		}
	}
}

void Modbus_Service(u8 *buf, uint16_t len, const linkaddr_t *from)
{
	uint8_t id_byte;
    uint8_t id_index;
	linkaddr_t temp;
	if ((buf == NULL) || (from == NULL) || (len < 3) || (len > MODBUS_MAX_RX))
	{
		//20260318新增：输入边界保护，避免异常帧导致越界解析
		PRINTF("Modbus_Service: invalid input len=%u\r\n", len);
		return;
	}
	rF = &RX_Frame;
	memset(rF, 0, sizeof(Frame));
	memset(Modbus_RX_BUFF, 0, MODBUS_MAX_RX);
	memcpy(Modbus_RX_BUFF, buf, len);
	rF->service_type = Modbus_RX_BUFF[0];
	rF->msg_type = Modbus_RX_BUFF[1];
	rF->len = Modbus_RX_BUFF[2];
	rF->message = Modbus_RX_BUFF + 3;
	switch (rF->service_type)
	{
	case SENSOR_DATA_SERVICE:
	{
		switch (rF->msg_type)
		{
		case SENSOR_DATA_REQUEST:
		{
			PRINTF("Receive Sensor_data_request!\r\n");
			Sensor_data_response(rF->message, rF->len, from);
			break;
		}
		case SENSOR_DATA_RESPONSE:
		{
			temp = *from;
			if(rF->len != 0){
					//20260327新增：Root端同步上送改为入队异步发送，减少主流程阻塞
					root_sensor_upload_dispatch(rF->message, (uint16_t)rF->len, from);
				PRINTF("SENSOR_DATA_RESPONSE\r\n");
				Change_Node_Status(&temp, NODE_ONLINE);
				Change_Node_Sensor_Data(&temp, rF->message, (uint16_t)rF->len);
                id_byte = rF->message[0];
				/* 将 ASCII 数字字符 '0'..'9' 转为数值，否则按原始字节值使用 */
				if ((id_byte >= '0') && (id_byte <= '9')) {
					id_index = (uint8_t)(id_byte - '0');
				} else {
					id_index = id_byte;
				}
				/* 目前仅支持 ID0/ID1 两个 STA（0 或 1），符合时置为 CONNECTED */
				if ((id_index == 0) || (id_index == 1)) {
					Change_ID_Status(&temp, id_index, STA_CONNECTED);
				}
			}
			else{
				Change_Node_Status(&temp, NODE_SENSOR_ABNORMAL);
			}
			break;
		}
		case SENSOR_DATA_CHAT:
		{
			if(CHAT_RELIABLE != 0)
			{
				Receive_Chat(rF->message, rF->len, from);
			}
			else
			{
				Wifi_chat_response(rF->message, rF->len, from);
			}
			break;
		}
		case SENSOR_CHAT_RESPONSE:
		{
			Handle_Chat_Ack(rF->message, rF->len, from);
			break;
		}
		case SENSOR_DATA_BATCH:
		{
			Receive_Batch(rF->message, rF->len, from);
			break;
		}
		default:
			break;
		}
		break;
	}
	case TOPOLOGY_SERVICE:
	{
		switch (rF->msg_type)
		{
		case ROOT_TOPOLOGY_REQUEST:
		{
			Node_topology_response();
			break;
		}
		case NODE_TOPOLOGY_RESPONSE:
		{
			if (topology_response_unpack(rF->message, rF->len))
			{
				// 返回1表明是到达中心节点的拓扑数据,上传
				ethernet_topology_Data_upload(rF->message, (uint16_t)rF->len, from);//记得恢复
				if ((topology_waiting == 1))
				{
					PRINTF("ABOUT TO CALL TOPOLOGY POLLING PROCESS\r\n");
					topology_waiting = 0;
					topology_waiting_addr.u16 = 0;
					process_poll(&ROOT_topology_Polling_process);//记得恢复
				}
			}
			else
			{
				// 返回0表明不是到达中心节点的拓扑数据,继续转发
			}
			break;
		}
		case ROOT_TOPOLOGY_UPDATE:
		{
			Node_topology_update(rF->message);
			break;
		}
		case NODE_TOPOLOGY_UPDATE_RESPONSE:
		{
			PRINTF("NODE_TOPOLOGY_UPDATE_RESPONSE success\r\n");
			break;
		}
		default:
			break;
		}
		break;
	}
	case LINK_QUALITY_EVALUATION:
	{
		switch (rF->msg_type)
		{
		case LINK_QUALITY_EVALUATION_REQUEST:
		{
			break;
		}
		case LINK_QUALITY_EVALUATION_TESTDATA:
		{
			break;
		}
		case LINK_QUALITY_EVALUATION_RESULT:
		{
			break;
		}
		default:
			break;
		}
		break;
	}
	case CMD_CONTROL_SERVICE:
	{
		switch (rF->msg_type)
		{
		case CMD_CONTROL_REQUEST:
		{
			LoraCmd_response();
			break;
		}
		case CMD_CONTROL_RESPONSE:
		{
			// 打印接收到response的地址
			PRINTF("CMD_CONTROL_RESPONSE from %x\r\n", from->u16);
			break;
		}
		case CMD_CONTROL_RESET:
		{
			soft_reset();
			break;
		}
		case CMD_CONTROL_SETIP:
		{
			set_net_parms(rF->message[0], rF->message[1], rF->message[2], rF->message[3], rF->message[4]);
			LoraCmd_setip_success();
			break;
		}
		case CMD_CONTROL_SETSUCESS:
		{
			PRINTF("CMD_CONTROL_SETSUCESS\r\n");
			break;
		}
		case CMD_CONTROL_REINITNET:
		{
			udp_mutex_lock();
			ethernet_init();
			udp_mutex_unlock();
			LoraCmd_reinit_success();
			break;
		}
		case CMD_CONTROL_REINITNET_SUCCESS:
		{
			PRINTF("CMD_CONTROL_REINITNET_SUCCESS\r\n");
			break;
		}
		case CMD_CONTROL_STATUS_UPLOAD:
		{
			break;
		}
		case CMD_CONTROL_CLEARFLASH:
		{
			break;
		}
		case CMD_CONTROL_SET_TRANSMODE:
		{
			break;
		}
		case CMD_CONTROL_IGNORE_NODE:
		{
			add_ignore_node((linkaddr_t *)rF->message);
			break;
		}
		case CMD_CONTROL_UNIGNORE_NODE:
		{
			remove_ignore_node((linkaddr_t *)rF->message);
			break;
		}
		case CMD_CONTROL_DATA_UPLOAD:
		{
			// 20240325更新：打印接收到的信息，按照LoraCmd_data_upload发送的内容解析
			PRINTF("CMD_CONTROL_DATA_UPLOAD from %x\r\n", from->u16);
			PRINTF("TOWER_id: %x ", rF->message[0]);
			PRINTF("TOWER_id: %x\r\n", rF->message[1]);
			break;
		}
		default:
		{
			break;
		}
		}
		break;
	}
	case SENSOR_CONTROL_SERVICE:
	{
		switch (rF->msg_type)
		{
		case ETHERNET_CONTROL_REQUEST:
		{
			PRINTF("SENSOR_CONTROL:ID as%x\r\n",rF->message[0]);
			Ethernet_control_response(rF->message, rF->len, from);
			break;
		}
		case ETHERNET_CONTROL_RESPONSE:
		{
			uint16_t rsp_req_id;
			uint8_t rsp_sid;
			uint8_t rsp_cmd;
			uint8_t rsp_result;
			uint16_t rsp_rate;
			uint8_t rsp_stage;

			rsp_req_id = 0U;
			rsp_sid = 0U;
			rsp_cmd = 0U;
			rsp_result = 0U;
			rsp_rate = 0U;
			rsp_stage = 0U;

			if ((rF->message != NULL) && (rF->len >= 8U))
			{
				rsp_req_id = (uint16_t)(((uint16_t)rF->message[1] << 8) | rF->message[2]);
				rsp_sid = rF->message[3];
				rsp_cmd = rF->message[4];
				rsp_result = rF->message[5];
				rsp_rate = (uint16_t)(((uint16_t)rF->message[6] << 8) | rF->message[7]);
				//20260408新增：边缘侧打印控制执行结果与生效频率
				PRINTF("20260408新增 EDGE_CTRL_SET_RATE_RSP: from=%x req=%u sid=%c cmd=%u result=%u applied_rate=%u\r\n",
					   from->u16,
					   (unsigned)rsp_req_id,
					   rsp_sid,
					   (unsigned)rsp_cmd,
					   (unsigned)rsp_result,
					   (unsigned)rsp_rate);
			}
			else if ((rF->message != NULL) && (rF->len == 4U))
			{
				rsp_req_id = (uint16_t)(((uint16_t)rF->message[1] << 8) | rF->message[2]);
				rsp_stage = rF->message[3];
				PRINTF("20260408新增 EDGE_CTRL_STAGE_RSP: from=%x req=%u stage=%u\r\n",
					   from->u16,
					   (unsigned)rsp_req_id,
					   (unsigned)rsp_stage);
			}

			temp = *from;
		#if ROOT_UPLOAD_MQTT_ENABLE
			if ((rF->message != NULL) && (rF->len > 0) && (rF->len <= 255U))
			{
				mqtt_upload_on_control_response(from, rF->message, (uint8_t)rF->len);
			}
		#endif
			ethernet_control_ack_upload(rF->message, rF->len, from);
			Change_Node_Status(&temp, NODE_ONLINE);
			break;
		}
		default:
			break;
		}
		break;
	}	
	case STATUS_SERVICE:
	{
		switch(rF->msg_type)
		{
		case ROOT_STATUS_REQUEST:
		{
			break;
		}
		case NODE_STATUS_REQUEST:
		{
			Node_status_response(rF->message, rF->len, from);
			break;
		}
		case NODE_STATUS_RESPONSE:
		{
			temp = *from;
			Change_Node_Status(&temp, NODE_ONLINE);
			/* pass local copy to ensure address storage is stable */
			IDx_Status_update(rF->message, rF->len, &temp);
			Node_Status_Data_upload();
			break;
		}
		}
	
	}
}
}

void write_test_route_table(void)
{
	set_test_route_table(linkaddr_node_addr.u16);
}

// 写死路由表的函数
linkaddr_t dest;
linkaddr_t nexthop;
uint8_t hops;
void write_local_route_table(void)
{
	set_route_table(linkaddr_node_addr.u16);
}

// static u16 addr_table1[21] = {
// 	NODE1,
// 	NODE56,
// 	NODE45,
// 	NODE81,
// 	NODE42,
// 	NODE74,
// 	NODE53,
// 	NODE44,
// 	NODE33,
// 	NODE43,
// 	NODE73,
// 	NODE54,
// 	NODE18,
// 	NODE19,
// 	NODE4e,
// 	NODE2a,
// 	NODE1c,
// 	NODE59,
// 	NODE14,
// 	NODE1f,
// 	NODE16};
// static u16 addr_table2[21] = {
// 	NODE1,
// 	NODE91,
// 	NODE92,
// 	NODE93,
// 	NODE94,
// 	NODE95,
// 	NODE96,
// 	NODE97,
// 	NODE98,
// 	NODE99,
// 	NODE9a,
// 	NODE9b,
// 	NODE9c,
// 	NODE9d,
// 	NODE9e,
// 	NODE9f,
// 	NODEa0,
// 	NODEa1,
// 	NODEa2,
// 	NODEa3,
// 	NODEa4};
// int route_length = 21; // 链路加上root有多少个节点
static u16 addr_table1[11] = 
{
	NODE1,
	NODE2,
    NODE3,
	NODE4,
	NODE5,
	NODE6,
	NODE7,
	NODE8,
	NODE9,
	NODEa,
	NODEb
};
static u16 addr_table2[11] = {
	NODE1,
	NODE2,
    NODE3,
	NODE4,
	NODE5,
	NODE6,
	NODE7,
	NODE8,
	NODE9,
	NODEa,
	NODEb
};
int route_length = 11; // 链路加上root有多少个节点
int search_addr_table1(u16 addr)
{
	int i;
	for (i = 0; i < route_length; i++)
	{
		if (addr_table1[i] == addr)
		{
			return i;
		}
	}
	return -1;
}
void set_route_table(u16 local_addr)
{
	int index, j;
	for (index = 0; index < route_length; index++)
	{
		if (addr_table1[index] == local_addr)
		{
			break;
		}
	}
	if (local_addr != NODE1)
	{
		set_route(NODE1, addr_table2[index - 1], index-1);	//!260115修正，原来cost为index
	}
	if (index != (route_length - 1))
	{
		set_route(addr_table1[index + 1], addr_table1[index + 1], 0);
		set_route(addr_table2[index + 1], addr_table2[index + 1], 0);
	}
	for (j = (index + 2); j < route_length; j++)
	{
		set_route(addr_table1[j], addr_table2[index + 1], (j - index - 1));
		set_route(addr_table2[j], addr_table2[index + 1], (j - index - 1));
	}
}
void set_test_route_table(u16 local_addr)
{
	PRINTF("Writing test route table for node %x\r\n", local_addr);
	//自由编写静态路由路径用于特定路由测试
	set_route(0x30EE, 0x301B, 1);
	// set_route(0x30EE, 0x30EE, 0);
}
void set_route(u16 dest_addr, u16 nexthop_addr, uint8_t hops_num)
{
	dest.u16 = dest_addr;
	nexthop.u16 = nexthop_addr;
	hops = hops_num;
	route_add(&dest, &nexthop, hops, 0);
}

//工具项
u8 STA_Abnormal_Get(void) 
{
	return STA_ROUTE_ABNORMAL;
}
void package_chatack_send(uint8_t *message, uint8_t len, const linkaddr_t *to)
{
	package_prepare(SENSOR_DATA_SERVICE, SENSOR_CHAT_RESPONSE, message, len);
    package_send(to);
}

// 建立一个ThreadStatus数组，用来存放已有的业务和状态，上限为Thread_max_nums个
static ThreadStatus ThreadStatus_list[Thread_max_nums];
// 初始化ThreadStatus数组，初始化为THREAD_TERMINATED
void init_ThreadStatus_list(void)
{
	int i;
	for (i = 0; i < Thread_max_nums; i++)
	{
		ThreadStatus_list[i] = THREAD_TERMINATED;
	}
}
// 写一个ThreadStatus，每创建一个业务就分配一个ThreadStatus给他，返回指针给他
ThreadStatus *alloc_ThreadStatus(void)
{
	int i;
	for (i = 0; i < Thread_max_nums; i++)
	{
		if (ThreadStatus_list[i] == THREAD_TERMINATED)
		{
			ThreadStatus_list[i] = THREAD_CREATED;
			return &ThreadStatus_list[i];
		}
	}
	return NULL;
}
// 释放一个ThreadStatus，每结束一个业务就释放一个ThreadStatus
void free_ThreadStatus(ThreadStatus *ptr)
{
	*ptr = THREAD_TERMINATED;
}
// 如果一个业务被调用，改变他的状态为THREAD_RUNNING
void change_ThreadStatus_to_running(ThreadStatus *ptr)
{
	*ptr = THREAD_RUNNING;
}
// 如果一个业务调用完成，改变他的状态为THREAD_CREATED
void change_ThreadStatus_to_created(ThreadStatus *ptr)
{
	*ptr = THREAD_CREATED;
}
// 检查当前是否有业务正在运行
int check_ThreadStatus_running(void)
{
	int i;
	for (i = 0; i < Thread_max_nums; i++)
	{
		if (ThreadStatus_list[i] == THREAD_RUNNING)
		{
			return 1;
		}
	}
	return 0;
}

// 20240315更新：增加LORA_CMD使用函数
void LoraCmd_request(u16 addr)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_REQUEST, NULL, 0);
	package_send(&temp);
}
void LoraCmd_response(void)
{
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_RESPONSE, NULL, 0);
	package_send(&Lora_cmd_addr);
}
void LoraCmd_reset(u16 addr)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_RESET, NULL, 0);
	package_send(&temp);
}
void soft_reset(void)
{
	__set_FAULTMASK(1); // 关闭所有中断
	NVIC_SystemReset(); // 复位
}
void LoraCmd_setip(u16 addr, uint8_t type, uint8_t parm1, uint8_t parm2, uint8_t parm3, uint8_t parm4)
{
	uint8_t parm[5];
	linkaddr_t temp;
	temp.u16 = addr;
	parm[0] = type;
	parm[1] = parm1;
	parm[2] = parm2;
	parm[3] = parm3;
	parm[4] = parm4;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_SETIP, parm, 5);
	package_send(&temp);
}
void LoraCmd_setip_success(void)
{
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_SETSUCESS, NULL, 0);
	package_send(&Lora_cmd_addr);
}
void LoraCmd_reinit(u16 addr)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_REINITNET, NULL, 0);
	package_send(&temp);
}
void LoraCmd_reinit_success(void)
{
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_REINITNET_SUCCESS, NULL, 0);
	package_send(&Lora_cmd_addr);
}
void LoraCmd_status_upload(u16 addr)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_STATUS_UPLOAD, NULL, 0);
	package_send(&temp);
}

void LoraCmd_clearflash(u16 addr)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_CLEARFLASH, NULL, 0);
	package_send(&temp);
}
void LoraCmd_settransmode(u16 addr, u8 mode)
{
	linkaddr_t temp;
	temp.u16 = addr;
	route_add(&temp, &temp, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_SET_TRANSMODE, &mode, 1);
	package_send(&temp);
}
void LoraCmd_ignore_node(u16 dest_addr, u16 ignore_addr)
{
	linkaddr_t dest;
	linkaddr_t ignore;
	dest.u16 = dest_addr;
	ignore.u16 = ignore_addr;
	route_add(&dest, &dest, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_IGNORE_NODE, (uint8_t *)&ignore, 2);
	package_send(&dest);
}
void LoraCmd_unignore_node(u16 dest_addr, u16 ignore_addr)
{
	linkaddr_t dest;
	linkaddr_t ignore;
	dest.u16 = dest_addr;
	ignore.u16 = ignore_addr;
	route_add(&dest, &dest, 0, 0);
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_UNIGNORE_NODE, (uint8_t *)&ignore, 2);
	package_send(&dest);
}

// 20240325更新收到广播要求后发送自身信息给控制机
void LoraCmd_data_upload(void)
{
	// 传自身地址//传自身杆塔号
	package_prepare(CMD_CONTROL_SERVICE, CMD_CONTROL_DATA_UPLOAD, (uint8_t *)&STM32_ID, 2);
	package_send(&Lora_cmd_addr);
}

