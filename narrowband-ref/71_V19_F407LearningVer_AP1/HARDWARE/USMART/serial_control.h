#ifndef _SERIAL_CONTROL_H
#define _SERIAL_CONTROL_H

#include "stdio.h"
#include "usmart.h"
#include "usmart_str.h" 
#include "usmart_port.h"
#include "modbus.h"

void Node_list(void);
void Nodelist_clear(void);
void Node_delete_index(int index);
void Node_delete_addr(u16 node_addr);
void Node_info_debug_index(int index);
void change_node_status_byindex(int begin_index,int end_index,uint8_t status);

void Node_status_poll(void);
void Node_sensor_poll(void);
void Node_topology_poll(void);
void Node_navi_poll(void);

void change_obsv_transtime_perpacket(int time);

void Clear_Flash(void);
void Lora_Cmd_Request(u16 addr);
void Lora_Cmd_Reset(u16 addr);
void Set_Net(u16 addr,uint8_t type,uint8_t parm1,uint8_t parm2,uint8_t parm3,uint8_t parm4);
void reinit_ethernet(u16 addr);
void status_upload(u16 addr);
void Set_loramode(u8 mode);
void LoraCmd_clear_flash(u16 addr);
void LoraCmd_set_transmode(u16 addr,u8 mode);

void ignore_node(u16 dest_addr,u16 ignore_addr);
void unignore_node(u16 dest_addr,u16 ignore_addr);

void collect_node_data(void);
#endif

