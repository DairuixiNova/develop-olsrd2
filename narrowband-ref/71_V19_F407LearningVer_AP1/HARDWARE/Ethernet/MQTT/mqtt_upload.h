#ifndef __MQTT_UPLOAD_H__
#define __MQTT_UPLOAD_H__

#include "sys.h"
#include "net/linkaddr.h"

typedef struct
{
	linkaddr_t edge_addr;
	uint8_t sensor_id;
	uint8_t cmd;
	uint16_t req_id;
	uint16_t rate_sec;
} mqtt_control_request_t;

//20260407新增：Root上传MQTT适配层初始化
void mqtt_upload_init(void);

//20260407新增：Root上传MQTT适配层，返回0表示成功
int mqtt_upload_data(const char *topic, const uint8_t *payload, uint16_t len);

//20260407新增：Root上传MQTT适配层轮询（连接健康与轻量保活）
void mqtt_upload_poll(void);

//20260408新增：Root侧弹出一条待下发控制命令（返回0表示成功）
int mqtt_upload_pop_control_request(mqtt_control_request_t *out_req);

//20260408新增：Root收到边缘控制响应后回调MQTT业务ACK状态机
void mqtt_upload_on_control_response(const linkaddr_t *edge_addr, const uint8_t *payload, uint8_t len);

#endif
