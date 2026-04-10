#ifndef BATCH_AGG_H
#define BATCH_AGG_H
#include <stdint.h>
#include "stm32f4xx.h"
#include "usart1.h"
#include "linkaddr.h"
#include "etimer.h"

#define BATCH_MAGIC 0xA5
#define BATCH_HEADER_LEN 8
//20260401新增：batch聚合缓冲上限扩展到300B
#define AGG_BUF_SIZE 300
#define BATCH_ITEM_LEN_BYTES 2

// 初始化聚合器（mtu_estimate: 可发送 payload 最大值，含 header 余量）
void batch_agg_init(uint16_t mtu_estimate);

// 把一条子消息加入聚合器（优化：子消息不再携带 per-item msg_type）
// msg_type: 本条消息的类型（聚合器会把首条 msg_type 记为 batch_msg_type，后续条目必须与之相同）
// msg: 指向 payload（二进制）
// msg_len: payload 长度（20260401更新：扩展为16位）
// timestamp: 可用 clock_seconds() 或 0（当前实现保留未使用）
// to: 目标地址（如 &link_root_addr）
// 返回：0 = 已加入成功
//       1 = 容量不足（需先 flush 后重试）
//       2 = 单条消息过大，无法加入（上层应直接发送或分片）
//       3 = msg_type 与当前 batch 的 batch_msg_type 不匹配（需先 flush）
uint8_t batch_agg_add(uint8_t msg_type, const uint8_t *msg, uint16_t msg_len, uint32_t timestamp, const linkaddr_t *to);

// 强制flush（立即打包并调用 send_cb）
void batch_agg_flush_now(const linkaddr_t *to);

// 设置聚合窗口（ms）
void batch_agg_set_window_ms(uint32_t ms);

// 注册发送回调：由聚合器在 flush 时调用，send_cb(out_buf, out_len, to)
void batch_agg_set_send_cb(int (*send_cb)(const uint8_t*, uint16_t, const linkaddr_t*));

// 在 process 循环中轮询：检查内部 etimer 是否到期，若到期则 flush 到指定目标
void batch_agg_poll(const linkaddr_t *to);

#endif
