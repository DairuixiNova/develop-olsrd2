#include "dev/nullradio.h"


/*---------------------------------------------------------------------------*/
/**
 * \brief 初始化无线电驱动
 * \return 0 表示成功
 * 
 * 不执行任何实际硬件初始化操作，仅返回成功状态
 */
static int
init(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 准备发送数据包
 * \param payload 要发送的数据
 * \param payload_len 数据长度
 * \return 1 表示准备就绪
 * 
 * 不执行任何实际操作，仅返回准备就绪状态
 */
static int
prepare(const void *payload, unsigned short payload_len)
{
  return 1;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 传输已准备的数据包
 * \param transmit_len 要传输的数据长度
 * \return RADIO_TX_OK 表示传输成功
 * 
 * 不执行任何实际传输操作，仅返回传输成功状态
 */
static int
transmit(unsigned short transmit_len)
{
  return RADIO_TX_OK;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 发送数据包（prepare + transmit）
 * \param payload 要发送的数据
 * \param payload_len 数据长度
 * \return RADIO_TX_OK 表示发送成功
 * 
 * 调用prepare和transmit函数完成发送流程，实际不发送任何数据
 */
static int
send(const void *payload, unsigned short payload_len)
{
  prepare(payload, payload_len);
  return transmit(payload_len);
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 读取接收的数据包
 * \param buf 存储接收数据的缓冲区
 * \param buf_len 缓冲区长度
 * \return 0 表示未读取到数据
 * 
 * 不返回任何数据，表示未接收到任何数据包
 */
static int
radio_read(void *buf, unsigned short buf_len)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 检查信道是否空闲
 * \return 1 表示信道空闲
 * 
 * 总是返回空闲状态，避免发送冲突检测
 */
static int
channel_clear(void)
{
  return 1;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 检查是否正在接收数据包
 * \return 0 表示未在接收数据
 * 
 * 总是返回否，表示未在接收数据
 */
static int
receiving_packet(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 检查是否有待处理的数据包
 * \return 0 表示没有待处理数据
 * 
 * 总是返回否，表示没有待处理数据
 */
static int
pending_packet(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 打开无线电
 * \return 0 表示成功
 * 
 * 不执行任何实际操作，仅返回成功状态
 */
static int
on(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 关闭无线电
 * \return 0 表示成功
 * 
 * 不执行任何实际操作，仅返回成功状态
 */
static int
off(void)
{
  return 0;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 获取无线电参数值
 * \param param 参数类型
 * \param value 参数值存储位置
 * \return RADIO_RESULT_NOT_SUPPORTED 表示不支持该操作
 * 
 * 不支持任何参数获取操作
 */
static radio_result_t
get_value(radio_param_t param, radio_value_t *value)
{
  return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 设置无线电参数值
 * \param param 参数类型
 * \param value 参数值
 * \return RADIO_RESULT_NOT_SUPPORTED 表示不支持该操作
 * 
 * 不支持任何参数设置操作
 */
static radio_result_t
set_value(radio_param_t param, radio_value_t value)
{
  return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 获取无线电参数对象
 * \param param 参数类型
 * \param dest 对象存储位置
 * \param size 对象大小
 * \return RADIO_RESULT_NOT_SUPPORTED 表示不支持该操作
 * 
 * 不支持任何对象获取操作
 */
static radio_result_t
get_object(radio_param_t param, void *dest, size_t size)
{
  return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
/**
 * \brief 设置无线电参数对象
 * \param param 参数类型
 * \param src 对象数据源
 * \param size 对象大小
 * \return RADIO_RESULT_NOT_SUPPORTED 表示不支持该操作
 * 
 * 不支持任何对象设置操作
 */
static radio_result_t
set_object(radio_param_t param, const void *src, size_t size)
{
  return RADIO_RESULT_NOT_SUPPORTED;
}
/*---------------------------------------------------------------------------*/
const struct radio_driver nullradio_driver =
  {
    init,
    prepare,
    transmit,
    send,
    radio_read,
    channel_clear,
    receiving_packet,
    pending_packet,
    on,
    off,
    get_value,
    set_value,
    get_object,
    set_object
  };
/*---------------------------------------------------------------------------*/