#ifndef _SENSOR_FUNCTION_H_
#define _SENSOR_FUNCTION_H_

#include <stdint.h>
#include <sys/process.h>

//20260325新增：UART2协议帧常量（对齐AP1的sensor_connect=1语义）
#define UART2_MAX_PAYLOAD       512
#define UART2_FRAME_START       0xFF
#define UART2_CONTROL_SERVICE   1
#define UART2_CHAT_SERVICE      2
#define UART2_DATA_SERVICE      3
#define UART2_WAPI_SERVICE      4

#define UART2_CONTROL_REQUEST   1
#define UART2_CONTROL_RESPONSE  2
#define UART2_CHAT_SEND         1
#define UART2_CHAT_RECEIVE      2
#define UART2_DATA_UPLOAD       1
#define UART2_DATA_UPLOAD_EMG   2
#define UART2_WAPI_SEND         1
#define UART2_WAPI_RECEIVE      2

//20260408新增：控制下发协议（payload）
#define SENSOR_CTRL_CMD_SET_RATE         1
#define SENSOR_CTRL_CMD_SET_MODE         2
#define SENSOR_CTRL_MODE_NORMAL          0
#define SENSOR_CTRL_MODE_EMG             1
#define SENSOR_CTRL_REQ_PAYLOAD_LEN      6
#define SENSOR_CTRL_RESP_PAYLOAD_LEN     7
#define SENSOR_CTRL_RATE_MIN_SEC         30
#define SENSOR_CTRL_RATE_MAX_SEC         3600
#define SENSOR_CTRL_SENSOR_ALL_CHAR      '*'

//20260408新增：控制回执结果码
#define SENSOR_CTRL_RESULT_OK            0
#define SENSOR_CTRL_RESULT_BAD_FORMAT    1
#define SENSOR_CTRL_RESULT_BAD_SENSOR    2
#define SENSOR_CTRL_RESULT_BAD_CMD       3
#define SENSOR_CTRL_RESULT_BAD_PARAM     4
#define SENSOR_CTRL_RESULT_NOT_READY     5

#define UART2_WAPI_MAX_DATA_LEN 280
#define UART2_WAPI_RESERVED_TOTAL 20

//20260326新增：DHT11周期上传配置（首字节ID固定为ASCII '0'）
#define DHT11_SENSOR_ID_CHAR      '0'
#define DHT11_UPLOAD_INTERVAL_SEC 30
#define DHT11_TEXT_MAX_LEN        48
//20260326新增：仅上电阶段进行有限次初始化重试，失败后禁用该传感器上传
#define DHT11_INIT_RETRY_INTERVAL_MS 200
#define DHT11_INIT_RETRY_MAX_COUNT   30

//20260326新增：LSENS周期上传配置（首字节ID固定为ASCII '1'）
#define LSENS_SENSOR_ID_CHAR      '1'
#define LSENS_UPLOAD_INTERVAL_SEC 30
#define LSENS_TEXT_MAX_LEN        24

//20260326新增：第一阶段节流参数，确保上传链路最小间隔并保持双传感器错相
#define SENSOR_UPLOAD_MIN_GAP_SEC       20
#define SENSOR_UPLOAD_PHASE_SHIFT_SEC   12

typedef struct {
    uint8_t sender[3];
    uint8_t receiver;
    uint16_t len;
    uint8_t data[UART2_MAX_PAYLOAD];
} UART2_Message;

typedef struct {
    uint8_t service_type;
    uint8_t msg_type;
    uint16_t len;
    uint8_t *message;
} UART2_ProtoFrame;

PROCESS_NAME(sensor_uart2_parser_process);
PROCESS_NAME(sensor_uart2_datatrans_process);

void sensor_trace_tx_frame_hex(const uint8_t *data, uint16_t len);

#endif
