#include "nullradio.h"
// #include "platform.h"
#include "radio.h"
#include "NSM_U1.h"
//#include "sx1276-LoRa.h"

#include "sys/pt.h"
#include "sys/rtimer.h"
#include <etimer.h>
//#include "sx1276-LoRaMisc.h"

static struct rtimer dt;
static struct pt nt;
static volatile int rtimer_expired=0;

//20260319新增：长包场景放宽ACK等待窗口，降低误判noack概率
#define HARDWARE_ACK_WAIT_TIMEOUT_TICKS (2 * CLOCK_SECOND)
//20260323新增：当存在待回传ACK时，缩短当前ACK等待，避免中转节点双向互等导致对端超时
#define HARDWARE_ACK_DEFER_PREEMPT_TICKS (CLOCK_SECOND / 2)
//20260323新增：ACK等待轮询粒度，缩短到30ms以更快响应延迟ACK抢占
#define HARDWARE_ACK_POLL_INTERVAL_MS 30
//20260319新增：限制长包十六进制打印长度，避免串口打印阻塞ACK时序
#define RX_DEBUG_PRINT_MAX_BYTES 96
//20260319新增：ACK回传发送前延时按包长自适应，避免长包场景发送端尚未进入可接收窗口
#define ACK_TX_BASE_DELAY_MS 100
#define ACK_TX_PER_BYTE_DELAY_MS 2
#define ACK_TX_MAX_DELAY_MS 700
//20260323新增：延迟ACK队列深度，避免双向并发时后到ACK覆盖先到ACK
#define DEFERRED_ACK_QUEUE_SIZE 4

#define DEBUG 1
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

// 0关闭 1打开
int hardware_ack_flag = 1;		//根据实际情况人为设置是否需要ACK
void change_hardware_ack_flag(int status)
{
	hardware_ack_flag = status;
}
int get_hardware_ack_flag(void)
{
	return hardware_ack_flag;
}
#define HARDWARE_ACK get_hardware_ack_flag()

static u16 addr=0x0001;
static u16 freq=8;			//486.41MHz
static u16 mode=3;			//TYPED模式
static u16 txpwr=15;		//发射功率15dBm
static u16 rate=2;			//数据传输速率19.2kbps
u8 receiving_packet_flag = 0;

//tRadioDriver *Radio;	   // 定义一个tRadioDriver对象，借由它调用sx1278驱动自定义的radio.c的函数

static u8 RSSI[5];
static u8 noise[5];
//20260319新增：临时接收缓存容量与NSM接收上限保持一致
u8 temp_buf[NSM_U1_MAX_DATA_LEN];
u16 temp_buf_len;

struct pending current_pending;

u16 ack_buf[3] = {0};

//20260323新增：发送互斥与ACK延迟发送，避免中转高并发场景下ACK回传重入发送状态机
static volatile u8 radio_tx_busy = 0;
static u8 deferred_ack_count = 0;
static u8 deferred_ack_head = 0;
static u8 deferred_ack_tail = 0;
static u16 deferred_ack_queue[DEFERRED_ACK_QUEUE_SIZE][3] = {0};
static u16 deferred_ack_delay_queue[DEFERRED_ACK_QUEUE_SIZE] = {0};

static int tx_try_acquire(void)
{
	if (radio_tx_busy) {
		return 0;
	}
	radio_tx_busy = 1;
	return 1;
}

static void tx_release(void)
{
	radio_tx_busy = 0;
}

static void schedule_deferred_ack(const u16 *frame, u16 delay_ms)
{
	u8 i;
	u8 idx;
	u8 search_idx;
	u8 found = 0;

	if (frame == NULL) {
		return;
	}

	search_idx = deferred_ack_head;
	for (i = 0; i < deferred_ack_count; i++) {
		if (deferred_ack_queue[search_idx][1] == frame[1] &&
			deferred_ack_queue[search_idx][2] == frame[2]) {
			deferred_ack_delay_queue[search_idx] = delay_ms;
			found = 1;
			break;
		}
		search_idx = (search_idx + 1) % DEFERRED_ACK_QUEUE_SIZE;
	}

	if (found) {
		return;
	}

	if (deferred_ack_count >= DEFERRED_ACK_QUEUE_SIZE) {
		//20260323新增：队列满时丢弃最旧ACK，优先保留最新链路状态
		deferred_ack_head = (deferred_ack_head + 1) % DEFERRED_ACK_QUEUE_SIZE;
		deferred_ack_count--;
	}

	idx = deferred_ack_tail;
	deferred_ack_queue[idx][0] = frame[0];
	deferred_ack_queue[idx][1] = frame[1];
	deferred_ack_queue[idx][2] = frame[2];
	deferred_ack_delay_queue[idx] = delay_ms;
	deferred_ack_tail = (deferred_ack_tail + 1) % DEFERRED_ACK_QUEUE_SIZE;
	deferred_ack_count++;
}

static void try_send_deferred_ack(void)
{
	u8 idx;
	u16 ack_frame[3];
	u16 ack_delay_ms;

	if (deferred_ack_count == 0 || waiting_ack()) {
		return;
	}

	if (!tx_try_acquire()) {
		return;
	}

	idx = deferred_ack_head;
	ack_frame[0] = deferred_ack_queue[idx][0];
	ack_frame[1] = deferred_ack_queue[idx][1];
	ack_frame[2] = deferred_ack_queue[idx][2];
	ack_delay_ms = deferred_ack_delay_queue[idx];
	deferred_ack_head = (deferred_ack_head + 1) % DEFERRED_ACK_QUEUE_SIZE;
	deferred_ack_count--;

	prepare(ack_frame, 6);
	os_delay_ms(ack_delay_ms);
	Enable_USART3();
	PT_INIT(&nt);
	Set_NSM_U1_init_flag(0);
	transmitt(&nt, 6);
	Set_NSM_U1_init_flag(1);
	tx_release();

	PRINTF("send ACK(deferred)\r\n");
	PRINTF("receiver_addr:%x\r\n", ack_frame[2]);
}

PROCESS(pending_packet_deal_process, "pending_packet_deal");
//static char cycletransmit(struct rtimer *t, void *ptr);
/*---------------------------------------------------------------------------*/
/*
*初始化缓冲区列表和NSM-U1（设定设备地址等参数）
*/
static int init(void)
{
	int loop = 1;	
	PT_INIT(&nt);
	pending_buf_list_init();
	addr=*((vu16 *)(0x1FFF7A10));				//取stm32芯片唯一ID的末16位作为NSM-U1辨别的设备地址
	while ((loop) && (loop < 6))
	{
		addr ^= *((vu16 *)((0x1FFF7A10) + 2 * loop));
		loop++;
	}	

	NSM_U1_Init(addr,freq,mode,txpwr,rate);
	PRINTF("\r\nTPUNB_INIT\r\n");
	PRINTF("\r\n============TPUNB_addr=%04X=============\r\n", addr);
	return 1;
}
/*---------------------------------------------------------------------------*/

u16 pending_data_len;

/*
*准备发送数据包
*/
static int prepare(const void *payload, unsigned short payload_len)
{
	NSM_U1_SetTxPacket(payload,payload_len);
	//PRINTF("payload:%s\r\n",payload);
	PRINTF("\r\nRF_TX_START\r\n");
	return 1;
}
/*---------------------------------------------------------------------------*/

void cycletransmit(struct rtimer *t, void *ptr)
{
	// PRINTF("tranmit_ack_check!");
	if(Usart3_GetRxFlag())
	{
		Receive_process();
	}
	//20260323新增：ACK等待轮询期间尝试发送延迟ACK，减少回传重入冲突
	try_send_deferred_ack();
	//transmitt(&nt,3);
	rtimer_expired=1;
}

static clock_time_t start_time_t;
static int trasmit_result=1;
static int transmitt(struct pt *pt,unsigned short transmit_len)
{
	PT_BEGIN(&nt);
	//uint8_t count=0;
	while (1)
	{
		uint32_t RFresult;
		trasmit_result=1;
		switch (RFresult = process())
		{
		case RFs_TX_DONE:
			PRINTF("RF_TX_DONE\r\n");
			break;
		case RFs_TX_TIMEOUT:
			PRINTF("RF_TX_TIMEOUT\r\n");
			trasmit_result = RADIO_TX_COLLISION;
		}
		if (RFresult == RFs_TX_DONE)
		{
			if (HARDWARE_ACK)
			{
				if (transmit_len != sizeof(ack_buf))
				{
					clock_time_t ack_wait_deadline;
					u8 ack_preempted_by_deferred_ack = 0;
					if (packetbuf_holds_broadcast())
					{
						// 如果是广播包的话立即return RADIO_TX_OK;
						trasmit_result = RADIO_TX_OK;
						break;
					}

					// len = radio_read(buf, len);// radio_read一次的超时时间是1s
					change_waiting_ack_flag(1);
					start_time_t = clock_time();
					ack_wait_deadline = HARDWARE_ACK_WAIT_TIMEOUT_TICKS;
					if (deferred_ack_count > 0 && ack_wait_deadline > HARDWARE_ACK_DEFER_PREEMPT_TICKS)
					{
						//20260323新增：有延迟ACK待发时，不长时间占用发送通道，优先释放去回ACK
						ack_wait_deadline = HARDWARE_ACK_DEFER_PREEMPT_TICKS;
					}
					while (1)
					{
						clock_time_t elapsed = clock_time() - start_time_t;
						if (deferred_ack_count > 0 && elapsed >= HARDWARE_ACK_DEFER_PREEMPT_TICKS)
						{
							//20260323新增：等待期间出现延迟ACK时动态抢占，优先释放通道回ACK
							ack_preempted_by_deferred_ack = 1;
							break;
						}
						if ((waiting_ack() == 0) || /*count > 6*/ ((clock_time() - start_time_t) > ack_wait_deadline))
						{
							
							break;
						}
						if(rtimer_set(&dt, RTIMER_NOW() + RTIMER_ARCH_SECOND * HARDWARE_ACK_POLL_INTERVAL_MS / 1000, 1, cycletransmit, NULL) != RTIMER_OK)
						{continue;}
						//PT_YIELD(&nt);
						while(!rtimer_expired);
						//PT_WAIT_UNTIL(&nt,rtimer_expired);
						rtimer_expired=0;

					
						//os_delay_ms(10);
						//channel_clear(); //接收pending包，启动进程处理pending包
						//count++;
						
					}
					// if (check_ack(buf))
					if (waiting_ack() == 0) //收到ack包
					{
						PRINTF("ACK Detected\r\n");
						trasmit_result = RADIO_TX_OK;
						break;
					}
					else //没有收到ack包，超时
					{
						change_waiting_ack_flag(0);
						if (ack_preempted_by_deferred_ack)
						{
							PRINTF("ACK wait preempted by deferred ACK(dynamic)\r\n");
							//20260323新增：抢占场景按碰撞处理，触发快速重发而非noack链路惩罚
							trasmit_result = RADIO_TX_COLLISION;
							break;
						}
						PRINTF("ACK Failed Detected\r\n");
						trasmit_result = RADIO_TX_NOACK; // 如果不需要检测ack包则直接返回ok
						break;
					}
				}
				else
				{
					trasmit_result = RADIO_TX_OK; // 发送的是ack包不需要等待ack
					break;
				}
			}
			else
			{
				trasmit_result = RADIO_TX_OK;
				break;
			}
		}
		if(trasmit_result == RADIO_TX_COLLISION) break;
	}
	PT_END(&nt);	
}

static int transmit(unsigned short transmit_len)
{
	if (!tx_try_acquire())
	{
		//20260323新增：发送重入保护，busy时直接返回冲突，避免破坏发送状态机
		return RADIO_TX_COLLISION;
	}
	PT_INIT(&nt);
	Set_NSM_U1_init_flag(0);
	transmitt(&nt,transmit_len);
	Set_NSM_U1_init_flag(1);
	tx_release();
	//20260323新增：当前发送结束后补发延迟ACK
	try_send_deferred_ack();
	return trasmit_result;
}
/*---------------------------------------------------------------------------*/
static int send(const void *payload, unsigned short payload_len)
{
	int result;
	prepare(payload, payload_len);
	result = transmit(payload_len);
	return result;
}
/*---------------------------------------------------------------------------*/

static int radio_read(void *buf, unsigned short buf_len)
{
	// 形参buf_len传进来的值应该是0，作为堆栈变量参与下面的操作
	u16 i = 0;
	uint16_t data_len, l;
	uint8_t RFresult;
	NSM_U1_SetRFstate(RF_STATE_RX_INIT);   //进入接收初态并调用process运行状态机，获取处理结果
	//Radio->StartRx();
	PRINTF("RF_RX_START\r\n");
	while (1)
	{
		switch (process())
		{
		case RFs_RX_TIMEOUT:
			//change_receiving_packet_flag(0);
			PRINTF("接收超时\r\n");
			break;
		case RFs_RX_DONE:
			PRINTF("接收成功\r\n");
			NSM_U1_GetRxPacket(buf, (uint16_t *)&data_len,RSSI,noise);		//接收数据解包并将参数存入相应缓冲变量中
			//PRINTF("temp_buf:%s\r\n",temp_buf);
			PRINTF("Noise:%s\r\n", noise);
			PRINTF("RSSI:%s\r\n", RSSI);
			break;
		}
	/**
	while (1)
	{
		switch (RFresult = Radio->Process())
		{
		case RF_RX_TIMEOUT:
			PRINTF("RF_RX_TIMEOUT\r\n"); // 要在process里检测timeout的话要打开rxsingleon，然后设置rxtimeouttimer
			break;
		case RF_RX_DONE:
			Radio->GetRxPacket(buf, (uint16_t *)&data_len);
			RF_Snr = SX1276LoRaGetPacketSnr();
			RF_Rssi = SX1276LoRaGetPacketRssi();
			break;
		}
		**/	
	return (int)data_len;
	}
}
/*---------------------------------------------------------------------------*/

/*
*信道探测和数据接收	
*流程解释：开启信道检测状态并记录起始时间;处理超时情况;接收到数据存入临时缓冲区后根据是否启用ack分别处理;
*启用ack并判断接收到ack时置标志位;不是ack则发送ack;发送完ack立刻开始处理收到的数据包数据;第一步先移动到专用处理缓存区中;
*触发数据处理process用于处理专用缓存区数据;未启用ack时则直接开始处理数据;
*/
static int channel_clear(void)
{
	struct check_interval_timer t;
	u16 copy_len = 0;
	// 记录一下一次信道探测的时间
	//NSM_U1_SetRFstate(RF_STATE_RX_INIT);
	change_receiving_packet_flag(1);
	interval_start_ms(&t); // 开始计时
		switch (Get_result())
		{
			/*** 
		case RFs_RX_TIMEOUT:
			change_receiving_packet_flag(0);
			PRINTF("RF_RX_TIMEOUT\r\n"); // 要在process里检测timeout的话要打开rxsingleon，然后设置rxtimeouttimer
			return 0;
			***/
		case RFs_RX_DONE:
			// 存储pendingbuf，因为有可能pendingbuf还没处理ack包就进来了，所以要先存储起来,而不能直接覆盖pendingbuf
			PRINTF("RF_RX_DONE\r\n");
			NSM_U1_GetRxPacket(temp_buf, &temp_buf_len,RSSI,noise);
			if(temp_buf_len > NSM_U1_MAX_DATA_LEN)
			{
				//20260319新增：长度异常时立即丢包，防止后续pending链路写越界
				PRINTF("drop oversize rx:%u\r\n", temp_buf_len);
				change_receiving_packet_flag(0);
				memset(temp_buf, 0, sizeof(temp_buf));
				Change_result();
				return 0;
			}
			copy_len = MIN(PACKETBUF_SIZE, temp_buf_len);
			PRINTF("temp_buf_len:%u\r\n",temp_buf_len);
			//PRINTF("temp_buf:%s\r\n",temp_buf);
			PRINTF("Noise:%s\r\n", noise);
			PRINTF("RSSI:%s\r\n", RSSI);
			// packetbuf_set_attr(PACKETBUF_ATTR_RSSI, RF_Rssi);
			// packetbuf_set_attr(PACKETBUF_ATTR_LINK_QUALITY, RF_Snr);
			change_receiving_packet_flag(0);
			if (HARDWARE_ACK)
			{
				if (!check_ack((u16 *)temp_buf))
				{
					ack_send((u16 *)temp_buf);	   // 接收成功后发送ack包：会设置一定延时（包越长延时越大），使对面发送方能串口成功接收ack包
					change_pending_packet_flag(1); // 如果不是正在发送的话就处理pending包
					current_pending = allocate_pending_buf();
					// 2023/11/14 如果返回NULL说明队列满了 要把包丢弃
					if (current_pending.buf != NULL)
					{
						*current_pending.len = copy_len;
						memcpy(current_pending.buf, temp_buf, copy_len); //将接收到的数据存储到pendingbuf中
						process_poll(&pending_packet_deal_process);
					}
				}
				else
				{
					change_waiting_ack_flag(0); // 处理ack_buf
				}
			}
			else
			{
				change_pending_packet_flag(1); // 如果不是正在发送的话就处理pending包
				current_pending = allocate_pending_buf();
				// 2023/11/14 如果返回NULL说明队列满了 要把包丢弃
				if (current_pending.buf != NULL)
				{
					*current_pending.len = copy_len;
					memcpy(current_pending.buf, temp_buf, copy_len);
					process_poll(&pending_packet_deal_process);
				}
			}
			memset(temp_buf, 0, sizeof(temp_buf)); // 接收完数据后清空temp_buf
			Change_result();
			//Enable_USART3();
			return 1;
		case RFs_IDLE://收到了没有NNMI开头的数据包
		{
			change_receiving_packet_flag(0);
			Change_result();
			return 0;

		}
		default:
			{
				Change_result();
				return 0;
			}
		}
}
/*---------------------------------------------------------------------------*/
/*
*调试输出显示SNR和RSSI
*/
void show_snr_rssi_data(int8_t Snr, double Rssi)
{
	char printfbuf[100];
	memset(printfbuf, 0, sizeof(printfbuf));
	sprintf(printfbuf, "BL(4);\r\n");
	Usart_SendString2(USART1,printfbuf);
	os_delay_ms(100);
	memset(printfbuf, 0, sizeof(printfbuf));
	sprintf(printfbuf, "DCV24(50,335,'SNR:%d',0);\r\n", Snr);
	Usart_SendString2(USART1,printfbuf);
	os_delay_ms(100);
	memset(printfbuf, 0, sizeof(printfbuf));
	sprintf(printfbuf, "DCV24(50,360,'RSSI:%f',0);\r\n",Rssi);
	Usart_SendString2(USART1,printfbuf);
	os_delay_ms(100);
}
/*---------------------------------------------------------------------------*/
/*
除非他是中断函数中调用receiving_packet，否则这个函数的返回值一直是0，
因为radio_read函数只有状态机里运行到DONE或者TIMEOUT才会返回,正常不会以RUNNING状态返回
*/

void change_receiving_packet_flag(u8 status)
{
	receiving_packet_flag = status;
}
static int
receiving_packet(void)
{
	return receiving_packet_flag; // 检测是否在接收数据包
}
/*---------------------------------------------------------------------------*/
// 这个函数检测是否刚刚接受完一个数据包，还处在RFLR_STATE_RX_DONE状态
u8 pending_packet_flag = 0;
void change_pending_packet_flag(u8 status)
{
	pending_packet_flag = status;
}
static int pending_packet(void)
{
	return pending_packet_flag; // 检测是否刚刚接收到数据包
}
/*---------------------------------------------------------------------------*/
static int on(void)
{
	//SX1276LoRaSetOpMode(RFLR_OPMODE_STANDBY);
	GPIO_SetBits(GPIOB,GPIO_Pin_1);
	return 0;
}
/*---------------------------------------------------------------------------*/
static int off(void)
{
	//SX1276LoRaSetOpMode(RFLR_OPMODE_SLEEP);
	GPIO_ResetBits(GPIOB,GPIO_Pin_1);
	return 0;
}
/*---------------------------------------------------------------------------*/
static radio_result_t
get_value(radio_param_t param, radio_value_t *value)
{
	return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
static radio_result_t
set_value(radio_param_t param, radio_value_t value)
{
	return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
static radio_result_t
get_object(radio_param_t param, void *dest, size_t size)
{
	return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
static radio_result_t
set_object(radio_param_t param, const void *src, size_t size)
{
	return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
const struct radio_driver nullradio_driver =
	{
		init,
		prepare,
		transmit,
		send,
		radio_read,
		channel_clear,
		receiving_packet,
		pending_packet,
		on,
		off,
		get_value,
		set_value,
		get_object,
		set_object};
/*---------------------------------------------------------------------------*/
PROCESS_THREAD(pending_packet_deal_process, ev, data) //处理接收到的数据包，pendingbuf内数据复制到packetbuf中
{
	//20260319新增：长包(>255B)调试打印索引必须使用16位，避免u8回绕导致死循环刷屏
	u16 i;
	u16 total_len;
	u16 print_len;
	u8 j;
	static struct etimer et;
	PROCESS_BEGIN();
	PRINTF("pending_packet_deal_process start\r\n");
	while (1)
	{
		PROCESS_WAIT_EVENT();
		PRINTF("pending_packet_deal_process\r\n");

		for (j = 0; j < get_pending_buf_list_used_num(); j++)	//每次allocate_pending_buf之后才会触发ev，无需担心used_num为零
		{
			//PS:Contiki 的标准数据包缓冲区(packetbuf)
			packetbuf_copyfrom(get_pending_buf_list(j), get_pending_buf_len(j)); // 将数据包复制到packetbuf中
			packetbuf_set_datalen(get_pending_buf_len(j));
			total_len = packetbuf_totlen();
			print_len = total_len;
			if (print_len > RX_DEBUG_PRINT_MAX_BYTES)
			{
				print_len = RX_DEBUG_PRINT_MAX_BYTES;
			}
			PRINTF("Rx:");
			for (i = 0; i < print_len; i++)
			{
				PRINTF("%x ", *((uint8_t *)packetbuf_hdrptr() + i));
			}
			if (total_len > print_len)
			{
				PRINTF("...(%u bytes)", total_len);
			}
			PRINTF("\r\n");
			NETSTACK_RDC.input();	//将接收到的数据交给上一层RDC层进行处理
		}
		free_pending_buf();
		change_pending_packet_flag(0);
	}
	PROCESS_END();
}
// 需要ack的包第一个u16应该是接收方，第二个u16是发送方，所以如果本地是接收方则进行处理（中转节点不对接收数据回传ack）
// The first u16 in the need-ack package should be the receiver, and the second u16 should be the sender. If the local device is the receiver, then it should perform the processing.
void ack_send(u16 *buffer)
{
	u16 ack_delay_ms;
	int tx_res;
	// u8 i=2;
	// 发送ack包,格式为{u16 0xf0f0;link_addr_t sender_addr;link_addr_t receiver_addr;}
	ack_buf[0] = 0xf0f0;
	if (buffer[0] == 0x0000)
	{
		// 说明是广播包，不需要回复ack
	}
	else
	{
		if (buffer[0] == linkaddr_node_addr.u16)
		{
			// 说明是给本地发的包，需要回复ack
			ack_buf[1] = buffer[0]; // rx buffer first u16 is receiver addr（me addr）
			ack_buf[2] = buffer[1]; // rx buffer second u16 is sender addr（send to addr）
			ack_delay_ms = ACK_TX_BASE_DELAY_MS;
			if (temp_buf_len > 0)
			{
				u32 d = (u32)ACK_TX_BASE_DELAY_MS + (u32)temp_buf_len * ACK_TX_PER_BYTE_DELAY_MS;
				if (d > ACK_TX_MAX_DELAY_MS)
				{
					d = ACK_TX_MAX_DELAY_MS;
				}
				ack_delay_ms = (u16)d;
			}

			if (radio_tx_busy || waiting_ack())
			{
				//20260323新增：发送繁忙或正在等待ACK时，缓存ACK并延迟发送，避免重入发送状态机
				schedule_deferred_ack(ack_buf, ack_delay_ms);
				PRINTF("defer ACK busy=%u waiting=%u\r\n", radio_tx_busy, waiting_ack());
				return;
			}

			prepare(ack_buf, 6);
			os_delay_ms(ack_delay_ms);
			//PRINTF("%s\r\n",ack_buf);
			Enable_USART3();
			/***
			while(i)
			{
				i--;
			switch (process())
			{
			case RFs_TX_DONE:
				PRINTF("RF_TX_DONE\r\n");
				break;
			case RFs_TX_TIMEOUT:
				PRINTF("RF_TX_TIMEOUT\r\n");
				//trasmit_result = RADIO_TX_COLLISION;
			}
			if (RFresult == RFs_TX_DONE)
			{
				if (HARDWARE_ACK)
				{
					//trasmit_result = RADIO_TX_OK; // 发送的是ack包不需要等待ack
					break;
				}
			}
			}
			***/
			tx_res = transmit(6);
			if (tx_res == RADIO_TX_COLLISION)
			{
				//20260323新增：若ACK即时发送碰撞，回退为延迟发送
				schedule_deferred_ack(ack_buf, ack_delay_ms);
				PRINTF("defer ACK by collision\r\n");
				return;
			}
			//Disable_USART3();
			// 说明是单播包，需要回复ack
			PRINTF("send ACK\r\n");
			PRINTF("receiver_addr:%x\r\n", buffer[1]);
		}
		else
		{
			// 说明是给别人发的包，不需要回复ack
			PRINTF("no need ACK\r\n");
		}
	}
}
/* 检查是否是ack包，是的话返回1，不是的话返回0
*具体ack检查方式：包中第一个u16为0xf0f0, 第三个u16为节点的Rime地址
*/
int check_ack(u16 *buffer)
{
	// 如果收到的第一个u16是0xf0f0，说明是ack包
	if (buffer[0] == 0xf0f0)
	{
		if (buffer[2] == linkaddr_node_addr.u16)
		{
			return 1;
		}
		else
		{
			return 0;
		}
	}
	else
	{
		return 0;
	}
}
static u8 waitng_ack_flag = 0;
void change_waiting_ack_flag(u8 status)
{
	waitng_ack_flag = status;
}
u8 waiting_ack(void)
{
	return waitng_ack_flag;
}

//20260319新增：pending槽位容量与NSM接收上限保持一致，避免257字节场景越界
static u8 pending_buf_list[8][NSM_U1_MAX_DATA_LEN];
static u16 pending_buf_len[8];
static struct pending_buflist_info pending_buf_list_info;
void pending_buf_list_init(void)
{
	pending_buf_list_info.max_num = 8;
	pending_buf_list_info.used_num = 0;
	pending_buf_list_info.pending_buflist.buf = pending_buf_list[0];	//info分配的buflist指向不变，代码中不会频繁操作
	pending_buf_list_info.pending_buflist.len = pending_buf_len;
	memset(pending_buf_list, 0, sizeof(pending_buf_list));
	memset(pending_buf_len, 0, sizeof(pending_buf_len));
}
u8 get_pending_buf_list_used_num(void)
{
	return pending_buf_list_info.used_num;
}
u8 *get_pending_buf_list(u8 index)
{
	return pending_buf_list[index];
}
u16 get_pending_buf_len(u8 index)
{
	return pending_buf_len[index];
}

/*分配一个pending buf
*返回一个pending结构体，里面有buf和len两个成员变量，分别指向get_pending_buf_list和get_pending_buf_len未被使用的空间
*创建的同时使用pending_buf_list_info更新当前缓冲块的使用数量（加1）
*/
struct pending allocate_pending_buf(void)
{
	struct pending pending_temp;
	if (pending_buf_list_info.used_num < pending_buf_list_info.max_num)
	{
		// PRINTF("allocate_pending_buf:used_num: %d\r\n", pending_buf_list_info.used_num);
		pending_temp.buf = pending_buf_list[pending_buf_list_info.used_num];
		pending_temp.len = pending_buf_len + pending_buf_list_info.used_num;  //注意这里的len为指针
		pending_buf_list_info.used_num++;
		return pending_temp;
	}
	else
	{
		PRINTF("pending_buf_list is full\r\n");
		pending_temp.buf = NULL;
		pending_temp.len = NULL;
		return pending_temp;
	}
}

/*释放pending buf中的所有内容*/
void free_pending_buf(void)
{
	memset(pending_buf_list, 0, sizeof(pending_buf_list));
	pending_buf_list_info.used_num = 0;
	PRINTF("free_pending_buf\r\n");
}

