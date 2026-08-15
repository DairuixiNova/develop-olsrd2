import axios from 'axios';
import http from 'http';
import { getMsgStats, saveMsgStats, getConnStats, saveConnStats } from '../db/init.js';
import { config } from '../config.js';

// 每次请求新建连接（keepAlive:false），避免 axios 在 keep-alive 复用 socket 上
// 残留 timeout 监听器导致偶发瞬时假超时（ECONNABORTED "timeout of Xms exceeded"）
const nanomqAgent = new http.Agent({ keepAlive: false });

let collectorInterval = null;

// 上一个采样点的累积值（用于计算增量）
let lastMetrics = null;

// 内存中的数据（用于快速读写）
let msgStatsCache = null;
let connStatsCache = null;

export async function fetchPrometheusMetrics() {
  try {
    const response = await axios.get(
      `${config.NANOMQ_API_URL}${config.NANOMQ_API_PATH}/prometheus`,
      {
        timeout: 5000,
        httpAgent: nanomqAgent,
        auth: {
          username: 'admin',
          password: 'public'
        }
      }
    );

    const metrics = parsePrometheusMetrics(response.data);
    return metrics;
  } catch (error) {
    console.error('[Collector] Failed to fetch metrics:', error.message);
    return null;
  }
}

function parsePrometheusMetrics(text) {
  const metrics = {
    msgRecv: 0,
    msgSent: 0,
    msgDrop: 0,
    connections: 0,
    topics: 0,
    subscriptions: 0
  };

  const lines = text.split('\n');

  for (const line of lines) {
    if (line.startsWith('nanomq_messages_received')) {
      const match = line.match(/nanomq_messages_received\s+(\d+)/);
      if (match) metrics.msgRecv = parseInt(match[1], 10);
    } else if (line.startsWith('nanomq_messages_sent')) {
      const match = line.match(/nanomq_messages_sent\s+(\d+)/);
      if (match) metrics.msgSent = parseInt(match[1], 10);
    } else if (line.startsWith('nanomq_messages_dropped')) {
      const match = line.match(/nanomq_messages_dropped\s+(\d+)/);
      if (match) metrics.msgDrop = parseInt(match[1], 10);
    } else if (line.startsWith('nanomq_connections_count')) {
      const match = line.match(/nanomq_connections_count\s+(\d+)/);
      if (match) metrics.connections = parseInt(match[1], 10);
    } else if (line.startsWith('nanomq_topics_count')) {
      const match = line.match(/nanomq_topics_count\s+(\d+)/);
      if (match) metrics.topics = parseInt(match[1], 10);
    } else if (line.startsWith('nanomq_subscribers_count')) {
      const match = line.match(/nanomq_subscribers_count\s+(\d+)/);
      if (match) metrics.subscriptions = parseInt(match[1], 10);
    }
  }

  return metrics;
}

export async function collectAndSave() {
  const time = Date.now();
  const metrics = await fetchPrometheusMetrics();

  if (metrics) {
    // 计算增量（当前值 - 上一个采样点的值）
    let msgRecvDelta = 0;
    let msgSentDelta = 0;
    let msgDropDelta = 0;

    if (lastMetrics) {
      msgRecvDelta = Math.max(0, metrics.msgRecv - lastMetrics.msgRecv);
      msgSentDelta = Math.max(0, metrics.msgSent - lastMetrics.msgSent);
      msgDropDelta = Math.max(0, metrics.msgDrop - lastMetrics.msgDrop);
    }
    // 如果没有上一个采样点，增量设为0（首条记录不计入统计）

    // 保存增量数据
    msgStatsCache.push({ time, recv: msgRecvDelta, sent: msgSentDelta, drop: msgDropDelta });
    connStatsCache.push({ time, connections: metrics.connections, topics: metrics.topics, subscriptions: metrics.subscriptions });

    // 持久化到文件
    saveMsgStats(msgStatsCache);
    saveConnStats(connStatsCache);

    // 更新上一个采样点
    lastMetrics = { ...metrics };
  }
}

export function startCollector() {
  console.log(`[Collector] Starting collector with ${config.COLLECTION_INTERVAL_MS}ms interval`);

  // 每次启动时清空历史数据
  msgStatsCache = [];
  connStatsCache = [];
  saveMsgStats(msgStatsCache);
  saveConnStats(connStatsCache);
  console.log('[Collector] Cleared old history data');

  collectAndSave();

  collectorInterval = setInterval(collectAndSave, config.COLLECTION_INTERVAL_MS);
}

export function stopCollector() {
  if (collectorInterval) {
    clearInterval(collectorInterval);
    collectorInterval = null;
    console.log('[Collector] Stopped');
  }
}
