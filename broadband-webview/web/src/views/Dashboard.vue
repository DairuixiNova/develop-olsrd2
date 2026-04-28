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
          流管理
        </el-button>
        <el-button @click="showRecordingConfig = true" type="warning">
          录像配置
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
            <div class="recording-toggle">
              <span class="recording-label" :class="{ active: recordingEnabled }">
                <span class="recording-dot"></span>
                {{ recordingEnabled ? '录像中' : '未录像' }}
              </span>
              <el-switch
                v-model="recordingEnabled"
                @change="toggleRecording"
                :disabled="!recordingConfigured"
              />
              <button class="recording-config-btn" @click="showRecordingConfig = true">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M19.14 12.94c.04-.31.06-.63.06-.94 0-.31-.02-.63-.06-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
                </svg>
              </button>
            </div>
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
    <!-- 录像配置弹窗 -->
    <RecordingConfig v-model="showRecordingConfig" @close="fetchStreams" />
    <!-- 摄像头传感器状态弹窗 -->
    <CameraSensorDialog v-model="showCameraSensor" />
  </div>
</template>

<script setup>
defineOptions({ name: 'BroadbandDashboard' });

import { ref, computed, onMounted, onUnmounted, onActivated, onDeactivated, onErrorCaptured, inject, provide } from 'vue';
import axios from 'axios';
import * as echarts from 'echarts';
import { ElMessage } from 'element-plus';
import StatsPanel from '../components/StatsPanel.vue';
import StreamCard from '../components/StreamCard.vue';
import StreamManageDialog from '../components/StreamManageDialog.vue';
import RecordingConfig from '../components/RecordingConfig.vue';
import CameraSensorDialog from '../components/CameraSensorDialog.vue';

const setError = inject('setError');
const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const streams = ref([]);
const loading = ref(false);
const playingStreams = ref([]);
const userPausedStreams = ref(new Map());  // streamId -> true 表示用户主动暂停
const currentTime = ref('');
const serverOnline = ref(true);
const showStreamManage = ref(false);
const showRecordingConfig = ref(false);
const showCameraSensor = ref(false);
const recordingEnabled = ref(false);
const recordingConfigured = ref(false);
const recordingSavePath = ref('');
const refreshingAll = ref(false);
const refreshingStreams = ref(new Set());  // 正在被刷新的流 ID 集合
const refreshFailures = ref(new Map());  // 流ID -> 错误信息

// 提供给子组件：点击刷新全部时通知开始旋转，API返回后通知停止
provide('refreshAll', refreshingAll);
// 提供给子组件：正在被刷新的流 ID 集合，用于显示"正在尝试建立连接..."
provide('refreshingStreams', refreshingStreams);
// 提供给子组件：刷新失败的流错误信息
provide('refreshFailures', refreshFailures);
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

const onlineCount = computed(() => streams.value.filter(s => s.online).length);
const offlineCount = computed(() => streams.value.filter(s => !s.online && s.enabled).length);
// bytesSpeed 转换为 Mbps: bytes/s / 1024 / 1024 * 8
const totalBandwidth = computed(() => {
  const mbps = streams.value.reduce((sum, s) => sum + (s.bandwidth || 0), 0) / 1024 / 1024 * 8;
  return mbps.toFixed(2);
});

const onlineStats = computed(() => [
  { value: onlineCount.value, name: '在线', itemStyle: { color: '#00c853' } },
  { value: offlineCount.value, name: '离线', itemStyle: { color: '#ff5252' } }
]);

const videoGridCols = computed(() => {
  const count = streams.value.length;
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  return 4;
});

async function fetchRecordingConfig() {
  try {
    const res = await axios.get(`${apiPrefix}/recordings/config`);
    if (res.data.success) {
      recordingEnabled.value = res.data.data.enabled;
      recordingSavePath.value = res.data.data.savePath || '';
      recordingConfigured.value = res.data.data.enabled || !!res.data.data.savePath;
    }
  } catch (e) {
    console.error('获取录像配置失败:', e);
  }
}

async function toggleRecording(val) {
  try {
    // 只更新 enabled 字段，保留其他配置不被覆盖
    const res = await axios.put(`${apiPrefix}/recordings/config`, {
      enabled: val
    });
    if (res.data.success) {
      recordingEnabled.value = val;
      ElMessage({
        message: val ? '录像功能已开启' : '录像功能已关闭',
        type: val ? 'success' : 'info'
      });
    } else {
      recordingEnabled.value = !val;
      ElMessage.error(res.data.error || '保存失败');
    }
  } catch (e) {
    recordingEnabled.value = !val;
    ElMessage.error(`保存配置失败: ${e.message}`);
  }
}

async function fetchStreams() {
  try {
    loading.value = true;
    const res = await axios.get(`${apiPrefix}/stream`);
    if (res.data.success) {
      streams.value = res.data.data;
      serverOnline.value = true;
      // 初始化时：自动播放在线且有播放地址的流（非主动暂停的流）
      streams.value.forEach(stream => {
        if (stream.online && (stream.flvUrl || stream.hlsUrl || stream.webrtcUrl)) {
          if (!userPausedStreams.value.has(stream.id) && !playingStreams.value.includes(stream.id)) {
            playingStreams.value.push(stream.id);
          }
        }
      });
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
    // 用户主动暂停
    userPausedStreams.value.set(stream.id, true);
    playingStreams.value = playingStreams.value.filter(id => id !== stream.id);
  } else {
    // 用户取消暂停
    userPausedStreams.value.delete(stream.id);
    playingStreams.value.push(stream.id);
  }
}

function onPlayStarted(streamId) {
  // 流成功开始播放，取消主动暂停标记
  userPausedStreams.value.delete(streamId);
  if (!playingStreams.value.includes(streamId)) {
    playingStreams.value.push(streamId);
  }
}

function onPlayStopped(streamId) {
  // FLV 重试耗尽等非主动暂停时，从 playingStreams 移除，显示 video-placeholder
  // 流恢复时 fetchStreams 会自动检测并重新添加到 playingStreams
  playingStreams.value = playingStreams.value.filter(id => id !== streamId);
}

async function refreshAllOffline() {
  if (offlineCount.value === 0 || refreshingAll.value) return;

  try {
    refreshingAll.value = true; // 点击时立即触发所有卡片旋转

    // 获取当前离线的流 ID（只刷新已启用但离线的设备）
    const offlineStreamIds = streams.value
      .filter(s => s.enabled && !s.online)
      .map(s => s.id);

    // 设置正在被刷新的流，移除它们的 playing 状态（显示 video-placeholder）
    refreshingStreams.value = new Set(offlineStreamIds);
    refreshFailures.value = new Map(); // 清除之前的失败信息
    offlineStreamIds.forEach(id => {
      playingStreams.value = playingStreams.value.filter(sid => sid !== id);
      userPausedStreams.value.delete(id);
    });

    const res = await axios.post(`${apiPrefix}/stream/refresh-offline`, null, {
      timeout: 15000  // 15秒超时
    });
    if (res.data.success) {
      ElMessage.success(res.data.message);
      // 解析失败信息，建立流ID到错误信息的映射
      if (res.data.failures && res.data.failures.length > 0) {
        const failureMap = new Map();
        offlineStreamIds.forEach((id, index) => {
          const failure = res.data.failures[index];
          if (failure) {
            // 翻译错误消息：包含 timeout 的错误翻译为中文
            let errorPart = failure;
            if (typeof failure === 'string') {
              // 去掉 "摄像头名: " 前缀，只取错误部分
              const colonIndex = failure.indexOf(':');
              if (colonIndex !== -1) {
                errorPart = failure.substring(colonIndex + 1).trim();
              }
              if (errorPart.toLowerCase().includes('timeout')) {
                errorPart = '连接超时，请检查网络是否可达或摄像头是否正常响应';
              } else if (errorPart.includes('-10061') || errorPart.toLowerCase().includes('econnrefused')) {
                errorPart = '连接被拒绝，请检查摄像头是否开启或RTSP地址是否正确';
              } else if (errorPart.includes('WSAETIMEDOUT') || errorPart.includes('-10060')) {
                errorPart = '连接超时，请检查网络是否可达或摄像头是否正常响应';
              } else if (errorPart.toLowerCase().includes('timeout')) {
                errorPart = '连接超时，请检查网络是否可达或摄像头是否正常响应';
              }
            }
            failureMap.set(id, errorPart);
          }
        });
        refreshFailures.value = failureMap;
      }
    } else {
      ElMessage.error(res.data.error || '刷新失败');
    }
  } catch (e) {
    if (e.code === 'ECONNABORTED' || e.message.includes('timeout')) {
      ElMessage.error('刷新超时，请检查网络或设备状态');
    } else {
      ElMessage.error(`刷新失败: ${e.message}`);
    }
  } finally {
    refreshingAll.value = false; // API返回后停止旋转
    refreshingStreams.value = new Set(); // 清除正在刷新的流
    // 失败信息保留5秒后清除
    setTimeout(() => {
      refreshFailures.value = new Map();
    }, 5000);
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
      series: [{ data: onlineStats.value }]
    }, { notMerge: false });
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
    // 增量更新：只更新 series 和 xAxis data，使用 notMerge: false 合并到现有配置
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

onMounted(() => {
  fetchStreams();
  fetchRecordingConfig();
  updateTime();
  timeInterval = setInterval(updateTime, 1000);
  // 每 3 秒轮询更新流状态
  pollInterval = setInterval(fetchStreams, 3000);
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
  // 暂停轮询定时器（组件被缓存时不必要地持续请求）
  // 保持 playingStreams 状态，这样切换回来时能恢复播放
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
  fetchStreams();

  // playingStreams 状态保持不变，VideoPlayer 会自动检测缓冲并决定是否重新初始化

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

.recording-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: #1a1f4e;
  border-radius: 20px;
  border: 1px solid #2a2f5a;
}

.recording-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #8b8fa3;

  .recording-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #555;
  }

  &.active {
    color: #00c853;

    .recording-dot {
      background: #00c853;
      box-shadow: 0 0 6px #00c853;
      animation: pulse-recording 1.5s ease-in-out infinite;
    }
  }
}

.recording-config-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: #2a2f5a;
  color: #8b8fa3;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    background: #3a3f7a;
    color: #fff;
  }
}

@keyframes pulse-recording {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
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
  will-change: transform;
  transition: transform 0.2s ease, box-shadow 0.2s ease, opacity 0.2s ease;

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
