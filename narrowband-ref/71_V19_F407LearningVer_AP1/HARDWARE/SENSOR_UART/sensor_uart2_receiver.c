#include <string.h>
#include "sensor_uart2_receiver.h"

void Sensor_UART2_ParseAndPostFromGlobalBuf(void)
{
    uint16_t head;
    uint16_t tail;
    uint16_t avail;
    uint16_t copy_len;
    uint16_t first;
    uint16_t frame_start_offset;
    uint16_t frame_total_need;
    uint16_t frame_len;
    uint16_t i;
    uint16_t frame_payload_len;
    uint8_t sender_id;
    uint8_t service_type;
    struct ESP_message *msg;
    static uint8_t temp[ESP_RING_SIZE];

    lock_irq();
    head = esp_ring_head;
    tail = esp_ring_tail;
    unlock_irq();

    avail = ring_available(head, tail);
    if (avail == 0)
    {
        return;
    }

    copy_len = avail;
    if (copy_len > (ESP_RING_SIZE - 1))
    {
        copy_len = ESP_RING_SIZE - 1;
    }

    if ((uint16_t)(tail + copy_len) <= ESP_RING_SIZE)
    {
        memcpy(temp, &esp_ring_buf[tail], copy_len);
    }
    else
    {
        first = (uint16_t)(ESP_RING_SIZE - tail);
        memcpy(temp, &esp_ring_buf[tail], first);
        memcpy(temp + first, &esp_ring_buf[0], (uint16_t)(copy_len - first));
    }

    frame_start_offset = 0xFFFF;
    for (i = 0; i < copy_len; i++)
    {
        if (temp[i] == WIFI_FRAME_START)
        {
            frame_start_offset = i;
            break;
        }
    }

    if (frame_start_offset == 0xFFFF)
    {
        if (avail <= copy_len)
        {
            lock_irq();
            esp_ring_tail = (uint16_t)((esp_ring_tail + copy_len) % ESP_RING_SIZE);
            unlock_irq();
        }
        return;
    }

    if ((copy_len - frame_start_offset) < 4)
    {
        return;
    }

    service_type = temp[frame_start_offset + 1];
    if ((service_type != CONTROL_SERVICE) &&
        (service_type != CHAT_SERVICE) &&
        (service_type != DATA_SERVICE))
    {
        //20260407调整：仅接收当前启用的服务类型，未知服务帧直接丢弃
        lock_irq();
        esp_ring_tail = (uint16_t)((esp_ring_tail + frame_start_offset + 1) % ESP_RING_SIZE);
        unlock_irq();
        return;
    }

    frame_payload_len = temp[frame_start_offset + 3];

    frame_len = (uint16_t)(4 + frame_payload_len);
    frame_total_need = (uint16_t)(frame_start_offset + frame_len);

    if (copy_len < frame_total_need)
    {
        return;
    }

    msg = esp_msg_alloc();
    if (msg == 0)
    {
        lock_irq();
        esp_ring_tail = (uint16_t)((esp_ring_tail + frame_total_need) % ESP_RING_SIZE);
        unlock_irq();
        return;
    }

    sender_id = 0xFF;
    //20260326新增：sensor_connect原始帧模式下，DATA_UPLOAD/DATA_UPLOAD_EMG保留“payload首字节=发送方ID”逻辑
    if ((temp[frame_start_offset + 1] == DATA_SERVICE) &&
        ((temp[frame_start_offset + 2] == DATA_UPLOAD) || (temp[frame_start_offset + 2] == DATA_UPLOAD_EMG)) &&
        (frame_payload_len > 0))
    {
        sender_id = temp[frame_start_offset + 4];
    }

    memset(msg, 0, sizeof(struct ESP_message));
    msg->sender[0] = sender_id;
    msg->sender[1] = 0xFF;
    msg->sender[2] = 0x00;

    if (frame_len > sizeof(msg->data))
    {
        esp_msg_free(msg);
        lock_irq();
        esp_ring_tail = (uint16_t)((esp_ring_tail + frame_total_need) % ESP_RING_SIZE);
        unlock_irq();
        return;
    }

    msg->len = frame_len;
    memcpy(msg->data, &temp[frame_start_offset], frame_len);

    process_post(&Node_Sensor_Datatrans_process, PROCESS_EVENT_POLL, msg);

    lock_irq();
    esp_ring_tail = (uint16_t)((esp_ring_tail + frame_total_need) % ESP_RING_SIZE);
    unlock_irq();
}
