#include "batch_agg.h"
#include "core_cm4.h"
#include <string.h> 
#include <stdio.h>  
#include <stdlib.h>
#include "bsp_SysTick.h"
#include "clock.h"

static uint8_t agg_buf[AGG_BUF_SIZE];
static uint16_t agg_len = 0;
static uint8_t agg_count = 0;
static uint16_t batch_seq = 1;
static uint16_t mtu_est = 120;
static int (*send_cb)(const uint8_t*, uint16_t, const linkaddr_t*) = 0;
static struct etimer agg_timer;
static uint32_t window_ms = 500; // 默认500ms
/* batch-wide message type: first added message sets this */
static uint8_t batch_msg_type = 0;
/* track whether our local etimer has been set (platform etimer_pending() is global) */
static uint8_t agg_timer_active = 0;

void batch_agg_init(uint16_t mtu_estimate) {
    mtu_est = mtu_estimate;
    agg_len = 0; agg_count = 0;
    agg_timer_active = 0;
}

void batch_agg_set_window_ms(uint32_t ms) {
    window_ms = ms;
}

void batch_agg_set_send_cb(int (*cb)(const uint8_t*, uint16_t, const linkaddr_t*)) {
    send_cb = cb;
}

static void do_flush(const linkaddr_t *to) {
    uint8_t out[AGG_BUF_SIZE + 24];
    int pos = 0;
    if (agg_count == 0) return;
    out[pos++] = BATCH_MAGIC;
    out[pos++] = 0x00; // flags
    out[pos++] = batch_msg_type; // batch-wide msg type (all items share this)
    out[pos++] = (batch_seq >> 8) & 0xFF;
    out[pos++] = batch_seq & 0xFF;
    out[pos++] = agg_count;
    // 2 bytes reserved
    out[pos++] = 0; out[pos++] = 0;
    memcpy(out + pos, agg_buf, agg_len); pos += agg_len;
    // callback -> 拿到 out,pos 后封包发送
    if (send_cb) send_cb(out, pos, to);
    // reset
    batch_seq++;
    agg_len = 0; agg_count = 0;
    etimer_stop(&agg_timer);
    agg_timer_active = 0;
}

uint8_t batch_agg_add(uint8_t msg_type, const uint8_t *msg, uint16_t msg_len, uint32_t timestamp, const linkaddr_t *to) {
    //20260401新增：子消息改为 [len_lo:1][len_hi:1][payload:len]
    uint16_t need = (uint16_t)(BATCH_ITEM_LEN_BYTES + msg_len);
    if (!msg) return 0;

    // 单条过大检查
    if (need + BATCH_HEADER_LEN > AGG_BUF_SIZE) {
        return 2; // 单条消息过大
    }

    // 如果 batch 中尚无消息，设置 batch_msg_type
    if (agg_count == 0) {
        batch_msg_type = msg_type;
    } else {
        // 若传入的 msg_type 与当前 batch 不同，提示上层先 flush
        if (msg_type != batch_msg_type) {
            return 3; // type mismatch -> need flush
        }
    }

    // 检查容量是否足够（包含 header 预留）
    //20260401新增：允许刚好填满mtu_est，只有超过时才要求flush
    if ((uint32_t)agg_len + (uint32_t)need + (uint32_t)BATCH_HEADER_LEN > (uint32_t)mtu_est) {
        return 1; // 需 flush
    }

    // 写入子消息: len(2B) + payload
    agg_buf[agg_len++] = (uint8_t)(msg_len & 0xFF);
    agg_buf[agg_len++] = (uint8_t)((msg_len >> 8) & 0xFF);
    memcpy(&agg_buf[agg_len], msg, msg_len);
    agg_len += msg_len;
    agg_count++;

    // 若定时器未设置，则启动（etimer 必须在 process 上下文中被设置）
    if (!agg_timer_active) {
        etimer_set(&agg_timer, (CLOCK_SECOND * window_ms) / 1000);
        agg_timer_active = 1;
    }

    return 0;
}

void batch_agg_flush_now(const linkaddr_t *to) {
    do_flush(to);
}

/* 在 process 循环中轮询：若模块内部 etimer 到期则触发 flush */
void batch_agg_poll(const linkaddr_t *to) {
    if (agg_timer_active && etimer_expired(&agg_timer)) {
        do_flush(to);
    }
}

// 定时器回调需要在某个 process 中轮询/检查 etimer
// 简化：用户在 Node_Sensor_Datatrans_process 的循环中检查 etimer 是否到期并调用 do_flush(&link_root_addr)

