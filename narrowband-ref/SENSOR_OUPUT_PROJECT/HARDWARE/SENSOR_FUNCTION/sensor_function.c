#include "sensor_function.h"
#include "../../SYSTEM/usart1/usart1.h"
#include "../DHT11/dht11.h"
#include "../LSENS/lsens.h"
#include <etimer.h>
#include <clock.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define DEBUG 1
#if DEBUG
#define PRINTF(fmt, ...) printf(fmt, ##__VA_ARGS__)
#else
#define PRINTF(...)
#endif

#ifndef UART2_MSG_POOL_SIZE
#define UART2_MSG_POOL_SIZE 8
#endif

PROCESS(sensor_uart2_parser_process, "Sensor UART2 Parser");
PROCESS(sensor_uart2_datatrans_process, "Sensor UART2 Datatrans");

//20260325新增：参照AP1优先使用静态消息池，避免嵌入式堆分配不稳定导致链路中断
static UART2_Message uart2_msg_pool[UART2_MSG_POOL_SIZE];
static uint8_t uart2_msg_pool_inuse[UART2_MSG_POOL_SIZE];

//20260408新增：运行时采样控制状态（由CONTROL_REQUEST动态更新）
static struct etimer *g_dht11_upload_et_ptr = NULL;
static struct etimer *g_lsens_upload_et_ptr = NULL;
static uint8_t g_dht11_ready = 0;
static uint8_t g_lsens_ready = 0;
static uint8_t g_dht11_mode = SENSOR_CTRL_MODE_NORMAL;
static uint8_t g_lsens_mode = SENSOR_CTRL_MODE_NORMAL;
static uint16_t g_normal_group_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
static uint16_t g_dht11_emg_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
static uint16_t g_lsens_emg_interval_sec = LSENS_UPLOAD_INTERVAL_SEC;
static uint16_t g_dht11_upload_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
static uint16_t g_lsens_upload_interval_sec = LSENS_UPLOAD_INTERVAL_SEC;

static uint8_t sensor_mode_is_valid(uint16_t mode)
{
    if ((mode == SENSOR_CTRL_MODE_NORMAL) || (mode == SENSOR_CTRL_MODE_EMG))
    {
        return 1U;
    }
    return 0U;
}

static uint8_t sensor_mode_name(uint8_t mode)
{
    if (mode == SENSOR_CTRL_MODE_EMG)
    {
        return (uint8_t)'E';
    }
    return (uint8_t)'N';
}

static uint8_t sensor_merge_dual_result(uint8_t result_a, uint8_t result_b)
{
    if ((result_a == SENSOR_CTRL_RESULT_OK) && (result_b == SENSOR_CTRL_RESULT_OK))
    {
        return SENSOR_CTRL_RESULT_OK;
    }

    if (((result_a == SENSOR_CTRL_RESULT_OK) || (result_a == SENSOR_CTRL_RESULT_NOT_READY)) &&
        ((result_b == SENSOR_CTRL_RESULT_OK) || (result_b == SENSOR_CTRL_RESULT_NOT_READY)))
    {
        return SENSOR_CTRL_RESULT_NOT_READY;
    }

    return SENSOR_CTRL_RESULT_BAD_SENSOR;
}

static uint8_t sensor_apply_effective_interval(uint8_t sensor_id)
{
    uint8_t mode;
    uint8_t ready;
    uint16_t old_rate;
    uint16_t new_rate;
    uint16_t emg_rate;
    uint16_t *interval_ptr;
    struct etimer *timer_ptr;

    if (sensor_id == DHT11_SENSOR_ID_CHAR)
    {
        mode = g_dht11_mode;
        ready = g_dht11_ready;
        emg_rate = g_dht11_emg_interval_sec;
        interval_ptr = &g_dht11_upload_interval_sec;
        timer_ptr = g_dht11_upload_et_ptr;
    }
    else if (sensor_id == LSENS_SENSOR_ID_CHAR)
    {
        mode = g_lsens_mode;
        ready = g_lsens_ready;
        emg_rate = g_lsens_emg_interval_sec;
        interval_ptr = &g_lsens_upload_interval_sec;
        timer_ptr = g_lsens_upload_et_ptr;
    }
    else
    {
        return SENSOR_CTRL_RESULT_BAD_SENSOR;
    }

    if (mode == SENSOR_CTRL_MODE_EMG)
    {
        new_rate = emg_rate;
    }
    else
    {
        new_rate = g_normal_group_interval_sec;
    }

    old_rate = *interval_ptr;
    *interval_ptr = new_rate;

    PRINTF("SENSOR_RATE_PROFILE: sid=%c mode=%c old=%u new=%u ready=%u\r\n",
        sensor_id,
        sensor_mode_name(mode),
        (unsigned)old_rate,
        (unsigned)new_rate,
        (unsigned)ready);

    if ((timer_ptr != NULL) && (ready != 0U))
    {
        etimer_set(timer_ptr, CLOCK_SECOND * new_rate);
        return SENSOR_CTRL_RESULT_OK;
    }

    return SENSOR_CTRL_RESULT_NOT_READY;
}

static uint8_t sensor_get_upload_msg_type(uint8_t sensor_id)
{
    if ((sensor_id == DHT11_SENSOR_ID_CHAR) && (g_dht11_mode == SENSOR_CTRL_MODE_EMG))
    {
        return UART2_DATA_UPLOAD_EMG;
    }

    if ((sensor_id == LSENS_SENSOR_ID_CHAR) && (g_lsens_mode == SENSOR_CTRL_MODE_EMG))
    {
        return UART2_DATA_UPLOAD_EMG;
    }

    return UART2_DATA_UPLOAD;
}

static void uart1_print_hex_frame(const char *tag, const uint8_t *data, uint16_t len)
{
    uint16_t i;
    if ((data == NULL) || (len == 0))
    {
        PRINTF("%s:\r\n", tag);
        return;
    }

    PRINTF("%s:", tag);
    for (i = 0; i < len; i++)
    {
        PRINTF("%02X", data[i]);
    }
    PRINTF("\r\n");
}

//20260325新增：发送链路接入时调用该接口，打印即将发送的原始HEX帧
void sensor_trace_tx_frame_hex(const uint8_t *data, uint16_t len)
{
    uart1_print_hex_frame("TX_FRAME_HEX", data, len);
}

static uint16_t uart2_ring_available(uint16_t head, uint16_t tail)
{
    if (head >= tail)
    {
        return (uint16_t)(head - tail);
    }
    return (uint16_t)(head + UART2_RING_SIZE - tail);
}

static uint32_t uart2_irq_lock(void)
{
    uint32_t primask = __get_PRIMASK();
    __disable_irq();
    return primask;
}

static void uart2_irq_unlock(uint32_t primask)
{
    __set_PRIMASK(primask);
}

static UART2_Message *uart2_message_alloc(void)
{
    UART2_Message *msg = NULL;
    uint32_t primask;
    uint16_t i;

    primask = uart2_irq_lock();
    for (i = 0; i < UART2_MSG_POOL_SIZE; i++)
    {
        if (uart2_msg_pool_inuse[i] == 0)
        {
            uart2_msg_pool_inuse[i] = 1;
            msg = &uart2_msg_pool[i];
            break;
        }
    }
    uart2_irq_unlock(primask);

    if (msg != NULL)
    {
        memset(msg, 0, sizeof(UART2_Message));
    }

    return msg;
}

static void uart2_message_free(UART2_Message *msg)
{
    uint32_t primask;
    uint16_t i;

    if (msg == NULL)
    {
        return;
    }

    primask = uart2_irq_lock();
    for (i = 0; i < UART2_MSG_POOL_SIZE; i++)
    {
        if (msg == &uart2_msg_pool[i])
        {
            uart2_msg_pool_inuse[i] = 0;
            break;
        }
    }
    uart2_irq_unlock(primask);
}

static void uart2_proto_frame_free(UART2_ProtoFrame *frame)
{
    if (frame == NULL)
    {
        return;
    }
    frame->message = NULL;
}

static uint8_t uart2_proto_parse(const UART2_Message *msg, UART2_ProtoFrame *frame)
{
    uint16_t payload_len;
    if ((msg == NULL) || (frame == NULL) || (msg->len < 4))
    {
        return 0;
    }
    if (msg->data[0] != UART2_FRAME_START)
    {
        return 0;
    }

    frame->service_type = msg->data[1];
    if (frame->service_type == UART2_WAPI_SERVICE)
    {
        frame->msg_type = UART2_WAPI_SEND;
        frame->len = (uint16_t)msg->data[2] | ((uint16_t)msg->data[3] << 8);
        if (frame->len > UART2_WAPI_MAX_DATA_LEN)
        {
            return 0;
        }
        payload_len = (uint16_t)(frame->len + UART2_WAPI_RESERVED_TOTAL);
    }
    else
    {
        frame->msg_type = msg->data[2];
        frame->len = msg->data[3];
        payload_len = frame->len;
    }

    if ((uint16_t)(4 + payload_len) > msg->len)
    {
        return 0;
    }

    if (payload_len == 0)
    {
        frame->message = NULL;
        return 1;
    }

    //20260325新增：payload直接指向消息缓冲，避免二次堆分配
    frame->message = (uint8_t *)&msg->data[4];
    return 1;
}

static void sensor_handle_unknown_message(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    PRINTF("UART2 unknown msg: service=%u msg=%u len=%u\r\n",
        (unsigned)frame->service_type,
        (unsigned)frame->msg_type,
        (unsigned)msg->len);
    (void)msg;
}

static void sensor_handle_unknown_service(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    PRINTF("UART2 unknown service: service=%u msg=%u len=%u\r\n",
        (unsigned)frame->service_type,
        (unsigned)frame->msg_type,
        (unsigned)msg->len);
    (void)msg;
}

static void sensor_send_control_response(uint16_t req_id,
    uint8_t sensor_id,
    uint8_t cmd,
    uint8_t result,
    uint16_t value)
{
    uint8_t frame[4 + SENSOR_CTRL_RESP_PAYLOAD_LEN];

    frame[0] = UART2_FRAME_START;
    frame[1] = UART2_CONTROL_SERVICE;
    frame[2] = UART2_CONTROL_RESPONSE;
    frame[3] = SENSOR_CTRL_RESP_PAYLOAD_LEN;
    frame[4] = (uint8_t)((req_id >> 8) & 0xFFU);
    frame[5] = (uint8_t)(req_id & 0xFFU);
    frame[6] = sensor_id;
    frame[7] = cmd;
    frame[8] = result;
    frame[9] = (uint8_t)((value >> 8) & 0xFFU);
    frame[10] = (uint8_t)(value & 0xFFU);

    //20260408新增：控制回执统一回传 req_id/sensor_id/result/value 供Root业务ACK关联
    sensor_trace_tx_frame_hex(frame, sizeof(frame));
    Usart_SendString(USART2, frame, sizeof(frame));
}

static uint8_t sensor_apply_rate(uint8_t sensor_id, uint16_t rate_sec)
{
    uint8_t dht_result;
    uint8_t lsens_result;

    if ((rate_sec < SENSOR_CTRL_RATE_MIN_SEC) || (rate_sec > SENSOR_CTRL_RATE_MAX_SEC))
    {
        return SENSOR_CTRL_RESULT_BAD_PARAM;
    }

    if (sensor_id == SENSOR_CTRL_SENSOR_ALL_CHAR)
    {
        g_normal_group_interval_sec = rate_sec;
        PRINTF("ALL_SENSOR_RATE_CHANGE_REQ: sid=* normal_rate=%u\r\n",
            (unsigned)rate_sec);
        dht_result = sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
        lsens_result = sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
        return sensor_merge_dual_result(dht_result, lsens_result);
    }

    if (sensor_id == DHT11_SENSOR_ID_CHAR)
    {
        if (g_dht11_mode == SENSOR_CTRL_MODE_EMG)
        {
            g_dht11_emg_interval_sec = rate_sec;
            return sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
        }

        g_normal_group_interval_sec = rate_sec;
        dht_result = sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
        lsens_result = sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
        return sensor_merge_dual_result(dht_result, lsens_result);
    }

    if (sensor_id == LSENS_SENSOR_ID_CHAR)
    {
        if (g_lsens_mode == SENSOR_CTRL_MODE_EMG)
        {
            g_lsens_emg_interval_sec = rate_sec;
            return sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
        }

        g_normal_group_interval_sec = rate_sec;
        dht_result = sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
        lsens_result = sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
        return sensor_merge_dual_result(dht_result, lsens_result);
    }

    return SENSOR_CTRL_RESULT_BAD_SENSOR;
}

static uint8_t sensor_apply_mode(uint8_t sensor_id, uint16_t mode)
{
    uint8_t dht_result;
    uint8_t lsens_result;

    if (!sensor_mode_is_valid(mode))
    {
        return SENSOR_CTRL_RESULT_BAD_PARAM;
    }

    if (sensor_id == SENSOR_CTRL_SENSOR_ALL_CHAR)
    {
        g_dht11_mode = (uint8_t)mode;
        g_lsens_mode = (uint8_t)mode;
        dht_result = sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
        lsens_result = sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
        return sensor_merge_dual_result(dht_result, lsens_result);
    }

    if (sensor_id == DHT11_SENSOR_ID_CHAR)
    {
        g_dht11_mode = (uint8_t)mode;
        return sensor_apply_effective_interval(DHT11_SENSOR_ID_CHAR);
    }

    if (sensor_id == LSENS_SENSOR_ID_CHAR)
    {
        g_lsens_mode = (uint8_t)mode;
        return sensor_apply_effective_interval(LSENS_SENSOR_ID_CHAR);
    }

    return SENSOR_CTRL_RESULT_BAD_SENSOR;
}

static void sensor_handle_control_request(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    uint16_t req_id;
    uint8_t sensor_id;
    uint8_t cmd;
    uint16_t param;
    uint8_t result;

    (void)msg;

    req_id = 0U;
    sensor_id = '?';
    cmd = 0U;
    param = 0U;
    result = SENSOR_CTRL_RESULT_BAD_FORMAT;

    if ((frame == NULL) || (frame->message == NULL) || (frame->len < SENSOR_CTRL_REQ_PAYLOAD_LEN))
    {
        PRINTF("SENSOR_CTRL_REQ_BAD_FORMAT: len=%u\r\n",
            (unsigned)((frame != NULL) ? frame->len : 0U));
        sensor_send_control_response(req_id, sensor_id, cmd, result, param);
        return;
    }

    req_id = (uint16_t)(((uint16_t)frame->message[0] << 8) | frame->message[1]);
    sensor_id = frame->message[2];
    cmd = frame->message[3];
    param = (uint16_t)(((uint16_t)frame->message[4] << 8) | frame->message[5]);

    if (cmd == SENSOR_CTRL_CMD_SET_RATE)
    {
        result = sensor_apply_rate(sensor_id, param);
    }
    else if (cmd == SENSOR_CTRL_CMD_SET_MODE)
    {
        result = sensor_apply_mode(sensor_id, param);
    }
    else
    {
        result = SENSOR_CTRL_RESULT_BAD_CMD;
    }

    PRINTF("SENSOR_CTRL_APPLIED: req=%u sid=%c cmd=%u param=%u result=%u mode_dht=%c mode_lsens=%c normal=%u dht=%u lsens=%u\r\n",
        (unsigned)req_id,
        sensor_id,
        (unsigned)cmd,
        (unsigned)param,
        (unsigned)result,
        sensor_mode_name(g_dht11_mode),
        sensor_mode_name(g_lsens_mode),
        (unsigned)g_normal_group_interval_sec,
        (unsigned)g_dht11_upload_interval_sec,
        (unsigned)g_lsens_upload_interval_sec);

    sensor_send_control_response(req_id, sensor_id, cmd, result, param);
}

static void sensor_handle_control_response(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：CONTROL_RESPONSE占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: CONTROL_RESPONSE\r\n");
}

static void sensor_handle_chat_send(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：CHAT_SEND占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: CHAT_SEND\r\n");
}

static void sensor_handle_chat_receive(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：CHAT_RECEIVE占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: CHAT_RECEIVE\r\n");
}

static void sensor_handle_data_upload(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：DATA_UPLOAD占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: DATA_UPLOAD\r\n");
}

static void sensor_handle_data_upload_emg(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：DATA_UPLOAD_EMG占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: DATA_UPLOAD_EMG\r\n");
}

static void sensor_handle_wapi_send(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：WAPI_SEND占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: WAPI_SEND\r\n");
}

static void sensor_handle_wapi_receive(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    (void)frame;
    (void)msg;
    //20260325新增：WAPI_RECEIVE占位，后续填充业务逻辑
    PRINTF("SENSOR_DISPATCH: WAPI_RECEIVE\r\n");
}

static void sensor_dispatch_control_msg(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    switch (frame->msg_type)
    {
    case UART2_CONTROL_REQUEST:
        sensor_handle_control_request(frame, msg);
        break;
    case UART2_CONTROL_RESPONSE:
        sensor_handle_control_response(frame, msg);
        break;
    default:
        sensor_handle_unknown_message(frame, msg);
        break;
    }
}

static void sensor_dispatch_chat_msg(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    switch (frame->msg_type)
    {
    case UART2_CHAT_SEND:
        sensor_handle_chat_send(frame, msg);
        break;
    case UART2_CHAT_RECEIVE:
        sensor_handle_chat_receive(frame, msg);
        break;
    default:
        sensor_handle_unknown_message(frame, msg);
        break;
    }
}

static void sensor_dispatch_data_msg(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    switch (frame->msg_type)
    {
    case UART2_DATA_UPLOAD:
        sensor_handle_data_upload(frame, msg);
        break;
    case UART2_DATA_UPLOAD_EMG:
        sensor_handle_data_upload_emg(frame, msg);
        break;
    default:
        sensor_handle_unknown_message(frame, msg);
        break;
    }
}

static void sensor_dispatch_wapi_msg(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    switch (frame->msg_type)
    {
    case UART2_WAPI_SEND:
        sensor_handle_wapi_send(frame, msg);
        break;
    case UART2_WAPI_RECEIVE:
        sensor_handle_wapi_receive(frame, msg);
        break;
    default:
        sensor_handle_unknown_message(frame, msg);
        break;
    }
}

static void sensor_service_dispatch(const UART2_ProtoFrame *frame, const UART2_Message *msg)
{
    if ((frame == NULL) || (msg == NULL))
    {
        return;
    }

    switch (frame->service_type)
    {
    case UART2_CONTROL_SERVICE:
        sensor_dispatch_control_msg(frame, msg);
        break;
    case UART2_CHAT_SERVICE:
        sensor_dispatch_chat_msg(frame, msg);
        break;
    case UART2_DATA_SERVICE:
        sensor_dispatch_data_msg(frame, msg);
        break;
    case UART2_WAPI_SERVICE:
        sensor_dispatch_wapi_msg(frame, msg);
        break;
    default:
        sensor_handle_unknown_service(frame, msg);
        break;
    }
}

//20260326新增：DHT11采样后按DATA_UPLOAD协议构帧，经UART2发送到AP1
static void sensor_dht11_build_and_send_upload(uint8_t temp, uint8_t humi)
{
    uint8_t frame[UART2_MAX_PAYLOAD];
    uint8_t upload_msg_type;
    char payload_text[DHT11_TEXT_MAX_LEN];
    uint16_t text_len;
    uint16_t payload_len;
    uint16_t frame_len;

    //20260326新增：DHT11单位规范，温度=摄氏度(C)，湿度=相对湿度(%%RH)
    text_len = (uint16_t)snprintf(payload_text, sizeof(payload_text), "temp:%u°C,humi:%u%%RH", (unsigned)temp, (unsigned)humi);
    if (text_len >= sizeof(payload_text))
    {
        text_len = (uint16_t)(sizeof(payload_text) - 1);
    }

    payload_len = (uint16_t)(1 + text_len);
    frame_len = (uint16_t)(4 + payload_len);
    if (frame_len > sizeof(frame))
    {
        PRINTF("DHT11_UPLOAD_SKIP: frame too long=%u\r\n", (unsigned)frame_len);
        return;
    }

    frame[0] = UART2_FRAME_START;
    frame[1] = UART2_DATA_SERVICE;
    upload_msg_type = sensor_get_upload_msg_type(DHT11_SENSOR_ID_CHAR);
    frame[2] = upload_msg_type;
    frame[3] = (uint8_t)payload_len;
    frame[4] = (uint8_t)DHT11_SENSOR_ID_CHAR;
    memcpy(&frame[5], payload_text, text_len);

    //20260326新增：上传前打印原始帧HEX，便于与AP1侧串口日志对照
    sensor_trace_tx_frame_hex(frame, frame_len);
    Usart_SendString(USART2, frame, frame_len);

    PRINTF("DHT11_UPLOAD_OK: id=0x%02X msg_type=%u temp=%u humi=%u text=%s\r\n",
        (unsigned)frame[4],
        (unsigned)upload_msg_type,
        (unsigned)temp,
        (unsigned)humi,
        payload_text);
}

//20260326新增：周期采样DHT11并触发UART2上传
static uint8_t sensor_upload_gap_allow(uint32_t now_sec, uint32_t last_sec)
{
    if (last_sec == 0)
    {
        return 1;
    }

    //20260326新增：第一阶段最小上传间隔门限，避免短时间连续发送放大拥塞
    if ((now_sec - last_sec) < SENSOR_UPLOAD_MIN_GAP_SEC)
    {
        return 0;
    }

    return 1;
}

//20260326新增：周期采样DHT11并按最小间隔门限触发UART2上传
static void sensor_dht11_periodic_upload(uint32_t now_sec, uint32_t *last_upload_sec)
{
    uint8_t temp = 0;
    uint8_t humi = 0;

    if (dht11_read_data(&temp, &humi) != 0)
    {
        PRINTF("DHT11_READ_FAIL\r\n");
        return;
    }

    if ((last_upload_sec == NULL) || !sensor_upload_gap_allow(now_sec, *last_upload_sec))
    {
        PRINTF("DHT11_UPLOAD_SKIP_GAP: now=%lu last=%lu min=%u\r\n",
            (unsigned long)now_sec,
            (unsigned long)((last_upload_sec != NULL) ? *last_upload_sec : 0),
            (unsigned)SENSOR_UPLOAD_MIN_GAP_SEC);
        return;
    }

    sensor_dht11_build_and_send_upload(temp, humi);
    *last_upload_sec = now_sec;
}

//20260326新增：LSENS采样后按DATA_UPLOAD协议构帧，经UART2发送到AP1
static void sensor_lsens_build_and_send_upload(uint8_t light)
{
    uint8_t frame[UART2_MAX_PAYLOAD];
    uint8_t upload_msg_type;
    char payload_text[LSENS_TEXT_MAX_LEN];
    uint16_t text_len;
    uint16_t payload_len;
    uint16_t frame_len;

    //20260326新增：按确认格式上报光敏百分比文本，示例 light:85%
    text_len = (uint16_t)snprintf(payload_text, sizeof(payload_text), "light:%u%%", (unsigned)light);
    if (text_len >= sizeof(payload_text))
    {
        text_len = (uint16_t)(sizeof(payload_text) - 1);
    }

    payload_len = (uint16_t)(1 + text_len);
    frame_len = (uint16_t)(4 + payload_len);
    if (frame_len > sizeof(frame))
    {
        PRINTF("LSENS_UPLOAD_SKIP: frame too long=%u\r\n", (unsigned)frame_len);
        return;
    }

    frame[0] = UART2_FRAME_START;
    frame[1] = UART2_DATA_SERVICE;
    upload_msg_type = sensor_get_upload_msg_type(LSENS_SENSOR_ID_CHAR);
    frame[2] = upload_msg_type;
    frame[3] = (uint8_t)payload_len;
    frame[4] = (uint8_t)LSENS_SENSOR_ID_CHAR;
    memcpy(&frame[5], payload_text, text_len);

    //20260326新增：上传前打印原始帧HEX，便于与AP1侧串口日志对照
    sensor_trace_tx_frame_hex(frame, frame_len);
    Usart_SendString(USART2, frame, frame_len);

    PRINTF("LSENS_UPLOAD_OK: id=0x%02X msg_type=%u light=%u text=%s\r\n",
        (unsigned)frame[4],
        (unsigned)upload_msg_type,
        (unsigned)light,
        payload_text);
}

//20260326新增：周期采样LSENS并触发UART2上传
//20260326新增：周期采样LSENS并按最小间隔门限触发UART2上传
static void sensor_lsens_periodic_upload(uint32_t now_sec, uint32_t *last_upload_sec)
{
    uint8_t light = lsens_get_val();

    if ((last_upload_sec == NULL) || !sensor_upload_gap_allow(now_sec, *last_upload_sec))
    {
        PRINTF("LSENS_UPLOAD_SKIP_GAP: now=%lu last=%lu min=%u\r\n",
            (unsigned long)now_sec,
            (unsigned long)((last_upload_sec != NULL) ? *last_upload_sec : 0),
            (unsigned)SENSOR_UPLOAD_MIN_GAP_SEC);
        return;
    }

    sensor_lsens_build_and_send_upload(light);
    *last_upload_sec = now_sec;
}

static void uart2_parse_and_post_from_ring(void)
{
    uint16_t head;
    uint16_t tail;
    uint16_t avail;
    uint16_t copy_len;
    uint16_t first;
    uint16_t frame_start_offset;
    uint16_t frame_total_need;
    uint16_t frame_len;
    uint16_t frame_payload_len;
    uint16_t i;
    uint16_t data_len;
    uint8_t service_type;
    UART2_Message *msg;
    uint32_t primask;
    static uint8_t temp[UART2_RING_SIZE];

    primask = uart2_irq_lock();
    head = uart2_ring_head;
    tail = uart2_ring_tail;
    uart2_irq_unlock(primask);

    avail = uart2_ring_available(head, tail);
    if (avail == 0)
    {
        return;
    }

    //20260325新增：定位parser已进入且确实看到ring内有数据
    PRINTF("UART2_RING_AVAIL: head=%u tail=%u avail=%u\r\n",
        (unsigned)head,
        (unsigned)tail,
        (unsigned)avail);

    copy_len = avail;
    if (copy_len > (UART2_RING_SIZE - 1))
    {
        copy_len = UART2_RING_SIZE - 1;
    }

    if ((uint16_t)(tail + copy_len) <= UART2_RING_SIZE)
    {
        memcpy(temp, &uart2_ring_buf[tail], copy_len);
    }
    else
    {
        first = (uint16_t)(UART2_RING_SIZE - tail);
        memcpy(temp, &uart2_ring_buf[tail], first);
        memcpy(temp + first, &uart2_ring_buf[0], (uint16_t)(copy_len - first));
    }

    frame_start_offset = 0xFFFF;
    for (i = 0; i < copy_len; i++)
    {
        if (temp[i] == UART2_FRAME_START)
        {
            frame_start_offset = i;
            break;
        }
    }

    if (frame_start_offset == 0xFFFF)
    {
        //20260325新增：ring中无0xFF帧头，丢弃copy_len字节并继续等待后续数据
        PRINTF("UART2_PARSE_WAIT: no frame start in %u bytes\r\n", (unsigned)copy_len);
        primask = uart2_irq_lock();
        uart2_ring_tail = (uint16_t)((uart2_ring_tail + copy_len) % UART2_RING_SIZE);
        uart2_irq_unlock(primask);
        return;
    }

    if ((copy_len - frame_start_offset) < 4)
    {
        //20260325新增：仅有帧头但头部不足4字节，等待下一批数据补齐
        PRINTF("UART2_PARSE_WAIT: header incomplete copy_len=%u start=%u\r\n",
            (unsigned)copy_len,
            (unsigned)frame_start_offset);
        return;
    }

    service_type = temp[frame_start_offset + 1];
    if (service_type == UART2_WAPI_SERVICE)
    {
        data_len = (uint16_t)temp[frame_start_offset + 2] |
            ((uint16_t)temp[frame_start_offset + 3] << 8);
        if (data_len > UART2_WAPI_MAX_DATA_LEN)
        {
            primask = uart2_irq_lock();
            uart2_ring_tail = (uint16_t)((uart2_ring_tail + frame_start_offset + 1) % UART2_RING_SIZE);
            uart2_irq_unlock(primask);
            return;
        }
        frame_payload_len = (uint16_t)(data_len + UART2_WAPI_RESERVED_TOTAL);
    }
    else
    {
        frame_payload_len = temp[frame_start_offset + 3];
    }

    frame_len = (uint16_t)(4 + frame_payload_len);
    frame_total_need = (uint16_t)(frame_start_offset + frame_len);
    if (copy_len < frame_total_need)
    {
        //20260325新增：当前ring尚未攒齐完整帧，等待后续DMA搬运
        PRINTF("UART2_PARSE_WAIT: frame incomplete have=%u need=%u\r\n",
            (unsigned)copy_len,
            (unsigned)frame_total_need);
        return;
    }

    msg = uart2_message_alloc();
    if (msg == NULL)
    {
        //20260325新增：消息池耗尽时给出诊断，避免仅表现为“后续日志消失”
        PRINTF("UART2_ALLOC_FAIL: frame_need=%u\r\n", (unsigned)frame_total_need);
        primask = uart2_irq_lock();
        uart2_ring_tail = (uint16_t)((uart2_ring_tail + frame_total_need) % UART2_RING_SIZE);
        uart2_irq_unlock(primask);
        return;
    }

    if (frame_len > sizeof(msg->data))
    {
        uart2_message_free(msg);
        primask = uart2_irq_lock();
        uart2_ring_tail = (uint16_t)((uart2_ring_tail + frame_total_need) % UART2_RING_SIZE);
        uart2_irq_unlock(primask);
        return;
    }

    msg->sender[0] = 0xFF;
    msg->sender[1] = 0xFF;
    msg->sender[2] = 0x00;
    msg->len = frame_len;
    memcpy(msg->data, &temp[frame_start_offset], frame_len);

    //20260325新增：UART1打印接收到的原始HEX帧，末尾换行
    uart1_print_hex_frame("RX_FRAME_HEX", msg->data, msg->len);

    //20260325新增：对齐AP1机理，使用PROCESS_EVENT_POLL + data指针投递；投递失败立即释放避免泄漏
    if (process_post(&sensor_uart2_datatrans_process, PROCESS_EVENT_POLL, msg) != PROCESS_ERR_OK)
    {
        PRINTF("UART2_POST_FAIL: drop frame_len=%u\r\n", (unsigned)msg->len);
        uart2_message_free(msg);
    }

    primask = uart2_irq_lock();
    uart2_ring_tail = (uint16_t)((uart2_ring_tail + frame_total_need) % UART2_RING_SIZE);
    uart2_irq_unlock(primask);
}

PROCESS_THREAD(sensor_uart2_parser_process, ev, data)
{
    uint16_t tail_before;
    uint32_t primask;
    (void)data;
    PROCESS_BEGIN();

    //20260325新增：确认parser进程已被process_start成功启动
    PRINTF("UART2_PARSER_READY\r\n");

    while (1)
    {
        PROCESS_WAIT_EVENT();
        if (ev == PROCESS_EVENT_POLL)
        {
            //20260325新增：确认parser收到poll唤醒
            PRINTF("UART2_PARSER_POLL\r\n");
            while (1)
            {
                primask = uart2_irq_lock();
                tail_before = uart2_ring_tail;
                uart2_irq_unlock(primask);

                uart2_parse_and_post_from_ring();

                primask = uart2_irq_lock();
                if (tail_before == uart2_ring_tail)
                {
                    uart2_irq_unlock(primask);
                    break;
                }
                uart2_irq_unlock(primask);
            }
        }
    }

    PROCESS_END();
}

PROCESS_THREAD(sensor_uart2_datatrans_process, ev, data)
{
    UART2_Message *msg;
    UART2_ProtoFrame frame;
    static struct etimer dht11_upload_et;
    static struct etimer lsens_upload_et;
    static struct etimer dht11_init_boot_et;
    static uint8_t dht11_init_retry_cnt;
    static uint32_t dht11_last_upload_sec;
    static uint32_t lsens_last_upload_sec;
    uint32_t now_sec;
    uint8_t timer_handled;

    PROCESS_BEGIN();

    //20260325新增：确认datatrans进程已被process_start成功启动
    PRINTF("UART2_DATATRANS_READY\r\n");

    g_dht11_upload_et_ptr = &dht11_upload_et;
    g_lsens_upload_et_ptr = &lsens_upload_et;
    g_dht11_mode = SENSOR_CTRL_MODE_NORMAL;
    g_lsens_mode = SENSOR_CTRL_MODE_NORMAL;
    g_normal_group_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
    g_dht11_emg_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
    g_lsens_emg_interval_sec = LSENS_UPLOAD_INTERVAL_SEC;
    g_dht11_upload_interval_sec = DHT11_UPLOAD_INTERVAL_SEC;
    g_lsens_upload_interval_sec = LSENS_UPLOAD_INTERVAL_SEC;

    //20260326新增：LSENS在进程启动阶段初始化一次，周期任务中仅采样不重配
    lsens_init();
    g_lsens_ready = 1;
    dht11_last_upload_sec = 0;
    lsens_last_upload_sec = 0;
    //20260326新增：LSENS首发固定错相12秒，降低双传感器同秒入网的突发概率
    etimer_set(&lsens_upload_et, CLOCK_SECOND * SENSOR_UPLOAD_PHASE_SHIFT_SEC);

    //20260326新增：仅在上电阶段做有限时间重试，超时后不再尝试
    g_dht11_ready = 0;
    for (dht11_init_retry_cnt = 0; dht11_init_retry_cnt < DHT11_INIT_RETRY_MAX_COUNT; dht11_init_retry_cnt++)
    {
        if (dht11_init() == 0)
        {
            g_dht11_ready = 1;
            PRINTF("DHT11_INIT_OK: attempt=%u\r\n", (unsigned)(dht11_init_retry_cnt + 1));
            break;
        }

        PRINTF("DHT11_INIT_RETRY_FAIL: %u/%u\r\n",
            (unsigned)(dht11_init_retry_cnt + 1),
            (unsigned)DHT11_INIT_RETRY_MAX_COUNT);

        etimer_set(&dht11_init_boot_et, (CLOCK_SECOND * DHT11_INIT_RETRY_INTERVAL_MS) / 1000);
        PROCESS_WAIT_EVENT_UNTIL((ev == PROCESS_EVENT_TIMER) && etimer_expired(&dht11_init_boot_et));
    }

    if (g_dht11_ready)
    {
        etimer_set(&dht11_upload_et, CLOCK_SECOND * g_dht11_upload_interval_sec);
    }
    else
    {
        PRINTF("DHT11_INIT_FINAL_FAIL: upload disabled\r\n");
    }

    while (1)
    {
        PROCESS_WAIT_EVENT();

        timer_handled = 0;
        if ((ev == PROCESS_EVENT_TIMER) && g_dht11_ready && etimer_expired(&dht11_upload_et))
        {
            //20260326新增：第一阶段改为30秒上传周期，事件触发后再走最小间隔门限
            PRINTF("DHT11_UPLOAD_TIMER_TRIG\r\n");
            now_sec = (uint32_t)clock_seconds();
            sensor_dht11_periodic_upload(now_sec, &dht11_last_upload_sec);
            etimer_reset(&dht11_upload_et);
            timer_handled = 1;
        }

        if ((ev == PROCESS_EVENT_TIMER) && g_lsens_ready && etimer_expired(&lsens_upload_et))
        {
            //20260326新增：第一阶段改为30秒上传周期，事件触发后再走最小间隔门限
            PRINTF("LSENS_UPLOAD_TIMER_TRIG\r\n");
            now_sec = (uint32_t)clock_seconds();
            sensor_lsens_periodic_upload(now_sec, &lsens_last_upload_sec);
            etimer_reset(&lsens_upload_et);
            timer_handled = 1;
        }

        if (timer_handled)
        {
            continue;
        }

        if (ev != PROCESS_EVENT_POLL)
        {
            continue;
        }
        if (data == NULL)
        {
            //20260325新增：兼容真实process_poll触发的空POLL事件，直接忽略
            continue;
        }

        msg = (UART2_Message *)data;
        memset(&frame, 0, sizeof(frame));
        if (uart2_proto_parse(msg, &frame) != 0)
        {
            //20260325新增：打印解析结果，确认service/msg分发链路已进入
            PRINTF("UART2_PARSE_OK: service=%u msg=%u payload_len=%u frame_len=%u\r\n",
                (unsigned)frame.service_type,
                (unsigned)frame.msg_type,
                (unsigned)frame.len,
                (unsigned)msg->len);
            sensor_service_dispatch(&frame, msg);
            uart2_proto_frame_free(&frame);
        }
        else
        {
            //20260325新增：解析失败诊断信息
            PRINTF("UART2_PARSE_FAIL: frame_len=%u first_byte=%02X\r\n",
                (unsigned)msg->len,
                (unsigned)(msg->len ? msg->data[0] : 0));
        }
        uart2_message_free(msg);
    }

    PROCESS_END();
}
