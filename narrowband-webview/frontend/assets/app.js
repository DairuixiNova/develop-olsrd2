const API_BASE = window.location.origin;
const WS_URL = `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws/live`;

const MAX_EVENTS = 120;
//20260401新增：节点状态按实际收包间隔动态计算，避免固定阈值导致频繁抖动
const DEFAULT_INTERVAL_MS = 24000;
const MIN_INTERVAL_MS = 8000;
const MAX_INTERVAL_MS = 120000;
const STALE_FACTOR = 2.6;
const OFFLINE_FACTOR = 6.0;
const STALE_FLOOR_MS = 30000;
const OFFLINE_FLOOR_MS = 90000;
//20260401调整：tooltip贴着鼠标右上角显示
const TOOLTIP_OFFSET_X = 3;
const TOOLTIP_OFFSET_Y = 2;
//20260401新增：传感器基准量程，图表纵轴优先采用固定范围显示
const METRIC_BASE_RANGES = {
  temp: { min: -20, max: 60 },
  humi: { min: 5, max: 95 },
  light: { min: 0, max: 100 }
};

const state = {
  events: [],
  nodes: new Map(),
  nodeHealth: new Map(),
  nodeSeries: new Map(),
  selectedNodeKey: null,
  chartModels: {
    temp: null,
    humi: null,
    light: null
  }
};

const els = {
  wsStatus: document.getElementById("wsStatus"),
  udpStatus: document.getElementById("udpStatus"),
  alertBar: document.getElementById("alertBar"),
  clockText: document.getElementById("clockText"),
  kpiUdpPackets: document.getElementById("kpiUdpPackets"),
  kpiParseErrors: document.getElementById("kpiParseErrors"),
  kpiWsClients: document.getElementById("kpiWsClients"),
  kpiCached: document.getElementById("kpiCached"),
  kpiJson: document.getElementById("kpiJson"),
  kpiLegacy: document.getElementById("kpiLegacy"),
  kpiUnknown: document.getElementById("kpiUnknown"),
  nodeCountText: document.getElementById("nodeCountText"),
  nodeTableBody: document.getElementById("nodeTableBody"),
  exportCsvBtn: document.getElementById("exportCsvBtn"),
  clearHistoryBtn: document.getElementById("clearHistoryBtn"),
  chartNodeSelect: document.getElementById("chartNodeSelect"),
  chartNodeHint: document.getElementById("chartNodeHint"),
  chartTooltip: document.getElementById("chartTooltip"),
  eventList: document.getElementById("eventList"),
  chartTemp: document.getElementById("chartTemp"),
  chartHumi: document.getElementById("chartHumi"),
  chartLight: document.getElementById("chartLight")
};

function fmtNum(value, fallback = "-") {
  if (value === undefined || value === null || Number.isNaN(value)) return fallback;
  return String(value);
}

function pushLimited(list, item, max) {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

function pushMetricPoint(series, point) {
  if (typeof point !== "number" || Number.isNaN(point)) return;
  pushLimited(series, { t: Date.now(), v: point }, MAX_EVENTS);
}

function getOrCreateNodeSeries(nodeKey) {
  let series = state.nodeSeries.get(nodeKey);
  if (!series) {
    series = {
      temp: [],
      humi: [],
      light: []
    };
    state.nodeSeries.set(nodeKey, series);
  }
  return series;
}

function updateNodeHealth(event) {
  const nodeKey = event.node;
  const recvTs = Number(event.recvTs) || Date.now();
  const existing = state.nodeHealth.get(nodeKey);

  if (!existing) {
    state.nodeHealth.set(nodeKey, {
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
  state.nodeHealth.set(nodeKey, existing);
}

function getNodeStatus(nodeKey, nowTs) {
  const meta = state.nodeHealth.get(nodeKey);
  if (!meta) {
    return { statusClass: "status-live", statusText: "在线" };
  }

  const ageMs = Math.max(0, nowTs - meta.lastRecvTs);
  const baseIntervalMs = Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, meta.intervalMs || DEFAULT_INTERVAL_MS));
  const staleMs = Math.max(STALE_FLOOR_MS, Math.round(baseIntervalMs * STALE_FACTOR));
  const offlineMs = Math.max(OFFLINE_FLOOR_MS, Math.round(baseIntervalMs * OFFLINE_FACTOR));

  if (ageMs > offlineMs) {
    return { statusClass: "status-offline", statusText: "离线" };
  }
  if (ageMs > staleMs) {
    return { statusClass: "status-stale", statusText: "延迟" };
  }
  return { statusClass: "status-live", statusText: "在线" };
}

function getLatestNodeKey() {
  let latestNode = null;
  let latestTs = -1;
  for (const [nodeKey, meta] of state.nodeHealth.entries()) {
    if (meta.lastRecvTs > latestTs) {
      latestTs = meta.lastRecvTs;
      latestNode = nodeKey;
    }
  }
  return latestNode;
}

function renderNodeSelect() {
  if (!els.chartNodeSelect) return;

  const nodeKeys = Array.from(state.nodeSeries.keys()).sort();
  if (nodeKeys.length === 0) {
    els.chartNodeSelect.innerHTML = "<option value=''>暂无节点</option>";
    els.chartNodeSelect.disabled = true;
    state.selectedNodeKey = null;
    if (els.chartNodeHint) {
      els.chartNodeHint.textContent = "未选择节点";
    }
    return;
  }

  const latestNode = getLatestNodeKey();
  if (!state.selectedNodeKey || !state.nodeSeries.has(state.selectedNodeKey)) {
    state.selectedNodeKey = latestNode || nodeKeys[0];
  }

  els.chartNodeSelect.innerHTML = nodeKeys
    .map((nodeKey) => `<option value="${nodeKey}">${nodeKey}</option>`)
    .join("");
  els.chartNodeSelect.value = state.selectedNodeKey;
  els.chartNodeSelect.disabled = false;

  if (els.chartNodeHint) {
    els.chartNodeHint.textContent = `节点 ${state.selectedNodeKey} | 最多 ${MAX_EVENTS} 点`;
  }
}

function hideChartTooltip() {
  if (!els.chartTooltip) return;
  els.chartTooltip.classList.remove("visible");
}

function showChartTooltip(text, clientX, clientY) {
  if (!els.chartTooltip) return;
  els.chartTooltip.textContent = text;
  //20260401修正：默认显示在鼠标右上方，并限制在可视区域内
  const tooltip = els.chartTooltip;
  tooltip.style.display = "block";
  tooltip.classList.add("visible");
  setTimeout(() => {
    const rect = tooltip.getBoundingClientRect();
    let left = clientX + TOOLTIP_OFFSET_X;
    let top = clientY - rect.height - TOOLTIP_OFFSET_Y;
    if (top < 8) top = clientY + TOOLTIP_OFFSET_Y;
    if (left < 8) left = 8;
    if (left + rect.width > window.innerWidth - 8) left = window.innerWidth - rect.width - 8;
    if (top + rect.height > window.innerHeight - 8) top = window.innerHeight - rect.height - 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }, 0);
}

function bindChartHover(canvas, modelKey) {
  if (!canvas) return;

  canvas.addEventListener("mousemove", (event) => {
    const model = state.chartModels[modelKey];
    if (!model || !Array.isArray(model.points) || model.points.length === 0) {
      hideChartTooltip();
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    let nearest = null;
    let nearestDist = Number.POSITIVE_INFINITY;

    for (const point of model.points) {
      const dist = Math.abs(point.x - localX);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = point;
      }
    }

    if (!nearest || nearestDist > 14) {
      hideChartTooltip();
      return;
    }

    const t = new Date(nearest.t).toLocaleTimeString();
    showChartTooltip(`${model.metric}：${nearest.v}（${t}）`, event.clientX, event.clientY);
  });

  canvas.addEventListener("mouseleave", hideChartTooltip);
}

function drawChart(canvas, series, color, modelKey, metricName) {
  if (!canvas) return;

  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 300;
  const height = canvas.clientHeight || 180;
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  ctx.strokeStyle = "#e3ddd1";
  ctx.lineWidth = 1;
  for (let i = 1; i <= 4; i += 1) {
    const y = (height / 5) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  if (series.length < 2) {
    state.chartModels[modelKey] = {
      metric: metricName,
      points: []
    };
    ctx.fillStyle = "#8a97a6";
    ctx.font = "13px Noto Sans SC";
    ctx.fillText("等待数据...", 12, height / 2);
    return;
  }

  const values = series.map((d) => d.v);
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);

  //20260401新增：默认使用传感器基准量程，超范围时小幅扩展以保留异常可见性
  const baseRange = METRIC_BASE_RANGES[modelKey];
  let min = baseRange ? baseRange.min : dataMin;
  let max = baseRange ? baseRange.max : dataMax;

  if (dataMin < min) {
    min = dataMin - 2;
  }
  if (dataMax > max) {
    max = dataMax + 2;
  }

  if (min === max) {
    min -= 1;
    max += 1;
  }

  const xStep = width / (series.length - 1);
  const points = [];

  ctx.beginPath();
  series.forEach((point, idx) => {
    const x = idx * xStep;
    const y = height - ((point.v - min) / (max - min)) * height;
    points.push({
      x,
      y,
      v: point.v,
      t: point.t
    });
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });

  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  ctx.fillStyle = color;
  const latest = series[series.length - 1];
  const ly = height - ((latest.v - min) / (max - min)) * height;
  ctx.beginPath();
  ctx.arc(width - 1, ly, 3, 0, Math.PI * 2);
  ctx.fill();

  state.chartModels[modelKey] = {
    metric: metricName,
    points
  };
}

function renderCharts() {
  const selected = state.selectedNodeKey;
  const selectedSeries = selected && state.nodeSeries.has(selected)
    ? state.nodeSeries.get(selected)
    : { temp: [], humi: [], light: [] };

  drawChart(els.chartTemp, selectedSeries.temp, "#0f766e", "temp", "温度");
  drawChart(els.chartHumi, selectedSeries.humi, "#0369a1", "humi", "湿度");
  drawChart(els.chartLight, selectedSeries.light, "#b45309", "light", "光照");
}

function renderNodeTable() {
  const now = Date.now();

  const rows = Array.from(state.nodes.values())
    .sort((a, b) => b.recvTs - a.recvTs)
    .slice(0, 80)
    .map((event) => {
      const status = getNodeStatus(event.node, now);

      return `<tr>
        <td>${event.node}</td>
        <td><span class="status-badge ${status.statusClass}">${status.statusText}</span></td>
        <td>${event.sensorIdChar ?? "-"}</td>
        <td>${fmtNum(event.metrics.temp)}</td>
        <td>${fmtNum(event.metrics.humi)}</td>
        <td>${fmtNum(event.metrics.light)}</td>
        <td>${event.source}</td>
      </tr>`;
    })
    .join("");

  els.nodeTableBody.innerHTML = rows || `<tr><td colspan="7">暂无数据</td></tr>`;
  els.nodeCountText.textContent = `${state.nodes.size} 个节点`;
}

function renderEventList() {
  const items = state.events
    .slice()
    .reverse()
    .slice(0, 40)
    .map((event) => {
      const time = new Date(event.recvTs).toLocaleTimeString();
      const metricText = `温:${fmtNum(event.metrics.temp)} 湿:${fmtNum(event.metrics.humi)} 光:${fmtNum(event.metrics.light)}`;
      return `<li>
        <div class="event-head">
          <span>${time}</span>
          <span>${event.source} | 节点 ${event.node} | 功能码 ${event.functionCode}</span>
        </div>
        <div class="event-main">${metricText}</div>
      </li>`;
    })
    .join("");

  els.eventList.innerHTML = items || "<li>暂无事件</li>";
}

function consumeEvent(event) {
  pushLimited(state.events, event, MAX_EVENTS);
  const rowKey = `${event.node}-${event.sensorIdChar ?? "x"}`;
  state.nodes.set(rowKey, event);

  updateNodeHealth(event);

  const nodeSeries = getOrCreateNodeSeries(event.node);
  pushMetricPoint(nodeSeries.temp, event.metrics.temp);
  pushMetricPoint(nodeSeries.humi, event.metrics.humi);
  pushMetricPoint(nodeSeries.light, event.metrics.light);

  if (!state.selectedNodeKey) {
    state.selectedNodeKey = event.node;
  }

  renderNodeSelect();


  renderNodeTable();
  renderEventList();
  renderCharts();
}

async function refreshMetrics() {
  try {
    const res = await fetch(`${API_BASE}/metrics`);
    const data = await res.json();
    els.kpiUdpPackets.textContent = fmtNum(data.udpPackets, "0");
    els.kpiParseErrors.textContent = fmtNum(data.frameParseErrors, "0");
    els.kpiWsClients.textContent = fmtNum(data.wsClients, "0");
    els.kpiCached.textContent = fmtNum(data.cachedEvents, "0");
    els.kpiJson.textContent = fmtNum(data.jsonPayloads, "0");
    els.kpiLegacy.textContent = fmtNum(data.legacyPayloads, "0");
    els.kpiUnknown.textContent = fmtNum(data.unknownPayloads, "0");
    els.udpStatus.textContent = data.lastPacketAt ? "UDP：活跃" : "UDP：等待数据";
  } catch {
    els.udpStatus.textContent = "UDP：不可达";
  }
}

function localizeHealthLevel(level) {
  if (level === "ok") return "正常";
  if (level === "warn") return "警告";
  if (level === "error") return "错误";
  return String(level ?? "未知");
}

function localizeHealthAlert(alertText) {
  const text = String(alertText ?? "");
  const inactiveMatch = text.match(/^udp stream inactive for\s+(\d+)s$/i);
  if (inactiveMatch) {
    return `UDP 数据流已中断 ${inactiveMatch[1]} 秒`;
  }

  const parseErrorMatch = text.match(/^parse error rate high\s+\((.+)\)$/i);
  if (parseErrorMatch) {
    return `解析错误率过高（${parseErrorMatch[1]}）`;
  }

  if (/^no udp packets received yet$/i.test(text)) {
    return "尚未接收到 UDP 报文";
  }

  if (/^stream looks healthy$/i.test(text)) {
    return "数据流状态健康";
  }

  return text;
}

function setAlert(level, text) {
  if (!els.alertBar) return;
  els.alertBar.classList.remove("alert-ok", "alert-warn", "alert-error");
  if (level === "ok") els.alertBar.classList.add("alert-ok");
  if (level === "warn") els.alertBar.classList.add("alert-warn");
  if (level === "error") els.alertBar.classList.add("alert-error");
  els.alertBar.textContent = text;
}

async function refreshHealthDetail() {
  try {
    const res = await fetch(`${API_BASE}/health/detail`);
    const data = await res.json();
    if (!data || !data.level) {
      setAlert("warn", "系统状态：健康详情不可用");
      return;
    }

    const alerts = Array.isArray(data.alerts) && data.alerts.length > 0
      ? data.alerts.map(localizeHealthAlert).join("；")
      : "数据流状态健康";
    setAlert(data.level, `系统状态：${localizeHealthLevel(data.level)} | ${alerts}`);
  } catch {
    setAlert("error", "系统状态：无法获取健康详情");
  }
}

async function exportCsv() {
  try {
    const res = await fetch(`${API_BASE}/history.csv?limit=5000`);
    if (!res.ok) {
      setAlert("warn", "导出失败：后端响应异常");
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `根节点历史-${Date.now()}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch {
    setAlert("warn", "导出失败：网络异常");
  }
}

async function clearHistory() {
  if (!confirm("确定要清空所有缓存数据吗？")) return;

  try {
    const res = await fetch(`${API_BASE}/clear-history`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: "{}"
    });
    if (!res.ok) {
      setAlert("warn", "清空失败：后端响应异常");
      return;
    }

    //20260401新增：后端清空成功后同步重置前端内存态
    state.events = [];
    state.nodes.clear();
    state.nodeHealth.clear();
    state.nodeSeries.clear();
    state.selectedNodeKey = null;
    state.chartModels.temp = null;
    state.chartModels.humi = null;
    state.chartModels.light = null;

    renderNodeSelect();
    renderNodeTable();
    renderEventList();
    renderCharts();
    await refreshMetrics();
    await refreshHealthDetail();
    setAlert("ok", "系统状态：缓存已清空");
  } catch {
    setAlert("warn", "清空失败：网络异常");
  }
}

async function loadSnapshot() {
  try {
    const res = await fetch(`${API_BASE}/snapshot`);
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    events.forEach((event) => consumeEvent(event));
  } catch {
    // ignore init errors, ws may still recover
  }
}

function connectWs() {
  let retryTimer;

  const run = () => {
    const ws = new WebSocket(WS_URL);
    els.wsStatus.textContent = "WS：连接中";

    ws.onopen = () => {
      els.wsStatus.textContent = "WS：已连接";
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    ws.onmessage = (message) => {
      try {
        const data = JSON.parse(message.data);
        if (data.type === "snapshot" && Array.isArray(data.data)) {
          data.data.forEach((event) => consumeEvent(event));
        } else if (data.type === "event" && data.data) {
          consumeEvent(data.data);
        }
      } catch {
        // ignore malformed ws payload
      }
    };

    ws.onclose = () => {
      els.wsStatus.textContent = "WS：重连中";
      retryTimer = setTimeout(run, 1200);
    };

    ws.onerror = () => {
      ws.close();
    };
  };

  run();
}

function tickClock() {
  els.clockText.textContent = new Date().toLocaleTimeString();
}

window.addEventListener("resize", () => {
  renderCharts();
});

(async function boot() {
  tickClock();
  setInterval(tickClock, 1000);

  //20260401修正：将tooltip提升到body顶层，避免父级transform导致定位偏移和遮挡
  if (els.chartTooltip && els.chartTooltip.parentElement !== document.body) {
    document.body.appendChild(els.chartTooltip);
  }

  await loadSnapshot();
  await refreshMetrics();
  await refreshHealthDetail();
  connectWs();

  if (els.exportCsvBtn) {
    els.exportCsvBtn.addEventListener("click", exportCsv);
  }

  if (els.clearHistoryBtn) {
    els.clearHistoryBtn.addEventListener("click", clearHistory);
  }

  if (els.chartNodeSelect) {
    els.chartNodeSelect.addEventListener("change", (event) => {
      const nextNode = event.target.value;
      state.selectedNodeKey = nextNode || null;
      renderNodeSelect();
      renderCharts();
    });
  }

  bindChartHover(els.chartTemp, "temp");
  bindChartHover(els.chartHumi, "humi");
  bindChartHover(els.chartLight, "light");

  setInterval(refreshMetrics, 2000);
  setInterval(refreshHealthDetail, 2500);
  setInterval(renderNodeTable, 2000);
})();
