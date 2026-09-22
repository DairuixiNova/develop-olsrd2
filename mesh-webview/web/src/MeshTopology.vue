<template>
  <div class="mesh-topology">
    <!-- 页头 -->
    <header class="page-header">
      <div class="header-left">
        <h1 class="title">宽带链路监测</h1>
        <span class="subtitle">宽带拓扑与链路状态</span>
      </div>
      <div class="header-right">
        <span class="updated" :class="{ stale }">更新于 {{ updatedTime }}</span>
      </div>
    </header>

    <!-- 一句话摘要 -->
    <div class="mesh-summary" :class="{ warn: summaryWarn }">
      {{ summary }}
    </div>

    <!-- 图例 -->
    <div class="mesh-legend">
      <span class="legend-item"><i class="legend-line" style="background: #00c853"></i>连接正常</span>
      <span class="legend-item"><i class="legend-line" style="background: #00d4ff"></i>通信路径</span>
      <span class="legend-item"><i class="legend-dot" style="background: #ff5252"></i>链路断开</span>
    </div>

    <!-- 拓扑图 -->
    <div ref="chartRef" class="mesh-chart"></div>

    <!-- 统计卡 -->
    <div class="mesh-stats">
      <div class="dashboard-card stat-card">
        <div class="stat-value">{{ healthyLinks }}</div>
        <div class="stat-label">链路</div>
      </div>
      <div class="dashboard-card stat-card">
        <div class="stat-value">{{ tunnels.length }}</div>
        <div class="stat-label">隧道</div>
      </div>
      <div class="dashboard-card stat-card">
        <div class="stat-value">{{ nodes.length }}</div>
        <div class="stat-label">节点</div>
      </div>
    </div>

    <!-- 明细（技术详情，默认折叠） -->
    <el-collapse class="mesh-detail">
      <el-collapse-item title="链路明细">
        <el-table :data="links" size="small" stripe>
          <el-table-column prop="iface" label="接口" width="90" />
          <el-table-column label="对端节点" min-width="110">
            <template #default="{ row }">{{ nameOf(row.originator) }}</template>
          </el-table-column>
          <el-table-column prop="bindto" label="对端物理IP" width="130" />
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTagType(row.status)">{{ statusText(row.status) }}</el-tag>
            </template>
          </el-table-column>
        </el-table>
      </el-collapse-item>
      <el-collapse-item title="路由明细">
        <el-table :data="routes" size="small" stripe>
          <el-table-column prop="dst" label="目的" min-width="130" />
          <el-table-column label="下一跳" min-width="110">
            <template #default="{ row }">{{ nameOf(row.lasthop) || "—" }}</template>
          </el-table-column>
          <el-table-column prop="hops" label="跳数" width="70" />
          <el-table-column prop="iface" label="接口" width="90" />
        </el-table>
      </el-collapse-item>
      <el-collapse-item title="隧道明细">
        <el-table :data="tunnels" size="small" stripe>
          <el-table-column prop="name" label="隧道名" width="100" />
          <el-table-column label="对端节点" min-width="110">
            <template #default="{ row }">{{ nameOf(row.originator) }}</template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTagType(row.status)">{{ statusText(row.status) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="bindto" label="对端隧道IP" width="120" />
        </el-table>
      </el-collapse-item>
    </el-collapse>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import * as echarts from "echarts";
import * as meshClient from "./services/meshClient.js";
import { pairKey, sortDirectNodes, stableRemoteEdges } from "./topologyRules.js";

// ---------------- 状态 ----------------

const snap = ref(null);
const chartRef = ref(null);
const hoverNode = ref(null); // 鼠标悬停的节点（显示其到本机的路径）
const selectedNode = ref(null); // 点击选中的节点（显示其到本机的路径）
let chart = null;
let lastRenderKey = ""; // 最近一次渲染的数据指纹（数据未变化时跳过重建，避免打断悬停交互）

// 应用快照：内容变化才重绘（collector 每 2s 推送，相同数据无需重建图形）
function applySnapshot(s) {
  snap.value = s;
  const key = JSON.stringify([
    s.nodes, s.links, s.tunnels, s.edges, s.routes, s.paths,
    s.source?.available, s.olsrd2Alive,
  ]);
  if (key !== lastRenderKey) {
    lastRenderKey = key;
    renderChart(s);
  }
}

function renderForFocusChange() {
  if (snap.value) renderChart(snap.value);
}

// ---------------- 工具 ----------------

const STATUS_TEXT = { symmetric: "正常", heard: "未建立", lost: "已断开", unknown: "未知" };
const STATUS_TAG = { symmetric: "success", heard: "warning", lost: "danger", unknown: "info" };

const statusText = (s) => STATUS_TEXT[s] ?? s ?? "未知";
const statusTagType = (s) => STATUS_TAG[s] ?? "info";

// 断开时间格式化：YYYY-MM-DD HH:mm:ss（brokenSince 为秒级时间戳）
const fmtTime = (sec) => {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const nameOf = (originator) => {
  if (!originator) return "—";
  const n = snap.value?.nodes?.find((x) => x.originator === originator);
  return n?.name ?? originator;
};

// ---------------- 头部状态 ----------------

// 更新时间：具体到时分秒（数据过期时标红）
const updatedTime = computed(() => {
  const s = snap.value;
  if (!s?.generated_at) return "—";
  return fmtTime(s.generated_at);
});
const stale = computed(() => {
  const s = snap.value;
  if (!s?.generated_at) return true;
  return Date.now() / 1000 - s.generated_at > 10;
});

// ---------------- 一句话摘要 ----------------

const summaryWarn = ref(false);
const summary = computed(() => {
  const s = snap.value;
  if (!s) return "正在连接数据源…";
  if (!s.source?.available) {
    summaryWarn.value = true;
    return "⚠ 数据源不可用，以下为最后已知状态";
  }
  // 断开判断用后端记忆状态（覆盖链路 lost 与 TC 完全消失两种情况）
  const brokenNodes = (s.nodes ?? []).filter((n) => n.brokenSince != null && !n.is_local);
  if (brokenNodes.length > 0) {
    summaryWarn.value = true;
    return `⚠ ${brokenNodes.map((n) => n.name).join("、")} 链路已断开`;
  }
  summaryWarn.value = false;
  return "链路正常";
});

// ---------------- 统计 ----------------

const links = computed(() => snap.value?.links ?? []);
const tunnels = computed(() => snap.value?.tunnels ?? []);
const nodes = computed(() => snap.value?.nodes ?? []);
const routes = computed(() => snap.value?.routes ?? []);
const healthyLinks = computed(() => links.value.filter((l) => l.status === "symmetric").length);

// ---------------- 拓扑图 ----------------

// 选中/悬停节点到本机的路径边集合（只取「本机 → 该节点」这一段，不延伸到该节点之外）
function pathsOfSelected(s, node) {
  if (!node) return new Set();
  const pairs = new Set();
  const local = s.local?.originator;
  // 直连节点：本机 → 该节点（单跳链路；多跳路径里不含单跳，需单独补上）
  if (node !== local) {
    const direct = (s.links ?? []).some((l) => l.originator === node && l.status === "symmetric");
    if (direct) pairs.add(pairKey(local, node));
  }
  // 多跳路径（路由推导）
  for (const p of s.paths ?? []) {
    const idx = p.hops.indexOf(node);
    if (idx <= 0) continue;
    for (let i = 0; i < idx; i++) {
      pairs.add(pairKey(p.hops[i], p.hops[i + 1]));
    }
  }
  return pairs;
}

function buildGraph(s, width, height) {
  const local = s.local?.originator ?? "";
  // 当前聚焦节点（悬停/点击）：其到本机的路径高亮，路径外元素变暗
  // 本机（网关）没有"到网关的路径"；已断开节点没有通信路径——两者都不产生聚焦效果
  const rawFocus = hoverNode.value ?? selectedNode.value;
  const brokenNodes = new Set(
    (s.nodes ?? []).filter((n) => n.brokenSince != null).map((n) => n.originator)
  );
  const focus = rawFocus && rawFocus !== local && !brokenNodes.has(rawFocus) ? rawFocus : null;
  const highlightPairs = pathsOfSelected(s, focus);
  const focusNodes = new Set([local]);
  if (focus) {
    focusNodes.add(focus); // 焦点节点本身不参与变暗
    for (const p of s.paths ?? []) {
      const idx = p.hops.indexOf(focus);
      if (idx > 0) {
        for (let i = 1; i <= idx; i++) focusNodes.add(p.hops[i]);
      }
    }
  }
  const isDimmed = (originator) => focus !== null && !focusNodes.has(originator);

  // ---- 通用分层布局：按节点到本机的跳数分层，支持任意节点数量/跳数 ----
  // 跳数来源：本机=0；直连邻居=1；其余从路由路径推导（取最小），未知=2
  const hopMap = new Map([[local, 0]]);
  for (const n of s.nodes ?? []) {
    if (n.originator === local) continue;
    if (n.direct) hopMap.set(n.originator, 1);
  }
  for (const p of s.paths ?? []) {
    p.hops.forEach((o, i) => {
      if (o === local) return;
      const cur = hopMap.get(o);
      if (cur === undefined || i < cur) hopMap.set(o, i);
    });
  }
  for (const n of s.nodes ?? []) {
    if (!hopMap.has(n.originator)) hopMap.set(n.originator, 2);
  }
  const maxHop = Math.max(1, ...hopMap.values());
  const layers = new Map(); // hop -> nodes[]
  for (const n of s.nodes ?? []) {
    const h = Math.min(hopMap.get(n.originator) ?? 2, maxHop);
    if (!layers.has(h)) layers.set(h, []);
    layers.get(h).push(n);
  }

  // 层内排序：非顶层节点按"上一跳节点在上一层的顺序"排列，避免连线交叉
  // （如多节点场景：远端节点按各自父节点的左右位置对齐）
  const parentOf = new Map(); // originator -> 上一跳 originator
  for (const p of s.paths ?? []) {
    for (let i = 1; i < p.hops.length; i++) {
      if (!parentOf.has(p.hops[i])) parentOf.set(p.hops[i], p.hops[i - 1]);
    }
  }
  const sortedLayers = new Map();
  for (const [hop, list] of [...layers.entries()].sort((a, b) => a[0] - b[0])) {
    let sorted = list;
    if (hop === 1) {
      sorted = sortDirectNodes(list);
    } else if (hop > 1 && sortedLayers.has(hop - 1)) {
      const prevIndex = new Map(
        [...sortedLayers.get(hop - 1)].map((n, i) => [n.originator, i])
      );
      sorted = [...list].sort((a, b) => {
        const pa = parentOf.get(a.originator);
        const pb = parentOf.get(b.originator);
        const ia = pa ? (prevIndex.get(pa) ?? -1) : -1;
        const ib = pb ? (prevIndex.get(pb) ?? -1) : -1;
        return ia - ib;
      });
    }
    sortedLayers.set(hop, sorted);
  }

  const px = (ratio) => Math.round(width * ratio);
  const py = (ratio) => Math.round(height * ratio);
  const chartNodes = [];
  // 断开节点集合：由后端记忆状态标记（brokenSince 非空 = 已断开，含链路断开与 TC 完全消失）
  const brokenSet = new Set(
    (s.nodes ?? []).filter((n) => n.brokenSince != null).map((n) => n.originator)
  );
  for (const [hop, list] of [...sortedLayers.entries()].sort((a, b) => a[0] - b[0])) {
    const yRatio = 0.14 + 0.72 * (hop / maxHop);
    list.forEach((n, i) => {
      const xRatio = list.length === 1 ? 0.5 : 0.22 + (0.56 * i) / (list.length - 1);
      const isBroken = brokenSet.has(n.originator);
      const isLocal = n.originator === local;
      const dimmed = isDimmed(n.originator);
      chartNodes.push({
        id: n.originator,
        name: n.name || n.originator,
        originator: n.originator,
        isLocal,
        direct: !!n.direct,
        broken: isBroken,
        brokenSince: n.brokenSince ?? null,
        hop,
        x: px(xRatio),
        y: py(yRatio),
        symbol: isLocal ? "diamond" : "circle",
        symbolSize: isLocal ? 34 : n.direct ? 32 : 26,
        itemStyle: {
          color: isBroken ? "#ff5252" : isLocal ? "#00d4ff" : "#00c853",
          borderColor: isLocal ? "#7b61ff" : "#ffffff55",
          borderWidth: isLocal ? 2.5 : 1.5,
          opacity: dimmed ? 0.2 : 1,
        },
        label: {
          show: true,
          position: "bottom",
          distance: 8,
          fontSize: 12,
          lineHeight: 18,
          color: dimmed ? "rgba(201, 205, 228, 0.3)" : isBroken ? "#ff5252" : "#c9cde4",
          formatter: (p) => {
            const lines = p.data.isLocal ? ["网关", p.data.name] : [p.data.name];
            if (p.data.broken) {
              lines.push("已断开");
              if (p.data.brokenSince) lines.push(`断开于 ${fmtTime(p.data.brokenSince)}`);
            }
            return lines.join("\n");
          },
        },
      });
    });
  }

  const edges = [];
  // 后端已对断开、恢复和换路做连续采样确认。远端连线直接由稳定路径生成，
  // 使 L3 图标颜色与连线在同一快照中原子变化，不再等待 TC edge 单独收敛。
  // 直连物理链路：仅 symmetric 画绿色实线；断开的不画线（节点上显示"已断开"）
  for (const l of s.links ?? []) {
    if (l.originator === local || l.status !== "symmetric") continue;
    edges.push({
      source: local,
      target: l.originator,
      kind: "link",
      iface: l.iface,
      bindto: l.bindto,
      status: l.status,
      lineStyle: { color: "#00c853", width: 3, opacity: 0.9 },
    });
  }
  // 稳定路由边（远端节点间连接）：不依赖可能提前消失/延后恢复的 TC edge。
  const directPairs = new Set(edges.map((e) => pairKey(e.source, e.target)));
  for (const edge of stableRemoteEdges(s)) {
    if (directPairs.has(edge.key)) continue;
    directPairs.add(edge.key);
    edges.push({
      source: edge.from,
      target: edge.to,
      kind: "route",
      lineStyle: { color: "#00c853", width: 2, opacity: 0.75 },
    });
  }
  // 聚焦高亮：路径边蓝色粗线；路径外元素变暗
  for (const e of edges) {
    const key = pairKey(e.source, e.target);
    if (highlightPairs.has(key)) {
      e.highlighted = true;
      e.lineStyle = {
        color: "#00d4ff",
        width: 4,
        type: "solid",
        opacity: 1,
        shadowBlur: 8,
        shadowColor: "#00d4ff88",
      };
    } else if (focus !== null) {
      e.lineStyle = { ...e.lineStyle, opacity: 0.12 };
    }
  }
  // 路径中存在但图上缺失的边（TC 尚未收敛时补画，同样仅选中/悬停时高亮）
  for (const p of s.paths ?? []) {
    if (highlightPairs.size === 0) break;
    for (let i = 0; i + 1 < p.hops.length; i++) {
      const key = pairKey(p.hops[i], p.hops[i + 1]);
      if (highlightPairs.has(key) && !edges.some((e) => pairKey(e.source, e.target) === key)) {
        edges.push({
          source: p.hops[i],
          target: p.hops[i + 1],
          kind: "path-only",
          lineStyle: { color: "#00d4ff", width: 4, type: "dashed", opacity: 0.9 },
        });
      }
    }
  }

  return { nodes: chartNodes, edges };
}

function renderChart(s) {
  if (!chart) return;
  try {
    // 用 DOM 实测尺寸（chart.getWidth/Height 在 init 时可能测到错误值，导致节点画到容器外）
    const el = chartRef.value;
    const width = el?.clientWidth || chart.getWidth() || 900;
    const height = el?.clientHeight || chart.getHeight() || 480;
    const { nodes, edges } = buildGraph(s, width, height);
    const empty = nodes.length === 0;
    // 宽屏上限制拓扑的横向绘制范围，避免 GW/L2/L3 被拉成过宽、过扁的形状。
    // 小屏仍保留足够宽度，防止节点标签互相重叠。
    const horizontalInset = Math.max(
      36,
      Math.round(width * (width >= 1000 ? 0.24 : width >= 700 ? 0.16 : 0.08)),
    );

    chart.setOption({
      backgroundColor: "transparent",
      title: empty
        ? { text: "暂无链路数据（等待 olsrd2 数据源）", left: "center", top: "middle", textStyle: { color: "#8b8fa3", fontSize: 14, fontWeight: "normal" } }
        : { show: false },
      tooltip: {
        trigger: "item",
        confine: true,
        backgroundColor: "rgba(10, 14, 39, 0.94)",
        borderColor: "#2a2f5a",
        textStyle: { color: "#e8eaf6", fontSize: 12 },
        formatter: (p) => {
          if (p.dataType === "edge") {
            const d = p.data;
            const a = nameOf(d.source);
            const b = nameOf(d.target);
            if (d.kind === "link") {
              return `<b>链路</b><br/>${a} ↔ ${b}<br/>接口：${d.iface}<br/>对端IP：${d.bindto}<br/>状态：${statusText(d.status)}`;
            }
            if (d.kind === "route") {
              return `<b>远端节点间连接</b><br/>${a} ↔ ${b}`;
            }
            return `<b>路径</b><br/>${a} ↔ ${b}`;
          }
          const n = p.data;
          const brokenInfo = n.broken
            ? `<br/>⚠ 链路已断开${n.brokenSince ? `<br/>断开于：${fmtTime(n.brokenSince)}` : ""}`
            : "";
          return `<b>${n.name}</b><br/>节点编号：${n.originator}${n.isLocal ? "<br/>（本机）" : ""}${brokenInfo}`;
        },
      },
      series: [
        {
          type: "graph",
          layout: "none",
          // 为最底层节点的“已断开 + 断开时间”多行标签保留固定空间，
          // 避免标签超出 graph 视图后被 canvas 裁切。
          left: horizontalInset,
          right: horizontalInset,
          top: 28,
          bottom: 112,
          roam: false,
          draggable: false,
          data: nodes,
          links: edges,
          animation: false, // 关闭重建动画，避免图形抖动干扰
          // 不用 focus:'adjacency'——它会模糊非相邻边，干扰自定义路径高亮
          lineStyle: { curveness: 0.08 },
        },
      ],
    });

    // 缓存节点真实渲染坐标（graph 内部有缩放变换，需用 convertToPixel 换算）
    nodePixelPos = new Map();
    for (const n of nodes) {
      try {
        const p = chart.convertToPixel({ seriesIndex: 0 }, [n.x, n.y]);
        if (p) nodePixelPos.set(n.originator, p);
      } catch {
        /* 忽略单个节点转换失败 */
      }
    }
  } catch (err) {
    console.error("[mesh] renderChart failed:", err);
  }
}

// ---------------- 交互（DOM 原生事件 + 手动命中检测，绕开 zrender 事件层） ----------------

function onVisibilityChange() {
  if (document.hidden) {
    meshClient.pause();
  } else {
    meshClient.resume();
  }
}

// 命中检测：用 convertToPixel 的真实渲染坐标（graph 系列内部对 x/y 有缩放变换，
// 原始 data.x/y 与实际渲染位置不一致，会导致命中错位）
let nodePixelPos = null; // renderChart 后缓存：Map<originator, [x, y]>

function hitTestNode(e) {
  if (!chart || !nodePixelPos) return null;
  const rect = chartRef.value.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  let best = null;
  let bestDist = Infinity;
  for (const [originator, [rx, ry]] of nodePixelPos) {
    const dx = mx - rx;
    const dy = my - ry;
    const dist = dx * dx + dy * dy;
    const node = chart.getOption().series[0].data.find((n) => n.originator === originator);
    const r = ((node?.symbolSize ?? 30) / 2 + 10);
    if (dist <= r * r && dist < bestDist) {
      best = originator;
      bestDist = dist;
    }
  }
  return best;
}

function onDomMouseMove(e) {
  const hit = hitTestNode(e);
  if (hit !== hoverNode.value) {
    hoverNode.value = hit;
    renderForFocusChange();
  }
}

function onDomMouseLeave() {
  if (hoverNode.value) {
    hoverNode.value = null;
    renderForFocusChange();
  }
}

function onDomClick(e) {
  const hit = hitTestNode(e);
  // 点击节点：选中并显示其到本机的路径；再次点击同一节点取消
  selectedNode.value = hit && selectedNode.value === hit ? null : hit;
  renderForFocusChange();
}

onMounted(() => {
  chart = echarts.init(chartRef.value);
  chart.resize(); // 强制按容器实际尺寸初始化（防止 init 时测量错误）
  window.__meshChart = chart; // 调试口（headless 验证用）
  const el = chartRef.value;
  el.addEventListener("mousemove", onDomMouseMove);
  el.addEventListener("mouseleave", onDomMouseLeave);
  el.addEventListener("click", onDomClick);
  // 2026-04 修复：改用具名函数 onWindowResize（隐藏/零尺寸时跳过 ECharts resize），
  // 且 onBeforeUnmount 能正确移除（原匿名监听器永远无法移除，卸载后仍触发）
  window.addEventListener("resize", onWindowResize);
  document.addEventListener("visibilitychange", onVisibilityChange);
  meshClient.onSnapshot((s) => applySnapshot(s));
  // 首屏快速加载（不等 WS 握手）
  fetch("/api/mesh/status")
    .then((r) => r.json())
    .then((body) => {
      if (body?.ok && body.data) applySnapshot(body.data);
    })
    .catch(() => {});
  meshClient.connect();
});

function onWindowResize() {
  if (document.hidden) return; // 最小化/隐藏时视口为 0，跳过
  const el = chartRef.value;
  if (!el || el.clientWidth === 0 || el.clientHeight === 0) return; // 容器无尺寸时跳过
  try {
    chart?.resize();
  } catch {
    /* ECharts 零尺寸/异常状态保护 */
  }
  if (snap.value) renderChart(snap.value);
}
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  meshClient.dispose();
  const el = chartRef.value;
  el?.removeEventListener("mousemove", onDomMouseMove);
  el?.removeEventListener("mouseleave", onDomMouseLeave);
  el?.removeEventListener("click", onDomClick);
  window.removeEventListener("resize", onWindowResize);
  delete window.__meshChart;
  chart?.dispose();
  chart = null;
});
</script>

<style scoped>
/* 深色科技风，与平台 global.scss 统一（背景 #0a0e27 / 卡片 #14183e / 强调 #00d4ff #7b61ff） */
.mesh-topology {
  padding: 20px 24px 32px;
  max-width: 1240px;
  margin: 0 auto;
  font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
  color: #ffffff;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.header-left {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.title {
  font-size: 20px;
  font-weight: 600;
  color: #ffffff;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.title::before {
  content: "";
  width: 4px;
  height: 18px;
  background: linear-gradient(180deg, #00d4ff, #7b61ff);
  border-radius: 2px;
}
.subtitle {
  font-size: 13px;
  color: #8b8fa3;
}
.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.updated {
  font-size: 13px;
  color: #8b8fa3;
}
.updated.stale {
  color: #ff5252;
}

/* 一句话摘要 */
.mesh-summary {
  padding: 10px 14px;
  border-radius: 8px;
  background: rgba(0, 200, 83, 0.1);
  border: 1px solid rgba(0, 200, 83, 0.35);
  color: #00e676;
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 10px;
}
.mesh-summary.warn {
  background: rgba(255, 193, 7, 0.12);
  border-color: rgba(255, 193, 7, 0.45);
  color: #ffc107;
}

/* 图例 */
.mesh-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 4px;
  font-size: 13px;
  color: #8b8fa3;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.legend-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  display: inline-block;
}
.legend-line {
  width: 22px;
  height: 4px;
  border-radius: 2px;
  display: inline-block;
}
.legend-dashed {
  height: 2px;
  background-image: linear-gradient(90deg, #00c853 50%, transparent 50%);
  background-size: 8px 2px;
  background-repeat: repeat-x;
}

/* 拓扑图容器 */
.mesh-chart {
  height: clamp(560px, 68vh, 700px);
  background: rgba(20, 24, 62, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 12px;
}

/* 统计卡（复用全局 .dashboard-card） */
.mesh-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin: 16px 0;
}
.stat-card {
  text-align: center;
  padding: 14px 16px;
}
.stat-value {
  font-size: 26px;
  font-weight: 700;
  color: #00d4ff;
  line-height: 1.2;
  text-shadow: 0 0 12px rgba(0, 212, 255, 0.35);
}
.stat-sub {
  font-size: 14px;
  color: #8b8fa3;
  font-weight: 400;
  margin-left: 4px;
}
.stat-label {
  font-size: 12px;
  color: #8b8fa3;
  margin-top: 6px;
}

.mesh-detail {
  margin-top: 6px;
}

@media (max-width: 768px) {
  .mesh-stats {
    grid-template-columns: repeat(2, 1fr);
  }
  .mesh-chart {
    /* 小屏允许页面纵向滚动，但不能压缩拓扑到裁掉断开时间。 */
    height: 520px;
  }
}
</style>
