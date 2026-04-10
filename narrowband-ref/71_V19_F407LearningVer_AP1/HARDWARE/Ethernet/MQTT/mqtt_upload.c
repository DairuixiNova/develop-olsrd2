#include "mqtt_upload.h"

#include <clock.h>
#include <stdio.h>
#include <string.h>

#include "mqtt.h"
#include "modbus.h"
#include "tcp.h"
#include "socket.h"
#include "w5500_conf.h"

#define MQTT_UPLOAD_DEFAULT_TOPIC ROOT_MQTT_COLLECT_TOPIC
#define MQTT_UPLOAD_LOCAL_PORT 1883
#define MQTT_UPLOAD_KEEPALIVE 60
#define MQTT_UPLOAD_CONNECT_BACKOFF_S 5U
#define MQTT_UPLOAD_PING_INTERVAL_S (MQTT_UPLOAD_KEEPALIVE / 2U)
#define MQTT_CONTROL_SUB_TOPIC_MAX_LEN 40U
#define MQTT_CONTROL_REQ_TIMEOUT_S 8U
#define MQTT_CONTROL_MAX_RETRY 2U
#define MQTT_CONTROL_TX_QUEUE_DEPTH 8U
#define MQTT_CONTROL_PENDING_DEPTH 8U
#define MQTT_CONTROL_DONE_CACHE_DEPTH 16U
#define MQTT_CONTROL_DONE_HOLD_S 120U
#define MQTT_CONTROL_MIN_RATE_SEC 30U
#define MQTT_CONTROL_MAX_RATE_SEC 3600U

#define MQTT_CTRL_CMD_SET_RATE 1U
#define MQTT_CTRL_CMD_SET_MODE 2U
#define MQTT_CTRL_MODE_NORMAL 0U
#define MQTT_CTRL_MODE_EMG 1U
#define MQTT_CTRL_STAGE_QUEUED 0U
#define MQTT_CTRL_STAGE_DUPLICATE 1U
#define MQTT_CTRL_STAGE_INVALID 2U
#define MQTT_CTRL_STAGE_QUEUE_FULL 3U

typedef struct
{
    uint8_t used;
    mqtt_control_request_t req;
    uint8_t retry_count;
    uint32_t deadline_sec;
} mqtt_control_pending_t;

typedef struct
{
    uint8_t used;
    linkaddr_t edge_addr;
    uint16_t req_id;
    uint32_t done_sec;
} mqtt_control_done_t;

static MQTT_Client g_mqtt_client;
static char g_mqtt_topic[64] = MQTT_UPLOAD_DEFAULT_TOPIC;
static uint8_t g_mqtt_inited = 0;
static uint8_t g_mqtt_connected = 0;
static uint8_t g_mqtt_subscribed = 0;
static uint32_t g_mqtt_next_connect_sec = 0U;
static uint32_t g_mqtt_last_activity_sec = 0xFFFFFFFFUL;
static char g_mqtt_control_sub_topic[MQTT_CONTROL_SUB_TOPIC_MAX_LEN] = "";

static mqtt_control_request_t g_ctrl_tx_q[MQTT_CONTROL_TX_QUEUE_DEPTH];
static uint8_t g_ctrl_tx_head = 0U;
static uint8_t g_ctrl_tx_tail = 0U;
static uint8_t g_ctrl_tx_count = 0U;
static mqtt_control_pending_t g_ctrl_pending[MQTT_CONTROL_PENDING_DEPTH];
static mqtt_control_done_t g_ctrl_done[MQTT_CONTROL_DONE_CACHE_DEPTH];
static uint8_t g_ctrl_done_write = 0U;

//20260408新增：前向声明，避免先调用后定义触发隐式声明与签名冲突
static uint8_t mqtt_upload_ensure_connected(void);
//20260409新增：控制订阅主题改为sensor/control/<region>精确主题
static void mqtt_upload_refresh_control_sub_topic(void);

static uint8_t mqtt_ctrl_sensor_id_valid(uint8_t sensor_id)
{
    if ((sensor_id >= '0') && (sensor_id <= '9'))
    {
        return 1U;
    }
    if (sensor_id == (uint8_t)'*')
    {
        return 1U;
    }
    return 0U;
}

static uint8_t mqtt_ctrl_req_sane(const mqtt_control_request_t *req)
{
    if (req == NULL)
    {
        return 0U;
    }
    if (req->edge_addr.u16 == 0U)
    {
        return 0U;
    }
    if (req->req_id == 0U)
    {
        return 0U;
    }
    if (!mqtt_ctrl_sensor_id_valid(req->sensor_id))
    {
        return 0U;
    }

    if (req->cmd == MQTT_CTRL_CMD_SET_RATE)
    {
        if ((req->rate_sec < MQTT_CONTROL_MIN_RATE_SEC) || (req->rate_sec > MQTT_CONTROL_MAX_RATE_SEC))
        {
            return 0U;
        }
        return 1U;
    }

    if (req->cmd == MQTT_CTRL_CMD_SET_MODE)
    {
        if ((req->rate_sec == MQTT_CTRL_MODE_NORMAL) || (req->rate_sec == MQTT_CTRL_MODE_EMG))
        {
            return 1U;
        }
        return 0U;
    }

    return 0U;
}

static const char *mqtt_ctrl_cmd_to_string(uint8_t cmd)
{
    if (cmd == MQTT_CTRL_CMD_SET_RATE)
    {
        return "set_rate";
    }

    if (cmd == MQTT_CTRL_CMD_SET_MODE)
    {
        return "set_mode";
    }

    return "unknown";
}

static uint8_t mqtt_ctrl_cmd_valid(uint8_t cmd)
{
    if ((cmd == MQTT_CTRL_CMD_SET_RATE) || (cmd == MQTT_CTRL_CMD_SET_MODE))
    {
        return 1U;
    }

    return 0U;
}

static uint8_t mqtt_upload_retry_window_open(uint32_t now, uint32_t target)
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
        //20260407新增：处理clock_seconds回绕，避免连接退避长期锁死
        return 1U;
    }

    return 0U;
}

static uint8_t mqtt_upload_time_due(uint32_t now, uint32_t target)
{
    return mqtt_upload_retry_window_open(now, target);
}

static uint8_t mqtt_ctrl_done_is_expired(uint32_t now, uint32_t done_sec)
{
    uint32_t expire_sec;

    expire_sec = done_sec + MQTT_CONTROL_DONE_HOLD_S;
    return mqtt_upload_time_due(now, expire_sec);
}

static void mqtt_ctrl_done_cleanup(uint32_t now)
{
    uint8_t i;

    for (i = 0U; i < MQTT_CONTROL_DONE_CACHE_DEPTH; i++)
    {
        if ((g_ctrl_done[i].used != 0U) && mqtt_ctrl_done_is_expired(now, g_ctrl_done[i].done_sec))
        {
            memset(&g_ctrl_done[i], 0, sizeof(g_ctrl_done[i]));
        }
    }
}

static uint8_t mqtt_ctrl_done_exists(const linkaddr_t *edge_addr, uint16_t req_id, uint32_t now)
{
    uint8_t i;

    if ((edge_addr == NULL) || (req_id == 0U))
    {
        return 0U;
    }

    mqtt_ctrl_done_cleanup(now);
    for (i = 0U; i < MQTT_CONTROL_DONE_CACHE_DEPTH; i++)
    {
        if ((g_ctrl_done[i].used != 0U) &&
            (g_ctrl_done[i].req_id == req_id) &&
            (g_ctrl_done[i].edge_addr.u16 == edge_addr->u16))
        {
            return 1U;
        }
    }

    return 0U;
}

static void mqtt_ctrl_done_record(const linkaddr_t *edge_addr, uint16_t req_id, uint32_t now)
{
    uint8_t i;
    mqtt_control_done_t *slot;

    if ((edge_addr == NULL) || (req_id == 0U))
    {
        return;
    }

    for (i = 0U; i < MQTT_CONTROL_DONE_CACHE_DEPTH; i++)
    {
        if ((g_ctrl_done[i].used != 0U) &&
            (g_ctrl_done[i].req_id == req_id) &&
            (g_ctrl_done[i].edge_addr.u16 == edge_addr->u16))
        {
            g_ctrl_done[i].done_sec = now;
            return;
        }
    }

    for (i = 0U; i < MQTT_CONTROL_DONE_CACHE_DEPTH; i++)
    {
        if (g_ctrl_done[i].used == 0U)
        {
            slot = &g_ctrl_done[i];
            slot->used = 1U;
            slot->edge_addr = *edge_addr;
            slot->req_id = req_id;
            slot->done_sec = now;
            return;
        }
    }

    slot = &g_ctrl_done[g_ctrl_done_write];
    slot->used = 1U;
    slot->edge_addr = *edge_addr;
    slot->req_id = req_id;
    slot->done_sec = now;
    g_ctrl_done_write = (uint8_t)((g_ctrl_done_write + 1U) % MQTT_CONTROL_DONE_CACHE_DEPTH);
}

static void mqtt_upload_mark_disconnected(uint32_t now)
{
    g_mqtt_connected = 0;
    g_mqtt_subscribed = 0;
    g_mqtt_next_connect_sec = now + MQTT_UPLOAD_CONNECT_BACKOFF_S;
}

static void mqtt_upload_refresh_control_sub_topic(void)
{
    int n;

    n = snprintf(g_mqtt_control_sub_topic,
                 sizeof(g_mqtt_control_sub_topic),
                 "%s%u",
                 ROOT_MQTT_CONTROL_TOPIC_PREFIX,
                 (unsigned)ROOT_MQTT_REGION);
    if ((n <= 0) || ((size_t)n >= sizeof(g_mqtt_control_sub_topic)))
    {
        //20260409新增：异常时回退固定区域主题，确保控制订阅可用
        strncpy(g_mqtt_control_sub_topic,
                ROOT_MQTT_CONTROL_TOPIC_PREFIX "1",
                sizeof(g_mqtt_control_sub_topic) - 1U);
        g_mqtt_control_sub_topic[sizeof(g_mqtt_control_sub_topic) - 1U] = '\0';
    }
}

static uint8_t mqtt_ctrl_topic_byte_value(char ch, uint8_t *out)
{
    if ((ch >= '0') && (ch <= '9'))
    {
        *out = (uint8_t)(ch - '0');
        return 1U;
    }
    if ((ch >= 'a') && (ch <= 'f'))
    {
        *out = (uint8_t)(10 + ch - 'a');
        return 1U;
    }
    if ((ch >= 'A') && (ch <= 'F'))
    {
        *out = (uint8_t)(10 + ch - 'A');
        return 1U;
    }
    return 0U;
}

static uint8_t mqtt_ctrl_parse_hex_byte(const char *text, uint16_t len, uint8_t *out)
{
    uint8_t n0;
    uint8_t n1;

    if ((text == NULL) || (out == NULL) || (len == 0U) || (len > 2U))
    {
        return 0U;
    }

    if (len == 1U)
    {
        if (!mqtt_ctrl_topic_byte_value(text[0], &n0))
        {
            return 0U;
        }
        *out = n0;
        return 1U;
    }

    if (!mqtt_ctrl_topic_byte_value(text[0], &n0) || !mqtt_ctrl_topic_byte_value(text[1], &n1))
    {
        return 0U;
    }

    *out = (uint8_t)((n0 << 4) | n1);
    return 1U;
}

static uint8_t mqtt_ctrl_parse_dec_byte(const char *text, uint16_t len, uint8_t *out)
{
    uint16_t i;
    uint16_t value;

    if ((text == NULL) || (out == NULL) || (len == 0U) || (len > 3U))
    {
        return 0U;
    }

    value = 0U;
    for (i = 0U; i < len; i++)
    {
        if ((text[i] < '0') || (text[i] > '9'))
        {
            return 0U;
        }
        value = (uint16_t)(value * 10U + (uint16_t)(text[i] - '0'));
        if (value > 255U)
        {
            return 0U;
        }
    }

    *out = (uint8_t)value;
    return 1U;
}

static uint8_t mqtt_ctrl_token_has_hex_marker(const char *text, uint16_t len)
{
    uint16_t i;

    if ((text == NULL) || (len == 0U))
    {
        return 0U;
    }

    if ((len >= 2U) && (text[0] == '0') && ((text[1] == 'x') || (text[1] == 'X')))
    {
        return 1U;
    }

    for (i = 0U; i < len; i++)
    {
        if (((text[i] >= 'a') && (text[i] <= 'f')) || ((text[i] >= 'A') && (text[i] <= 'F')))
        {
            return 1U;
        }
    }

    return 0U;
}

static const char *mqtt_ctrl_skip_blank(const char *p)
{
    while ((p != NULL) && ((*p == ' ') || (*p == '\t') || (*p == '\r') || (*p == '\n')))
    {
        p++;
    }
    return p;
}

static const char *mqtt_ctrl_find_json_value(const char *json, const char *key)
{
    char key_buf[40];
    char *key_pos;
    char *colon;

    if ((json == NULL) || (key == NULL))
    {
        return NULL;
    }

    snprintf(key_buf, sizeof(key_buf), "\"%s\"", key);
    key_pos = strstr((char *)json, key_buf);
    if (key_pos == NULL)
    {
        key_pos = strstr((char *)json, key);
        if (key_pos == NULL)
        {
            return NULL;
        }
    }

    colon = strchr(key_pos, ':');
    if (colon == NULL)
    {
        return NULL;
    }
    return mqtt_ctrl_skip_blank(colon + 1);
}

static uint8_t mqtt_ctrl_parse_json_u16(const char *json, const char *key, uint16_t *out_val)
{
    const char *p;
    uint32_t value;
    uint8_t got_digit;

    if ((json == NULL) || (key == NULL) || (out_val == NULL))
    {
        return 0U;
    }

    p = mqtt_ctrl_find_json_value(json, key);
    if (p == NULL)
    {
        return 0U;
    }

    if (*p == '"')
    {
        p++;
    }

    value = 0U;
    got_digit = 0U;
    while ((*p >= '0') && (*p <= '9'))
    {
        value = (value * 10U) + (uint32_t)(*p - '0');
        got_digit = 1U;
        if (value > 65535U)
        {
            return 0U;
        }
        p++;
    }

    if (!got_digit)
    {
        return 0U;
    }

    *out_val = (uint16_t)value;
    return 1U;
}

static uint8_t mqtt_ctrl_parse_json_sensor_id(const char *json, uint8_t *sensor_id)
{
    const char *p;
    uint16_t id_num;

    if ((json == NULL) || (sensor_id == NULL))
    {
        return 0U;
    }

    p = mqtt_ctrl_find_json_value(json, "sensor_id");
    if (p == NULL)
    {
        return 0U;
    }

    if (*p == '"')
    {
        p++;
        if (*p == '*')
        {
            //20260408新增：支持整边缘节点粒度，"sensor_id":"*"
            *sensor_id = (uint8_t)'*';
            return 1U;
        }
        if ((*p >= '0') && (*p <= '9'))
        {
            *sensor_id = (uint8_t)(*p);
            return 1U;
        }
        return 0U;
    }

    if (!mqtt_ctrl_parse_json_u16(json, "sensor_id", &id_num))
    {
        return 0U;
    }

    if (id_num == 255U)
    {
        //20260408新增：兼容数值写法 sensor_id=255 表示整边缘节点
        *sensor_id = (uint8_t)'*';
        return 1U;
    }

    if (id_num > 9U)
    {
        return 0U;
    }
    *sensor_id = (uint8_t)('0' + id_num);
    return 1U;
}

static uint8_t mqtt_ctrl_parse_json_cmd(const char *json, uint8_t *cmd_out)
{
    const char *p;
    char token[20];
    uint8_t i;
    char ch;

    if ((json == NULL) || (cmd_out == NULL))
    {
        return 0U;
    }

    p = mqtt_ctrl_find_json_value(json, "cmd");
    if (p == NULL)
    {
        return 0U;
    }

    if (*p == '"')
    {
        p++;
    }

    i = 0U;
    while ((*p != '\0') && (*p != '"') && (*p != ',') && (*p != '}') && (i < (sizeof(token) - 1U)))
    {
        ch = *p;
        if ((ch >= 'A') && (ch <= 'Z'))
        {
            ch = (char)(ch - 'A' + 'a');
        }
        token[i++] = ch;
        p++;
    }
    token[i] = '\0';

    if (strcmp(token, "set_rate") == 0)
    {
        *cmd_out = MQTT_CTRL_CMD_SET_RATE;
        return 1U;
    }

    if (strcmp(token, "set_mode") == 0)
    {
        *cmd_out = MQTT_CTRL_CMD_SET_MODE;
        return 1U;
    }

    return 0U;
}

static uint8_t mqtt_ctrl_parse_json_mode(const char *json, uint16_t *mode_out)
{
    const char *p;
    uint16_t mode_num;

    if ((json == NULL) || (mode_out == NULL))
    {
        return 0U;
    }

    p = mqtt_ctrl_find_json_value(json, "mode");
    if (p == NULL)
    {
        return 0U;
    }

    if (*p == '"')
    {
        p++;
        if (((p[0] == 'e') || (p[0] == 'E')) &&
            ((p[1] == 'm') || (p[1] == 'M')) &&
            ((p[2] == 'g') || (p[2] == 'G')))
        {
            *mode_out = MQTT_CTRL_MODE_EMG;
            return 1U;
        }

        if (((p[0] == 'n') || (p[0] == 'N')) &&
            ((p[1] == 'o') || (p[1] == 'O')) &&
            ((p[2] == 'r') || (p[2] == 'R')) &&
            ((p[3] == 'm') || (p[3] == 'M')) &&
            ((p[4] == 'a') || (p[4] == 'A')) &&
            ((p[5] == 'l') || (p[5] == 'L')))
        {
            *mode_out = MQTT_CTRL_MODE_NORMAL;
            return 1U;
        }

        return 0U;
    }

    if (!mqtt_ctrl_parse_json_u16(json, "mode", &mode_num))
    {
        return 0U;
    }

    if ((mode_num == MQTT_CTRL_MODE_NORMAL) || (mode_num == MQTT_CTRL_MODE_EMG))
    {
        *mode_out = mode_num;
        return 1U;
    }

    return 0U;
}

static uint8_t mqtt_ctrl_parse_node_addr_text(const char *text, uint16_t text_len, linkaddr_t *edge_addr)
{
    const char *token_a;
    const char *token_b;
    uint16_t token_a_len;
    uint16_t token_b_len;
    uint16_t i;
    int split = -1;
    uint8_t b0;
    uint8_t b1;
    uint8_t parse_hex;

    if ((text == NULL) || (edge_addr == NULL) || (text_len == 0U))
    {
        return 0U;
    }

    for (i = 0U; i < text_len; i++)
    {
        if ((text[i] == '.') || (text[i] == '_') || (text[i] == '-'))
        {
            split = (int)i;
            break;
        }
    }

    if ((split <= 0) || (split >= (int)text_len - 1))
    {
        return 0U;
    }

    token_a = text;
    token_b = text + split + 1;
    token_a_len = (uint16_t)split;
    token_b_len = (uint16_t)(text_len - split - 1);

    parse_hex = 0U;
    if (mqtt_ctrl_token_has_hex_marker(token_a, token_a_len) ||
        mqtt_ctrl_token_has_hex_marker(token_b, token_b_len))
    {
        //20260408新增：兼容旧链路十六进制地址写法（如 1B.30）
        parse_hex = 1U;
    }

    if (parse_hex)
    {
        if (!mqtt_ctrl_parse_hex_byte(token_a, token_a_len, &b0) ||
            !mqtt_ctrl_parse_hex_byte(token_b, token_b_len, &b1))
        {
            return 0U;
        }
    }
    else
    {
        //20260409新增：payload.node_addr优先使用十进制点分（如 200.48）
        if (!mqtt_ctrl_parse_dec_byte(token_a, token_a_len, &b0) ||
            !mqtt_ctrl_parse_dec_byte(token_b, token_b_len, &b1))
        {
            return 0U;
        }
    }

    edge_addr->u8[0] = b0;
    edge_addr->u8[1] = b1;

    return 1U;
}

static uint8_t mqtt_ctrl_parse_json_node_addr(const char *json, linkaddr_t *edge_addr)
{
    const char *p;
    const char *end;
    uint16_t text_len;

    if ((json == NULL) || (edge_addr == NULL))
    {
        return 0U;
    }

    p = mqtt_ctrl_find_json_value(json, "node_addr");
    if (p == NULL)
    {
        return 0U;
    }

    if (*p == '"')
    {
        p++;
        end = strchr(p, '"');
        if ((end == NULL) || (end == p))
        {
            return 0U;
        }
        text_len = (uint16_t)(end - p);
        return mqtt_ctrl_parse_node_addr_text(p, text_len, edge_addr);
    }

    end = p;
    while ((*end != '\0') && (*end != ',') && (*end != '}') &&
           (*end != ' ') && (*end != '\t') && (*end != '\r') && (*end != '\n'))
    {
        end++;
    }

    if (end == p)
    {
        return 0U;
    }

    text_len = (uint16_t)(end - p);
    return mqtt_ctrl_parse_node_addr_text(p, text_len, edge_addr);
}

static uint8_t mqtt_ctrl_match_topic_region(const char *topic)
{
    size_t topic_len;
    size_t prefix_len;
    const char *region;
    uint16_t region_len;
    uint8_t region_value;

    if (topic == NULL)
    {
        return 0U;
    }

    topic_len = strlen(topic);
    prefix_len = strlen(ROOT_MQTT_CONTROL_TOPIC_PREFIX);
    if (topic_len <= prefix_len)
    {
        return 0U;
    }

    if (strncmp(topic, ROOT_MQTT_CONTROL_TOPIC_PREFIX, prefix_len) != 0)
    {
        return 0U;
    }

    region = topic + prefix_len;
    region_len = (uint16_t)strlen(region);
    if ((region_len == 0U) || (region_len > 3U))
    {
        return 0U;
    }

    if (!mqtt_ctrl_parse_dec_byte(region, region_len, &region_value))
    {
        return 0U;
    }

    if (region_value != (uint8_t)ROOT_MQTT_REGION)
    {
        //20260409新增：控制下行仅接收本区域精确主题
        return 0U;
    }

    return 1U;
}

static uint8_t mqtt_ctrl_tx_queue_push(const mqtt_control_request_t *req)
{
    if ((req == NULL) || (g_ctrl_tx_count >= MQTT_CONTROL_TX_QUEUE_DEPTH))
    {
        return 0U;
    }

    g_ctrl_tx_q[g_ctrl_tx_head] = *req;
    g_ctrl_tx_head = (uint8_t)((g_ctrl_tx_head + 1U) % MQTT_CONTROL_TX_QUEUE_DEPTH);
    g_ctrl_tx_count++;
    return 1U;
}

static uint8_t mqtt_ctrl_tx_queue_pop(mqtt_control_request_t *req)
{
    if ((req == NULL) || (g_ctrl_tx_count == 0U))
    {
        return 0U;
    }

    *req = g_ctrl_tx_q[g_ctrl_tx_tail];
    g_ctrl_tx_tail = (uint8_t)((g_ctrl_tx_tail + 1U) % MQTT_CONTROL_TX_QUEUE_DEPTH);
    g_ctrl_tx_count--;
    return 1U;
}

static int mqtt_ctrl_find_pending(const linkaddr_t *edge_addr, uint16_t req_id)
{
    uint8_t i;

    if (edge_addr == NULL)
    {
        return -1;
    }

    for (i = 0U; i < MQTT_CONTROL_PENDING_DEPTH; i++)
    {
        if ((g_ctrl_pending[i].used != 0U) &&
            (g_ctrl_pending[i].req.req_id == req_id) &&
            (g_ctrl_pending[i].req.edge_addr.u16 == edge_addr->u16))
        {
            return (int)i;
        }
    }
    return -1;
}

static int mqtt_ctrl_alloc_pending(void)
{
    uint8_t i;

    for (i = 0U; i < MQTT_CONTROL_PENDING_DEPTH; i++)
    {
        if (g_ctrl_pending[i].used == 0U)
        {
            g_ctrl_pending[i].used = 1U;
            g_ctrl_pending[i].retry_count = 0U;
            g_ctrl_pending[i].deadline_sec = 0U;
            memset(&g_ctrl_pending[i].req, 0, sizeof(g_ctrl_pending[i].req));
            return (int)i;
        }
    }
    return -1;
}

static void mqtt_ctrl_clear_pending(uint8_t index)
{
    if (index >= MQTT_CONTROL_PENDING_DEPTH)
    {
        return;
    }
    memset(&g_ctrl_pending[index], 0, sizeof(g_ctrl_pending[index]));
}

static int mqtt_upload_ensure_subscribed(void)
{
    if (g_mqtt_subscribed)
    {
        return 1;
    }

    if (g_mqtt_control_sub_topic[0] == '\0')
    {
        mqtt_upload_refresh_control_sub_topic();
    }

    mqtt_clear_subscriptions(&g_mqtt_client);
    if (mqtt_add_subscription(&g_mqtt_client, g_mqtt_control_sub_topic, 1) != 0)
    {
        return 0;
    }

    if (mqtt_subreq(&g_mqtt_client) != 0)
    {
        mqtt_upload_mark_disconnected((uint32_t)clock_seconds());
        return 0;
    }

    g_mqtt_subscribed = 1;
    return 1;
}

static int mqtt_upload_publish_control_ack(const mqtt_control_request_t *req,
                                           const char *status,
                                           uint8_t result_code,
                                           uint8_t retry,
                                           uint16_t applied_value,
                                           const char *msg)
{
    char topic[64];
    char payload[240];
    const char *cmd_name;
    int payload_len;
    uint32_t now;

    if ((req == NULL) || (status == NULL) || (msg == NULL))
    {
        return -1;
    }

    if (!mqtt_upload_ensure_connected())
    {
        return -2;
    }

    if (!mqtt_upload_ensure_subscribed())
    {
        return -3;
    }

    strncpy(topic, ROOT_MQTT_ACK_TOPIC, sizeof(topic) - 1U);
    topic[sizeof(topic) - 1U] = '\0';

    cmd_name = mqtt_ctrl_cmd_to_string(req->cmd);

    if (req->cmd == MQTT_CTRL_CMD_SET_MODE)
    {
        payload_len = snprintf(payload,
                               sizeof(payload),
                               "{\"region\":%u,\"node_addr\":\"%u.%u\",\"req_id\":%u,\"sensor_id\":\"%c\",\"cmd\":\"%s\",\"status\":\"%s\",\"retry\":%u,\"code\":%u,\"mode\":%u,\"msg\":\"%s\"}",
                               (unsigned)ROOT_MQTT_REGION,
                               (unsigned)req->edge_addr.u8[0],
                               (unsigned)req->edge_addr.u8[1],
                               (unsigned)req->req_id,
                               (char)req->sensor_id,
                               cmd_name,
                               status,
                               (unsigned)retry,
                               (unsigned)result_code,
                               (unsigned)applied_value,
                               msg);
    }
    else
    {
        payload_len = snprintf(payload,
                               sizeof(payload),
                               "{\"region\":%u,\"node_addr\":\"%u.%u\",\"req_id\":%u,\"sensor_id\":\"%c\",\"cmd\":\"%s\",\"status\":\"%s\",\"retry\":%u,\"code\":%u,\"rate_sec\":%u,\"msg\":\"%s\"}",
                               (unsigned)ROOT_MQTT_REGION,
                               (unsigned)req->edge_addr.u8[0],
                               (unsigned)req->edge_addr.u8[1],
                               (unsigned)req->req_id,
                               (char)req->sensor_id,
                               cmd_name,
                               status,
                               (unsigned)retry,
                               (unsigned)result_code,
                               (unsigned)applied_value,
                               msg);
    }
    if (payload_len <= 0)
    {
        return -4;
    }
    if ((size_t)payload_len >= sizeof(payload))
    {
        payload_len = (int)(sizeof(payload) - 1);
    }

    if (mqtt_publish(&g_mqtt_client, topic, (const uint8_t *)payload, (uint16_t)payload_len, 1, 0) != 0)
    {
        now = (uint32_t)clock_seconds();
        mqtt_upload_mark_disconnected(now);
        return -5;
    }

    g_mqtt_last_activity_sec = (uint32_t)clock_seconds();
    return 0;
}

static void mqtt_upload_handle_control_publish(const MQTT_RecvPublish *publish)
{
    char payload_text[280];
    uint16_t payload_len;
    mqtt_control_request_t req;
    uint16_t req_id;
    uint16_t value_u16;
    int slot;
    uint32_t now;

    if (publish == NULL)
    {
        return;
    }

    //20260408新增：仅处理JSON命令，避免脏数据/二进制数据被宽松解析为控制请求
    if ((publish->payload == NULL) || (publish->payload_length < 2U) ||
        (publish->payload[0] != '{') ||
        (publish->payload[publish->payload_length - 1U] != '}'))
    {
        return;
    }

    memset(&req, 0, sizeof(req));
    if (!mqtt_ctrl_match_topic_region(publish->topic))
    {
        return;
    }

    payload_len = (uint16_t)publish->payload_length;
    if (payload_len >= (uint16_t)sizeof(payload_text))
    {
        payload_len = (uint16_t)(sizeof(payload_text) - 1U);
    }
    memcpy(payload_text, publish->payload, payload_len);
    payload_text[payload_len] = '\0';

    if (!mqtt_ctrl_parse_json_node_addr(payload_text, &req.edge_addr) || (req.edge_addr.u16 == 0U))
    {
        //20260409新增：控制payload强制携带合法node_addr
        req.sensor_id = '?';
        req.cmd = MQTT_CTRL_CMD_SET_RATE;
        req.req_id = 0U;
        req.rate_sec = 0U;
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "missing_or_invalid_node_addr");
        return;
    }

    if (!mqtt_ctrl_parse_json_sensor_id(payload_text, &req.sensor_id))
    {
        req.sensor_id = '?';
        req.cmd = MQTT_CTRL_CMD_SET_RATE;
        req.req_id = 0U;
        req.rate_sec = 0U;
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "invalid_sensor_id");
        return;
    }

    if (!mqtt_ctrl_parse_json_u16(payload_text, "req_id", &req_id))
    {
        //20260408调整：req_id改为必填，避免异常数据命中自动分配后被误下发
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "missing_req_id");
        return;
    }
    req.req_id = req_id;

    if (!mqtt_ctrl_parse_json_cmd(payload_text, &req.cmd))
    {
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "unsupported_cmd");
        return;
    }

    if (req.cmd == MQTT_CTRL_CMD_SET_RATE)
    {
        if (!mqtt_ctrl_parse_json_u16(payload_text, "rate_sec", &value_u16))
        {
            mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "missing_rate_sec");
            return;
        }

        if ((value_u16 < MQTT_CONTROL_MIN_RATE_SEC) || (value_u16 > MQTT_CONTROL_MAX_RATE_SEC))
        {
            req.rate_sec = value_u16;
            mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, value_u16, "rate_out_of_range");
            return;
        }
    }
    else if (req.cmd == MQTT_CTRL_CMD_SET_MODE)
    {
        if (!mqtt_ctrl_parse_json_mode(payload_text, &value_u16))
        {
            mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "missing_or_invalid_mode");
            return;
        }
    }
    else
    {
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_INVALID, 0U, 0U, "unsupported_cmd");
        return;
    }

    req.rate_sec = value_u16;
    now = (uint32_t)clock_seconds();

    if (mqtt_ctrl_done_exists(&req.edge_addr, req.req_id, now))
    {
        //20260408新增：已终态的请求在短窗口内视为重复，阻断broker重投导致的重复执行
        mqtt_upload_publish_control_ack(&req, "duplicate", MQTT_CTRL_STAGE_DUPLICATE, 0U, req.rate_sec, "recently_processed_req_id");
        return;
    }

    if (mqtt_ctrl_find_pending(&req.edge_addr, req.req_id) >= 0)
    {
        mqtt_upload_publish_control_ack(&req, "duplicate", MQTT_CTRL_STAGE_DUPLICATE, 0U, req.rate_sec, "duplicated_req_id");
        return;
    }

    slot = mqtt_ctrl_alloc_pending();
    if (slot < 0)
    {
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_QUEUE_FULL, 0U, req.rate_sec, "pending_full");
        return;
    }

    g_ctrl_pending[slot].req = req;
    g_ctrl_pending[slot].deadline_sec = now + MQTT_CONTROL_REQ_TIMEOUT_S;

    if (!mqtt_ctrl_tx_queue_push(&req))
    {
        mqtt_ctrl_clear_pending((uint8_t)slot);
        mqtt_upload_publish_control_ack(&req, "rejected", MQTT_CTRL_STAGE_QUEUE_FULL, 0U, req.rate_sec, "tx_queue_full");
        return;
    }

    mqtt_upload_publish_control_ack(&req, "queued", MQTT_CTRL_STAGE_QUEUED, 0U, req.rate_sec, "accepted");
}

static void mqtt_upload_handle_publish_queue(void)
{
    MQTT_RecvPublish publish_msg;

    while (mqtt_get_publish_message(&g_mqtt_client, &publish_msg) == 0)
    {
        mqtt_upload_handle_control_publish(&publish_msg);
        g_mqtt_last_activity_sec = (uint32_t)clock_seconds();
    }
}

static void mqtt_upload_control_retry_service(void)
{
    uint8_t i;
    uint32_t now;
    mqtt_control_pending_t *slot;

    now = (uint32_t)clock_seconds();
    for (i = 0U; i < MQTT_CONTROL_PENDING_DEPTH; i++)
    {
        slot = &g_ctrl_pending[i];
        if (slot->used == 0U)
        {
            continue;
        }

        if (!mqtt_ctrl_req_sane(&slot->req))
        {
            //20260408新增：保护性清理，防止异常pending条目触发无效重试/转发
            mqtt_ctrl_clear_pending(i);
            continue;
        }

        if (!mqtt_upload_time_due(now, slot->deadline_sec))
        {
            continue;
        }

        if (slot->retry_count < MQTT_CONTROL_MAX_RETRY)
        {
            slot->retry_count++;
            slot->deadline_sec = now + MQTT_CONTROL_REQ_TIMEOUT_S;
            if (mqtt_ctrl_tx_queue_push(&slot->req))
            {
                mqtt_upload_publish_control_ack(&slot->req,
                                                "retrying",
                                                MQTT_CTRL_STAGE_QUEUED,
                                                slot->retry_count,
                                                slot->req.rate_sec,
                                                "wait_response_timeout");
            }
            else
            {
                mqtt_upload_publish_control_ack(&slot->req,
                                                "retry_pending",
                                                MQTT_CTRL_STAGE_QUEUE_FULL,
                                                slot->retry_count,
                                                slot->req.rate_sec,
                                                "retry_queue_full");
            }
            continue;
        }

        mqtt_upload_publish_control_ack(&slot->req,
                                        "timeout",
                                        MQTT_CTRL_STAGE_INVALID,
                                        slot->retry_count,
                                        slot->req.rate_sec,
                                        "no_control_response");
        mqtt_ctrl_done_record(&slot->req.edge_addr, slot->req.req_id, now);
        mqtt_ctrl_clear_pending(i);
    }
}

static void mqtt_upload_refresh_client_id(void)
{
    //20260408调整：client_id直接引用ROOT_ADDR宏，确保与ROOT_Addr_Set使用同一地址源
    snprintf(g_mqtt_client.client_id,
             sizeof(g_mqtt_client.client_id),
             "nb-%u.%u",
             (unsigned)ROOT_ADDR_U8_0,
             (unsigned)ROOT_ADDR_U8_1);
}

static void mqtt_upload_prepare_client(void)
{
    memset(&g_mqtt_client, 0, sizeof(g_mqtt_client));

    mqtt_upload_refresh_control_sub_topic();
    mqtt_upload_refresh_client_id();
    snprintf(g_mqtt_client.username, sizeof(g_mqtt_client.username), "test1");
    snprintf(g_mqtt_client.password, sizeof(g_mqtt_client.password), "123456");
    snprintf(g_mqtt_client.will_topic, sizeof(g_mqtt_client.will_topic), "root/status");
    snprintf(g_mqtt_client.will_message, sizeof(g_mqtt_client.will_message), "root offline");

    g_mqtt_client.s = SOCK_MQTT;
    g_mqtt_client.local_port = MQTT_UPLOAD_LOCAL_PORT;
    g_mqtt_client.dest_ip = remote_ip;
    g_mqtt_client.keep_alive_time = MQTT_UPLOAD_KEEPALIVE;
    g_mqtt_client.packet_id = 0;
    g_mqtt_client.subscription_count = 0;
    mqtt_clear_publish_queue(&g_mqtt_client);
}

void mqtt_upload_init(void)
{
    uint8_t i;

    if (g_mqtt_inited)
    {
        return;
    }

    mqtt_upload_prepare_client();
    g_mqtt_inited = 1;
    g_mqtt_connected = 0;
    g_mqtt_subscribed = 0;
    g_mqtt_next_connect_sec = 0U;
    g_mqtt_last_activity_sec = 0xFFFFFFFFUL;

    g_ctrl_tx_head = 0U;
    g_ctrl_tx_tail = 0U;
    g_ctrl_tx_count = 0U;
    for (i = 0U; i < MQTT_CONTROL_PENDING_DEPTH; i++)
    {
        memset(&g_ctrl_pending[i], 0, sizeof(g_ctrl_pending[i]));
    }
    for (i = 0U; i < MQTT_CONTROL_DONE_CACHE_DEPTH; i++)
    {
        memset(&g_ctrl_done[i], 0, sizeof(g_ctrl_done[i]));
    }
    g_ctrl_done_write = 0U;
}

static uint8_t mqtt_upload_ensure_connected(void)
{
    uint32_t now;
    uint8_t ret;

    if (!g_mqtt_inited)
    {
        mqtt_upload_init();
    }

    if (g_mqtt_connected)
    {
        return 1;
    }

    now = (uint32_t)clock_seconds();
    if (!mqtt_upload_retry_window_open(now, g_mqtt_next_connect_sec))
    {
        return 0;
    }

    mqtt_upload_refresh_client_id();
    ret = mqtt_init(g_mqtt_client);
    if (ret == MQTT_CONNECTION_ACCEPTED)
    {
        g_mqtt_connected = 1;
        g_mqtt_subscribed = 0;
        g_mqtt_next_connect_sec = 0U;
        g_mqtt_last_activity_sec = now;
        mqtt_clear_publish_queue(&g_mqtt_client);
        return 1;
    }

    mqtt_upload_mark_disconnected(now);

    return 0;
}

int mqtt_upload_data(const char *topic, const uint8_t *payload, uint16_t len)
{
    uint32_t now;
    const char *pub_topic;

    if ((payload == NULL) || (len == 0))
    {
        return -1;
    }

    pub_topic = topic;
    if ((pub_topic == NULL) || (pub_topic[0] == '\0'))
    {
        pub_topic = g_mqtt_topic;
    }

    now = (uint32_t)clock_seconds();

    if (!mqtt_upload_ensure_connected())
    {
        return -2;
    }

    if (mqtt_publish(&g_mqtt_client, pub_topic, payload, len, 0, 0) == 0)
    {
        g_mqtt_last_activity_sec = now;
        return 0;
    }

    //20260407新增：发布失败立即进入退避窗口，避免主流程被高频重连阻塞
    mqtt_upload_mark_disconnected(now);
    return -3;
}

void mqtt_upload_poll(void)
{
    uint8_t sock_status;
    uint8_t i;
    uint8_t rx_buf[4];
    uint8_t ping_buf[2];
    int process_ret;
    uint16_t sent;
    uint16_t received;
    uint32_t now;
    uint32_t idle_sec;

    if (!g_mqtt_inited)
    {
        return;
    }

    if (!mqtt_upload_ensure_connected())
    {
        return;
    }

    if (!mqtt_upload_ensure_subscribed())
    {
        return;
    }

    sock_status = getSn_SR(g_mqtt_client.s);
    if (sock_status != SOCK_ESTABLISHED)
    {
        now = (uint32_t)clock_seconds();
        mqtt_upload_mark_disconnected(now);
        return;
    }

    for (i = 0U; i < 6U; i++)
    {
        process_ret = (int)mqtt_process_packet(&g_mqtt_client);
        if (process_ret == 0)
        {
            g_mqtt_last_activity_sec = (uint32_t)clock_seconds();
            //20260408新增：每成功处理一包就立刻消费业务队列，避免突发下发时堆积
            mqtt_upload_handle_publish_queue();
        }
        else
        {
            break;
        }
    }

    mqtt_upload_handle_publish_queue();
    mqtt_upload_control_retry_service();

    now = (uint32_t)clock_seconds();
    if (g_mqtt_last_activity_sec == 0xFFFFFFFFUL)
    {
        g_mqtt_last_activity_sec = now;
        return;
    }

    if (now >= g_mqtt_last_activity_sec)
    {
        idle_sec = now - g_mqtt_last_activity_sec;
    }
    else
    {
        idle_sec = (0xFFFFFFFFUL - g_mqtt_last_activity_sec) + now + 1U;
    }

    if (idle_sec < MQTT_UPLOAD_PING_INTERVAL_S)
    {
        return;
    }

    ping_buf[0] = MQTT_PING_REQUEST;
    ping_buf[1] = 0x00;
    sent = w5500_tcp_senddata(g_mqtt_client.s,
                              g_mqtt_client.local_port,
                              g_mqtt_client.dest_ip,
                              1883,
                              0,
                              ping_buf,
                              2);
    if (sent == 0)
    {
        mqtt_upload_mark_disconnected(now);
        return;
    }

    received = w5500_tcp_receivedata(g_mqtt_client.s, rx_buf, sizeof(rx_buf));
    (void)received;
    g_mqtt_last_activity_sec = now;
}

int mqtt_upload_pop_control_request(mqtt_control_request_t *out_req)
{
    if (!mqtt_ctrl_tx_queue_pop(out_req))
    {
        return -1;
    }

    if (!mqtt_ctrl_req_sane(out_req))
    {
        return -2;
    }
    return 0;
}

void mqtt_upload_on_control_response(const linkaddr_t *edge_addr, const uint8_t *payload, uint8_t len)
{
    uint16_t req_id;
    int slot_idx;
    mqtt_control_pending_t *slot;
    uint32_t now;
    uint8_t stage;
    uint8_t cmd;
    uint8_t result;
    uint16_t applied_value;

    if ((edge_addr == NULL) || (payload == NULL) || (len < 4U))
    {
        return;
    }

    req_id = (uint16_t)(((uint16_t)payload[1] << 8) | payload[2]);
    slot_idx = mqtt_ctrl_find_pending(edge_addr, req_id);
    if (slot_idx < 0)
    {
        return;
    }

    slot = &g_ctrl_pending[slot_idx];
    now = (uint32_t)clock_seconds();

    if (len == 4U)
    {
        stage = payload[3];
        if (stage == MQTT_CTRL_STAGE_QUEUED)
        {
            slot->deadline_sec = now + MQTT_CONTROL_REQ_TIMEOUT_S;
            mqtt_upload_publish_control_ack(&slot->req,
                                            "forwarded",
                                            stage,
                                            slot->retry_count,
                                            slot->req.rate_sec,
                                            "edge_enqueued");
        }
        else if (stage == MQTT_CTRL_STAGE_DUPLICATE)
        {
            slot->deadline_sec = now + MQTT_CONTROL_REQ_TIMEOUT_S;
            mqtt_upload_publish_control_ack(&slot->req,
                                            "forwarded",
                                            stage,
                                            slot->retry_count,
                                            slot->req.rate_sec,
                                            "edge_duplicate_skip");
        }
        else if (stage == MQTT_CTRL_STAGE_QUEUE_FULL)
        {
            slot->deadline_sec = now + 2U;
            mqtt_upload_publish_control_ack(&slot->req,
                                            "retry_pending",
                                            stage,
                                            slot->retry_count,
                                            slot->req.rate_sec,
                                            "edge_queue_full");
        }
        else
        {
            mqtt_upload_publish_control_ack(&slot->req,
                                            "failed",
                                            stage,
                                            slot->retry_count,
                                            slot->req.rate_sec,
                                            "edge_rejected");
            mqtt_ctrl_done_record(&slot->req.edge_addr, slot->req.req_id, now);
            mqtt_ctrl_clear_pending((uint8_t)slot_idx);
        }
        return;
    }

    if (len >= 8U)
    {
        slot->req.sensor_id = payload[3];
        cmd = payload[4];
        result = payload[5];
        applied_value = (uint16_t)(((uint16_t)payload[6] << 8) | payload[7]);
        if (!mqtt_ctrl_cmd_valid(cmd))
        {
            mqtt_upload_publish_control_ack(&slot->req,
                                            "failed",
                                            MQTT_CTRL_STAGE_INVALID,
                                            slot->retry_count,
                                            applied_value,
                                            "unknown_cmd_response");
            mqtt_ctrl_done_record(&slot->req.edge_addr, slot->req.req_id, now);
            mqtt_ctrl_clear_pending((uint8_t)slot_idx);
            return;
        }

        if (cmd != slot->req.cmd)
        {
            mqtt_upload_publish_control_ack(&slot->req,
                                            "failed",
                                            MQTT_CTRL_STAGE_INVALID,
                                            slot->retry_count,
                                            applied_value,
                                            "cmd_mismatch_response");
            mqtt_ctrl_done_record(&slot->req.edge_addr, slot->req.req_id, now);
            mqtt_ctrl_clear_pending((uint8_t)slot_idx);
            return;
        }

        if (result == 0U)
        {
            mqtt_upload_publish_control_ack(&slot->req,
                                            "applied",
                                            result,
                                            slot->retry_count,
                                            applied_value,
                                            "sensor_applied");
        }
        else
        {
            mqtt_upload_publish_control_ack(&slot->req,
                                            "failed",
                                            result,
                                            slot->retry_count,
                                            applied_value,
                                            "sensor_rejected");
        }
        mqtt_ctrl_done_record(&slot->req.edge_addr, slot->req.req_id, now);
        mqtt_ctrl_clear_pending((uint8_t)slot_idx);
    }
}
