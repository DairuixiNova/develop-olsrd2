<template>
  <div class="dashboard">
    <!-- 顶部导航 -->
    <header class="dashboard-header">
      <div class="header-left">
        <h1 class="logo">视频监控平台</h1>
      </div>
      <div class="header-right">
        <span class="time">{{ currentTime }}</span>
        <el-button @click="showCameraSensor = true" type="success">
          摄像头管理
        </el-button>
        <el-button @click="showStreamManage = true" type="primary">
          设备登记
        </el-button>
      </div>
    </header>

    <!-- 主内容 -->
    <main class="dashboard-main">
      <!-- 统计卡片 -->
      <div class="stats-row">
        <StatsPanel
          title="推流在线"
          :value="liveCount"
          icon="video"
          color="#00d4ff"
        />
        <StatsPanel
          title="总带宽"
          :value="totalBandwidth"
          unit="Mbps"
          icon="bandwidth"
          color="#7b61ff"
        />
        <StatsPanel
          title="服务器状态"
          :value="serverOnline ? '正常' : '离线'"
          icon="server"
          :color="serverOnline ? '#ffc107' : '#ff5252'"
        />
      </div>

      <!-- 视频流网格（RTMP 推流架构：设备主动推流，参考 dualcom 现场直播模块） -->
      <div class="video-section">
        <div class="section-header">
          <h2 class="card-title">实时监控</h2>
          <span class="stream-count">{{ liveCount }} 路推流在线</span>
        </div>
        <LiveSection
          :active="true"
          @count="onLiveCount"
          @error="onLiveError"
        />
      </div>

      <!-- 底部图表区域 -->
      <div class="chart-section grid-container grid-2">
        <div class="dashboard-card">
          <h3 class="card-title">流量趋势</h3>
          <div ref="flowChartRef" class="chart-container"></div>
        </div>
        <div class="dashboard-card">
          <h3 class="card-title">在线统计</h3>
          <div ref="onlineChartRef" class="chart-container"></div>
        </div>
      </div>
    </main>

    <!-- 设备登记弹窗 -->
    <StreamManageDialog v-model="showStreamManage" />
    <!-- 摄像头传感器状态弹窗 -->
    <CameraSensorDialog v-model="showCameraSensor" />
  </div>
</template>

<script setup>
defineOptions({ name: 'BroadbandDashboard' });

import { ref, computed, onMounted, onUnmounted, onActivated, onDeactivated, onErrorCaptured, inject } from 'vue';
import axios from 'axios';
import * as echarts from 'echarts';
import StatsPanel from '../components/StatsPanel.vue';
import StreamManageDialog from '../components/StreamManageDialog.vue';
import CameraSensorDialog from '../components/CameraSensorDialog.vue';
import LiveSection from '../field/LiveSection.vue';
import { setApiBase } from '../field/api';

const setError = inject('setError');
const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

// field/api.js 前缀注入：standalone=/api，unified 壳=/api/broadband（壳重写为 /api）
setApiBase(apiBase.broadband);

const liveStreams = ref([]);
const liveCount = ref(0);
const deviceTotal = ref(0);
const currentTime = ref('');
const serverOnline = ref(true);
const showStreamManage = ref(false);
const showCameraSensor = ref(false);

const flowChartRef = ref(null);
const onlineChartRef = ref(null);
let flowChart = null;
let onlineChart = null;
let timeInterval = null;
let pollInterval = null;
let healthInterval = null;
let resizeObserver = null;

// 错误边界：捕获子组件错误
onErrorCaptured((err, instance, info) => {
  console.error('[Dashboard] Error captured:', err, 'Info:', info);
  setError({ title: '组件错误', message: err.message || '渲染错误' });
  return false; // 阻止错误继续传播
});

// 带宽历史数据（最近 20 个数据点）
const bandwidthHistory = ref([]);
const maxHistoryPoints = 20;

const onlineCount = computed(() => liveCount.value);
const offlineCount = computed(() => Math.max(0, deviceTotal.value - liveCount.value));
// bytesSpeed 转换为 Mbps: bytes/s / 1024 / 1024 * 8
const totalBandwidth = computed(() => {
  const mbps = liveStreams.value.reduce((sum, s) => sum + (s.bandwidth || 0), 0) / 1024 / 1024 * 8;
  return mbps.toFixed(2);
});

const onlineStats = computed(() => [
  { value: onlineCount.value, name: '推流在线', itemStyle: { color: '#00c853' } },
  { value: offlineCount.value, name: '设备离线', itemStyle: { color: '#ff5252' } }
]);

function onLiveCount(v) {
  liveCount.value = v;
}

function onLiveError(msg) {
  if (msg) {
    setError({ title: '直播流列表异常', message: msg });
  }
}

async function fetchLiveStats() {
  try {
    const res = await axios.get(`${apiPrefix}/stream/live`, { params: { source: 'bb' }, timeout: 5000 });
    if (res.data.success) {
      liveStreams.value = res.data.data;
      serverOnline.value = true;
    }
  } catch (e) {
    serverOnline.value = false;
    console.error('获取直播流列表失败:', e.message);
  }

  // 设备总数（用于在线统计图）
  try {
    const res = await axios.get(`${apiPrefix}/camera-sensor/stats`, { timeout: 5000 });
    if (res.data.success && res.data.data) {
      deviceTotal.value = res.data.data.total || 0;
    }
  } catch (e) {
    // 忽略：设备统计失败不影响主流程
  }

  updateCharts();
}

async function healthCheck() {
  try {
    await axios.get(`${apiPrefix}/health`, { timeout: 3000 });
    serverOnline.value = true;
  } catch (e) {
    serverOnline.value = false;
  }
}

function updateTime() {
  const now = new Date();
  currentTime.value = now.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function updateCharts() {
  if (onlineChart) {
    onlineChart.setOption({
      series: [{ data: onlineStats.value }]
    }, { notMerge: false });
  }

  // 更新流量趋势图
  if (flowChart) {
    const currentMbp = liveStreams.value.reduce((sum, s) => sum + (s.bandwidth || 0), 0) / 1024 / 1024 * 8;
    const now = new Date();
    const timeLabel = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
    bandwidthHistory.value.push({ time: timeLabel, value: parseFloat(currentMbp.toFixed(2)) });
    if (bandwidthHistory.value.length > maxHistoryPoints) {
      bandwidthHistory.value.shift();
    }
    flowChart.setOption({
      series: [{ data: bandwidthHistory.value.map(h => h.value) }],
      xAxis: { data: bandwidthHistory.value.map(h => h.time) }
    }, { notMerge: false });
  }
}

function initCharts() {
  if (flowChartRef.value) {
    flowChart = echarts.init(flowChartRef.value);
    flowChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { textStyle: { color: '#8b8fa3' }, bottom: 0 },
      xAxis: {
        type: 'category',
        data: [],
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' }
      },
      yAxis: {
        type: 'value',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3', formatter: '{value} Mbps' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      grid: {
        left: 10,
        right: 20,
        top: 20,
        bottom: 40,
        containLabel: true
      },
      series: [{
        name: '带宽',
        type: 'line',
        smooth: true,
        data: [],
        lineStyle: { color: '#00d4ff' },
        areaStyle: { color: 'rgba(0, 212, 255, 0.2)' }
      }]
    });
  }

  if (onlineChartRef.value) {
    onlineChart = echarts.init(onlineChartRef.value);
    onlineChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item' },
      series: [{
        type: 'pie',
        radius: ['40%', '70%'],
        avoidLabelOverlap: false,
        itemStyle: { borderRadius: 10, borderColor: '#0a0e27', borderWidth: 2 },
        label: { color: '#8b8fa3' },
        data: onlineStats.value
      }]
    });
  }
}

// 2026-04 排查「Edge 无法最小化/任务栏橙闪」：页面隐藏（最小化）时暂停轮询，
// 消除「最小化时刻 × 轮询/渲染活动」竞态；恢复可见时立即刷新并恢复。
// 注意：必须定义在模块作用域（onMounted/onUnmounted 都要引用，闭包内定义会 ReferenceError）
const onVisibilityChange = () => {
  if (document.hidden) {
    if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
    if (healthInterval) { clearInterval(healthInterval); healthInterval = null; }
  } else {
    fetchLiveStats();
    if (!pollInterval) pollInterval = setInterval(fetchLiveStats, 5000);
    if (!healthInterval) healthInterval = setInterval(healthCheck, 5000);
  }
};

onMounted(() => {
  fetchLiveStats();
  updateTime();
  timeInterval = setInterval(updateTime, 1000);
  // 每 5 秒轮询更新统计（推流列表/带宽/设备数；卡片播放状态由 LiveSection 自行管理）
  pollInterval = setInterval(fetchLiveStats, 5000);
  // 每 5 秒检查服务器健康状态
  healthInterval = setInterval(healthCheck, 5000);

  document.addEventListener('visibilitychange', onVisibilityChange);

  setTimeout(() => {
    initCharts();
    // 监听容器大小变化，自动调整图表
    // 2026-04：最小化时容器尺寸归零，ECharts resize 会抛异常，隐藏/零尺寸时跳过并兜底
    resizeObserver = new ResizeObserver(() => {
      if (document.hidden) return;
      try {
        flowChart?.resize();
        onlineChart?.resize();
      } catch {
        /* ECharts 零尺寸/异常状态保护 */
      }
    });
    if (flowChartRef.value?.parentElement) {
      resizeObserver.observe(flowChartRef.value.parentElement);
    }
    if (onlineChartRef.value?.parentElement) {
      resizeObserver.observe(onlineChartRef.value.parentElement);
    }
  }, 100);
});

onUnmounted(() => {
  if (timeInterval) clearInterval(timeInterval);
  if (pollInterval) clearInterval(pollInterval);
  if (healthInterval) clearInterval(healthInterval);
  if (resizeObserver) resizeObserver.disconnect();
  if (flowChart) flowChart.dispose();
  if (onlineChart) onlineChart.dispose();
  document.removeEventListener('visibilitychange', onVisibilityChange);
});

onDeactivated(() => {
  // 暂停轮询定时器（组件被缓存时不必要地持续请求）
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
  if (healthInterval) {
    clearInterval(healthInterval);
    healthInterval = null;
  }
});

onActivated(() => {
  // 先获取最新流数据
  fetchLiveStats();

  // 恢复轮询定时器
  if (!pollInterval) {
    pollInterval = setInterval(fetchLiveStats, 5000);
  }
  if (!healthInterval) {
    healthInterval = setInterval(healthCheck, 5000);
  }
});
</script>

<style scoped lang="scss">
@use '../styles/dashboard.scss';

.dashboard {
  min-height: 100vh;
  padding: 20px;
}

.dashboard-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  background: #14183e;
  border-radius: 12px;
  margin-bottom: 24px;

  .logo {
    font-size: 20px;
    font-weight: 600;
    background: linear-gradient(135deg, #00d4ff, #7b61ff);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 24px;

    .time {
      color: #8b8fa3;
      font-size: 14px;
      min-width: 150px;
    }

    .el-button {
      height: 36px;
      padding: 0 20px;
    }
  }
}

.stats-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20px;
  margin-bottom: 24px;

  @media (max-width: 900px) {
    grid-template-columns: repeat(2, 1fr);
  }

  @media (max-width: 600px) {
    grid-template-columns: 1fr;
  }
}

.video-section {
  margin-bottom: 24px;

  .section-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 16px;

    .stream-count {
      color: #8b8fa3;
      font-size: 14px;
    }
  }
}

.chart-section {
  margin-top: 24px;

  .dashboard-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 300px;

    .card-title {
      flex-shrink: 0;
    }

    .chart-container {
      flex: 1;
      min-height: 220px;
      overflow: hidden;
    }
  }
}
</style>
