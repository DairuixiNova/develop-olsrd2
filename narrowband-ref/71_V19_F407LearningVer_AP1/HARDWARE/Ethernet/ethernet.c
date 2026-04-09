#include "ethernet.h"
#include "MQTT/mqtt_upload.h"

#define DEBUG 1
#if DEBUG
#include <stdio.h>

#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

//周期性发送状态消息的间隔时长
#define ETHERNET_CYCLE_TIME 300
//20260407新增：MQTT上送失败日志限频窗口，避免串口被高频失败日志刷满
#define ROOT_MQTT_FAIL_LOG_INTERVAL_S 5U
#define ROOT_MQTT_FAIL_FORCE_LOG_COUNT 32U
#define ROOT_MQTT_OFFLINE_CACHE_DEPTH 8U
#define ROOT_MQTT_OFFLINE_RETRY_INTERVAL_S 3U
#define ROOT_MQTT_OFFLINE_MAX_PAYLOAD ROOT_JSON_BUF_SIZE
#define ROOT_MQTT_OFFLINE_DROP_LOG_STEP 8U
#define ROOT_MQTT_TOPIC_MAX_LEN 64U
#define ROOT_MQTT_FIXED_REGION 1U
#define ROOT_MQTT_COLLECT_TOPIC_FMT "sensor/collect/%u/%u.%u"
#define ROOT_MQTT_COLLECT_TOPIC_FALLBACK "sensor/collect/1/0.0"

PROCESS(ethernet_process, "ethernet");

Ethernet_Frame Tx_Frame;
Ethernet_Frame Rx_Frame;

//20260407新增：Root JSON走MQTT时，失败日志限频与合并计数
static uint32_t g_root_mqtt_fail_last_log_sec = 0xFFFFFFFFUL;
static uint32_t g_root_mqtt_fail_suppressed = 0U;

//20260407新增：前向声明，避免首次调用时触发隐式声明并与后续static定义冲突
static void root_mqtt_fail_log_limited(int ret, uint16_t len);

#if ROOT_UPLOAD_MQTT_ENABLE
typedef struct
{
    char topic[ROOT_MQTT_TOPIC_MAX_LEN];
    uint16_t len;
    uint8_t data[ROOT_MQTT_OFFLINE_MAX_PAYLOAD];
} Root_Mqtt_Offline_Item;

static Root_Mqtt_Offline_Item g_root_mqtt_offline_cache[ROOT_MQTT_OFFLINE_CACHE_DEPTH];
static uint8_t g_root_mqtt_offline_head = 0U;
static uint8_t g_root_mqtt_offline_tail = 0U;
static uint8_t g_root_mqtt_offline_count = 0U;
static uint32_t g_root_mqtt_offline_next_retry_sec = 0U;
static uint32_t g_root_mqtt_offline_drop_count = 0U;

static void root_mqtt_control_dispatch_service(void)
{
    mqtt_control_request_t ctrl_req;
    uint8_t ctrl_buf[7];
    uint8_t dispatch_budget;

    dispatch_budget = 2U;
    while ((dispatch_budget > 0U) && (mqtt_upload_pop_control_request(&ctrl_req) == 0))
    {
                //20260408新增：Root下行控制统一封装为 [target][req_id_hi][req_id_lo][sensor_id][cmd][value_hi][value_lo]
        ctrl_buf[0] = ctrl_req.sensor_id;
        ctrl_buf[1] = (uint8_t)((ctrl_req.req_id >> 8) & 0xFFU);
        ctrl_buf[2] = (uint8_t)(ctrl_req.req_id & 0xFFU);
        ctrl_buf[3] = ctrl_req.sensor_id;
                ctrl_buf[4] = ctrl_req.cmd;
        ctrl_buf[5] = (uint8_t)((ctrl_req.rate_sec >> 8) & 0xFFU);
        ctrl_buf[6] = (uint8_t)(ctrl_req.rate_sec & 0xFFU);

                 PRINTF("ROOT_MQTT_CTRL_DISPATCH: edge=%u.%u sid=%c req=%u cmd=%u value=%u\r\n",
             (unsigned)ctrl_req.edge_addr.u8[0],
             (unsigned)ctrl_req.edge_addr.u8[1],
               ctrl_req.sensor_id,
               (unsigned)ctrl_req.req_id,
                             (unsigned)ctrl_req.cmd,
               (unsigned)ctrl_req.rate_sec);

        Ethernet_control_request(&ctrl_req.edge_addr, (uint8_t)sizeof(ctrl_buf), ctrl_buf);
        dispatch_budget--;
    }
}

static uint8_t root_mqtt_time_due(uint32_t now, uint32_t target)
{
    if (target == 0U)
    {
        return 1U;
    }

    if (now >= target)
    {
        return 1U;
    }

    if ((target - now) > 0x7FFFFFFFUL)
    {
        //20260407新增：处理clock_seconds回绕，避免补发定时被卡死
        return 1U;
    }

    return 0U;
}

static void root_mqtt_offline_cache_push(const char *topic, const uint8_t *payload, uint16_t len)
{
    Root_Mqtt_Offline_Item *slot;
    uint16_t saved_len;
    size_t topic_len;

    if ((payload == NULL) || (len == 0U))
    {
        return;
    }

    saved_len = len;
    if (saved_len > ROOT_MQTT_OFFLINE_MAX_PAYLOAD)
    {
        saved_len = ROOT_MQTT_OFFLINE_MAX_PAYLOAD;
    }

    if (g_root_mqtt_offline_count >= ROOT_MQTT_OFFLINE_CACHE_DEPTH)
    {
        //20260407新增：缓存满时丢弃最旧数据，保持主流程非阻塞
        g_root_mqtt_offline_tail = (uint8_t)((g_root_mqtt_offline_tail + 1U) % ROOT_MQTT_OFFLINE_CACHE_DEPTH);
        g_root_mqtt_offline_count--;
        g_root_mqtt_offline_drop_count++;
        if ((g_root_mqtt_offline_drop_count == 1U) ||
            ((g_root_mqtt_offline_drop_count % ROOT_MQTT_OFFLINE_DROP_LOG_STEP) == 0U))
        {
            PRINTF("ROOT_MQTT_OFFLINE_CACHE_DROP: dropped=%lu\r\n",
                   (unsigned long)g_root_mqtt_offline_drop_count);
        }
    }

    slot = &g_root_mqtt_offline_cache[g_root_mqtt_offline_head];
    if ((topic != NULL) && (topic[0] != '\0'))
    {
        topic_len = strlen(topic);
        if (topic_len < (size_t)ROOT_MQTT_TOPIC_MAX_LEN)
        {
            strncpy(slot->topic, topic, (size_t)ROOT_MQTT_TOPIC_MAX_LEN - 1U);
            slot->topic[ROOT_MQTT_TOPIC_MAX_LEN - 1U] = '\0';
        }
        else
        {
            //20260408新增：离线缓存topic过长时回退兜底，避免截断topic误投递
            strncpy(slot->topic, ROOT_MQTT_COLLECT_TOPIC_FALLBACK, (size_t)ROOT_MQTT_TOPIC_MAX_LEN - 1U);
            slot->topic[ROOT_MQTT_TOPIC_MAX_LEN - 1U] = '\0';
        }
    }
    else
    {
        //20260408新增：兜底topic，保证离线缓存补发路径始终有效
        strncpy(slot->topic, ROOT_MQTT_COLLECT_TOPIC_FALLBACK, (size_t)ROOT_MQTT_TOPIC_MAX_LEN - 1U);
        slot->topic[ROOT_MQTT_TOPIC_MAX_LEN - 1U] = '\0';
    }
    slot->len = saved_len;
    memcpy(slot->data, payload, saved_len);
    g_root_mqtt_offline_head = (uint8_t)((g_root_mqtt_offline_head + 1U) % ROOT_MQTT_OFFLINE_CACHE_DEPTH);
    g_root_mqtt_offline_count++;
}

static void root_mqtt_offline_cache_pop(void)
{
    if (g_root_mqtt_offline_count == 0U)
    {
        return;
    }

    g_root_mqtt_offline_tail = (uint8_t)((g_root_mqtt_offline_tail + 1U) % ROOT_MQTT_OFFLINE_CACHE_DEPTH);
    g_root_mqtt_offline_count--;
}

static void root_mqtt_offline_retry_service(void)
{
    Root_Mqtt_Offline_Item *slot;
    const char *publish_topic;
    uint32_t now;
    int mqtt_ret;

    if (g_root_mqtt_offline_count == 0U)
    {
        return;
    }

    now = (uint32_t)clock_seconds();
    if (!root_mqtt_time_due(now, g_root_mqtt_offline_next_retry_sec))
    {
        return;
    }

    slot = &g_root_mqtt_offline_cache[g_root_mqtt_offline_tail];
    if (slot->topic[0] != '\0')
    {
        publish_topic = slot->topic;
    }
    else
    {
        //20260408新增：防御性兜底，避免异常空topic影响补发
        publish_topic = ROOT_MQTT_COLLECT_TOPIC_FALLBACK;
    }

    mqtt_ret = mqtt_upload_data(publish_topic, slot->data, slot->len);
    if (mqtt_ret == 0)
    {
        root_mqtt_offline_cache_pop();
        g_root_mqtt_offline_next_retry_sec = now + 1U;
        return;
    }

    root_mqtt_fail_log_limited(mqtt_ret, slot->len);
    g_root_mqtt_offline_next_retry_sec = now + ROOT_MQTT_OFFLINE_RETRY_INTERVAL_S;
}
#endif

static void root_mqtt_fail_log_limited(int ret, uint16_t len)
{
    uint32_t now;
    uint8_t should_log;

    now = (uint32_t)clock_seconds();
    should_log = 0U;

    if (g_root_mqtt_fail_last_log_sec == 0xFFFFFFFFUL)
    {
        should_log = 1U;
    }
    else if (now < g_root_mqtt_fail_last_log_sec)
    {
        // 时钟回绕或复位时立即打印，避免长时间静默
        should_log = 1U;
    }
    else if ((now - g_root_mqtt_fail_last_log_sec) >= ROOT_MQTT_FAIL_LOG_INTERVAL_S)
    {
        should_log = 1U;
    }
    else if (g_root_mqtt_fail_suppressed >= ROOT_MQTT_FAIL_FORCE_LOG_COUNT)
    {
        should_log = 1U;
    }

    if (should_log)
    {
        PRINTF("ROOT_MQTT_UPLOAD_FAIL: ret=%d len=%u suppressed=%lu\r\n",
               ret,
               (unsigned)len,
               (unsigned long)g_root_mqtt_fail_suppressed);
        g_root_mqtt_fail_suppressed = 0U;
        g_root_mqtt_fail_last_log_sec = now;
    }
    else
    {
        g_root_mqtt_fail_suppressed++;
    }
}

//2024/05/18 周期性发送状态信息，表示ROOT设备正常工作

static struct ctimer ethernet_timer;
void ethernet_cycle_answer(void){       //每隔一段时间向远端发送一个status_answer信息
    PRINTF("ethernet_cycle_answer\r\n");
    ethernet_send_status_answer();
    ctimer_set(&ethernet_timer, CLOCK_SECOND * ETHERNET_CYCLE_TIME, ethernet_cycle_answer, NULL);
}

void ethernet_init(void)
{   //w5500初始化，配置mac和ip等信息，使用定义的ip地址
    u8 extra_id = 0;
    //extra_id会等于ROOT_HEAD右移4位
    extra_id = ROOT_HEAD >> 4;
    set_root_extra_id(extra_id);        //修改ip地址配置，最后ip并不等于定义的ip地址，而是加上extra_id
    
    PRINTF("net initiallize\r\n");
    gpio_for_w5500_config();
    reset_w5500();   /*硬复位W5500*/
    set_w5500_mac(); /*配置MAC地址*/
    set_w5500_ip();  /*配置IP地址*/

    socket_buf_init(txsize, rxsize); /*初始化8个Socket的发送接收缓存大小*/
    mqtt_upload_init(); //20260407新增：初始化MQTT上传适配层
    /* 诊断 W5500 通信 */
    // w5500_diagnose();
    PRINTF("\r\n");
    PRINTF("W5500 IP Address: %d.%d.%d.%d\r\n", local_ip[0], local_ip[1], local_ip[2], local_ip[3]);
    PRINTF("%s %d\r\n", "W5500 Local Port:", local_port);
    PRINTF("%s %d \r\n", "W5500 Remote Port:", remote_port);
    //  while (!do_dhcp())
    // {
    //     /*DHCP获取ip*/
    // }
    //ethernet_cycle_answer();
}
static u8 UDP_init_finished_flag = 1;
void set_udp_init_finished(void)
{
    UDP_init_finished_flag = 1;
}
u8 get_udp_init_finished(void)
{
    return UDP_init_finished_flag;
}
static u8 udp_send_status_flag = 1;
void set_udp_send_status_flag(void)
{
    udp_send_status_flag = 1;
}
u8 get_udp_send_status_flag(void)
{
    return udp_send_status_flag;
}

//20240316 为了修改ip参数增加锁
u8 udp_lock=0;
u8 get_udp_lock(void){
    return udp_lock;
}
void udp_mutex_lock(void){
    udp_lock = 1;
}
void udp_mutex_unlock(void){
    udp_lock=0;
}
PROCESS_THREAD(ethernet_process, ev, data) //监控以太网传来的命令
{
    static struct etimer etnernet_et;
    uint8 wait = 0;
    PROCESS_BEGIN();
    etimer_set(&etnernet_et, CLOCK_SECOND * 3);
    while (1)
    {
        if (wait)
        {
            etimer_restart(&etnernet_et);
            wait = 0;
            PROCESS_WAIT_EVENT_UNTIL(etimer_expired(&etnernet_et));
        }
        if(get_udp_lock()){
            //20260327新增：锁占用时主动让出执行权，避免while循环忙等导致事件饥饿
            PROCESS_YIELD();
            continue;
        }
        #if ROOT_UPLOAD_MQTT_ENABLE
            //20260407新增：每轮最多触发一次轻量保活与一次离线补发，避免主循环阻塞
            mqtt_upload_poll();
            //20260408新增：将MQTT下行命令统一转发到Modbus控制入口
            root_mqtt_control_dispatch_service();
            root_mqtt_offline_retry_service();
        #endif
        switch (do_udp())
        {
        case udp_init_finished:
            PRINTF("socket initialized\r\n");
            set_udp_init_finished();
            break;
        case udp_no_receive_data:
            PRINTF("UDP Listening\r\n");
            wait = 1;
            break;
        case udp_receive_data:
            PRINTF("UDP Received Data\r\n");
            ethernet_service();
            wait = 1;
            break;
        default:
            break;
        }
    }

    PROCESS_END();
}

void ethernet_service(void)
{
    //20260319新增：接收长度rxlen为16位，循环索引必须>=16位避免大包(>255B)回绕死循环
    uint16 i;
    uint8 *rxbuf;
    uint16 rxlen;
    uint16 print_len;
    rxbuf = udp_RX_BUFF;
    rxlen = udp_RX_len;
    //20260319新增：限制原始UDP调试打印长度，避免长包占满串口导致任务饥饿
    print_len = rxlen;
    if (print_len > 256)
    {
        print_len = 256;
    }
    for (i = 0; i < print_len; i++)
    {
        PRINTF("%c", rxbuf[i]);
    }
    if (rxlen > print_len)
    {
        PRINTF("...(rxlen=%u)", rxlen);
    }
    PRINTF("\r\n");
    Ethernet_Frame_unpack(&Rx_Frame, rxbuf);
    PRINTF("functioncode:%d\r\n", Rx_Frame.functioncode);
    switch (Rx_Frame.functioncode)
    {
    case SENSOR_DATA_UPLOAD:        //一般只有远端会接收到该code类型
        break;
    case NAVI_DATA_UPLOAD:          //一般只有远端会接收到该code类型
        break;
    case STATUS_UPLOAD:             //一般只有远端会接收到该code类型
        break;
    case STATUS_POLL:               //远端请求本机状态数据
    {
        PRINTF("UDP:STATUS_POLL\r\n");
        //根据表格返回在线状态
        Node_Status_Data_upload();
        break;
    }
    case SENSOR_DATA_POLL:              //远端请求本地上传传感器数据
        PRINTF("UDP:SENSOR_DATA_POLL\r\n");
        //根据表格返回传感器数据
        Node_Sensor_Data_upload();      //本地将info_list中暂存的所有传感器数据上传
        break;
    case SPECIFIED_NODE_STATUS_GET:      //远端请求指定节点的状态数据
        PRINTF("UDP:SPECIFIED_NODE_STATUS_GET\r\n");
        ethernet_Command_Status_feedback(SPECIFIED_NODE_STATUS_GET, COMMAND_SUCCESS);
        Node_status_request(&Rx_Frame.node_addr, Rx_Frame.len, Rx_Frame.buffer);
        break;
    case SPECIFIED_SENSOR_DATA_GET:     //远端请求指定节点STA ID的传感器数据
        PRINTF("UDP:SPECIFIED_SENSOR_DATA_GET\r\n");
        ethernet_Command_Status_feedback(SPECIFIED_SENSOR_DATA_GET, COMMAND_SUCCESS);
        Sensor_data_request(&Rx_Frame.node_addr, Rx_Frame.len, Rx_Frame.buffer);          
        break;
    case NETWORK_TOPOLOGY_POLL:         //远端请求本机网络拓扑信息
        PRINTF("UDP:NETWORK_TOPOLOGY_POLL\r\n");
        if (check_ThreadStatus_running())
        {
            // 当前有业务正在运行
            PRINTF("SOME THREAD_RUNNING\r\n");
            ethernet_Command_Status_feedback(NETWORK_TOPOLOGY_POLL, COMMAND_FAIL);
            break;
        }
        else
        {
            if (*Root_topology_Polling_threadstatus == THREAD_CREATED)
            {
                if (process_post(&ROOT_topology_Polling_process, PROCESS_EVENT_CONTINUE, NULL) == PROCESS_ERR_OK)
                {
                    ethernet_Command_Status_feedback(NETWORK_TOPOLOGY_POLL, COMMAND_SUCCESS);
                    PRINTF("NETWORK TOPOLOGY POLL post success\r\n");
                }
                break;
            }
            else if (*Root_topology_Polling_threadstatus == THREAD_RUNNING)
            {
                PRINTF("TOPOLOGY_POLL:THREAD_RUNNING\r\n");
                ethernet_Command_Status_feedback(NETWORK_TOPOLOGY_POLL, COMMAND_FAIL);
                break;
            }
        }
    case SPECIFIED_NODE_TOPOLOGY_GET:       //远端请求指定节点的网络拓扑信息
        ethernet_Command_Status_feedback(SPECIFIED_NODE_TOPOLOGY_GET, COMMAND_SUCCESS);
        Root_topology_request(&Rx_Frame.node_addr);
        break;
    case SPECIFIED_NODE_TOPOLOGY_REBUILD:       //远端请求指定节点网络拓扑信息更新（更新为远端所给的数据信息）
        Root_topology_update(&Rx_Frame.node_addr, Rx_Frame.len, Rx_Frame.buffer);
        break;
    case NODE_INFO_LIST_DOWNLOAD:           //?远端上传节点信息列表
        ethernet_Node_Info_List_Download(Rx_Frame.buffer, Rx_Frame.len);
        break;
    case UDP_STATUS_ASK:            //远端对本机的状态询问
        ethernet_send_status_answer();
    case UDP_STATUS_ANSWER:         //远端回传状态回复，本地设置标志位
        set_udp_send_status_flag();
        break;
    case ETHERNET_CONTROL_STA:
        ethernet_Command_Status_feedback(ETHERNET_CONTROL_STA, COMMAND_SUCCESS);
        Ethernet_control_request(&Rx_Frame.node_addr, Rx_Frame.len, Rx_Frame.buffer);
        break;
    case ETHERNET_CONTROL_STA_ACK:
        break;                      //一般远端收到该code类型
    default:
        break;
    }
}

void ethernet_send(uint8_t functioncode, linkaddr_t root_addr, const linkaddr_t node_addr, uint16_t len, uint8_t *buffer)
{
    uint16_t safe_len;
    if (get_udp_send_status_flag() == 0)
    {   //该标志为零代表并未收到远端回传的状态answer，不进行发送
        return;
    }
    if ((len > 0) && (buffer == NULL))
    {
        return;
    }

    safe_len = len;
    if ((uint32_t)safe_len + 9U > (uint32_t)sizeof(udp_TX_BUFF))
    {
        //20260327新增：发送缓冲区边界保护，超长时截断避免越界
        safe_len = (uint16_t)(sizeof(udp_TX_BUFF) - 9U);
        PRINTF("ethernet_send: payload truncated %u->%u\r\n", (unsigned)len, (unsigned)safe_len);
    }

    Tx_Frame.functioncode = functioncode;
    Tx_Frame.root_addr = root_addr;
    Tx_Frame.node_addr = node_addr;
    Tx_Frame.len = safe_len;
    Tx_Frame.buffer = buffer;
    Ethernet_Frame_pack(&Tx_Frame, udp_TX_BUFF);
    os_delay_ms(100);
    udp_send(udp_TX_BUFF, (uint16_t)(9 + safe_len));     //头7位+尾2位
}

void Ethernet_Frame_unpack(Ethernet_Frame *frame, uint8 *data)
{
    linkaddr_t addr_temp;
    memset(frame, 0, sizeof(Ethernet_Frame));
    frame->functioncode = data[0];
    addr_temp.u8[0] = data[1];
    addr_temp.u8[1] = data[2];
    frame->root_addr = addr_temp;
    addr_temp.u8[0] = data[3];
    addr_temp.u8[1] = data[4];
    frame->node_addr = addr_temp;
    // 把data[5] data[6]合并成16位的frame->len
    frame->len = data[5] | data[6] << 8;
    frame->buffer = data + 7;
    frame->tail = 0x0a0d;       //!硬编码tail(未启用末尾校验)
}
void Ethernet_Frame_pack(Ethernet_Frame *frame, uint8 *data)
{
    data[0] = frame->functioncode;
    data[1] = frame->root_addr.u8[0];
    data[2] = frame->root_addr.u8[1];
    data[3] = frame->node_addr.u8[0];
    data[4] = frame->node_addr.u8[1];
    // 把16位的frame->len赋值给data[5] data[6]
    data[5] = frame->len & 0xff;
    data[6] = frame->len >> 8;
    memcpy(data + 7, frame->buffer, frame->len);
    data[7 + frame->len] = 0x0a;
    data[8 + frame->len] = 0x0d;
}

/**
 * 上报“状态数据”到远端
 * 调用时机：响应远端的 STATUS_POLL命令，或本地状态变化需要主动上报时
 * 被Node_Status_Data_upload();嵌套调用
 */
void ethernet_Status_Data_upload(uint8_t *buffer,uint16_t len, const linkaddr_t *from)
{
    PRINTF("ethernet_Status_Data_upload\n");
    ethernet_send(STATUS_UPLOAD, linkaddr_node_addr, *from, len, buffer);
}
void ethernet_Tower_id_ipload(uint8_t *buffer, const linkaddr_t *from)
{
    PRINTF("ethernet_Tower_id_ipload\n");
    ethernet_send(TOWER_ID_IPLOAD, linkaddr_node_addr, *from, 2, buffer);
}
void ethernet_Sensor_Data_upload(uint8_t *buffer, uint16_t len, const linkaddr_t *from)
{
#if ROOT_UPLOAD_MQTT_ENABLE
    int mqtt_ret;
    char collect_topic[ROOT_MQTT_TOPIC_MAX_LEN];
    int topic_len;
#endif
    PRINTF("ethernet_Sensor_Data_upload\n");

    //20260407修改：Root JSON模式优先走MQTT上送，失败仅打印调试信息不回退UDP
    if ((Root_Get_Upload_Format() == ROOT_UPLOAD_FORMAT_JSON) &&
        (buffer != NULL) && (len > 0) && (buffer[0] == '{'))
    {
#if ROOT_UPLOAD_MQTT_ENABLE
    if (from != NULL)
    {
        topic_len = snprintf(collect_topic,
                 sizeof(collect_topic),
                 ROOT_MQTT_COLLECT_TOPIC_FMT,
                 (unsigned)ROOT_MQTT_FIXED_REGION,
                 (unsigned)from->u8[0],
                 (unsigned)from->u8[1]);
    }
    else
    {
        topic_len = snprintf(collect_topic,
                 sizeof(collect_topic),
                 ROOT_MQTT_COLLECT_TOPIC_FMT,
                 (unsigned)ROOT_MQTT_FIXED_REGION,
                 0U,
                 0U);
    }

    if ((topic_len <= 0) || ((size_t)topic_len >= sizeof(collect_topic)))
    {
        //20260408新增：topic格式异常时使用collect兜底路径，避免上送链路中断
        strncpy(collect_topic, ROOT_MQTT_COLLECT_TOPIC_FALLBACK, sizeof(collect_topic) - 1U);
        collect_topic[sizeof(collect_topic) - 1U] = '\0';
    }

    mqtt_ret = mqtt_upload_data(collect_topic, buffer, len);
        if (mqtt_ret != 0)
        {
        root_mqtt_fail_log_limited(mqtt_ret, len);
        //20260407新增：MQTT失败后进入离线缓存，严格不回退UDP
    root_mqtt_offline_cache_push(collect_topic, buffer, len);
        }
#else
        udp_send(buffer, len);
#endif
        return;
    }

    ethernet_send(SENSOR_DATA_UPLOAD, linkaddr_node_addr, *from, len, buffer);
}
void ethernet_Navi_Data_upload(uint8_t *buffer, uint16_t len, const linkaddr_t *from)
{
    PRINTF("ethernet_Navi_Data_upload\n");
    ethernet_send(NAVI_DATA_UPLOAD, linkaddr_node_addr, *from, len, buffer);
}
void ethernet_topology_Data_upload(uint8_t *buffer, uint16_t len, const linkaddr_t *from)
{
    PRINTF("ethernet_topology_Data_upload\n");
    ethernet_send(TOPOLOGY_DATA_UPLOAD, linkaddr_node_addr, *from, len, buffer);
}

/**
 * 摘要：向远端请求“节点信息列表”
 * 调用时机：本地需要同步远端的节点信息表时（如上电或人工触发）。
 */
void ethernet_Node_Info_List_Get(void)
{
    ethernet_send(NODE_INFO_LIST_GET, linkaddr_node_addr, linkaddr_node_addr, 0, NULL);
}

/**
 * 摘要：处理远端下发的“节点信息列表”项，更新本地表。
 * 调用时机：ethernet_service() 收到 NODE_INFO_LIST_DOWNLOAD 后调用。
 * 注意：未校验 len 与结构体长度一致；sizeof(Node_Info)-1 处理不可靠，建议改为固定协议长度与严格校验。
 */
void ethernet_Node_Info_List_Download(uint8_t *buffer, uint16_t len)
{
    int i;
    Node_Info *node_info_temp;
    PRINTF("NODE_INFO_LIST_DOWNLOAD\r\n");
    PRINTF("len:%d\r\n", len);
    node_info_temp = (Node_Info *)buffer;
    for (i = 0; i < MAX_Mount_NODE_NUM; i++)
    {
        if (Mount_Node_Info_list[i].Node_addr.u16 == node_info_temp->Node_addr.u16)
        {
            memcpy(Mount_Node_Info_list + i, node_info_temp, (sizeof(Node_Info) - 1));
            Node_Info_debug(i);
            break;
        }
    }
}

/**
 * 摘要：上传本地“节点信息”给请求方
 * 调用时机：远端请求某节点信息时。
 * 注意：未找到匹配节点时缺少处理；sizeof(Node_Info)-1 协议风险同上。
 */
void ethernet_Node_Info_List_upload(linkaddr_t *from)
{
    int index, i;
    // search index based on from
    for (i = 0; i < MAX_Mount_NODE_NUM; i++)
    {
        if (linkaddr_cmp(&Mount_Node_Info_list[i].Node_addr, from))
        {
            index = i;
            break;
        }
    }
    // 由于对于结构体变量来说，存储有4字节也就是字对准的要求，所以sizeof(Node_Info)会返回4字节的整数倍，减一才是他的真实长度
    ethernet_send(NODE_INFO_LIST_UPLOAD, linkaddr_node_addr, *from, (sizeof(Node_Info) - 1), (uint8_t *)(Mount_Node_Info_list + i));
    PRINTF("LEN:%d\r\n", (sizeof(Node_Info) - 1));
    PRINTF("NODE_INFO_LIST_UPLOAD\r\n");
}

// function:command status feedback     //“命令状态反馈”ACK
// command_status:COMMAND_SUCCESS or COMMAND_FAIL

/**
 * 摘要：发送“命令状态反馈”ACK（如 SUCCESS/FAIL/FREE）。
 * 调用时机：收到指令后立即确认，或长任务完成/失败时反馈。
 */
void ethernet_Command_Status_feedback(uint8_t functioncode, uint8_t command_status)
{
    PRINTF("ethernet_Command_Status_feedback:functioncode:%d\r\n", functioncode);
    ethernet_send(command_status, linkaddr_node_addr, linkaddr_node_addr, 1, &functioncode);//指令回调，具体是哪个指令的回调写在buffer中
}

/**
 * 摘要：状态轮询任务完成的释放反馈（COMMAND_FREE）。
 * 调用时机：完成 STATUS_POLL 对应的数据上报后。
 */
void ethernet_status_poll_command_free(void)
{
    PRINTF("ethernet_status_poll_command_free\r\n");    
    ethernet_Command_Status_feedback(STATUS_POLL, COMMAND_FREE);
}

/**
 * 摘要：传感器轮询任务完成的释放反馈（COMMAND_FREE）。
 * 调用时机：完成 SENSOR_DATA_POLL 对应的数据上报后。
 */
void ethernet_sensor_poll_command_free(void)
{
    PRINTF("ethernet_sensor_poll_command_free\r\n");
    ethernet_Command_Status_feedback(SENSOR_DATA_POLL, COMMAND_FREE);
}
void ethernet_navi_poll_command_free(void)
{
    PRINTF("ethernet_navi_poll_command_free\r\n");
    ethernet_Command_Status_feedback(NAVI_DATA_POLL, COMMAND_FREE);
}
/**
 * 摘要：网络拓扑轮询任务完成的释放反馈（COMMAND_FREE）。
 * 调用时机：完成 NETWORK_TOPOLOGY_POLL 对应的数据上报后。
 */
void ethernet_topology_poll_command_free(void)
{
    PRINTF("ethernet_topology_poll_command_free\r\n");
    ethernet_Command_Status_feedback(NETWORK_TOPOLOGY_POLL, COMMAND_FREE);
}


// function:navi status feedback
void ethernet_navi_status_feedback(uint8_t navi_status, linkaddr_t *from)
{
    ethernet_send(navi_status, linkaddr_node_addr, *from, 0, NULL);
}
void ethernet_navi_data_start(linkaddr_t *from)
{
    PRINTF("ethernet_navi_data_start\r\n");
    ethernet_navi_status_feedback(NAVI_DATA_START, from);
}
void ethernet_navi_data_end(linkaddr_t *from)
{
    PRINTF("ethernet_navi_data_end\r\n");
    ethernet_navi_status_feedback(NAVI_DATA_END, from);
}
void ethernet_navi_data_abnormal(linkaddr_t *from)
{
    ethernet_navi_status_feedback(NAVI_DATA_ABNORMAL, from);
}


/**
 * 摘要：向对端发送“状态询问”帧（UDP_STATUS_ASK），用于连通性/发送使能探测。
 * 调用时机：上线、重连或周期性健康检查。
 */
void ethernet_send_status_ask(void)
{
    PRINTF("ethernet_send_status_ask\r\n");
    ethernet_send(UDP_STATUS_ASK, linkaddr_node_addr, linkaddr_node_addr, 0, NULL);
}

/**
 * 摘要：向对端发送“状态应答”帧（UDP_STATUS_ANSWER）。
 * 调用时机：收到 UDP_STATUS_ASK 时，或周期性心跳需要回应时。
 */
void ethernet_send_status_answer(void)
{
    PRINTF("ethernet_send_status_answer\r\n");
    ethernet_send(UDP_STATUS_ANSWER, linkaddr_node_addr, linkaddr_node_addr, 0, NULL);
}

/**
 * 摘要：向对端发送“以太网控制状态确认”帧（ETHERNET_CONTROL_STA_ACK）
 * 调用时机：根节点收到底层以太网控制状态指令回传后，向上层发送消息确认，表示对于STA的指令已下达
 */
void ethernet_control_ack_upload(uint8_t *message, uint8_t len, const linkaddr_t *from)
{
    PRINTF("ethernet_control_ack_upload from %x\r\n", from->u16);
    ethernet_send(ETHERNET_CONTROL_STA_ACK, linkaddr_node_addr, *from, len, message);
}

// 测试用
// ctimer_set(&ethernet_test_ct, 10 * CLOCK_SECOND, ethernet_test, NULL);
struct ctimer ethernet_test_ct;
uint8_t test_data[236] = {0xFF, 0xEE, 0xDD, 0xCC, 0xBB, 0xAA, 0xD3, 0x00, 0x40, 0x41, 0x24, 0xC7, 0x14, 0x03, 0x2D, 0x85, 0x5F, 0x90, 0x00, 0x3F, 0xEB, 0xA7, 0x88, 0x8A, 0x65, 0x08, 0x13, 0x34, 0x59, 0x98, 0x66, 0xFE, 0x3C, 0x48, 0x08, 0x19, 0x00, 0x43, 0xE1, 0x0C, 0x06, 0xD8, 0xB4, 0xA2, 0x9D, 0x94, 0x8A, 0xFC, 0x80, 0x00, 0xA6, 0x8B, 0x56, 0x89, 0xFB, 0xFF, 0xF4, 0x27, 0xA6, 0x63, 0xA7, 0x0E, 0xF4, 0x36, 0x14, 0x4B, 0xC4, 0xBF, 0xED, 0x5F, 0x46, 0x51, 0x94, 0x53, 0x30, 0x84, 0xD3, 0x00, 0x40, 0x41, 0x25, 0x47, 0x14, 0x03, 0x7D, 0x05, 0x5F, 0x90, 0x00, 0x3F, 0xF3, 0x40, 0x88, 0x01, 0x0D, 0x08, 0x11, 0x54, 0x59, 0x6B, 0xD4, 0x35, 0x99, 0x16, 0x06, 0xF9, 0x80, 0x37, 0x8A, 0x46, 0x07, 0x07, 0x54, 0xA2, 0x9D, 0x6F, 0x2A, 0xFC, 0x80, 0x00, 0xEA, 0x8B, 0xA4, 0x93, 0xC0, 0x00, 0x03, 0x27, 0x9E, 0xC9, 0xE8, 0x0E, 0x73, 0x78, 0x64, 0xDA, 0x54, 0xBF, 0xED, 0x59, 0x47, 0x61, 0xD8, 0x0D, 0x08, 0x57, 0xD3, 0x00, 0x40, 0x41, 0x25, 0x87, 0x14, 0x03, 0x63, 0x05, 0x5F, 0x90, 0x00, 0x00, 0x4E, 0xB3, 0xC0, 0xAB, 0x37, 0x08, 0x12, 0x00, 0x5A, 0x0F, 0xE2, 0x16, 0x1A, 0xF2, 0x07, 0xC6, 0x80, 0x2C, 0x11, 0xBB, 0x86, 0xE9, 0xF4, 0xA2, 0x9D, 0x77, 0x2A, 0xFC, 0x80, 0x00, 0x9E, 0x8B, 0xA1, 0x4C, 0xCC, 0x00, 0x08, 0x27, 0x9E, 0xE2, 0xBD, 0x0E, 0xBD, 0x7E, 0x9A, 0xEC, 0x0B, 0xBF, 0xED, 0x57, 0x08, 0x82, 0x20, 0x5E, 0x3F, 0xC1, 0xD3, 0x00, 0x40, 0x41, 0x26, 0x07, 0x14, 0x1D, 0xDF, 0x05, 0x5F, 0x90, 0x00, 0x00, 0xC1, 0x65, 0xFA, 0x84, 0x22, 0x08};
void ethernet_test(void)
{
    struct check_interval_timer t;
    printf("test_data len:%d\r\n", sizeof(test_data));
    interval_start_ms(&t);
    ethernet_send(NAVI_DATA_UPLOAD, linkaddr_node_addr, linkaddr_node_addr, 236, test_data);
    // 打印发送时间
    printf("send time:%d\r\n", interval_end_ms(&t) * 10);
}

