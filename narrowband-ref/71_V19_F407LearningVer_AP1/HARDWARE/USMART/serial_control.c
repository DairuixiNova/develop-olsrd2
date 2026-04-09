#include "stdio.h"
#include "serial_control.h"
#include "stmflash.h"

#define DEBUG 0
#if DEBUG
#include <stdio.h>
#define PRINTF(...) printf(__VA_ARGS__)
#else
#define PRINTF(...)
#endif

void Node_list(void)
{
    Node_Info_list_debug();
}
void Node_info_debug_index(int index)
{
    Node_Info_debug(index);
}
void Nodelist_clear(void)
{
    Node_list_clear();
}
void Node_delete_index(int index)
{
    Node_delete_byindex(index);
}
void Node_delete_addr(u16 node_addr)
{
    Node_delete(node_addr);
}
void change_node_status_byindex(int begin_index,int end_index,uint8_t status)
{
    int i;
    for(i=begin_index;i<=end_index;i++)
    {
        Change_Node_Status_byindex(i, status);
    }
}
void Node_topology_poll(void)
{
    PRINTF("USMART:NETWORK_TOPOLOGY_POLL\r\n");
    if (process_post(&ROOT_topology_Polling_process, PROCESS_EVENT_CONTINUE, NULL) == PROCESS_ERR_OK)
    {
        PRINTF("NETWORK TOPOLOGY POLL post success\r\n");
    }
}
void Clear_Flash(void)
{
    // STMFLASH_Clear_tag();
}
void Lora_Cmd_Request(u16 addr){
    LoraCmd_request(addr);
    PRINTF("USMART:LORA_CMD_REQUEST\r\n");
}
void Lora_Cmd_Reset(u16 addr){
    LoraCmd_reset(addr);
    PRINTF("USMART:LORA_CMD_RESET\r\n");
}
void Set_Net(u16 addr,uint8_t type,uint8_t parm1,uint8_t parm2,uint8_t parm3,uint8_t parm4){
    LoraCmd_setip(addr,type,parm1,parm2,parm3,parm4);
}
void reinit_ethernet(u16 addr){
    LoraCmd_reinit(addr);
    PRINTF("USMART:LORA_CMD_REINIT\r\n");
}
void status_upload(u16 addr){
    LoraCmd_status_upload(addr);
    PRINTF("USMART:LORA_CMD_STATUS_UPLOAD\r\n");
}
void LoraCmd_clear_flash(u16 addr){
    LoraCmd_clearflash(addr);
    PRINTF("USMART:LORA_CMD_CLEAR_FLASH\r\n");
}
//使用broadcast文件里的屏蔽节点列表的函数去屏蔽某一个节点
void ignore_node(u16 dest_addr,u16 ignore_addr)
{
    LoraCmd_ignore_node(dest_addr,ignore_addr);
}
//使用broadcast文件里的屏蔽节点列表的函数去取消屏蔽某一个节点
void unignore_node(u16 dest_addr,u16 ignore_addr)
{
    LoraCmd_unignore_node(dest_addr,ignore_addr);
}
void collect_node_data(void){
    broadcast_hello();
}

