<template>
  <div class="narrowband-dashboard">
    <!-- 告警栏 -->
    <div class="alert-bar" :class="alertClass">{{ alertText }}</div>

    <!-- 顶部导航 -->
    <header class="dashboard-header">
      <div class="header-left">
        <h1 class="logo">窄带数据监控平台</h1>
      </div>
      <div class="header-right">
        <span class="pill" :class="wsStatusClass">{{ wsStatusText }}</span>
        <span class="pill">{{ udpStatusText }}</span>
        <span class="time">{{ currentTime }}</span>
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
            <button class="btn" @click="clearHistory">清空缓存</button>
          </div>
        </div>
        <div class="chart-grid">
          <div class="chart-card">
            <h3>温度 (℃)</h3>
            <div ref="chartTempRef" class="chart-container"></div>
          </div>
          <div class="chart-card">
            <h3>湿度 (%RH)</h3>
            <div ref="chartHumiRef" class="chart-container"></div>
          </div>
          <div class="chart-card">
            <h3>光照 (%)</h3>
            <div ref="chartLightRef" class="chart-container"></div>
          </div>
        </div>
      </div>

      <!-- 节点快照面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">节点快照</h2>
          <div class="panel-actions">
            <span class="muted">节点数:{{ nodeCount }}</span>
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
                <td>{{ row.sensorSummary }}</td>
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
          <span class="muted">按时间排序</span>
        </div>
        <ul class="event-list">
          <li v-for="(event, idx) in recentEvents" :key="idx">
            <div class="event-head">
              <span>{{ formatTime(event.recvTs) }}</span>
              <span>{{ event.source }} | 节点 {{ event.node }} | 功能码 {{ event.functionCode }}</span>
            </div>
            <div class="event-main">
              温度:{{ fmtTemp(event.metrics?.temp) }} 湿度:{{ fmtHumi(event.metrics?.humi) }} 光照强度:{{ fmtLight(event.metrics?.light) }}
            </div>
          </li>
          <li v-if="recentEvents.length === 0">
            <div class="event-head" style="color: #8b8fa3;">暂无事件</div>
          </li>
        </ul>
      </div>

      <!-- 手持终端面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">手持终端</h2>
          <span class="muted">在线:{{ Array.from(handhelds.values()).filter(h => h.online).length }}/{{ handhelds.size }}</span>
        </div>
        <div class="table-wrap" style="max-height:240px;">
          <table>
            <thead>
              <tr><th>地址</th><th>状态</th><th>最后消息</th><th>送达</th></tr>
            </thead>
            <tbody>
              <tr v-for="[key, hh] in Array.from(handhelds.entries()).sort((a, b) => b[1].lastSeen - a[1].lastSeen)" :key="key">
                <td>{{ hh.displayAddr }}<span class="muted" style="font-size:0.75rem;margin-left:4px;">({{ hh.addr }})</span></td>
                <td><span class="status-badge" :class="hh.online ? 'status-online' : 'status-offline'">{{ hh.online ? '在线' : '离线' }}</span></td>
                <td style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">{{ hh.lastMsg || '-' }}</td>
                <td>{{ hh.delivered.size > 0 ? hh.delivered.size + '条' : '-' }}</td>
              </tr>
              <tr v-if="handhelds.size === 0">
                <td colspan="4" style="text-align:center;color:#8b8fa3;">等待手持终端上线...</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="handhelds.size > 0" style="padding:8px 12px;border-top:1px solid #2a2d3a;display:flex;gap:6px;">
          <input v-model="chatReplyText" class="input" placeholder="回复消息..." style="flex:1;" @keyup.enter="sendChatReply(Array.from(handhelds.values()).find(h => h.online)?.displayAddr || '')" />
          <button class="btn" @click="sendChatReply(Array.from(handhelds.values()).find(h => h.online)?.displayAddr || '')">发送</button>
        </div>
      </div>

      <!-- 网络拓扑面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">网络拓扑</h2>
          <div class="panel-actions">
            <span class="muted">版本:{{ topologyState.version }}</span>
            <span class="muted">节点:{{ topologyState.nodes.length }} 链路:{{ topologyState.links.length }}</span>
          </div>
        </div>
        <div ref="chartTopologyRef" class="chart-container" style="height:280px;"></div>
      </div>
    </div>
  </div>
</template>

<script setup>
defineOptions({ name: 'NarrowbandDashboard' });
import { ref, computed, onMounted, onUnmounted, onActivated, onDeactivated, nextTick, inject } from 'vue';
import * as echarts from 'echarts';

const MAX_EVENTS = 120;
const DEFAULT_INTERVAL_MS = 24000;
const MIN_INTERVAL_MS = 8000;
const MAX_INTERVAL_MS = 120000;
const STALE_FACTOR = 2.6;
const OFFLINE_FACTOR = 6.0;
const STALE_FLOOR_MS = 30000;
const OFFLINE_FLOOR_MS = 90000;
const WAITING_TEXT = '等待数据传输';
//20260403调整：tooltip避让点位，避免悬停信息遮挡曲线
const CHART_TOOLTIP_GAP_X = 16;
const CHART_TOOLTIP_GAP_Y = 14;
const CHART_TOOLTIP_EDGE_PADDING = 8;

const chartTempRef = ref(null);
const chartHumiRef = ref(null);
const chartLightRef = ref(null);
const chartTopologyRef = ref(null);
let chartTemp = null;
let chartHumi = null;
let chartLight = null;
let chartTopology = null;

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
  unknownPayloads: 0
});

// API base path injected by unified shell, defaults for standalone
const apiBase = inject('apiBase', { narrowband: '/api/narrowband' });
const adminToken = window.localStorage.getItem('NB_ADMIN_TOKEN') || '';

const currentTime = ref('--/--/-- --:--:--');
const alertText = ref('系统状态：启动中');
const alertClass = ref('alert-ok');
const wsStatusText = ref('WS：连接中');
const udpStatusText = ref('UDP：等待数据');
const wsConnected = ref(false);

let ws = null;
let retryTimer = null;
let metricsInterval = null;
let healthInterval = null;
let clockInterval = null;

const nodeKeys = computed(() => listDrawableNodeKeys());

const selectedNodeKey = computed({
  get: () => state.value.selectedNodeKey,
  set: (val) => { state.value.selectedNodeKey = val; }
});

const nodeCount = computed(() => state.value.nodes.size);

const topologyState = ref({
  version: 0,
  nodes: [] as Array<{ id: string; valid: number; lastSeen?: number }>,
  links: [] as Array<{ source: string; target: string; cost: number; valid: number }>
});

// Handheld terminal tracking (Map for O(1) lookup by addr)
const handhelds = ref<Map<string, {
  addr: string;
  displayAddr: string;
  mod: string;
  online: boolean;
  lastSeen: number;
  lastMsg?: string;
  delivered: Set<number>;
}>>(new Map());
const chatReplyText = ref('');

/** Convert Rime addr "128.48" (decimal) → short hex addr "80" for chat API */
function toHandheldShortAddr(dest: string): string {
  const parts = dest.split('.');
  if (parts.length === 2) {
    const u0 = parseInt(parts[0], 10);
    if (!isNaN(u0)) return u0.toString(16).toUpperCase().padStart(2, '0');
  }
  return dest;
}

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
      const hasTempOrHumi = event.metrics?.temp !== undefined || event.metrics?.humi !== undefined;
      const hasLight = event.metrics?.light !== undefined;
      const sensorSummary = hasTempOrHumi && hasLight
        ? '温湿/光照'
        : hasTempOrHumi
          ? '温湿'
          : hasLight
            ? '光照'
            : '-';
      return {
        key: event.node,
        node: event.node,
        statusClass: status.statusClass,
        statusText: status.statusText,
        sensorSummary,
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

function fmtWithUnit(value, unit) {
  if (value === undefined || value === null || Number.isNaN(value)) return `-${unit}`;
  return `${value}${unit}`;
}

function fmtTemp(value) {
  return fmtWithUnit(value, '℃');
}

function fmtHumi(value) {
  return fmtWithUnit(value, '%RH');
}

function fmtLight(value) {
  return fmtWithUnit(value, '%');
}

function formatTime(ts) {
  return formatDateTime(ts);
}

function formatDateTime(ts) {
  const date = new Date(ts);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}/${month}/${day} ${hours}:${minutes}:${seconds}`;
}

function formatClockLabel(ts) {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

function pushLimited(list, item, max) {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

function pushMetricPoint(series, point, recvTs) {
  if (typeof point !== 'number' || Number.isNaN(point)) return;
  const secondTs = Math.floor((Number(recvTs) || Date.now()) / 1000) * 1000;
  const last = series[series.length - 1];
  if (last) {
    // 20260403新增：防止重复快照导致时间回退后再次画出一条历史曲线
    if (secondTs < last.t) return;
    if (secondTs === last.t) {
      last.v = point;
      return;
    }
  }
  pushLimited(series, { t: secondTs, v: point }, MAX_EVENTS);
}

function hasDrawableSeries(series) {
  if (!series) return false;
  return series.temp.length > 0 || series.humi.length > 0 || series.light.length > 0;
}

function listDrawableNodeKeys() {
  return Array.from(state.value.nodeSeries.entries())
    .filter(([, series]) => hasDrawableSeries(series))
    .map(([key]) => key)
    .sort();
}

function getOrCreateNodeSeries(nodeKey) {
  let series = state.value.nodeSeries.get(nodeKey);
  if (!series) {
    series = { temp: [], humi: [], light: [] };
    state.value.nodeSeries.set(nodeKey, series);
  }
  return series;
}

function ensureSelectedDrawableNode(preferNodeKey = null) {
  const selected = state.value.selectedNodeKey;
  if (selected && hasDrawableSeries(state.value.nodeSeries.get(selected))) {
    return;
  }

  if (preferNodeKey && hasDrawableSeries(state.value.nodeSeries.get(preferNodeKey))) {
    state.value.selectedNodeKey = preferNodeKey;
    return;
  }

  const firstDrawableNode = listDrawableNodeKeys()[0] ?? null;
  state.value.selectedNodeKey = firstDrawableNode;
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
  const nodeKey = event.node;
  const existingNodeEvent = state.value.nodes.get(nodeKey);
  const mergedEvent = {
    ...(existingNodeEvent ?? {}),
    ...event,
    metrics: {
      temp: event.metrics?.temp ?? existingNodeEvent?.metrics?.temp,
      humi: event.metrics?.humi ?? existingNodeEvent?.metrics?.humi,
      light: event.metrics?.light ?? existingNodeEvent?.metrics?.light
    }
  };
  state.value.nodes.set(nodeKey, mergedEvent);

  updateNodeHealth(event);

  const nodeSeries = getOrCreateNodeSeries(event.node);
  const recvTs = Number(event.recvTs) || Date.now();
  pushMetricPoint(nodeSeries.temp, event.metrics?.temp, recvTs);
  pushMetricPoint(nodeSeries.humi, event.metrics?.humi, recvTs);
  pushMetricPoint(nodeSeries.light, event.metrics?.light, recvTs);

  // 20260403新增：仅在节点有可成图数据时才允许成为当前选中节点
  ensureSelectedDrawableNode(event.node);
}

async function refreshMetrics() {
  try {
    const res = await fetch(`${apiBase.narrowband}/metrics`);
    const data = await res.json();
    const parseErrorsTotal = Number(data.frameParseErrors ?? 0) + Number(data.jsonParseFailures ?? 0);
    metrics.value = {
      udpPackets: data.udpPackets ?? 0,
      frameParseErrors: parseErrorsTotal,
      wsClients: data.wsClients ?? 0,
      cachedEvents: data.cachedEvents ?? 0,
      jsonPayloads: data.jsonPayloads ?? 0,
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
    const headers = { 'Content-Type': 'application/json' };
    if (adminToken) {
      headers['x-admin-token'] = adminToken;
    }

    const res = await fetch(`${apiBase.narrowband}/clear-history`, {
      method: 'POST',
      headers,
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

    topologyState.value.nodes = [];
    topologyState.value.links = [];
    topologyState.value.version = 0;
    if (chartTopology) {
      chartTopology.clear();
    }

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
    ensureSelectedDrawableNode();
    updateCharts();
  } catch {
    // ignore init errors
  }
}

//20260618新增：页面初始化时从后端REST API恢复拓扑图，解决刷新后清空问题
async function loadTopology() {
  try {
    const res = await fetch(`${apiBase.narrowband}/topology`);
    const data = await res.json();
    if (data && data.nodes && data.nodes.length > 0) {
      handleTopologySnapshot(data);
      handleTopologyNodeTypeFromSnapshot(data);
      if (typeof data.version === 'number' && data.version > topologyState.value.version) {
        topologyState.value.version = data.version;
      }
    }
  } catch {
    // ignore init errors; topology will be restored via WS or next MQTT snapshot
  }
}

/** Load handheld terminal list from persistent cache (page refresh recovery) */
async function fetchHandhelds() {
  try {
    const res = await fetch(`${apiBase.narrowband}/handhelds`);
    if (!res.ok) return;
    const data = await res.json() as { ok: boolean; handhelds: Array<Record<string, unknown>> };
    if (!data.ok || !Array.isArray(data.handhelds)) return;
    const now = Date.now();
    for (const h of data.handhelds) {
      const addr = String(h.addr ?? '').trim();
      if (!addr) continue;
      if (!handhelds.value.has(addr)) {
        handhelds.value.set(addr, {
          addr, displayAddr: toHandheldShortAddr(addr),
          mod: String(h.mod ?? ''), online: false,
          lastSeen: typeof h.lastSeen === 'number' ? h.lastSeen : now,
          delivered: new Set()
        });
      }
    }
    if (data.handhelds.length > 0) handhelds.value = new Map(handhelds.value);
  } catch { /* silent */ }
}

/** Track handheld from topology delta when node_type == 3 */
function handleTopologyNodeType(delta: Record<string, unknown>) {
  const nodeType = typeof delta.node_type === 'number' ? delta.node_type : undefined;
  if (nodeType !== 3) return;
  const dest = String(delta.dest ?? '').trim();
  if (!dest) return;
  const existing = handhelds.value.get(dest);
  const now = Date.now();
  if (delta.op === 'add' || delta.op === 'update') {
    if (existing) { existing.online = true; existing.lastSeen = now; }
    else {
      handhelds.value.set(dest, {
        addr: dest, displayAddr: toHandheldShortAddr(dest),
        mod: '', online: true, lastSeen: now, delivered: new Set()
      });
    }
    handhelds.value = new Map(handhelds.value);
  } else if (delta.op === 'remove') {
    if (existing) { existing.online = false; existing.lastSeen = now; handhelds.value = new Map(handhelds.value); }
  }
}

/** Track nodes from snapshot with node_type == 3 */
function handleTopologyNodeTypeFromSnapshot(snapshot: Record<string, unknown>) {
  const nodes = snapshot.nodes as Array<Record<string, unknown>> | undefined;
  if (!nodes) return;
  const now = Date.now(); let changed = false;
  for (const node of nodes) {
    const nt = typeof node.node_type === 'number' ? node.node_type : undefined;
    if (nt !== 3) continue;
    const id = String(node.id ?? '').trim(); if (!id) continue;
    const existing = handhelds.value.get(id);
    if (existing) { existing.online = true; existing.lastSeen = now; }
    else {
      handhelds.value.set(id, {
        addr: id, displayAddr: toHandheldShortAddr(id),
        mod: '', online: true, lastSeen: now, delivered: new Set()
      });
    }
    changed = true;
  }
  if (changed) handhelds.value = new Map(handhelds.value);
}

/** Handle incoming chat message from handheld */
function handleChatMessage(msg: Record<string, unknown>) {
  const from = String(msg.from ?? '').trim();
  const text = String(msg.text ?? '').trim();
  if (!from || !text) return;
  const existing = handhelds.value.get(from);
  if (existing) { existing.lastMsg = text; existing.lastSeen = Date.now(); existing.online = true; }
  else {
    handhelds.value.set(from, {
      addr: from, displayAddr: toHandheldShortAddr(from),
      mod: '', online: true, lastSeen: Date.now(), lastMsg: text, delivered: new Set()
    });
  }
  handhelds.value = new Map(handhelds.value);
}

/** Handle chat delivery confirmation */
function handleChatDelivered(msg: Record<string, unknown>) {
  const to = String(msg.to ?? '').trim();
  const seq = typeof msg.seq === 'number' ? msg.seq : -1;
  if (!to || seq < 0) return;
  for (const [addr, hh] of handhelds.value.entries()) {
    if (hh.displayAddr === to || addr === to || hh.addr === to) {
      hh.delivered.add(seq); handhelds.value = new Map(handhelds.value); break;
    }
  }
}

/** Send chat reply to handheld */
async function sendChatReply(displayAddr: string) {
  const text = chatReplyText.value.trim();
  if (!text) return;
  try {
    const res = await fetch(`${apiBase.narrowband}/chat/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetAddr: displayAddr, text })
    });
    if (res.ok) chatReplyText.value = '';
  } catch { /* silent */ }
}

function connectWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const host = window.location.host;
  // Convert /api/narrowband to /ws/narrowband for WebSocket connection
  const wsBase = apiBase.narrowband.replace('/api', '/ws');
  const wsUrl = `${protocol}://${host}${wsBase}`;

  const socket = new WebSocket(wsUrl);
  ws = socket;
  wsStatusText.value = 'WS：连接中';

  socket.onopen = () => {
    if (ws !== socket) {
      socket.close();
      return;
    }
    wsStatusText.value = 'WS：已连接';
    wsConnected.value = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  socket.onmessage = (message) => {
    if (ws !== socket) return;
    try {
      const data = JSON.parse(message.data);
      if (data.type === 'snapshot' && Array.isArray(data.data)) {
        data.data.forEach((event) => consumeEvent(event));
      } else if (data.type === 'event' && data.data) {
        consumeEvent(data.data);
      } else if (data.type === 'snapshot' && data.nodes && data.links) {
        handleTopologySnapshot(data);
        handleTopologyNodeTypeFromSnapshot(data);
        if (typeof data.version === 'number' && data.version > topologyState.value.version) {
          topologyState.value.version = data.version;
        }
      } else if (data.type === 'delta') {
        handleTopologyDelta(data);
        handleTopologyNodeType(data);
      } else if (data.type === 'chat') {
        handleChatMessage(data);
      } else if (data.type === 'chat_delivered') {
        handleChatDelivered(data);
      } else if (data.type === 'handheld_online') {
        handleTopologyNodeType({ node_type: data.nodeType, dest: data.addr, op: 'update' });
      }
      updateCharts();
    } catch {
      // ignore malformed ws payload
    }
  };

  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    wsStatusText.value = 'WS：重连中';
    wsConnected.value = false;
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connectWs();
      }, 1200);
    }
  };

  socket.onerror = () => {
    if (ws !== socket) return;
    socket.close();
  };
}

function closeWsConnection() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (!ws) return;
  const socket = ws;
  ws = null;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
    socket.close();
  }
  wsConnected.value = false;
  wsStatusText.value = 'WS：已断开';
}

function tickClock() {
  currentTime.value = formatDateTime(Date.now());
}

function getSelectedSeries() {
  const selected = state.value.selectedNodeKey;
  if (selected && state.value.nodeSeries.has(selected)) {
    const series = state.value.nodeSeries.get(selected);
    if (hasDrawableSeries(series)) {
      return series;
    }
  }
  return null;
}

function resolveChartTooltipPosition(point, size) {
  const contentSize = Array.isArray(size?.contentSize) ? size.contentSize : [0, 0];
  const viewSize = Array.isArray(size?.viewSize) ? size.viewSize : [0, 0];
  const contentWidth = Number(contentSize[0]) || 0;
  const contentHeight = Number(contentSize[1]) || 0;
  const viewWidth = Number(viewSize[0]) || 0;
  const viewHeight = Number(viewSize[1]) || 0;

  const pointerX = Array.isArray(point) ? Number(point[0]) || 0 : 0;
  const pointerY = Array.isArray(point) ? Number(point[1]) || 0 : 0;
  const preferRight = pointerX < viewWidth / 2;

  let left = preferRight
    ? pointerX + CHART_TOOLTIP_GAP_X
    : pointerX - contentWidth - CHART_TOOLTIP_GAP_X;
  let top = pointerY - contentHeight - CHART_TOOLTIP_GAP_Y;

  if (top < CHART_TOOLTIP_EDGE_PADDING) {
    top = pointerY + CHART_TOOLTIP_GAP_Y;
  }

  if (viewWidth > 0) {
    const maxLeft = Math.max(CHART_TOOLTIP_EDGE_PADDING, viewWidth - contentWidth - CHART_TOOLTIP_EDGE_PADDING);
    left = Math.min(maxLeft, Math.max(CHART_TOOLTIP_EDGE_PADDING, left));
  }
  if (viewHeight > 0) {
    const maxTop = Math.max(CHART_TOOLTIP_EDGE_PADDING, viewHeight - contentHeight - CHART_TOOLTIP_EDGE_PADDING);
    top = Math.min(maxTop, Math.max(CHART_TOOLTIP_EDGE_PADDING, top));
  }

  return [left, top];
}

function buildChartOption(metricName, unit, points, yMin, yMax, lineColor, areaColor) {
  const canRenderLine = points.length >= 2;
  const renderPoints = canRenderLine ? points : [];
  return {
    backgroundColor: 'transparent',
    grid: { top: 14, right: 12, bottom: 28, left: 48 },
    xAxis: {
      type: 'time',
      axisLine: { lineStyle: { color: '#2a2f5a' } },
      axisLabel: {
        color: '#8b8fa3',
        show: false
      }
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      name: `${metricName}(${unit})`,
      nameTextStyle: { color: '#8b8fa3', fontSize: 12 },
      axisLine: { lineStyle: { color: '#2a2f5a' } },
      axisLabel: {
        color: '#8b8fa3'
      },
      splitLine: { lineStyle: { color: '#1a1f4e' } }
    },
    series: [{
      name: metricName,
      type: 'line',
      data: renderPoints.map((p) => [p.t, p.v]),
      smooth: true,
      lineStyle: { color: lineColor, width: 2 },
      areaStyle: { color: areaColor },
      showSymbol: false
    }],
    tooltip: {
      trigger: 'axis',
      confine: true,
      position: (point, _params, _dom, _rect, size) => resolveChartTooltipPosition(point, size),
      //20260403调整：tooltip整体缩小，并仅保留时间与数据
      padding: [4, 8],
      textStyle: {
        fontSize: 11,
        lineHeight: 16
      },
      formatter: (params) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const first = params[0];
        const pointValue = Array.isArray(first?.value) ? first.value : null;
        const timeText = pointValue ? formatDateTime(Number(pointValue[0])) : '--';
        const valueText = pointValue ? fmtNum(Number(pointValue[1]), '--') : '--';
        return `${timeText}<br/>${valueText}${unit}`;
      }
    },
    graphic: canRenderLine
      ? []
      : [{
          type: 'text',
          left: 'center',
          top: 'middle',
          style: {
            text: WAITING_TEXT,
            fill: '#8b8fa3',
            fontSize: 14,
            fontWeight: 500
          }
        }]
  };
}

function initCharts() {
  if (chartTempRef.value) {
    const existing = echarts.getInstanceByDom(chartTempRef.value);
    if (existing) existing.dispose();
    chartTemp = echarts.init(chartTempRef.value);
  }
  if (chartHumiRef.value) {
    const existing = echarts.getInstanceByDom(chartHumiRef.value);
    if (existing) existing.dispose();
    chartHumi = echarts.init(chartHumiRef.value);
  }
  if (chartLightRef.value) {
    const existing = echarts.getInstanceByDom(chartLightRef.value);
    if (existing) existing.dispose();
    chartLight = echarts.init(chartLightRef.value);
  }
  if (chartTopologyRef.value) {
    const existing = echarts.getInstanceByDom(chartTopologyRef.value);
    if (existing) existing.dispose();
    chartTopology = echarts.init(chartTopologyRef.value);
    chartTopology.setOption({
      title: { text: '网络拓扑', textStyle: { fontSize: 13, fontWeight: 'normal' } },
      tooltip: { trigger: 'item' },
      series: [{
        type: 'graph',
        layout: 'force',
        animation: true,
        data: [],
        links: [],
        label: { show: true, position: 'right', fontSize: 10 },
        force: { repulsion: 120, edgeLength: 70 }
      }]
    });
  }
  updateCharts();
}

function updateCharts() {
  ensureSelectedDrawableNode();
  const series = getSelectedSeries();
  const tempPoints = series?.temp ?? [];
  const humiPoints = series?.humi ?? [];
  const lightPoints = series?.light ?? [];

  if (chartTemp) {
    chartTemp.setOption(buildChartOption('温度', '℃', tempPoints, -20, 60, '#0f766e', 'rgba(15, 118, 110, 0.2)'), true);
  }

  if (chartHumi) {
    chartHumi.setOption(buildChartOption('湿度', '%RH', humiPoints, 5, 95, '#0369a1', 'rgba(3, 105, 161, 0.2)'), true);
  }

  if (chartLight) {
    chartLight.setOption(buildChartOption('光照', '%', lightPoints, 0, 100, '#b45309', 'rgba(180, 83, 9, 0.2)'), true);
  }

  updateTopologyChart();
}

function updateTopologyChart() {
  if (!chartTopology) return;
  const nodes = topologyState.value.nodes.map((n) => ({
    name: n.id,
    itemStyle: { color: n.valid === 1 ? '#52c41a' : '#d9d9d9' }
  }));
  const links = topologyState.value.links
    .filter((l) => l.valid === 1)
    .map((l) => ({
      source: l.source,
      target: l.target,
      label: { show: true, formatter: String(l.cost), fontSize: 9 }
    }));
  chartTopology.setOption({
    series: [{
      data: nodes,
      links: links
    }]
  }, true);
}

function handleTopologySnapshot(msg) {
  topologyState.value.nodes = msg.nodes ?? [];
  topologyState.value.links = msg.links ?? [];
  topologyState.value.version++;
  updateTopologyChart();
}

function handleTopologyDelta(msg) {
  const { op, dest, nexthop, cost, valid } = msg;
  const links = topologyState.value.links;
  if (op === 'add' || op === 'update') {
    const idx = links.findIndex((l) => l.target === dest);
    const entry = { source: nexthop, target: dest, cost, valid };
    if (idx >= 0) {
      links.splice(idx, 1, entry);
    } else {
      links.push(entry);
    }
  } else if (op === 'remove') {
    const idx = links.findIndex((l) => l.target === dest);
    if (idx >= 0) links.splice(idx, 1);
  }
  topologyState.value.version++;
  updateTopologyChart();
}

function onNodeChange() {
  ensureSelectedDrawableNode(state.value.selectedNodeKey);
  updateCharts();
}

const resizeHandler = () => {
  chartTemp?.resize();
  chartHumi?.resize();
  chartLight?.resize();
  chartTopology?.resize();
};

onMounted(async () => {
  // Idempotent: guard against double-init on KeepAlive reactivation
  if (!clockInterval) {
    tickClock();
    clockInterval = setInterval(tickClock, 1000);
  }
  if (!metricsInterval) {
    await loadSnapshot();
    await loadTopology();
    await refreshMetrics();
    await refreshHealthDetail();
    connectWs();
    fetchHandhelds();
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
    fetchHandhelds();
    metricsInterval = setInterval(refreshMetrics, 2000);
  }
  if (!healthInterval) {
    healthInterval = setInterval(refreshHealthDetail, 2500);
  }
  if (chartTemp) updateCharts();
  window.addEventListener('resize', resizeHandler);
});

// KeepAlive deactivation: pause timers and release WebSocket to avoid hidden-page accumulation
onDeactivated(() => {
  if (clockInterval) { clearInterval(clockInterval); clockInterval = null; }
  if (metricsInterval) { clearInterval(metricsInterval); metricsInterval = null; }
  if (healthInterval) { clearInterval(healthInterval); healthInterval = null; }
  closeWsConnection();
  window.removeEventListener('resize', resizeHandler);
});

// True unmount: only called when component is removed from DOM entirely
onUnmounted(() => {
  closeWsConnection();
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
  height: 170px;
}

.ws-connected {
  background: rgba(0, 200, 83, 0.2) !important;
  color: #00c853 !important;
}

.ws-disconnected {
  background: rgba(255, 82, 82, 0.2) !important;
  color: #ff5252 !important;
}
.status-online { background: rgba(0, 200, 83, 0.15); color: #00c853; }
.status-offline { background: rgba(255, 82, 82, 0.15); color: #ff5252; }
.input { background: #1a1d2e; border: 1px solid #2a2d3a; border-radius: 4px; color: #e0e0e0; padding: 6px 10px; font-size: 0.85rem; }
</style>
