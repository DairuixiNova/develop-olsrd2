#include "usmart.h"
#include "usmart_str.h"

/******************************************************************************************/
/* 用户配置区
 * 这下面要包含所用到的函数所申明的头文件(用户自己添加)
 */
#include "delay.h"		
#include "sys.h" 



/* 函数名列表初始化(用户自己添加)
 * 用户直接在这里输入要执行的函数名及其查找串
 */
struct _m_usmart_nametab usmart_nametab[] =
{
#if USMART_USE_WRFUNS == 1      /* 如果使能了读写操作 */
    (void *)read_addr, "uint32_t read_addr(uint32_t addr)",
    (void *)write_addr, "void write_addr(uint32_t addr, uint32_t val)",
#endif
	//(void*)Node_list,"void Node_list(void)",
	//(void*)Node_list_clear,"void Node_list_clear(void)",
	//(void*)Node_delete_index,"void Node_delete_index(int index)",
	//(void*)Node_info_debug_index,"void Node_info_debug_index(int index)",
	//(void*)change_node_status_byindex,"void change_node_status_byindex(int begin_index,int end_index,uint8_t status)",
	//(void*)Node_status_poll,"void Node_status_poll(void)",
	//(void*)Node_sensor_poll,"void Node_sensor_poll(void)",
	//(void*)Node_topology_poll,"void Node_topology_poll(void)",
	//(void*)Node_navi_poll,"void Node_navi_poll(void)",
	//(void*)change_obsv_transtime_perpacket,"void change_obsv_transtime_perpacket(int time)",
	(void*)Clear_Flash,"void Clear_Flash(void)",
	(void*)Lora_Cmd_Request,"void Lora_Cmd_Request(u16 addr)",
	(void*)Lora_Cmd_Reset,"void Lora_Cmd_Reset(u16 addr)",
	(void*)Set_Net,"void Set_Net(u16 addr,uint8_t type,uint8_t parm1,uint8_t parm2,uint8_t parm3,uint8_t parm4)",
	(void*)reinit_ethernet,"void reinit_ethernet(u16 addr)",
	(void*)status_upload,"void status_upload(u16 addr)",
	//(void*)LoraCmd_clear_flash,"void LoraCmd_clear_flash(u16 addr)",
	//(void*)LoraCmd_set_transmode,"void LoraCmd_set_transmode(u16 addr,u8 mode)",
	(void*)ignore_node,"void ignore_node(u16 dest_addr,u16 ignore_addr)",
	(void*)unignore_node,"void unignore_node(u16 dest_addr,u16 ignore_addr)",
	(void*)collect_node_data,"void collect_node_data(void)",
};


/******************************************************************************************/

/* 函数控制管理器初始化
 * 得到各个受控函数的名字
 * 得到函数总数量
 */
struct _m_usmart_dev usmart_dev =
{
    usmart_nametab,
    usmart_init,
    usmart_cmd_rec,
    usmart_exe,
    usmart_scan,
    sizeof(usmart_nametab) / sizeof(struct _m_usmart_nametab), /* 函数数量 */
    0,      /* 参数数量 */
    0,      /* 函数ID */
    1,      /* 参数显示类型,0,10进制;1,16进制 */
    0,      /* 参数类型.bitx:,0,数字;1,字符串 */
    0,      /* 每个参数的长度暂存表,需要MAX_PARM个0初始化 */
    0,      /* 函数的参数,需要PARM_LEN个0初始化 */
};



















