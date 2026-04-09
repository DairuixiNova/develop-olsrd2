#ifndef __SENSOR_PROTOCOL_H
#define __SENSOR_PROTOCOL_H

#include "../ESP8266/wifi/wifi_function.h"

u8 parse_wifi_frame(struct ESP_message *msg, WIFI_Frame *wifi_frame);
void Wifi_Service(const WIFI_Frame *wifi_frame, struct ESP_message *msg);
void Wifi_Free_Frame(WIFI_Frame *frame);

#endif
