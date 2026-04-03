<template>
  <div class="dashboard">
    <!-- 顶部导航 -->
    <header class="dashboard-header">
      <div class="header-left">
        <h1 class="logo">宽带视频监控平台</h1>
      </div>
      <div class="header-right">
        <span class="time">{{ currentTime }}</span>
        <el-button @click="showStreamManage = true" type="primary">
          流管理
        </el-button>
      </div>
    </header>

    <!-- 主内容 -->
    <main class="dashboard-main">
      <!-- 统计卡片 -->
      <div class="stats-row">
        <StatsPanel
          title="在线摄像头"
          :value="onlineCount"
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

      <!-- 视频流网格 -->
      <div class="video-section">
        <div class="section-header">
          <h2 class="card-title">实时监控</h2>
          <div class="header-actions">
            <span class="stream-count">{{ streams.length }} 路摄像头</span>
            <button
              class="refresh-all-btn"
              :class="{ refreshing: refreshingAll }"
              :disabled="offlineCount === 0 || refreshingAll"
              @click="refreshAllOffline"
            >
              <span class="refresh-icon" :class="{ spinning: refreshingAll }">↻</span>
              {{ refreshingAll ? '刷新中...' : `刷新离线设备 (${offlineCount})` }}
            </button>
          </div>
        </div>
        <div class="video-grid" :class="`grid-${videoGridCols}`">
          <StreamCard
            v-for="stream in streams"
            :key="stream.id"
            :stream="stream"
            :playing="playingStreams.includes(stream.id)"
            @toggle-play="togglePlay(stream)"
            @play-started="onPlayStarted"
            @play-stopped="onPlayStopped"
          />
        </div>
        <div v-if="streams.length === 0" class="empty-state">
          <p>暂无摄像头配置</p>
          <el-button type="primary" @click="showStreamManage = true">
            添加摄像头
          </el-button>
        </div>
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

    <!-- 流管理弹窗 -->
    <StreamManageDialog v-model="showStreamManage" @close="fetchStreams" />
  </div>
</template>

<script setup>
defineOptions({ name: 'BroadbandDashboard' });

import { ref, computed, onMounted, onUnmounted, onActivated, onDeactivated, inject } from 'vue';
import axios from 'axios';
import * as echarts from 'echarts';
import { ElMessage } from 'element-plus';
import StatsPanel from '../components/StatsPanel.vue';
import StreamCard from '../components/StreamCard.vue';
import StreamManageDialog from '../components/StreamManageDialog.vue';

const setError = inject('setError');
const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const streams = ref([]);
const loading = ref(false);
const playingStreams = ref([]);
const currentTime = ref('');
const serverOnline = ref(true);
const showStreamManage = ref(false);
const refreshingAll = ref(false);
const flowChartRef = ref(null);
const onlineChartRef = ref(null);
let flowChart = null;
let onlineChart = null;
let timeInterval = null;
let pollInterval = null;
let healthInterval = null;
let resizeObserver = null;

// 带宽历史数据（最近 20 个数据点）
const bandwidthHistory = ref([]);
const maxHistoryPoints = 20;

const onlineCount = computed(() => streams.value.filter(s => s.online).length);
const offlineCount = computed(() => streams.value.filter(s => !s.online && s.enabled).length);
// bytesSpeed 转换为 Mbps: bytes/s / 1024 / 1024 * 8
const totalBandwidth = computed(() => {
  const mbps = streams.value.reduce((sum, s) => sum + (s.bandwidth || 0), 0) / 1024 / 1024 * 8;
  return mbps.toFixed(2);
});

const onlineStats = computed(() => {
  const online = streams.value.filter(s => s.online).length;
  const offline = streams.value.filter(s => !s.online).length;
  return [
    { value: online, name: '在线', itemStyle: { color: '#00c853' } },
    { value: offline, name: '离线', itemStyle: { color: '#ff5252' } }
  ];
});

const videoGridCols = computed(() => {
  const count = streams.value.length;
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  return 4;
});

async function fetchStreams() {
  try {
    loading.value = true;
    const res = await axios.get(`${apiPrefix}/stream`);
    if (res.data.success) {
      streams.value = res.data.data;
      serverOnline.value = true;
      // 自动播放所有在线的摄像头
      playingStreams.value = streams.value.filter(s => s.online).map(s => s.id);
      updateCharts();
    } else {
      setError({ title: '获取摄像头列表失败', message: res.data.error || '未知错误' });
    }
  } catch (e) {
    serverOnline.value = false;
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '获取摄像头列表失败', message: errMsg });
  } finally {
    loading.value = false;
  }
}

async function healthCheck() {
  try {
    await axios.get(`${apiPrefix}/health`, { timeout: 3000 });
    serverOnline.value = true;
  } catch (e) {
    serverOnline.value = false;
  }
}

function togglePlay(stream) {
  if (playingStreams.value.includes(stream.id)) {
    playingStreams.value = playingStreams.value.filter(id => id !== stream.id);
  } else {
    playingStreams.value.push(stream.id);
  }
}

function onPlayStarted(streamId) {
  if (!playingStreams.value.includes(streamId)) {
    playingStreams.value.push(streamId);
  }
}

function onPlayStopped(streamId) {
  playingStreams.value = playingStreams.value.filter(id => id !== streamId);
}

async function refreshAllOffline() {
  if (offlineCount.value === 0 || refreshingAll.value) return;

  try {
    refreshingAll.value = true;
    const res = await axios.post(`${apiPrefix}/stream/refresh-offline`);
    if (res.data.success) {
      ElMessage.success(res.data.message);
    } else {
      ElMessage.error(res.data.error || '刷新失败');
    }
  } catch (e) {
    ElMessage.error(`刷新失败: ${e.message}`);
  } finally {
    refreshingAll.value = false;
    fetchStreams();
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

  // 更新流量趋势图
  if (flowChart) {
    // 添加新的数据点
    const currentMbp = streams.value.reduce((sum, s) => sum + (s.bandwidth || 0), 0) / 1024 / 1024 * 8;
    const now = new Date();
    const timeLabel = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
    bandwidthHistory.value.push({ time: timeLabel, value: parseFloat(currentMbp.toFixed(2)) });
    if (bandwidthHistory.value.length > maxHistoryPoints) {
      bandwidthHistory.value.shift();
    }
    flowChart.setOption({
      series: [{
        name: '带宽',
        type: 'line',
        smooth: true,
        data: bandwidthHistory.value.map(h => h.value),
        lineStyle: { color: '#00d4ff' },
        areaStyle: { color: 'rgba(0, 212, 255, 0.2)' }
      }],
      xAxis: {
        type: 'category',
        data: bandwidthHistory.value.map(h => h.time),
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3', interval: Math.floor(maxHistoryPoints / 5) }
      },
      grid: {
        left: 10,
        right: 20,
        top: 10,
        bottom: 30,
        containLabel: true
      }
    });
  }
}

function initCharts() {
  if (flowChartRef.value) {
    flowChart = echarts.init(flowChartRef.value);
    flowChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { textStyle: { color: '#8b8fa3' } },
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
        left: 80,
        right: 20,
        top: 10,
        bottom: 30,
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

onMounted(() => {
  fetchStreams();
  updateTime();
  timeInterval = setInterval(updateTime, 1000);
  // 每 5 秒轮询更新流状态
  pollInterval = setInterval(fetchStreams, 5000);
  // 每 5 秒检查服务器健康状态
  healthInterval = setInterval(healthCheck, 5000);
  setTimeout(() => {
    initCharts();
    // 监听容器大小变化，自动调整图表
    resizeObserver = new ResizeObserver(() => {
      flowChart?.resize();
      onlineChart?.resize();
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
});

onDeactivated(() => {
  // 切换到窄带时，停止所有视频播放，销毁播放器
  // 这样可以避免 flv.js/hls.js 在后台继续缓冲导致延时累积
  playingStreams.value = [];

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
  // 先获取最新流数据，再恢复播放状态
  fetchStreams().then(() => {
    // 恢复播放状态：保留之前正在播放的流ID，但过滤掉已经离线的
    playingStreams.value = playingStreams.value.filter(id =>
      streams.value.find(s => s.id === id && s.online)
    );
    // 如果之前没有正在播放的，但有在线的流，自动播放所有在线流
    if (playingStreams.value.length === 0) {
      playingStreams.value = streams.value.filter(s => s.online).map(s => s.id);
    }
  });

  // 恢复轮询定时器
  if (!pollInterval) {
    pollInterval = setInterval(fetchStreams, 5000);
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

    .header-actions {
      display: flex;
      align-items: center;
      gap: 16px;
    }

    .stream-count {
      color: #8b8fa3;
      font-size: 14px;
    }
  }
}

.refresh-all-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: none;
  border-radius: 6px;
  background: linear-gradient(135deg, #ff9800, #ff5722);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.3s ease;

  &:hover:not(:disabled) {
    transform: translateY(-2px);
    box-shadow: 0 4px 12px rgba(255, 152, 0, 0.4);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  &.refreshing {
    background: linear-gradient(135deg, #ff9800, #ff5722);
  }

  .refresh-icon {
    font-size: 14px;
    display: inline-block;

    &.spinning {
      animation: spin 1s linear infinite;
    }
  }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.video-grid {
  display: grid;
  gap: 20px;

  &.grid-1 {
    grid-template-columns: 1fr;
    max-width: 800px;
    margin: 0 auto;
  }
  &.grid-2 { grid-template-columns: repeat(2, 1fr); }
  &.grid-3 { grid-template-columns: repeat(3, 1fr); }
  &.grid-4 { grid-template-columns: repeat(4, 1fr); }

  @media (max-width: 1200px) {
    &.grid-3, &.grid-4 { grid-template-columns: repeat(2, 1fr); }
  }

  @media (max-width: 768px) {
    grid-template-columns: 1fr !important;
    max-width: none;
  }
}

.chart-section {
  margin-top: 24px;

  .dashboard-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 280px;

    .card-title {
      flex-shrink: 0;
    }

    .chart-container {
      flex: 1;
      min-height: 200px;
      overflow: hidden;
    }
  }
}

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: #8b8fa3;

  p {
    margin-bottom: 20px;
    font-size: 16px;
  }
}
</style>
