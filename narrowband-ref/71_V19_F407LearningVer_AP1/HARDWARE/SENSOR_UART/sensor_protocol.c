#include <stdlib.h>
#include <string.h>
#include "sensor_protocol.h"

u8 parse_wifi_frame(struct ESP_message *msg, WIFI_Frame *wifi_frame)
{
    uint8_t *buf;
    uint16_t buflen;
    uint8_t service_type;
    uint8_t msg_type;
    uint16_t data_len;
    uint16_t message_len;

    if (!msg || !wifi_frame) return 0;
    if (msg->len < 4) return 0;

    buf = msg->data;
    buflen = msg->len;

    if (buf[0] != WIFI_FRAME_START) return 0;

    service_type = buf[1];
    if ((service_type != CONTROL_SERVICE) &&
        (service_type != CHAT_SERVICE) &&
        (service_type != DATA_SERVICE))
    {
        //20260407调整：仅接收当前启用的业务服务类型
        return 0;
    }

    msg_type = buf[2];
    data_len = buf[3];
    message_len = data_len;

    if ((uint16_t)(4 + message_len) > buflen) return 0;

    wifi_frame->service_type = service_type;
    wifi_frame->msg_type = msg_type;
    wifi_frame->len = data_len;

    if (message_len > 0)
    {
        wifi_frame->message = (uint8_t *)malloc(message_len);
        if (!wifi_frame->message)
        {
            wifi_frame->len = 0;
            return 0;
        }
        memcpy(wifi_frame->message, &buf[4], message_len);
    }
    else
    {
        wifi_frame->message = NULL;
    }

    return 1;
}

void Wifi_Service(const WIFI_Frame *wifi_frame, struct ESP_message *msg)
{
    if (!wifi_frame || !msg) return;

    switch (wifi_frame->service_type)
    {
    case CONTROL_SERVICE:
        switch (wifi_frame->msg_type)
        {
        case CONTROL_REQUEST:
            break;
        case CONTROL_RESPONSE:
            Wifi_control_response(wifi_frame, msg);
            break;
        default:
            break;
        }
        break;
    case CHAT_SERVICE:
        switch (wifi_frame->msg_type)
        {
        case CHAT_SEND:
            if (CHAT_RELIABLE != 0)
            {
                Send_Chat(wifi_frame, msg);
            }
            else
            {
                Wifi_chat_send(wifi_frame, msg);
            }
            break;
        case CHAT_RECEIVE:
            Wifi_chat_receive(wifi_frame, msg);
            break;
        default:
            break;
        }
        break;
    case DATA_SERVICE:
        switch (wifi_frame->msg_type)
        {
        case DATA_UPLOAD:
            Wifi_data_response(wifi_frame, msg);
            break;
        case DATA_UPLOAD_EMG:
            Wifi_data_response_emg(wifi_frame, msg);
            break;
        default:
            break;
        }
        break;
    default:
        break;
    }
}

void Wifi_Free_Frame(WIFI_Frame *frame)
{
    if (!frame) return;
    if (frame->message)
    {
        free(frame->message);
        frame->message = NULL;
    }
}
