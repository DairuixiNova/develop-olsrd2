#include "mqtt.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

// 后续改进思路：内部接收队列[及时发送确认报文]
// [避免因为应用程序处理慢而阻塞网络层的确认，确保网络层面的可靠性]

// 使用静态缓冲区[仅限单线程使用，如果使用多线程需要改进代码]
static uint8_t send_buffer[MQTT_SEND_BUFFER_SIZE];

/**
 * @brief   MQTT变长字节编码（Remaining Length编码�?
 * @param   length: 要编码的长度值（0-268435455�?
 * @param   buf: 输出缓冲区指�?
 * @return  编码后的字节数（1-4），0表示编码失败
 * @date    2025-12-22
 */
uint8_t mqtt_encode_remaining_length(uint32_t length, uint8_t *buf)
{
    uint8_t encoded_bytes = 0;
    
    if (length > 268435455) { // MQTT协议最大支�?68,435,455
        return 0; // 编码失败
    }
    
    do {
        uint8_t encoded_byte = length % 128;
        length = length / 128;
        
        // 如果还有更多数据，设置最高位�?
        if (length > 0) {
            encoded_byte |= 0x80;
        }
        
        buf[encoded_bytes++] = encoded_byte;
        
    } while (length > 0 && encoded_bytes < 4);
    
    return encoded_bytes;
}

/**
 * @brief   MQTT变长字节解码（Remaining Length解码�?
 * @param   buf: 输入缓冲区指�?
 * @param   length: 解码出的长度值指�?
 * @return  解码消耗的字节数（1-4），0表示解码失败
 * @date    2025-12-22
 */
uint8_t mqtt_decode_remaining_length(const uint8_t *buf, uint32_t *length)
{
    uint32_t multiplier = 1;
    uint8_t encoded_bytes = 0;
    uint8_t encoded_byte;
    uint32_t value = 0;
    
    do {
        if (encoded_bytes >= 4) {
            return 0; // 超过最�?字节，解码失�?
        }
        
        encoded_byte = buf[encoded_bytes];
        value += (encoded_byte & 0x7F) * multiplier;
        
        if (multiplier > 128 * 128 * 128) {
            return 0; // 数值过大，解码失败
        }
        
        multiplier *= 128;
        encoded_bytes++;
        
    } while ((encoded_byte & 0x80) != 0);
    
    *length = value;
    return encoded_bytes;
}

/**
 * @brief   MQTT两字节固定长度编码（用于字符串长度）
 * @param   length: 要编码的长度值（0-65535�?
 * @param   buf: 输出缓冲区指针（2字节�?
 * @return  总是返回2
 * @date    2025-12-22
 */
uint8_t mqtt_encode_fixed_length(uint16_t length, uint8_t *buf)
{
    buf[0] = (uint8_t)((length >> 8) & 0xFF); // 高字�?
    buf[1] = (uint8_t)(length & 0xFF);        // 低字�?
    return 2;
}

/**
 * @brief   MQTT两字节长度解码（用于字符串长度）
 * @param   buf: 输入缓冲区指针（2字节�?
 * @param   length: 解码出的长度值指�?
 * @return  总是返回2
 * @date    2025-12-22
 */
uint8_t mqtt_decode_fixed_length(const uint8_t *buf, uint16_t *length)
{
    *length = (uint16_t)((buf[0] << 8) | buf[1]);
    return 2;
}

/**
 * @brief   MQTT字符串编码（长度前缀+字符串内容）
 * @param   str: 输入字符串指�?
 * @param   str_len: 字符串长�?
 * @param   buf: 输出缓冲区指�?
 * @return  编码后的总字节数
 * @date    2025-12-22
 */
uint16_t mqtt_encode_fixed_string(const char *str, uint16_t str_len, uint8_t *buf)
{
    uint8_t pos = 0;
    uint16_t i;
    
    // 编码长度前缀�?字节�?
    pos += mqtt_encode_fixed_length(str_len, buf);
    
    // 复制字符串内�?
    for (i = 0; i < str_len; i++) {
        buf[pos++] = (uint8_t)str[i];
    }
    
    return pos;
}

/**
 * @brief   MQTT字符串解�?
 * @param   buf: 输入缓冲区指�?
 * @param   str: 输出字符串缓冲区指针
 * @param   max_str_len: 字符串缓冲区最大长�?
 * @param   str_len: 解码出的字符串长度指�?
 * @return  解码消耗的总字节数�?表示解码失败
 * @date    2025-12-22
 */
uint16_t mqtt_decode_fixed_string(const uint8_t *buf, char *str, uint16_t max_str_len, uint16_t *str_len)
{
    uint16_t pos = 0;
    uint16_t length;
    uint16_t i;
    
    // 解码长度前缀
    pos += mqtt_decode_fixed_length(buf, &length);
    
    if (length > max_str_len - 1) { // 预留终止符位�?
        return 0; // 缓冲区太小，解码失败
    }
    
    // 复制字符串内�?
    for (i = 0; i < length; i++) {
        str[i] = (char)buf[pos + i];
    }
    
    // 添加字符串终止符
    str[length] = '\0';
    *str_len = length;
    
    return pos + length;
}

/**
 * @brief   完整的MQTT Remaining Length编码调用函数
 * @param   length: 要编码的长度�?
 * @param   encoded_data: 输出编码数据的指�?
 * @param   buf_size: 缓冲区大�?
 * @return  编码后的字节数，0表示失败
 * @date    2025-12-22
 */
uint8_t mqtt_encode_remaining_string(uint32_t length, uint8_t *encoded_data, uint8_t buf_size)
{
    if (buf_size < 4) {
        return 0; // 缓冲区太�?
    }
    
    return mqtt_encode_remaining_length(length, encoded_data);
}

/**
 * @brief   完整的MQTT Remaining Length解码调用函数
 * @param   encoded_data: 输入编码数据指针
 * @param   data_len: 编码数据长度
 * @param   decoded_length: 解码出的长度值指�?
 * @return  解码消耗的字节数，0表示失败
 * @date    2025-12-22
 */
uint8_t mqtt_decode_remaining_string(const uint8_t *encoded_data, uint8_t data_len, uint32_t *decoded_length)
{
    if (data_len == 0) {
        return 0; // 无数据可解码
    }
    
    return mqtt_decode_remaining_length(encoded_data, decoded_length);
}

/**
 * @brief   等待CONNACK响应（带超时�?
 * @param   s: socket编号
 * @param   buffer: 接收缓冲�?
 * @param   buffer_size: 缓冲区大�?
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  实际接收的数据长度，0表示超时
 * @date    2025-12-22
 */
uint16_t mqtt_wait_connack(SOCKET s, uint8_t *buffer, uint16_t buffer_size, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint16_t total_received = 0;
    uint32_t attempt;
    uint16_t received;
    
    //20260407新增：C90兼容，循环变量和临时变量前置声明
    for (attempt = 0; attempt < max_attempts; attempt++) {
        received = w5500_tcp_receivedata(s, buffer + total_received, buffer_size - total_received);
        if (received > 0) {
            total_received += received;
            // 检查是否收到完整的CONNACK（至�?字节�?
            if (total_received >= 4) {
                return total_received;
            }
        }
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    return 0; // 超时
}

/**
 * @brief   解析CONNACK报文
 * @param   buffer: 接收到的数据缓冲�?
 * @param   data_len: 数据长度
 * @param   sp_present: 会话存在标志指针（可选，可为NULL�?
 * @return  连接返回码（0x00=成功，其他为错误码）
 * @date    2025-12-22
 */
uint8_t mqtt_parse_connack(const uint8_t *buffer, uint16_t data_len, uint8_t *sp_present)
{
    // 验证报文长度
    if (data_len < 4) { // CONNACK至少4字节
        return MQTT_ERR_PACKET_TOO_SHORT;
    }
    
    // 验证固定报头
    if (buffer[0] != MQTT_CONNECT_ACK) { // 0x20
        return MQTT_ERR_NOT_CONNACK;
    }
    
    // 验证剩余长度
    if (buffer[1] != 0x02) {
        return MQTT_ERR_INVALID_CONNACK;
    }
    
    // 提取会话存在标志
    if (sp_present != NULL) {
        *sp_present = buffer[2] & 0x01;
    }
    
    // 返回连接返回�?
    return buffer[3];
}

/**
 * @brief    初始化MQTT连接并等待确认[默认TCP连接能通过TCP发送函数建立]
 * @param    s: socket编号
 * @param    local_port: 本机端口
 * @param    dest_ip: MQTT服务端IP地址
 * @param    keep_alive_time: 保活时间（s�?
 * @param    mqtt_client: MQTT客户端信息结构体    
 * @return   连接状态：0-成功，其�?错误码（参考mqtt.h中的错误码定义）
 * @note     默认存在用户名、密码与遗嘱，且保留遗嘱，遗嘱Qos 1，清理会�?
 * @date     2025-12-22
 */
uint8_t mqtt_init(MQTT_Client mqtt_client)
{
    uint8_t retry;
    
    for (retry = 0; retry < MQTT_CONNECT_MAX_RETRIES; retry++) {
        uint8_t *buf = send_buffer;
        uint16_t pos = 0;
        uint8_t remaining_len_bytes;
        uint32_t remaining_length;
        uint16_t temp_len;
        uint8_t remaining_len_pos;
        uint16_t var_header_start;
        uint8_t connect_flags;
        uint16_t move_amount;
        uint16_t src_start;
        uint16_t data_length;
        uint16_t sent;
        uint8_t recv_buffer[10];
        uint16_t received;
        uint8_t sp_present;
        uint8_t connack_code;
        
        printf("MQTT connection attempt %d/%d\n", retry + 1, MQTT_CONNECT_MAX_RETRIES);
        
        // 1. 固定报头：CONNECT命令 (0x10)
        buf[pos++] = MQTT_CONNECT_COMMAND; // 0x10
        
        // 2. 预留剩余长度位置（先�?，最后计算）
        remaining_len_pos = pos;
        pos += 4; // 最大可�?字节
        
        // 3. 可变报头开始位置（用于计算剩余长度�?
        var_header_start = pos;
        
        // 3.1 协议名长度和协议�?
        pos += mqtt_encode_fixed_length(4, &buf[pos]); // 协议名长度：4
        buf[pos++] = 'M';
        buf[pos++] = 'Q';
        buf[pos++] = 'T';
        buf[pos++] = 'T';
        
        // 3.2 协议级别：MQTT 3.1.1 (0x04)
        buf[pos++] = MQTT_PROTOCOL_LEVEL_4; // 0x04
        
        // 3.3 连接标志�?
        // 清理会话(0x02) | 遗嘱标志(0x04) | 遗嘱QoS1(0x08) | 遗嘱保留(0x20) | 用户�?0x80) | 密码(0x40)
        connect_flags = MQTT_CONNECT_FLAG_CLEAN_SESSION |
                MQTT_CONNECT_FLAG_WILL_FLAG |
                MQTT_CONNECT_FLAG_WILL_QOS1 |
                MQTT_CONNECT_FLAG_WILL_RETAIN |
                MQTT_CONNECT_FLAG_USERNAME |
                MQTT_CONNECT_FLAG_PASSWORD;
        buf[pos++] = connect_flags;
        
        // 3.4 保活时间（网络字节序，大端）
        buf[pos++] = (uint8_t)((mqtt_client.keep_alive_time >> 8) & 0xFF); // 高字�?
        buf[pos++] = (uint8_t)(mqtt_client.keep_alive_time & 0xFF);        // 低字�?
        
        // 4. 有效载荷
        
        // 4.1 客户端ID
        temp_len = (uint16_t)strlen(mqtt_client.client_id);
        pos += mqtt_encode_fixed_string(mqtt_client.client_id, temp_len, &buf[pos]);
        
        // 4.2 遗嘱主题
        temp_len = (uint16_t)strlen(mqtt_client.will_topic);
        pos += mqtt_encode_fixed_string(mqtt_client.will_topic, temp_len, &buf[pos]);
        
        // 4.3 遗嘱消息
        temp_len = (uint16_t)strlen(mqtt_client.will_message);
        pos += mqtt_encode_fixed_string(mqtt_client.will_message, temp_len, &buf[pos]);
        
        // 4.4 用户�?
        temp_len = (uint16_t)strlen(mqtt_client.username);
        pos += mqtt_encode_fixed_string(mqtt_client.username, temp_len, &buf[pos]);
        
        // 4.5 密码
        temp_len = (uint16_t)strlen(mqtt_client.password);
        pos += mqtt_encode_fixed_string(mqtt_client.password, temp_len, &buf[pos]);
        
        // 5. 计算剩余长度并编�?
        remaining_length = pos - var_header_start;
        remaining_len_bytes = mqtt_encode_remaining_length(remaining_length, &buf[remaining_len_pos]);
        
        // 6. 如果编码的字节数小于4，需要移动数�?
        if (remaining_len_bytes < 4) {
            // 计算需要移动的数据�?
            move_amount = 4 - remaining_len_bytes;
            src_start = remaining_len_pos + 4;
            data_length = pos - src_start;
            
            // 使用memmove安全移动数据（支持重叠区域）
            memmove(&buf[remaining_len_pos + remaining_len_bytes], 
                    &buf[src_start], 
                    data_length);
            
            // 更新位置（去掉多余的空隙�?
            pos -= move_amount;
        }

        // 7. 发送CONNECT报文
        sent = w5500_tcp_senddata(mqtt_client.s, mqtt_client.local_port, mqtt_client.dest_ip, 1883, 0, send_buffer, pos);
        if (sent == 0) {
            printf("Failed to send CONNECT packet (attempt %d)\n", retry + 1);
            continue; // 发送失败，继续重试
        }
        
        // 8. 等待CONNACK响应
        received = mqtt_wait_connack(mqtt_client.s, recv_buffer, sizeof(recv_buffer), MQTT_CONNECT_TIMEOUT_MS);
        
        if (received == 0) {
            printf("MQTT connection timeout (attempt %d)\n", retry + 1);
            continue; // 超时，继续重�?
        }
        
        // 9. 解析CONNACK
        connack_code = mqtt_parse_connack(recv_buffer, received, &sp_present);
        
        // 10. 验证会话存在标志（清理会话置位时，sp_present应为0�?
        if (sp_present != 0) {
            printf("Warning: Session present flag is set (0x%02X) but CLEAN_SESSION flag was set\n", sp_present);
        }
        
        // 11. 处理连接结果
        if (connack_code == MQTT_CONNECTION_ACCEPTED) {
            printf("MQTT connection established successfully (attempt %d)\n", retry + 1);
            return MQTT_CONNECTION_ACCEPTED; // 成功
        } else {
            // 根据错误码打印具体信�?
            switch (connack_code) {
                case MQTT_UNACCEPTABLE_PROTOCOL:
                    printf("MQTT connection failed: Unacceptable protocol version (attempt %d)\n", retry + 1);
                    break;
                case MQTT_IDENTIFIER_REJECTED:
                    printf("MQTT connection failed: Identifier rejected (attempt %d)\n", retry + 1);
                    break;
                case MQTT_SERVER_UNAVAILABLE:
                    printf("MQTT connection failed: Server unavailable (attempt %d)\n", retry + 1);
                    break;
                case MQTT_BAD_CREDENTIALS:
                    printf("MQTT connection failed: Bad credentials (attempt %d)\n", retry + 1);
                    break;
                case MQTT_NOT_AUTHORIZED:
                    printf("MQTT connection failed: Not authorized (attempt %d)\n", retry + 1);
                    break;
                default:
                    if (connack_code >= 0xFB && connack_code <= 0xFF) {
                        // 自定义错误码
                        printf("MQTT connection failed with internal error: 0x%02X (attempt %d)\n", connack_code, retry + 1);
                    } else {
                        printf("MQTT connection failed with unknown code: 0x%02X (attempt %d)\n", connack_code, retry + 1);
                    }
                    break;
            }
            
            // 如果是协议错误（不是自定义错误），直接返回，不重�?
            if (connack_code <= 0x05) {
                return connack_code;
            }
            // 自定义错误（如无效报文）继续重试
        }
        
        // 短暂延迟后重�?
        os_delay_ms(100);
    }
    
    // 所有重试都失败
    printf("MQTT connection failed after %d attempts\n", MQTT_CONNECT_MAX_RETRIES);
    return MQTT_ERR_ALL_RETRIES_FAILED;
}

/**
 * @brief   发送MQTT心跳请求（PINGREQ�?
 * @param   mqtt_client: MQTT客户端信息结构体
 * @return  0=成功�?=失败
 * @date    2025-12-22
 */
uint8_t mqtt_send_pingreq(MQTT_Client mqtt_client)
{
    uint8_t retry;
    uint16_t sent;
    
    for (retry = 0; retry < MQTT_PING_MAX_RETRIES; retry++) {
        // PINGREQ报文：固定报�?xC0，剩余长�?x00
        send_buffer[0] = MQTT_PING_REQUEST;  // 0xC0
        send_buffer[1] = 0x00;               // 剩余长度
        
        // 发送PINGREQ报文，使用MQTT默认端口1883
        sent = w5500_tcp_senddata(mqtt_client.s, mqtt_client.local_port, 
                      mqtt_client.dest_ip, 1883, 0, send_buffer, 2);
        if (sent > 0) {
            printf("PINGREQ sent successfully (attempt %d/%d)\n", retry + 1, MQTT_PING_MAX_RETRIES);
            return 0; // 成功
        }
        
        printf("Failed to send PINGREQ (attempt %d/%d)\n", retry + 1, MQTT_PING_MAX_RETRIES);
        os_delay_ms(100); // 短暂延迟后重�?
    }
    
    printf("PINGREQ failed after %d attempts\n", MQTT_PING_MAX_RETRIES);
    return 1; // 失败
}

/**
 * @brief   等待MQTT心跳响应（PINGRESP�?
 * @param   mqtt_client: MQTT客户端信息结构体
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  0=成功收到有效响应�?=超时或无效响�?
 * @date    2025-12-22
 */
uint8_t mqtt_wait_pingresp(MQTT_Client mqtt_client, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint8_t recv_buffer[4]; // PINGRESP只需�?字节，但多分配一些空�?
    uint32_t attempt;
    uint16_t received;
    
    for (attempt = 0; attempt < max_attempts; attempt++) {
        // 检查是否有数据到达
        received = w5500_tcp_receivedata(mqtt_client.s, recv_buffer, sizeof(recv_buffer));
        
        if (received >= 2) {
            // 验证是否是PINGRESP报文�?xD0 0x00�?
            if (recv_buffer[0] == MQTT_PING_RESPONSE && recv_buffer[1] == 0x00) {
                printf("PINGRESP received successfully\n");
                return 0; // 成功
            } else {
                printf("Received invalid PINGRESP: 0x%02X 0x%02X\n", recv_buffer[0], recv_buffer[1]);
                return 1; // 无效响应
            }
        } else if (received > 0) {
            // 收到数据但长度不够，可能是其他报�?
            printf("Received incomplete data (%d bytes)\n", received);
        }
        
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    printf("PINGRESP timeout after %d ms\n", timeout_ms);
    return 1; // 超时
}

/**
 * @brief   执行完整的MQTT心跳流程（发送PINGREQ并等待PINGRESP�?
 * @param   mqtt_client: MQTT客户端信息结构体
 * @return  0=心跳成功�?=心跳失败
 * @date    2025-12-22
 */
uint8_t mqtt_ping(MQTT_Client mqtt_client)
{
    uint8_t retry;
    
    printf("Starting MQTT heartbeat...\n");
    
    for (retry = 0; retry < MQTT_PING_MAX_RETRIES; retry++) {
        printf("Heartbeat attempt %d/%d\n", retry + 1, MQTT_PING_MAX_RETRIES);
        
        // 1. 发送心跳请�?
        if (mqtt_send_pingreq(mqtt_client) != 0) {
            printf("Heartbeat failed: PINGREQ send failed (attempt %d)\n", retry + 1);
            continue; // 发送失败，继续重试
        }
        
        // 2. 等待心跳响应
        if (mqtt_wait_pingresp(mqtt_client, MQTT_PING_TIMEOUT_MS) == 0) {
            printf("Heartbeat successful (attempt %d)\n", retry + 1);
            return 0; // 心跳成功
        }
        
        printf("Heartbeat failed: PINGRESP timeout or invalid (attempt %d)\n", retry + 1);
        os_delay_ms(100); // 短暂延迟后重�?
    }
    
    printf("Heartbeat failed after %d attempts\n", MQTT_PING_MAX_RETRIES);
    return 1; // 心跳失败
}

/**
 * @brief   获取分配id
 * @param   mqtt_client: MQTT客户端信息结构体
 * @return  分配的id
 * @date    2025-12-23
 */
uint16_t mqtt_get_packet_id(MQTT_Client *mqtt_client)
{
    // 防止超出范围
    if (mqtt_client->packet_id == 0xFFFF)
    {
        mqtt_client->packet_id = 0;
    }

    mqtt_client->packet_id++;

    return mqtt_client->packet_id;
}

/**
 * @brief   添加订阅到客户端
 * @param   mqtt_client: MQTT客户端指�?
 * @param   topic: 要订阅的主题
 * @param   qos: 服务质量等级 (0, 1, �?2)
 * @return  0=成功�?=失败（如已达到最大订阅数量或QoS无效�?
 * @date    2025-12-23
 */
uint8_t mqtt_add_subscription(MQTT_Client *mqtt_client, const char* topic, uint8_t qos)
{
    uint16_t topic_len;
    uint8_t index;

    // 检查QoS值是否有�?
    if (qos > 2) {
        printf("Invalid QoS value: %d (must be 0, 1, or 2)\n", qos);
        return 1;
    }
    
    // 检查是否已达到最大订阅数�?
    if (mqtt_client->subscription_count >= MQTT_SUBSCRIBE_MAX_AMOUNT) {
        printf("Maximum subscription amount (%d) reached\n", MQTT_SUBSCRIBE_MAX_AMOUNT);
        return 1;
    }
    
    // 检查主题长�?
    topic_len = (uint16_t)strlen(topic);
    if (topic_len == 0) {
        printf("Topic cannot be empty\n");
        return 1;
    }
    
    if (topic_len >= sizeof(mqtt_client->subscriptions[0].topic)) {
        printf("Topic too long (max %d characters): %s\n", 
               (int)sizeof(mqtt_client->subscriptions[0].topic) - 1, topic);
        return 1;
    }
    
    // 添加订阅到数�?
    index = mqtt_client->subscription_count;
    
    // 复制主题（安全复制，确保以null结尾�?
    strncpy(mqtt_client->subscriptions[index].topic, topic, 
            sizeof(mqtt_client->subscriptions[index].topic) - 1);
    mqtt_client->subscriptions[index].topic[sizeof(mqtt_client->subscriptions[index].topic) - 1] = '\0';
    
    // 设置QoS
    mqtt_client->subscriptions[index].qos = qos;
    
    // 增加订阅计数
    mqtt_client->subscription_count++;
    
    printf("Subscription added: topic='%s', qos=%d (total subscriptions: %d)\n", 
           topic, qos, mqtt_client->subscription_count);
    
    return 0;
}

/**
 * @brief   清除客户端的所有订�?
 * @param   mqtt_client: MQTT客户端指�?
 * @date    2025-12-23
 */
void mqtt_clear_subscriptions(MQTT_Client *mqtt_client)
{
    printf("Clearing all subscriptions (current count: %d)\n", mqtt_client->subscription_count);
    mqtt_client->subscription_count = 0;
}

/**
 * @brief   等待SUBACK响应（带超时�?
 * @param   mqtt_client: MQTT客户端指�?
 * @param   buffer: 接收缓冲�?
 * @param   buffer_size: 缓冲区大�?
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  实际接收的数据长度，0表示超时
 * @date    2025-12-23
 */
uint16_t mqtt_wait_suback(const MQTT_Client *mqtt_client, uint8_t *buffer, uint16_t buffer_size, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint16_t total_received = 0;
    uint32_t attempt;
    uint16_t received;
    
    printf("Waiting for SUBACK (timeout: %d ms)...\n", timeout_ms);
    
    for (attempt = 0; attempt < max_attempts; attempt++) {
        received = w5500_tcp_receivedata(mqtt_client->s, buffer + total_received, buffer_size - total_received);
        if (received > 0) {
            total_received += received;
            // 检查是否收到完整的SUBACK（至�?字节：固定报�?剩余长度+报文标识�?至少1个返回码�?
            if (total_received >= 5) {
                printf("SUBACK received, total bytes: %d\n", total_received);
                return total_received;
            }
        }
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    printf("SUBACK timeout after %d ms\n", timeout_ms);
    return 0; // 超时
}

/**
 * @brief   解析SUBACK报文
 * @param   buffer: 接收到的数据缓冲�?
 * @param   data_len: 数据长度
 * @param   packet_id: 解析出的报文标识符指�?
 * @param   return_codes: 返回码数组指�?
 * @param   max_codes: 返回码数组最大容�?
 * @return  解析出的返回码数量，0xFF表示解析失败
 * @date    2025-12-23
 */
uint8_t mqtt_parse_suback(const uint8_t *buffer, uint16_t data_len, uint16_t *packet_id, uint8_t *return_codes, uint8_t max_codes)
{
    uint32_t remaining_length;
    uint8_t remaining_len_bytes;
    uint16_t expected_len;
    uint16_t var_header_start;
    uint8_t return_code_count;
    uint16_t payload_start;
    uint8_t i;

    // 验证报文长度
    if (data_len < 5) { // SUBACK至少5字节（固定报�?剩余长度+报文标识�?至少1个返回码�?
        printf("SUBACK packet too short: %d bytes (minimum 5)\n", data_len);
        return 0xFF;
    }
    
    // 验证固定报头
    if (buffer[0] != MQTT_SUBSCRIBE_ACK) { // 0x90
        printf("Not a SUBACK packet: 0x%02X (expected 0x%02X)\n", buffer[0], MQTT_SUBSCRIBE_ACK);
        return 0xFF;
    }
    
    // 解码剩余长度
    remaining_len_bytes = mqtt_decode_remaining_length(&buffer[1], &remaining_length);
    
    if (remaining_len_bytes == 0) {
        printf("Failed to decode remaining length\n");
        return 0xFF;
    }
    
    // 验证剩余长度与数据长度一�?
    expected_len = 1 + remaining_len_bytes + remaining_length; // 固定报头 + 剩余长度字节 + 剩余长度
    if (data_len < expected_len) {
        printf("Incomplete SUBACK packet: received %d bytes, expected %d\n", data_len, expected_len);
        return 0xFF;
    }
    
    // 提取报文标识符（在剩余长度之后）
    var_header_start = 1 + remaining_len_bytes;
    *packet_id = (uint16_t)((buffer[var_header_start] << 8) | buffer[var_header_start + 1]);
    
    // 计算返回码数�?
    return_code_count = (uint8_t)(remaining_length - 2); // 减去报文标识符的2字节
    if (return_code_count == 0) {
        printf("No return codes in SUBACK packet\n");
        return 0xFF;
    }
    
    if (return_code_count > max_codes) {
        printf("Too many return codes: %d (max %d)\n", return_code_count, max_codes);
        return_code_count = max_codes;
    }
    
    // 提取返回�?
    payload_start = var_header_start + 2;
    for (i = 0; i < return_code_count; i++) {
        return_codes[i] = buffer[payload_start + i];
    }
    
    printf("SUBACK parsed: packet_id=%d, return_codes=%d\n", *packet_id, return_code_count);
    for (i = 0; i < return_code_count; i++) {
        printf("  Return code %d: 0x%02X", i + 1, return_codes[i]);
        switch (return_codes[i]) {
            case MQTT_SUBACK_QOS0:
                printf(" (Success - QoS 0)\n");
                break;
            case MQTT_SUBACK_QOS1:
                printf(" (Success - QoS 1)\n");
                break;
            case MQTT_SUBACK_QOS2:
                printf(" (Success - QoS 2)\n");
                break;
            case MQTT_SUBACK_FAILURE:
                printf(" (Failure)\n");
                break;
            default:
                printf(" (Unknown)\n");
                break;
        }
    }
    
    return return_code_count;
}

/**
 * @brief   发送MQTT订阅请求（发送客户端当前的所有订阅）
 * @param   mqtt_client: MQTT客户端信息结构体
 * @return  0=成功�?=失败
 * @note    发送客户端subscriptions数组中前subscription_count个订�?
 * @date    2025-12-23
 */
uint8_t mqtt_subreq(MQTT_Client *mqtt_client)
{
    uint8_t retry;
    uint16_t packet_id;

    // 检查是否有订阅需要发�?
    if (mqtt_client->subscription_count == 0) {
        printf("No subscriptions to send\n");
        return 1;
    }

    packet_id = mqtt_get_packet_id(mqtt_client);   // 直接使用指针参数
    
    for (retry = 0; retry < MQTT_SUBSCRIBE_MAX_RETRIES; retry++) {
        uint8_t *buf = send_buffer;
        uint16_t pos = 0;
        uint8_t remaining_len_bytes;
        uint32_t remaining_length;
        uint8_t remaining_len_pos;
        uint16_t var_header_start;
        uint8_t i;
        const char* topic;
        uint8_t qos;
        uint16_t topic_len;
        uint16_t move_amount;
        uint16_t src_start;
        uint16_t data_length;
        uint16_t sent;
        uint8_t suback_buffer[20];
        uint16_t suback_received;
        uint16_t received_packet_id;
        uint8_t return_codes[MQTT_SUBSCRIBE_MAX_AMOUNT];
        uint8_t return_code_count;
        uint8_t all_success;
        
        printf("MQTT subscription attempt %d/%d\n", retry + 1, MQTT_SUBSCRIBE_MAX_RETRIES);
        
        // 1. 固定报头：SUBSCRIBE命令 (0x82)
        // SUBSCRIBE固定报头�?x82 (命令类型0x8，保留位必须�?010)
        buf[pos++] = MQTT_SUBSCRIBE_REQUEST; // 0x82
        
        // 2. 预留剩余长度位置（先�?，最后计算）
        remaining_len_pos = pos;
        pos += 4; // 最大可�?字节
        
        // 3. 可变报头开始位置（用于计算剩余长度�?
        var_header_start = pos;
        
        // 3.1 报文标识符（2字节�?
        // 传递指针参�?
        buf[pos++] = (uint8_t)((packet_id >> 8) & 0xFF);        // 高字�?
        buf[pos++] = (uint8_t)(packet_id & 0xFF);               // 低字�?
        
        // 4. 有效载荷：遍历所有订�?
        for (i = 0; i < mqtt_client->subscription_count; i++) {
            topic = mqtt_client->subscriptions[i].topic;
            qos = mqtt_client->subscriptions[i].qos;
            topic_len = (uint16_t)strlen(topic);
            
            printf("  Topic %d: '%s' (QoS: %d)\n", i + 1, topic, qos);
            
            // 4.1 主题过滤器长度（2字节）和内容
            pos += mqtt_encode_fixed_string(topic, topic_len, &buf[pos]);
            
            // 4.2 QoS字节
            buf[pos++] = qos;
        }
        
        // 5. 计算剩余长度并编�?
        remaining_length = pos - var_header_start;
        remaining_len_bytes = mqtt_encode_remaining_length(remaining_length, &buf[remaining_len_pos]);
        
        // 6. 如果编码的字节数小于4，需要移动数�?
        if (remaining_len_bytes < 4) {
            // 计算需要移动的数据�?
            move_amount = 4 - remaining_len_bytes;
            src_start = remaining_len_pos + 4;
            data_length = pos - src_start;
            
            // 使用memmove安全移动数据（支持重叠区域）
            memmove(&buf[remaining_len_pos + remaining_len_bytes], 
                    &buf[src_start], 
                    data_length);
            
            // 更新位置（去掉多余的空隙�?
            pos -= move_amount;
        }
        
        // 7. 发送SUBSCRIBE报文
        sent = w5500_tcp_senddata(mqtt_client->s, mqtt_client->local_port, 
                      mqtt_client->dest_ip, 1883, 0, send_buffer, pos);
        
        if (sent == 0) {
            printf("Failed to send SUBSCRIBE packet (attempt %d)\n", retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 发送失败，继续重试
        }
        
        printf("SUBSCRIBE request sent successfully (packet ID: %d, total bytes: %d)\n", 
               packet_id, sent);
        
        // 8. 等待SUBACK响应
        suback_received = mqtt_wait_suback(mqtt_client, suback_buffer, sizeof(suback_buffer), MQTT_SUBSCRIBE_TIMEOUT_MS);
        
        if (suback_received == 0) {
            printf("SUBACK timeout (attempt %d)\n", retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 超时，继续重�?
        }
        
        // 9. 解析SUBACK
        return_code_count = mqtt_parse_suback(suback_buffer, suback_received, &received_packet_id, return_codes, MQTT_SUBSCRIBE_MAX_AMOUNT);
        
        if (return_code_count == 0xFF) {
            printf("Failed to parse SUBACK (attempt %d)\n", retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 解析失败，继续重�?
        }
        
        // 10. 验证报文标识�?
        if (received_packet_id != packet_id) {
            printf("Packet ID mismatch: sent=%d, received=%d (attempt %d)\n", packet_id, received_packet_id, retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 报文标识符不匹配，继续重�?
        }
        
        // 11. 验证返回码数量与订阅数量一�?
        if (return_code_count != mqtt_client->subscription_count) {
            printf("Return code count mismatch: subscriptions=%d, return_codes=%d (attempt %d)\n", 
                   mqtt_client->subscription_count, return_code_count, retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 返回码数量不匹配，继续重�?
        }
        
        // 12. 检查所有返回码
        all_success = 1;
        for (i = 0; i < return_code_count; i++) {
            if (return_codes[i] == MQTT_SUBACK_FAILURE) {
                printf("Subscription %d failed: topic='%s' (attempt %d)\n", i + 1, mqtt_client->subscriptions[i].topic, retry + 1);
                all_success = 0;
            }
        }
        
        if (all_success) {
            printf("All subscriptions successful! (attempt %d)\n", retry + 1);
            return 0; // 成功
        } else {
            printf("Some subscriptions failed (attempt %d)\n", retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 继续重试循环
        }
    }
    
    // 所有重试都失败
    printf("MQTT subscription failed after %d attempts\n", MQTT_SUBSCRIBE_MAX_RETRIES);
    return 1; // 失败
}

/**
 * @brief   解析PUBACK报文[Qos 1]
 * @param   buffer: 接收到的数据缓冲�?
 * @param   data_len: 数据长度
 * @param   packet_id: 解析出的报文标识符指�?
 * @return  0=解析成功�?=解析失败
 * @date    2025-12-23
 */
uint8_t mqtt_parse_puback(const uint8_t *buffer, uint16_t data_len, uint16_t *packet_id)
{
    // 验证报文长度
    if (data_len < 4) { // PUBACK至少4字节（固定报�?剩余长度+报文标识符）
        printf("PUBACK packet too short: %d bytes (minimum 4)\n", data_len);
        return 1;
    }
    
    // 验证固定报头
    if (buffer[0] != MQTT_PUBLISH_ACK) { // 0x40
        printf("Not a PUBACK packet: 0x%02X (expected 0x%02X)\n", buffer[0], MQTT_PUBLISH_ACK);
        return 1;
    }
    
    // 验证剩余长度
    if (buffer[1] != 0x02) { // PUBACK剩余长度固定�?字节（报文标识符�?
        printf("Invalid PUBACK remaining length: 0x%02X (expected 0x02)\n", buffer[1]);
        return 1;
    }
    
    // 提取报文标识符（网络字节序，大端�?
    *packet_id = (uint16_t)((buffer[2] << 8) | buffer[3]);
    
    printf("PUBACK parsed successfully: packet_id=%d\n", *packet_id);
    return 0; // 成功
}

/**
 * @brief   等待PUBACK响应（带超时）[Qos 1]
 * @param   mqtt_client: MQTT客户端指�?
 * @param   expected_packet_id: 期望的报文标识符
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  0=成功收到有效响应�?=超时或无效响�?
 * @date    2025-12-23
 */
uint8_t mqtt_wait_puback(const MQTT_Client *mqtt_client, uint16_t expected_packet_id, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint8_t recv_buffer[10]; // PUBACK只需�?字节，但多分配一些空�?
    uint32_t attempt;
    uint16_t received;
    uint16_t received_packet_id;
    
    printf("Waiting for PUBACK (expected packet ID: %d, timeout: %d ms)...\n", expected_packet_id, timeout_ms);
    
    for (attempt = 0; attempt < max_attempts; attempt++) {
        // 检查是否有数据到达
        received = w5500_tcp_receivedata(mqtt_client->s, recv_buffer, sizeof(recv_buffer));
        
        if (received >= 4) {
            // 尝试解析PUBACK
            if (mqtt_parse_puback(recv_buffer, received, &received_packet_id) == 0) {
                // 验证报文标识符是否匹�?
                if (received_packet_id == expected_packet_id) {
                    printf("PUBACK received and validated (packet ID: %d)\n", received_packet_id);
                    return 0; // 成功
                } else {
                    printf("PUBACK packet ID mismatch: expected=%d, received=%d\n", 
                           expected_packet_id, received_packet_id);
                    return 1; // 报文标识符不匹配
                }
            } else {
                // 不是PUBACK报文，可能是其他报文
                printf("Received non-PUBACK packet while waiting for PUBACK\n");
                // 继续等待
            }
        } else if (received > 0) {
            // 收到数据但长度不够，可能是其他报�?
            printf("Received incomplete data (%d bytes) while waiting for PUBACK\n", received);
        }
        
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    printf("PUBACK timeout after %d ms (expected packet ID: %d)\n", timeout_ms, expected_packet_id);
    return 1; // 超时
}

/**
 * @brief   解析PUBREC报文[Qos 2]
 * @param   buffer: 接收到的数据缓冲�?
 * @param   data_len: 数据长度
 * @param   packet_id: 解析出的报文标识符指�?
 * @return  0=解析成功�?=解析失败
 * @date    2025-12-23
 */
uint8_t mqtt_parse_pubrec(const uint8_t *buffer, uint16_t data_len, uint16_t *packet_id)
{
    // 验证报文长度
    if (data_len < 4) { // PUBREC至少4字节（固定报�?剩余长度+报文标识符）
        printf("PUBREC packet too short: %d bytes (minimum 4)\n", data_len);
        return 1;
    }
    
    // 验证固定报头
    if (buffer[0] != MQTT_PUBLISH_RECEIVED) { // 0x50
        printf("Not a PUBREC packet: 0x%02X (expected 0x%02X)\n", buffer[0], MQTT_PUBLISH_ACK);
        return 1;
    }
    
    // 验证剩余长度
    if (buffer[1] != 0x02) { // PUBREC剩余长度固定�?字节（报文标识符�?
        printf("Invalid PUBREC remaining length: 0x%02X (expected 0x02)\n", buffer[1]);
        return 1;
    }
    
    // 提取报文标识符（网络字节序，大端�?
    *packet_id = (uint16_t)((buffer[2] << 8) | buffer[3]);
    
    printf("PUBREC parsed successfully: packet_id=%d\n", *packet_id);
    return 0; // 成功
}

/**
 * @brief   等待PUBREC响应（带超时）[Qos 2]
 * @param   mqtt_client: MQTT客户端指�?
 * @param   expected_packet_id: 期望的报文标识符
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  0=成功收到有效响应�?=超时或无效响�?
 * @date    2025-12-23
 */
uint8_t mqtt_wait_pubrec(const MQTT_Client *mqtt_client, uint16_t expected_packet_id, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint8_t recv_buffer[10]; // PUBREC只需�?字节，但多分配一些空�?
    uint32_t attempt;
    uint16_t received;
    uint16_t received_packet_id;
    
    printf("Waiting for PUBREC (expected packet ID: %d, timeout: %d ms)...\n", expected_packet_id, timeout_ms);
    
    for (attempt = 0; attempt < max_attempts; attempt++) {
        // 检查是否有数据到达
        received = w5500_tcp_receivedata(mqtt_client->s, recv_buffer, sizeof(recv_buffer));
        
        if (received >= 4) {
            // 尝试解析PUBREC
            if (mqtt_parse_pubrec(recv_buffer, received, &received_packet_id) == 0) {
                // 验证报文标识符是否匹�?
                if (received_packet_id == expected_packet_id) {
                    printf("PUBREC received and validated (packet ID: %d)\n", received_packet_id);
                    return 0; // 成功
                } else {
                    printf("PUBREC packet ID mismatch: expected=%d, received=%d\n", 
                           expected_packet_id, received_packet_id);
                    return 1; // 报文标识符不匹配
                }
            } else {
                // 不是PUBREC报文，可能是其他报文
                printf("Received non-PUBREC packet while waiting for PUBREC\n");
                // 继续等待
            }
        } else if (received > 0) {
            // 收到数据但长度不够，可能是其他报�?
            printf("Received incomplete data (%d bytes) while waiting for PUBREC\n", received);
        }
        
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    printf("PUBREC timeout after %d ms (expected packet ID: %d)\n", timeout_ms, expected_packet_id);
    return 1; // 超时
}

/**
 * @brief   发送MQTT PUBREL报文
 * @param   mqtt_client: MQTT客户端指�?
 * @param   packet_id: 报文标识�?
 * @return  0=成功�?=失败
 * @date    2025-12-23
 */
uint8_t mqtt_send_pubrel(MQTT_Client *mqtt_client, uint16_t packet_id)
{
    uint8_t retry;
    uint16_t sent;
    
    printf("Sending PUBREL (packet ID: %d)...\n", packet_id);
    
    for (retry = 0; retry < MQTT_QOS2_PUBREL_MAX_RETRIES; retry++) {
        // PUBREL报文：固定报�?x62，剩余长�?x02
        send_buffer[0] = MQTT_PUBLISH_RELEASE;  // 0x62
        send_buffer[1] = 0x02;               // 剩余长度
        send_buffer[2] = (packet_id >> 8) & 0xFF;  // 报文标识�?高位)
        send_buffer[3] = packet_id & 0xFF;         // 报文标识�?低位)
        
        // 发送PUBREL报文，使用MQTT默认端口1883
        sent = w5500_tcp_senddata(mqtt_client->s, mqtt_client->local_port, 
                      mqtt_client->dest_ip, 1883, 0, send_buffer, 4);
        if (sent > 0) {
            printf("PUBREL sent successfully (attempt %d/%d)\n", retry + 1, MQTT_QOS2_PUBREL_MAX_RETRIES);
            return 0; // 成功
        }
        
        printf("Failed to send PUBREL (attempt %d/%d)\n", retry + 1, MQTT_QOS2_PUBREL_MAX_RETRIES);
        os_delay_ms(100); // 短暂延迟后重�?
    }
    
    printf("PUBREL failed after %d attempts\n", MQTT_QOS2_PUBREL_MAX_RETRIES);
    return 1; // 失败
}

/**
 * @brief   解析PUBCOMP报文[Qos 2]
 * @param   buffer: 接收到的数据缓冲�?
 * @param   data_len: 数据长度
 * @param   packet_id: 解析出的报文标识符指�?
 * @return  0=解析成功�?=解析失败
 * @date    2025-12-23
 */
uint8_t mqtt_parse_pubcomp(const uint8_t *buffer, uint16_t data_len, uint16_t *packet_id)
{
    // 验证报文长度
    if (data_len < 4) { // PUBCOMP至少4字节（固定报�?剩余长度+报文标识符）
        printf("PUBCOMP packet too short: %d bytes (minimum 4)\n", data_len);
        return 1;
    }
    
    // 验证固定报头
    if (buffer[0] != MQTT_PUBLISH_COMPLETE) { // 0x70
        printf("Not a PUBCOMP packet: 0x%02X (expected 0x%02X)\n", buffer[0], MQTT_PUBLISH_ACK);
        return 1;
    }
    
    // 验证剩余长度
    if (buffer[1] != 0x02) { // PUBCOMP剩余长度固定�?字节（报文标识符�?
        printf("Invalid PUBCOMP remaining length: 0x%02X (expected 0x02)\n", buffer[1]);
        return 1;
    }
    
    // 提取报文标识符（网络字节序，大端�?
    *packet_id = (uint16_t)((buffer[2] << 8) | buffer[3]);
    
    printf("PUBCOMP parsed successfully: packet_id=%d\n", *packet_id);
    return 0; // 成功
}

/**
 * @brief   等待PUBCOMP响应（带超时）[Qos 2]
 * @param   mqtt_client: MQTT客户端指�?
 * @param   expected_packet_id: 期望的报文标识符
 * @param   timeout_ms: 超时时间（毫秒）
 * @return  0=成功收到有效响应�?=超时或无效响�?
 * @date    2025-12-23
 */
uint8_t mqtt_wait_pubcomp(const MQTT_Client *mqtt_client, uint16_t expected_packet_id, uint32_t timeout_ms)
{
    uint32_t max_attempts = timeout_ms / 10; // �?0ms检查一�?
    uint8_t recv_buffer[10]; // PUBCOMP只需�?字节，但多分配一些空�?
    uint32_t attempt;
    uint16_t received;
    uint16_t received_packet_id;
    
    printf("Waiting for PUBCOMP (expected packet ID: %d, timeout: %d ms)...\n", expected_packet_id, timeout_ms);
    
    for (attempt = 0; attempt < max_attempts; attempt++) {
        // 检查是否有数据到达
        received = w5500_tcp_receivedata(mqtt_client->s, recv_buffer, sizeof(recv_buffer));
        
        if (received >= 4) {
            // 尝试解析PUBCOMP
            if (mqtt_parse_pubcomp(recv_buffer, received, &received_packet_id) == 0) {
                // 验证报文标识符是否匹�?
                if (received_packet_id == expected_packet_id) {
                    printf("PUBCOMP received and validated (packet ID: %d)\n", received_packet_id);
                    return 0; // 成功
                } else {
                    printf("PUBCOMP packet ID mismatch: expected=%d, received=%d\n", 
                           expected_packet_id, received_packet_id);
                    return 1; // 报文标识符不匹配
                }
            } else {
                // 不是PUBCOMP报文，可能是其他报文
                printf("Received non-PUBCOMP packet while waiting for PUBCOMP\n");
                // 继续等待
            }
        } else if (received > 0) {
            // 收到数据但长度不够，可能是其他报�?
            printf("Received incomplete data (%d bytes) while waiting for PUBCOMP\n", received);
        }
        
        os_delay_ms(10); // 每次检查间�?0ms
    }
    
    printf("PUBCOMP timeout after %d ms (expected packet ID: %d)\n", timeout_ms, expected_packet_id);
    return 1; // 超时
}

/**
 * @brief   发送MQTT发布消息（PUBLISH）报�?
 * @param   mqtt_client: MQTT客户端指�?
 * @param   topic: 发布主题
 * @param   payload: 消息内容指针
 * @param   payload_len: 消息内容长度
 * @param   qos: 服务质量等级 (0, 1, �?2)
 * @param   retain: 保留标志 (0=不保�? 1=保留)
 * @return  0=成功�?=失败
 * @note    改进版实现，支持QoS 1确认
 * @date    2025-12-23
 */
uint8_t mqtt_publish(MQTT_Client *mqtt_client, const char* topic, 
                     const uint8_t* payload, uint16_t payload_len, 
                     uint8_t qos, uint8_t retain)
{
    uint16_t topic_len;
    uint8_t retry;
    uint16_t packet_id;

    // 检查输入参�?
    if (mqtt_client == NULL || topic == NULL) {
        printf("mqtt_publish: Invalid parameters\n");
        return 1;
    }
    
    // 检查QoS值是否有�?
    if (qos > 2) {
        printf("mqtt_publish: Invalid QoS value: %d (must be 0, 1, or 2)\n", qos);
        return 1;
    }
    
    // 检查主题长�?
    topic_len = (uint16_t)strlen(topic);
    if (topic_len == 0) {
        printf("mqtt_publish: Topic cannot be empty\n");
        return 1;
    }
    
    // 检查主题长度是否超过限制（MQTT协议限制�?
    if (topic_len > 65535) {
        printf("mqtt_publish: Topic too long (max 65535 characters)\n");
        return 1;
    }
    
    packet_id = mqtt_get_packet_id(mqtt_client);
    
    for (retry = 0; retry < MQTT_PUBLISH_MAX_RETRIES; retry++) {
        uint8_t *buf = send_buffer;
        uint16_t pos = 0;
        uint8_t remaining_len_bytes;
        uint32_t remaining_length;
        uint8_t fixed_header;
        uint8_t remaining_len_pos;
        uint16_t var_header_start;
        uint16_t i;
        uint16_t move_amount;
        uint16_t src_start;
        uint16_t data_length;
        uint16_t sent;
        
        printf("MQTT publish attempt %d/%d: topic='%s', qos=%d, retain=%d, payload_len=%d\n", 
               retry + 1, MQTT_PUBLISH_MAX_RETRIES, topic, qos, retain, payload_len);
        
        // 1. 构建固定报头
        // 根据QoS和RETAIN设置命令字节
        fixed_header = MQTT_PUBLISH_MESSAGE_BASE; // 0x30 (QoS 0, DUP=0, RETAIN=0)
        
        if (qos == 1) {
            // 如果是重试，设置DUP标志
            if (retry > 0) {
                fixed_header = MQTT_PUBLISH_DUP_QOS1; // 0x3A (DUP=1, QoS=01, RETAIN=0)
                printf("  Setting DUP flag for retry %d\n", retry);
            } else {
                fixed_header = MQTT_PUBLISH_QOS1; // 0x32 (DUP=0, QoS=01, RETAIN=0)
            }
        } else if (qos == 2) {
            // 如果是重试，设置DUP标志
            if (retry > 0) {
                fixed_header = MQTT_PUBLISH_DUP_QOS2; // 0x3C (DUP=1, QoS=10, RETAIN=0)
                printf("  Setting DUP flag for QoS 2 retry %d\n", retry);
            } else {
                fixed_header = MQTT_PUBLISH_QOS2; // 0x34 (DUP=0, QoS=10, RETAIN=0)
    }
        }
        
        // 设置保留标志
        if (retain) {
            fixed_header |= MQTT_PUBLISH_RETAIN; // 设置RETAIN�?
        }
        
        buf[pos++] = fixed_header;
        
        // 2. 预留剩余长度位置（先�?，最后计算）
        remaining_len_pos = pos;
        pos += 4; // 最大可�?字节
        
        // 3. 可变报头开始位置（用于计算剩余长度�?
        var_header_start = pos;
        
        // 3.1 主题名长度（2字节）和主题�?
        pos += mqtt_encode_fixed_string(topic, topic_len, &buf[pos]);
        
        // 3.2 QoS 1/2时需要报文标识符
        if (qos > 0) {
            buf[pos++] = (uint8_t)((packet_id >> 8) & 0xFF); // 高字�?
            buf[pos++] = (uint8_t)(packet_id & 0xFF);        // 低字�?
            printf("  Using packet ID: %d for QoS %d\n", packet_id, qos);
        }
        
        // 4. 有效载荷：消息内�?
        if (payload != NULL && payload_len > 0) {
            // 检查缓冲区是否足够
            if (pos + payload_len > MQTT_SEND_BUFFER_SIZE) {
                printf("mqtt_publish: Payload too large for buffer (max %d bytes)\n", 
                       MQTT_SEND_BUFFER_SIZE - pos);
                return 1;
            }
            
            // 复制消息内容
            for (i = 0; i < payload_len; i++) {
                buf[pos++] = payload[i];
            }
        }
        
        // 5. 计算剩余长度并编�?
        remaining_length = pos - var_header_start;
        remaining_len_bytes = mqtt_encode_remaining_length(remaining_length, &buf[remaining_len_pos]);
        
        // 6. 如果编码的字节数小于4，需要移动数�?
        if (remaining_len_bytes < 4) {
            // 计算需要移动的数据�?
            move_amount = 4 - remaining_len_bytes;
            src_start = remaining_len_pos + 4;
            data_length = pos - src_start;
            
            // 使用memmove安全移动数据（支持重叠区域）
            memmove(&buf[remaining_len_pos + remaining_len_bytes], 
                    &buf[src_start], 
                    data_length);
            
            // 更新位置（去掉多余的空隙�?
            pos -= move_amount;
        }
        
        // 7. 发送PUBLISH报文
        sent = w5500_tcp_senddata(mqtt_client->s, mqtt_client->local_port, 
                      mqtt_client->dest_ip, 1883, 0, send_buffer, pos);
        
        if (sent == 0) {
            printf("Failed to send PUBLISH packet (attempt %d)\n", retry + 1);
            os_delay_ms(100); // 短暂延迟后重�?
            continue; // 发送失败，继续重试
        }
        
        printf("PUBLISH request sent successfully (topic: '%s', total bytes: %d)\n", 
               topic, sent);
        
        // 8. 根据QoS级别处理确认
        switch (qos) {
            case 0:
                // QoS 0: 无需确认，直接返回成�?
                printf("QoS 0 publish successful (no confirmation required)\n");
                return 0; // 成功
                
            case 1:
                // QoS 1: 等待PUBACK确认
                printf("Waiting for PUBACK confirmation (packet ID: %d)...\n", packet_id);
                if (mqtt_wait_puback(mqtt_client, packet_id, MQTT_PUBACK_TIMEOUT_MS) == 0) {
                    printf("QoS 1 publish successful (confirmed by PUBACK)\n");
                    return 0; // 成功
                } else {
                    printf("QoS 1 publish failed: PUBACK timeout or invalid (attempt %d)\n", retry + 1);
                    // 准备重发（下一次循环会设置DUP标志�?
                    os_delay_ms(100); // 短暂延迟后重�?
                    continue; // 继续重试循环
                }
                // break; // 不可达的代码，已移除
                
            case 2: {
                uint8_t pubrec_success;
                uint8_t pubrel_success;
                uint8_t pubrec_retry;
                uint8_t pubrel_retry;
                uint8_t pubcomp_retry;

                // QoS 2: 完整四步握手流程
                printf("Starting QoS 2 publish flow (packet ID: %d)...\n", packet_id);
                
                // 步骤1: 发送PUBLISH报文（已发送）
                printf("PUBLISH sent, waiting for PUBREC...\n");
                
                // 步骤2: 等待PUBREC确认
                pubrec_success = 0;
                for (pubrec_retry = 0; pubrec_retry < MQTT_QOS2_PUBREC_MAX_RETRIES; pubrec_retry++) {
                    if (mqtt_wait_pubrec(mqtt_client, packet_id, MQTT_QOS2_PUBREC_TIMEOUT_MS) == 0) {
                        printf("PUBREC received successfully (attempt %d/%d)\n", 
                               pubrec_retry + 1, MQTT_QOS2_PUBREC_MAX_RETRIES);
                        pubrec_success = 1;
                        break; // 成功收到PUBREC，跳出重试循�?
                    }
                    printf("PUBREC timeout (attempt %d/%d)\n", 
                           pubrec_retry + 1, MQTT_QOS2_PUBREC_MAX_RETRIES);
                }
                
                // 如果PUBREC等待失败，回到外层循环重发PUBLISH
                if (!pubrec_success) {
                    printf("PUBREC failed after %d attempts, will retry PUBLISH\n", 
                           MQTT_QOS2_PUBREC_MAX_RETRIES);
                    os_delay_ms(100);
                    continue; // 回到外层循环，重发PUBLISH
                }
                
                // 步骤3: 发送PUBREL报文
                printf("Sending PUBREL...\n");
                pubrel_success = 0;
                for (pubrel_retry = 0; pubrel_retry < MQTT_QOS2_PUBREL_MAX_RETRIES; pubrel_retry++) {
                    if (mqtt_send_pubrel(mqtt_client, packet_id) == 0) {
                        printf("PUBREL sent successfully (attempt %d/%d)\n", 
                               pubrel_retry + 1, MQTT_QOS2_PUBREL_MAX_RETRIES);
                        pubrel_success = 1;
                        break; // 成功发送PUBREL，跳出重试循�?
                    }
                    printf("PUBREL send failed (attempt %d/%d)\n", 
                           pubrel_retry + 1, MQTT_QOS2_PUBREL_MAX_RETRIES);
                }
                
                // 如果PUBREL发送失败，回到外层循环重发PUBLISH
                if (!pubrel_success) {
                    printf("PUBREL failed after %d attempts, will end\n", 
                           MQTT_QOS2_PUBREL_MAX_RETRIES);
                    os_delay_ms(100);
                    return 1; // 直接返回失败
                }
                
                // 步骤4: 等待PUBCOMP确认
                printf("Waiting for PUBCOMP...\n");
                for (pubcomp_retry = 0; pubcomp_retry < MQTT_QOS2_PUBCOMP_MAX_RETRIES; pubcomp_retry++) {
                    if (mqtt_wait_pubcomp(mqtt_client, packet_id, MQTT_QOS2_PUBCOMP_TIMEOUT_MS) == 0) {
                        printf("PUBCOMP received successfully (attempt %d/%d)\n", 
                               pubcomp_retry + 1, MQTT_QOS2_PUBCOMP_MAX_RETRIES);
                        printf("QoS 2 publish completed successfully!\n");
                        return 0; // 成功完成QoS 2流程
                    }
                    
                    printf("PUBCOMP timeout (attempt %d/%d)\n", 
                           pubcomp_retry + 1, MQTT_QOS2_PUBCOMP_MAX_RETRIES);
                    
                    // 如果PUBCOMP等待失败，重发PUBREL（除非是最后一次重试）
                    if (pubcomp_retry < MQTT_QOS2_PUBCOMP_MAX_RETRIES - 1) {
                        printf("PUBCOMP timeout, resending PUBREL...\n");
                        // 重新发送PUBREL，然后继续等待PUBCOMP
                        if (mqtt_send_pubrel(mqtt_client, packet_id) != 0) {
                            printf("Failed to resend PUBREL, will retry PUBLISH\n");
                            os_delay_ms(100);
                            continue; // 回到外层循环，重发PUBLISH
                        }
                    } else {
                        // 所有PUBCOMP重试都失败，回到外层循环重发PUBLISH
                        printf("PUBCOMP failed after %d attempts, will end\n", 
                               MQTT_QOS2_PUBCOMP_MAX_RETRIES);
                        os_delay_ms(100);
                       return 1; // 直接返回失败
                    }
                }
                
                // 理论上不会执行到这里，因为上面的循环要么成功返回，要么continue
                printf("Unexpected error in QoS 2 flow\n");
                return 1; // 失败
            }
                
            default:
                printf("Invalid QoS level: %d\n", qos);
                return 1; // 失败
        }
    }
    
    // 所有重试都失败
    printf("MQTT publish failed after %d attempts\n", MQTT_PUBLISH_MAX_RETRIES);
    return 1; // 失败
}

/*************************************************
 * 接收数据包解析功能实�?
 *************************************************/

/**
 * @brief   存储PUBLISH消息到接收队�?
 * @param   client: MQTT客户端指�?
 * @param   publish: 要存储的PUBLISH消息指针
 * @return  0=成功�?=失败（队列已满）
 * @date    2025-12-25
 */
uint8_t mqtt_store_publish_message(MQTT_Client* client, const MQTT_RecvPublish* publish)
{
    MQTT_RecPubQueue* queue;
    uint8_t index;

    if (client == NULL || publish == NULL) {
        return 1;
    }
    
    queue = &client->recv_queue;
    
    //20260408新增：队列满时丢弃最旧消息，优先保留最新控制命令
    if (queue->count >= MQTT_RECV_QUEUE_DEPTH) {
        queue->read_index = (queue->read_index + 1U) % MQTT_RECV_QUEUE_DEPTH;
        queue->count--;
        printf("MQTT接收队列已满，丢弃最旧消息\n");
    }
    
    // 存储消息
    index = queue->write_index;
    memcpy(&queue->messages[index], publish, sizeof(MQTT_RecvPublish));
    queue->count++;
    
    // 更新写索引（环形缓冲区）
    queue->write_index = (queue->write_index + 1U) % MQTT_RECV_QUEUE_DEPTH;
    
    printf("PUBLISH消息已存储到队列，当前队列大�? %d\n", queue->count);
    return 0;
}

/**
 * @brief   从接收队列获取PUBLISH消息
 * @param   client: MQTT客户端指�?
 * @param   publish: 存储获取的消息的指针
 * @return  0=成功�?=失败（队列为空）
 * @date    2025-12-25
 */
uint8_t mqtt_get_publish_message(MQTT_Client* client, MQTT_RecvPublish* publish)
{
    MQTT_RecPubQueue* queue;
    uint8_t index;

    if (client == NULL || publish == NULL) {
        return 1;
    }
    
    queue = &client->recv_queue;
    
    // 检查队列是否为�?
    if (queue->count == 0) {
        return 1;
    }
    
    // 获取消息
    index = queue->read_index;
    memcpy(publish, &queue->messages[index], sizeof(MQTT_RecvPublish));
    queue->count--;
    
    // 更新读索引（环形缓冲区）
    queue->read_index = (queue->read_index + 1U) % MQTT_RECV_QUEUE_DEPTH;
    
    return 0;
}

/**
 * @brief   清除接收队列中的所有消�?
 * @param   client: MQTT客户端指�?
 * @date    2025-12-25
 */
void mqtt_clear_publish_queue(MQTT_Client* client)
{
    MQTT_RecPubQueue* queue;

    if (client == NULL) {
        return;
    }
    
    queue = &client->recv_queue;
    queue->count = 0;
    queue->read_index = 0;
    queue->write_index = 0;
    
    printf("MQTT接收队列已清空\n");
}

/**
 * @brief   检查接收队列中是否有消�?
 * @param   client: MQTT客户端指�?
 * @return  1=有消息，0=无消�?
 * @date    2025-12-25
 */
uint8_t mqtt_has_publish_message(MQTT_Client* client)
{
    if (client == NULL) {
        return 0;
    }
    
    return (client->recv_queue.count > 0) ? 1 : 0;
}

/**
 * @brief   解析PUBLISH报文
 * @param   data: 接收到的数据缓冲�?
 * @param   len: 数据长度
 * @param   publish: 解析出的PUBLISH消息指针
 * @return  0=解析成功，其�?解析失败（错误码�?
 * @date    2025-12-25
 */
uint8_t mqtt_parse_publish(const uint8_t* data, uint16_t len, MQTT_RecvPublish* publish)
{
    uint8_t fixed_header;
    uint8_t packet_type;
    uint32_t remaining_length;
    uint8_t length_bytes;
    uint32_t total_length;
    uint16_t var_header_start;
    uint16_t pos;
    uint16_t topic_len;
    uint8_t topic_len_bytes;
    uint32_t payload_len;
    uint32_t copy_len;

    if (data == NULL || len < 4 || publish == NULL) {
        printf("mqtt_parse_publish: 无效参数\n");
        return MQTT_PARSE_INVALID_HEADER;
    }
    
    // 清空输出结构�?
    memset(publish, 0, sizeof(MQTT_RecvPublish));
    
    // 1. 解析固定报头
    fixed_header = data[0];
    packet_type = fixed_header & 0xF0;
    
    // 验证是否是PUBLISH报文
    if ((packet_type & 0xF0) != MQTT_PUBLISH_MESSAGE_BASE) {
        printf("mqtt_parse_publish: 不是PUBLISH报文，类�? 0x%02X\n", packet_type);
        return MQTT_PARSE_UNKNOWN_PACKET;
    }
    
    // 提取标志�?
    publish->dup = (fixed_header & 0x08) >> 3;      /* �?位是DUP */
    publish->qos = (fixed_header & 0x06) >> 1;      /* �?-2位是QoS */
    publish->retain = fixed_header & 0x01;          /* �?位是RETAIN */
    
    // 2. 解码剩余长度
    length_bytes = mqtt_decode_remaining_length(&data[1], &remaining_length);
    
    if (length_bytes == 0) {
        printf("mqtt_parse_publish: 剩余长度解码失败\n");
        return MQTT_PARSE_INVALID_LENGTH;
    }
    
    // 验证数据长度是否足够
    total_length = 1 + length_bytes + remaining_length;
    if (len < total_length) {
        printf("mqtt_parse_publish: 数据不完整，需�?%d 字节，实�?%d 字节\n", total_length, len);
        return MQTT_PARSE_INCOMPLETE;
    }
    
    // 3. 解析可变报头
    var_header_start = (uint16_t)(1 + length_bytes);
    pos = var_header_start;
    
    // 3.1 解析主题名长�?
    topic_len_bytes = mqtt_decode_fixed_length(&data[pos], &topic_len);
    pos += topic_len_bytes;
    
    // 验证主题名长�?
    if (topic_len == 0 || topic_len > sizeof(publish->topic) - 1) {
        printf("mqtt_parse_publish: 主题名长度无�? %d\n", topic_len);
        return MQTT_PARSE_INVALID_HEADER;
    }
    
    // 3.2 复制主题�?
    if (pos + topic_len > len) {
        printf("mqtt_parse_publish: 主题名超出数据范围\n");
        return MQTT_PARSE_INCOMPLETE;
    }
    
    memcpy(publish->topic, &data[pos], topic_len);
    publish->topic[topic_len] = '\0';  /* 确保以null结尾 */
    publish->topic_len = topic_len;
    pos += topic_len;
    
    // 3.3 解析报文标识符（QoS>0时）
    if (publish->qos > 0) {
        if (pos + 2 > len) {
            printf("mqtt_parse_publish: 报文标识符超出数据范围\n");
            return MQTT_PARSE_INCOMPLETE;
        }
        
        publish->packet_id = (data[pos] << 8) | data[pos + 1];
        pos += 2;
    }
    
    // 4. 解析有效载荷
    payload_len = remaining_length - (pos - var_header_start);
    
    if (payload_len > 0) {
        // 计算实际可复制的长度
        copy_len = payload_len;
        if (copy_len > sizeof(publish->payload) - 1) {
            copy_len = sizeof(publish->payload) - 1;
            printf("mqtt_parse_publish: 有效载荷过长，截断为 %d 字节\n", copy_len);
        }
        
        if (pos + copy_len > len) {
            printf("mqtt_parse_publish: 有效载荷超出数据范围\n");
            return MQTT_PARSE_INCOMPLETE;
        }
        
        memcpy(publish->payload, &data[pos], copy_len);
        publish->payload[copy_len] = '\0';  /* 确保以null结尾 */
        publish->payload_length = copy_len;
    }
    
    publish->valid = 1;
    
    printf("PUBLISH报文解析成功: 主题='%s', QoS=%d, 报文标识�?%d, 有效载荷长度=%d\n",
           publish->topic, publish->qos, publish->packet_id, publish->payload_length);
    
    return MQTT_PARSE_OK;
}

/**
 * @brief   对入站QoS 1 PUBLISH发送PUBACK
 * @param   client: MQTT客户端指针
 * @param   packet_id: 入站PUBLISH报文标识符
 * @return  0=成功, 1=失败
 * @date    2026-04-08
 */
static uint8_t mqtt_send_inbound_puback(MQTT_Client *client, uint16_t packet_id)
{
    uint8_t ack_packet[4];
    uint16_t sent;

    if ((client == NULL) || (packet_id == 0U)) {
        return 1;
    }

    ack_packet[0] = MQTT_PUBLISH_ACK;
    ack_packet[1] = 0x02;
    ack_packet[2] = (uint8_t)((packet_id >> 8) & 0xFF);
    ack_packet[3] = (uint8_t)(packet_id & 0xFF);

    sent = w5500_tcp_senddata(client->s,
                              client->local_port,
                              client->dest_ip,
                              1883,
                              0,
                              ack_packet,
                              sizeof(ack_packet));
    if (sent != sizeof(ack_packet)) {
        printf("Failed to send inbound PUBACK, packet_id=%u sent=%u\n",
               (unsigned)packet_id,
               (unsigned)sent);
        return 1;
    }

    printf("Inbound PUBACK sent, packet_id=%u\n", (unsigned)packet_id);
    return 0;
}

/**
 * @brief   处理MQTT报文（主处理函数�?
 * @param   client: MQTT客户端指�?
 * @return  0=成功处理，其�?错误�?
 * @date    2025-12-25
 */
uint8_t mqtt_process_packet(MQTT_Client* client)
{
    uint8_t packet_buffer[1024];
    uint16_t read_len;
    uint8_t fixed_header;
    uint8_t packet_type;
    uint32_t remaining_length;
    uint8_t length_bytes;
    uint32_t total_length;

    if (client == NULL) {
        return 1;
    }

    //20260407新增：AP1工程统一使用轮询接收，不依赖w5500_int中断队列

    read_len = w5500_tcp_receivedata(client->s, packet_buffer, sizeof(packet_buffer));
    if (read_len < 2) {
        return 2;  /* 数据不足 */
    }

    fixed_header = packet_buffer[0];
    packet_type = fixed_header & 0xF0;

    length_bytes = mqtt_decode_remaining_length(&packet_buffer[1], &remaining_length);
    if (length_bytes == 0) {
        printf("mqtt_process_packet: remaining length decode failed\n");
        return 4;
    }

    total_length = 1 + length_bytes + remaining_length;
    if (read_len < total_length) {
        return 5;  /* 报文不完整 */
    }
    
    /* 8. 根据报文类型调用不同的处理函�?*/
    switch (packet_type)
    {
        case MQTT_CONNECT_ACK:      /* 0x20 */
            printf("收到CONNACK报文（预留接口）\n");
            /* 预留接口，后续接入现有的mqtt_parse_connack函数 */
            break;
            
        case MQTT_PUBLISH_MESSAGE_BASE:  /* 0x30-0x3F */
            /* 调用新的mqtt_parse_publish函数 */
            printf("收到PUBLISH报文，开始解�?..\n");
            {
                MQTT_RecvPublish publish_msg;
                uint8_t parse_result = mqtt_parse_publish(packet_buffer, read_len, &publish_msg);
                
                if (parse_result == MQTT_PARSE_OK) {
                    if (mqtt_store_publish_message(client, &publish_msg) == 0) {
                        printf("PUBLISH报文解析成功并存储到队列\n");
                    } else {
                        printf("PUBLISH报文存储失败（队列可能已满）\n");
                    }

                    if (publish_msg.qos == 1U) {
                        //20260408新增：入站QoS1必须回PUBACK，避免Broker重复投递同一命令
                        if (mqtt_send_inbound_puback(client, publish_msg.packet_id) != 0) {
                            printf("PUBLISH QoS1 PUBACK发送失败，packet_id=%u\n",
                                   (unsigned)publish_msg.packet_id);
                        }
                    }
                } else {
                    printf("PUBLISH报文解析失败，错误码: %d\n", parse_result);
                }
            }
            break;
            
        case MQTT_PUBLISH_ACK:      /* 0x40 */
            printf("收到PUBACK报文（预留接口）\n");
            /* 预留接口，后续接入现有的mqtt_parse_puback函数 */
            break;
            
        case MQTT_SUBSCRIBE_ACK:    /* 0x90 */
            printf("收到SUBACK报文（预留接口）\n");
            /* 预留接口，后续接入现有的mqtt_parse_suback函数 */
            break;
            
        case MQTT_PING_RESPONSE:    /* 0xD0 */
            printf("收到PINGRESP报文（心跳响应）\n");
            /* 心跳响应，简单处�?*/
            break;
            
        default:
            printf("未知的MQTT报文类型: 0x%02X\n", packet_type);
            break;
    }
    
    return 0;
}

