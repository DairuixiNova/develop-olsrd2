<template>
  <div class="narrowband-dashboard">
    <!-- 告警栏 -->
    <div class="alert-bar" :class="alertClass">{{ alertText }}</div>

    <!-- Hero 区域 -->
    <header class="hero">
      <div>
        <p class="eyebrow">第三阶段可视化</p>
        <h1>Root 数据流监控台</h1>
        <p class="hero-sub">实时展示 Root UDP 遥测数据，支持 JSON 与传统载荷双解析。</p>
      </div>
      <div class="status-wrap">
        <span class="pill" :class="wsStatusClass">{{ wsStatusText }}</span>
        <span class="pill">{{ udpStatusText }}</span>
        <span class="clock">{{ currentTime }}</span>
      </div>
    </header>

    <!-- KPI 卡片 -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <p class="kpi-label">UDP 报文数</p>
        <p class="kpi-value">{{ metrics.udpPackets }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">解析错误数</p>
        <p class="kpi-value">{{ metrics.frameParseErrors }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">WS 客户端</p>
        <p class="kpi-value">{{ metrics.wsClients }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">缓存事件数</p>
        <p class="kpi-value">{{ metrics.cachedEvents }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">JSON 载荷数</p>
        <p class="kpi-value">{{ metrics.jsonPayloads }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">传统载荷数</p>
        <p class="kpi-value">{{ metrics.legacyPayloads }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">未知载荷数</p>
        <p class="kpi-value">{{ metrics.unknownPayloads }}</p>
      </div>
    </div>

    <!-- 内容网格 -->
    <div class="content-grid">
      <!-- 实时趋势面板 -->
      <div class="panel panel-span-2">
        <div class="panel-head">
          <h2 class="card-title">实时趋势</h2>
          <div class="panel-actions">
            <label class="muted">节点</label>
            <select v-model="selectedNodeKey" class="select" @change="onNodeChange">
              <option v-if="nodeKeys.length === 0" value="">暂无节点</option>
              <option v-for="key in nodeKeys" :key="key" :value="key">{{ key }}</option>
            </select>
            <span class="muted">{{ chartHint }}</span>
            <button class="btn" @click="clearHistory">清空缓存</button>
          </div>
        </div>
        <div class="chart-grid">
          <div class="chart-card">
            <h3>温度</h3>
            <div ref="chartTempRef" class="chart-container"></div>
          </div>
          <div class="chart-card">
            <h3>湿度</h3>
            <div ref="chartHumiRef" class="chart-container"></div>
          </div>
          <div class="chart-card">
            <h3>光照</h3>
            <div ref="chartLightRef" class="chart-container"></div>
          </div>
        </div>
      </div>

      <!-- 节点快照面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">节点快照</h2>
          <div class="panel-actions">
            <span class="muted">{{ nodeCount }} 个节点</span>
            <button class="btn" @click="exportCsv">导出 CSV</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>节点</th>
                <th>状态</th>
                <th>传感器</th>
                <th>温度</th>
                <th>湿度</th>
                <th>光照</th>
                <th>来源</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in nodeTableData" :key="row.key">
                <td>{{ row.node }}</td>
                <td><span class="status-badge" :class="row.statusClass">{{ row.statusText }}</span></td>
                <td>{{ row.sensorIdChar || '-' }}</td>
                <td>{{ fmtNum(row.metrics?.temp) }}</td>
                <td>{{ fmtNum(row.metrics?.humi) }}</td>
                <td>{{ fmtNum(row.metrics?.light) }}</td>
                <td>{{ row.source }}</td>
              </tr>
              <tr v-if="nodeTableData.length === 0">
                <td colspan="7" style="text-align: center; color: #8b8fa3;">暂无数据</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 最近事件面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">最近事件</h2>
          <span class="muted">最新在前</span>
        </div>
        <ul class="event-list">
          <li v-for="(event, idx) in recentEvents" :key="idx">
            <div class="event-head">
              <span>{{ formatTime(event.recvTs) }}</span>
              <span>{{ event.source }} | 节点 {{ event.node }} | 功能码 {{ event.functionCode }}</span>
            </div>
            <div class="event-main">
              温:{{ fmtNum(event.metrics?.temp) }} 湿:{{ fmtNum(event.metrics?.humi) }} 光:{{ fmtNum(event.metrics?.light) }}
            </div>
          </li>
          <li v-if="recentEvents.length === 0">
            <div class="event-head" style="color: #8b8fa3;">暂无事件</div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup>
defineOptions({ name: 'NarrowbandDashboard' });
import { ref, computed, onMounted, onUnmounted, onActivated, onDeactivated, watch, nextTick, inject } from 'vue';
import * as echarts from 'echarts';

const MAX_EVENTS = 120;
const DEFAULT_INTERVAL_MS = 24000;
const MIN_INTERVAL_MS = 8000;
const MAX_INTERVAL_MS = 120000;
const STALE_FACTOR = 2.6;
const OFFLINE_FACTOR = 6.0;
const STALE_FLOOR_MS = 30000;
const OFFLINE_FLOOR_MS = 90000;

const chartTempRef = ref(null);
const chartHumiRef = ref(null);
const chartLightRef = ref(null);
let chartTemp = null;
let chartHumi = null;
let chartLight = null;

const state = ref({
  events: [],
  nodes: new Map(),
  nodeHealth: new Map(),
  nodeSeries: new Map(),
  selectedNodeKey: null
});

const metrics = ref({
  udpPackets: 0,
  frameParseErrors: 0,
  wsClients: 0,
  cachedEvents: 0,
  jsonPayloads: 0,
  legacyPayloads: 0,
  unknownPayloads: 0
});

// API base path injected by unified shell, defaults for standalone
const apiBase = inject('apiBase', { narrowband: '/api/narrowband' });

const currentTime = ref('--:--:--');
const alertText = ref('系统状态：启动中');
const alertClass = ref('alert-ok');
const wsStatusText = ref('WS：连接中');
const udpStatusText = ref('UDP：等待数据');
const wsConnected = ref(false);

let ws = null;
let wsInitialized = false;
let retryTimer = null;
let metricsInterval = null;
let healthInterval = null;
let clockInterval = null;

const nodeKeys = computed(() => Array.from(state.value.nodeSeries.keys()).sort());

const selectedNodeKey = computed({
  get: () => state.value.selectedNodeKey,
  set: (val) => { state.value.selectedNodeKey = val; }
});

const chartHint = computed(() => {
  if (!state.value.selectedNodeKey) return '未选择节点';
  return `节点 ${state.value.selectedNodeKey} | 最多 ${MAX_EVENTS} 点`;
});

const nodeCount = computed(() => state.value.nodes.size);

const recentEvents = computed(() => {
  return state.value.events.slice().reverse().slice(0, 40);
});

const nodeTableData = computed(() => {
  const now = Date.now();
  return Array.from(state.value.nodes.values())
    .sort((a, b) => b.recvTs - a.recvTs)
    .slice(0, 80)
    .map(event => {
      const status = getNodeStatus(event.node, now);
      return {
        key: `${event.node}-${event.sensorIdChar ?? 'x'}`,
        node: event.node,
        statusClass: status.statusClass,
        statusText: status.statusText,
        sensorIdChar: event.sensorIdChar,
        metrics: event.metrics,
        source: event.source
      };
    });
});

const wsStatusClass = computed(() => {
  return wsConnected.value ? 'ws-connected' : 'ws-disconnected';
});

function fmtNum(value, fallback = '-') {
  if (value === undefined || value === null || Number.isNaN(value)) return fallback;
  return String(value);
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString();
}

function pushLimited(list, item, max) {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

function pushMetricPoint(series, point) {
  if (typeof point !== 'number' || Number.isNaN(point)) return;
  pushLimited(series, { t: Date.now(), v: point }, MAX_EVENTS);
}

function getOrCreateNodeSeries(nodeKey) {
  let series = state.value.nodeSeries.get(nodeKey);
  if (!series) {
    series = { temp: [], humi: [], light: [] };
    state.value.nodeSeries.set(nodeKey, series);
  }
  return series;
}

function updateNodeHealth(event) {
  const nodeKey = event.node;
  const recvTs = Number(event.recvTs) || Date.now();
  const existing = state.value.nodeHealth.get(nodeKey);

  if (!existing) {
    state.value.nodeHealth.set(nodeKey, {
      lastRecvTs: recvTs,
      intervalMs: DEFAULT_INTERVAL_MS,
      samples: 1
    });
    return;
  }

  const delta = recvTs - existing.lastRecvTs;
  if (delta > 300 && delta < MAX_INTERVAL_MS * 4) {
    if (existing.samples < 4) {
      const total = existing.intervalMs * existing.samples + delta;
      existing.samples += 1;
      existing.intervalMs = total / existing.samples;
    } else {
      existing.intervalMs = existing.intervalMs * 0.75 + delta * 0.25;
      existing.samples += 1;
    }
  }
  existing.lastRecvTs = recvTs;
  state.value.nodeHealth.set(nodeKey, existing);
}

function getNodeStatus(nodeKey, nowTs) {
  const meta = state.value.nodeHealth.get(nodeKey);
  if (!meta) {
    return { statusClass: 'status-live', statusText: '在线' };
  }

  const ageMs = Math.max(0, nowTs - meta.lastRecvTs);
  const baseIntervalMs = Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, meta.intervalMs || DEFAULT_INTERVAL_MS));
  const staleMs = Math.max(STALE_FLOOR_MS, Math.round(baseIntervalMs * STALE_FACTOR));
  const offlineMs = Math.max(OFFLINE_FLOOR_MS, Math.round(baseIntervalMs * OFFLINE_FACTOR));

  if (ageMs > offlineMs) {
    return { statusClass: 'status-offline', statusText: '离线' };
  }
  if (ageMs > staleMs) {
    return { statusClass: 'status-stale', statusText: '延迟' };
  }
  return { statusClass: 'status-live', statusText: '在线' };
}

function consumeEvent(event) {
  pushLimited(state.value.events, event, MAX_EVENTS);
  const rowKey = `${event.node}-${event.sensorIdChar ?? 'x'}`;
  state.value.nodes.set(rowKey, event);

  updateNodeHealth(event);

  const nodeSeries = getOrCreateNodeSeries(event.node);
  pushMetricPoint(nodeSeries.temp, event.metrics?.temp);
  pushMetricPoint(nodeSeries.humi, event.metrics?.humi);
  pushMetricPoint(nodeSeries.light, event.metrics?.light);

  if (!state.value.selectedNodeKey) {
    state.value.selectedNodeKey = event.node;
  }
}

async function refreshMetrics() {
  try {
    const res = await fetch(`${apiBase.narrowband}/metrics`);
    const data = await res.json();
    metrics.value = {
      udpPackets: data.udpPackets ?? 0,
      frameParseErrors: data.frameParseErrors ?? 0,
      wsClients: data.wsClients ?? 0,
      cachedEvents: data.cachedEvents ?? 0,
      jsonPayloads: data.jsonPayloads ?? 0,
      legacyPayloads: data.legacyPayloads ?? 0,
      unknownPayloads: data.unknownPayloads ?? 0
    };
    udpStatusText.value = data.lastPacketAt ? 'UDP：活跃' : 'UDP：等待数据';
  } catch {
    udpStatusText.value = 'UDP：不可达';
  }
}

function localizeHealthLevel(level) {
  if (level === 'ok') return '正常';
  if (level === 'warn') return '警告';
  if (level === 'error') return '错误';
  return String(level ?? '未知');
}

function localizeHealthAlert(alertText) {
  const text = String(alertText ?? '');
  const inactiveMatch = text.match(/^udp stream inactive for\s+(\d+)s$/i);
  if (inactiveMatch) {
    return `UDP 数据流已中断 ${inactiveMatch[1]} 秒`;
  }

  const parseErrorMatch = text.match(/^parse error rate high\s+\((.+)\)$/i);
  if (parseErrorMatch) {
    return `解析错误率过高（${parseErrorMatch[1]}）`;
  }

  if (/^no udp packets received yet$/i.test(text)) {
    return '尚未接收到 UDP 报文';
  }

  if (/^stream looks healthy$/i.test(text)) {
    return '数据流状态健康';
  }

  return text;
}

async function refreshHealthDetail() {
  try {
    const res = await fetch(`${apiBase.narrowband}/health/detail`);
    const data = await res.json();
    if (!data || !data.level) {
      setAlert('warn', '系统状态：健康详情不可用');
      return;
    }

    const alerts = Array.isArray(data.alerts) && data.alerts.length > 0
      ? data.alerts.map(localizeHealthAlert).join('；')
      : '数据流状态健康';
    setAlert(data.level, `系统状态：${localizeHealthLevel(data.level)} | ${alerts}`);
  } catch {
    setAlert('error', '系统状态：无法获取健康详情');
  }
}

function setAlert(level, text) {
  alertClass.value = `alert-${level === 'ok' ? 'ok' : level === 'warn' ? 'warn' : 'error'}`;
  alertText.value = text;
}

async function exportCsv() {
  try {
    const res = await fetch(`${apiBase.narrowband}/history.csv?limit=5000`);
    if (!res.ok) {
      setAlert('warn', '导出失败：后端响应异常');
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `根节点历史-${Date.now()}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch {
    setAlert('warn', '导出失败：网络异常');
  }
}

async function clearHistory() {
  if (!confirm('确定要清空所有缓存数据吗？')) return;

  try {
    const res = await fetch(`${apiBase.narrowband}/clear-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    if (!res.ok) {
      setAlert('warn', '清空失败：后端响应异常');
      return;
    }

    state.value.events = [];
    state.value.nodes.clear();
    state.value.nodeHealth.clear();
    state.value.nodeSeries.clear();
    state.value.selectedNodeKey = null;

    setAlert('ok', '系统状态：缓存已清空');
    await refreshMetrics();
    await refreshHealthDetail();
    updateCharts();
  } catch {
    setAlert('warn', '清空失败：网络异常');
  }
}

async function loadSnapshot() {
  try {
    const res = await fetch(`${apiBase.narrowband}/snapshot`);
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    events.forEach((event) => consumeEvent(event));
    updateCharts();
  } catch {
    // ignore init errors
  }
}

function connectWs() {
  // Skip if already connected, connecting, or already initialized
  if (wsInitialized && ws && ws.readyState < WebSocket.CLOSING) return;

  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const host = window.location.host;
  // Convert /api/narrowband to /ws/narrowband for WebSocket connection
  const wsBase = apiBase.narrowband.replace('/api', '/ws');
  const wsUrl = `${protocol}://${host}${wsBase}`;

  ws = new WebSocket(wsUrl);
  wsStatusText.value = 'WS：连接中';

  ws.onopen = () => {
    wsInitialized = true;
    wsStatusText.value = 'WS：已连接';
    wsConnected.value = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  ws.onmessage = (message) => {
    try {
      const data = JSON.parse(message.data);
      if (data.type === 'snapshot' && Array.isArray(data.data)) {
        data.data.forEach((event) => consumeEvent(event));
      } else if (data.type === 'event' && data.data) {
        consumeEvent(data.data);
      }
      updateCharts();
    } catch {
      // ignore malformed ws payload
    }
  };

  ws.onclose = () => {
    wsInitialized = false;
    wsStatusText.value = 'WS：重连中';
    wsConnected.value = false;
    retryTimer = setTimeout(connectWs, 1200);
  };

  ws.onerror = () => {
    ws.close();
  };
}

function tickClock() {
  currentTime.value = new Date().toLocaleTimeString();
}

function getSelectedSeries() {
  const selected = state.value.selectedNodeKey;
  if (selected && state.value.nodeSeries.has(selected)) {
    return state.value.nodeSeries.get(selected);
  }
  return { temp: [], humi: [], light: [] };
}

function initCharts() {
  if (chartTempRef.value) {
    chartTemp = echarts.init(chartTempRef.value);
  }
  if (chartHumiRef.value) {
    chartHumi = echarts.init(chartHumiRef.value);
  }
  if (chartLightRef.value) {
    chartLight = echarts.init(chartLightRef.value);
  }
  updateCharts();
}

function updateCharts() {
  const series = getSelectedSeries();

  if (chartTemp) {
    chartTemp.setOption({
      backgroundColor: 'transparent',
      grid: { top: 10, right: 10, bottom: 25, left: 40 },
      xAxis: {
        type: 'category',
        data: series.temp.map((_, i) => i),
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { show: false }
      },
      yAxis: {
        type: 'value',
        min: -20,
        max: 60,
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      series: [{
        type: 'line',
        data: series.temp.map(p => p?.v),
        smooth: true,
        lineStyle: { color: '#0f766e', width: 2 },
        areaStyle: { color: 'rgba(15, 118, 110, 0.2)' },
        showSymbol: false
      }],
      tooltip: { trigger: 'axis' }
    });
  }

  if (chartHumi) {
    chartHumi.setOption({
      backgroundColor: 'transparent',
      grid: { top: 10, right: 10, bottom: 25, left: 40 },
      xAxis: {
        type: 'category',
        data: series.humi.map((_, i) => i),
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { show: false }
      },
      yAxis: {
        type: 'value',
        min: 5,
        max: 95,
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      series: [{
        type: 'line',
        data: series.humi.map(p => p?.v),
        smooth: true,
        lineStyle: { color: '#0369a1', width: 2 },
        areaStyle: { color: 'rgba(3, 105, 161, 0.2)' },
        showSymbol: false
      }],
      tooltip: { trigger: 'axis' }
    });
  }

  if (chartLight) {
    chartLight.setOption({
      backgroundColor: 'transparent',
      grid: { top: 10, right: 10, bottom: 25, left: 40 },
      xAxis: {
        type: 'category',
        data: series.light.map((_, i) => i),
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { show: false }
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      series: [{
        type: 'line',
        data: series.light.map(p => p?.v),
        smooth: true,
        lineStyle: { color: '#b45309', width: 2 },
        areaStyle: { color: 'rgba(180, 83, 9, 0.2)' },
        showSymbol: false
      }],
      tooltip: { trigger: 'axis' }
    });
  }
}

function onNodeChange() {
  updateCharts();
}

const resizeHandler = () => {
  chartTemp?.resize();
  chartHumi?.resize();
  chartLight?.resize();
};

onMounted(async () => {
  // Idempotent: guard against double-init on KeepAlive reactivation
  if (!clockInterval) {
    tickClock();
    clockInterval = setInterval(tickClock, 1000);
  }
  if (!metricsInterval) {
    await loadSnapshot();
    await refreshMetrics();
    await refreshHealthDetail();
    connectWs();
    metricsInterval = setInterval(refreshMetrics, 2000);
  }
  if (!healthInterval) {
    healthInterval = setInterval(refreshHealthDetail, 2500);
  }
  await nextTick();
  if (!chartTemp) {
    initCharts();
  } else {
    updateCharts();
  }
  window.addEventListener('resize', resizeHandler);
});

// KeepAlive reactivation: resume everything including WebSocket reconnect guard
onActivated(() => {
  if (!clockInterval) {
    tickClock();
    clockInterval = setInterval(tickClock, 1000);
  }
  if (!metricsInterval) {
    refreshMetrics();
    refreshHealthDetail();
    connectWs();
    metricsInterval = setInterval(refreshMetrics, 2000);
  }
  if (!healthInterval) {
    healthInterval = setInterval(refreshHealthDetail, 2500);
  }
  if (chartTemp) updateCharts();
  window.addEventListener('resize', resizeHandler);
});

// KeepAlive deactivation: pause timers but keep WebSocket/charts alive
onDeactivated(() => {
  if (clockInterval) { clearInterval(clockInterval); clockInterval = null; }
  if (metricsInterval) { clearInterval(metricsInterval); metricsInterval = null; }
  if (healthInterval) { clearInterval(healthInterval); healthInterval = null; }
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  window.removeEventListener('resize', resizeHandler);
});

// True unmount: only called when component is removed from DOM entirely
onUnmounted(() => {
  if (ws) ws.close();
  if (chartTemp) chartTemp.dispose();
  if (chartHumi) chartHumi.dispose();
  if (chartLight) chartLight.dispose();
});
</script>

<style scoped lang="scss">
@use '../styles/dashboard.scss';

.narrowband-dashboard {
  min-height: 100vh;
  padding: 20px;
}

.chart-container {
  width: 100%;
  height: 150px;
}

.ws-connected {
  background: rgba(0, 200, 83, 0.2) !important;
  color: #00c853 !important;
}

.ws-disconnected {
  background: rgba(255, 82, 82, 0.2) !important;
  color: #ff5252 !important;
}
</style>
