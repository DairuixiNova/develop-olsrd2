<template>
  <div class="field-collect">
    <!-- 页头 -->
    <header class="page-header">
      <div class="header-left">
        <h1 class="title">现场采集</h1>
        <span class="subtitle">dualcom 设备：照片 / 录像 / 现场直播</span>
      </div>
      <div class="header-right">
        <div class="auto-switch" title="关闭后新上传不再自动刷新列表，改为浮标提示">
          <span class="auto-label">自动刷新</span>
          <el-switch v-model="autoRefresh" size="small" />
        </div>
        <el-button :loading="refreshing" @click="refreshAll">刷新全部</el-button>
      </div>
    </header>

    <!-- 顶部连接异常横幅（服务器断开时提醒用户，恢复后自动消失） -->
    <div v-if="topError" class="fc-top-error">
      <span class="fce-icon">⚠️</span>
      <span class="fce-msg">连接异常：{{ topError }}（数据可能已过期）</span>
      <el-button size="small" type="danger" plain :loading="refreshing" @click="refreshAll">重试</el-button>
    </div>

    <!-- 统计条（点击卡片跳转对应标签页并套用快捷筛选） -->
    <StatsRow :stats="displayStats" :live-count="liveCount" :live-error="liveError" @jump="handleStatJump" />

    <!-- 近 7 日趋势 -->
    <TrendPanel v-model="showTrend" />

    <!-- 三个页签 -->
    <el-tabs v-model="activeTab" class="fc-tabs">
      <el-tab-pane name="photos">
        <template #label>
          <span class="tab-label">📷 照片 <i class="tab-badge">{{ displayStats.imagesTotal }}</i></span>
        </template>
        <PhotoSection ref="photoRef" :preset="photoPreset" />
      </el-tab-pane>

      <el-tab-pane name="videos">
        <template #label>
          <span class="tab-label">🎬 录像 <i class="tab-badge">{{ displayStats.videosTotal }}</i></span>
        </template>
        <VideoSection ref="videoRef" :preset="videoPreset" />
      </el-tab-pane>

      <el-tab-pane name="live">
        <template #label>
          <span class="tab-label">📡 现场直播 <i class="tab-badge live">{{ liveCount }}</i></span>
        </template>
        <LiveSection ref="liveRef" :active="activeTab === 'live'" @count="liveCount = $event" @error="liveError = $event" />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
defineOptions({ name: 'FieldCollect' });

import { ref, reactive, computed, watch, onMounted, onUnmounted, onActivated, onDeactivated } from 'vue';
import axios from 'axios';
import { ElMessage } from 'element-plus';
import StatsRow from './field/StatsRow.vue';
import TrendPanel from './field/TrendPanel.vue';
import PhotoSection from './field/PhotoSection.vue';
import VideoSection from './field/VideoSection.vue';
import LiveSection from './field/LiveSection.vue';
import { todayRange } from './field/format';

const activeTab = ref('photos');
const autoRefresh = ref(true);
const showTrend = ref(false);
const refreshing = ref(false);

const photoRef = ref(null);
const videoRef = ref(null);
const liveRef = ref(null);
const liveCount = ref(0);
const liveError = ref(''); // 直播服务异常提示（空串为正常）
const statsError = ref(''); // 现场采集后端（照片/录像统计）异常提示（空串为正常）

// 顶部横幅：合并直播服务与采集后端两类断连提示
const topError = computed(() => {
  const parts = [];
  if (liveError.value) parts.push(liveError.value);
  if (statsError.value) parts.push(statsError.value);
  return parts.join('；');
});

// ---------- 统计卡跳转预设（nonce 递增触发子区应用） ----------
const photoPreset = ref({ nonce: 0, patch: null });
const videoPreset = ref({ nonce: 0, patch: null });

const clearPatch = () => ({
  keyword: '', deviceId: '', tagIds: [], dateRange: null, sort: 'time', order: 'desc',
});

function handleStatJump(card) {
  if (card === 'imagesTotal') {
    photoPreset.value = { nonce: photoPreset.value.nonce + 1, patch: clearPatch() };
    activeTab.value = 'photos';
  } else if (card === 'imagesToday') {
    photoPreset.value = { nonce: photoPreset.value.nonce + 1, patch: { ...clearPatch(), dateRange: todayRange() } };
    activeTab.value = 'photos';
  } else if (card === 'videosTotal') {
    videoPreset.value = { nonce: videoPreset.value.nonce + 1, patch: clearPatch() };
    activeTab.value = 'videos';
  } else if (card === 'videosToday') {
    videoPreset.value = { nonce: videoPreset.value.nonce + 1, patch: { ...clearPatch(), dateRange: todayRange() } };
    activeTab.value = 'videos';
  } else if (card === 'live') {
    activeTab.value = 'live';
  }
}

// ---------- 统计轮询 + 数字滚动动画 ----------
const stats = ref({
  imagesTotal: 0, imagesToday: 0, videosTotal: 0, videosToday: 0, devicesTotal: 0,
});
const displayStats = reactive({
  imagesTotal: 0, imagesToday: 0, videosTotal: 0, videosToday: 0, devicesTotal: 0,
});
const statAnimFrames = {};
let statsPollTimer = null;
const lastStatsCounts = ref(null);

function animateStatValue(key, to) {
  const from = displayStats[key];
  if (from === to) return;
  if (statAnimFrames[key]) cancelAnimationFrame(statAnimFrames[key]);
  const startTs = performance.now();
  const duration = 500;
  const step = (now) => {
    const p = Math.min((now - startTs) / duration, 1);
    const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
    displayStats[key] = Math.round(from + (to - from) * eased);
    if (p < 1) statAnimFrames[key] = requestAnimationFrame(step);
  };
  statAnimFrames[key] = requestAnimationFrame(step);
}

watch(stats, (s) => {
  Object.keys(s).forEach((k) => animateStatValue(k, s[k]));
});

async function fetchStats() {
  try {
    const res = await axios.get('/api/v1/stats', { timeout: 5000 });
    if (res.data && res.data.success) {
      statsError.value = ''; // 后端恢复
      const d = res.data.data;
      stats.value = { ...stats.value, ...d };

      // 增量刷新：总数变化 → 通知对应区（区内自行判断是否可安全刷新，否则浮标提示）
      const prev = lastStatsCounts.value;
      lastStatsCounts.value = { imagesTotal: d.imagesTotal, videosTotal: d.videosTotal };
      if (prev === null) return; // 首次仅记录基线
      if (!autoRefresh.value) return;
      const dImg = d.imagesTotal - prev.imagesTotal;
      const dVid = d.videosTotal - prev.videosTotal;
      if (dImg > 0 && photoRef.value) photoRef.value.onNewUploads(dImg);
      if (dVid > 0 && videoRef.value) videoRef.value.onNewUploads(dVid);
    }
  } catch (e) {
    console.warn('[FieldCollect] 获取统计失败:', e.message);
    statsError.value = '无法连接现场采集服务（照片/录像），请检查服务器状态';
  }
}

function startStatsPoll() {
  if (statsPollTimer) return;
  fetchStats();
  statsPollTimer = setInterval(fetchStats, 5000);
}

function stopStatsPoll() {
  if (statsPollTimer) {
    clearInterval(statsPollTimer);
    statsPollTimer = null;
  }
}

// ---------- 汇总刷新 ----------
async function refreshAll() {
  refreshing.value = true;
  try {
    await Promise.all([
      photoRef.value?.reload(),
      videoRef.value?.reload(),
      liveRef.value?.fetchLive(),
      fetchStats(),
    ]);
    ElMessage.success('刷新完成');
  } finally {
    refreshing.value = false;
  }
}

// ---------- 生命周期 ----------
let compActive = false; // KeepAlive 激活态标记（隐藏恢复时避免给停用组件重启轮询）

// 2026-04 排查「Edge 无法最小化/任务栏橙闪」：页面隐藏（最小化）时暂停统计轮询，
// 消除「最小化时刻 × 轮询/渲染活动」竞态；恢复可见且组件激活时立即刷新并恢复。
const onVisibilityChange = () => {
  if (document.hidden) stopStatsPoll();
  else if (compActive) startStatsPoll();
};

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  startStatsPoll();
});

onActivated(() => {
  compActive = true;
  startStatsPoll();
});

onDeactivated(() => {
  compActive = false;
  stopStatsPoll();
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopStatsPoll();
  Object.values(statAnimFrames).forEach((f) => cancelAnimationFrame(f));
});
</script>

<!-- 设计令牌提升到 :root：弹窗 append-to-body 传送后仍可继承 -->
<style>
:root {
  --fc-bg: #0a0e27;
  --fc-panel: #14183e;
  --fc-card: #1a1f4e;
  --fc-border: #2a2f5a;
  --fc-text: #e6e6e6;
  --fc-muted: #8b8fa3;
  --fc-accent: #00d4ff;
  --fc-purple: #7b61ff;
  --fc-success: #00c853;
  --fc-danger: #ff5252;
  --fc-warn: #f7ba2a;
  --fc-pink: #ff6ec7;
}
</style>

<style scoped lang="scss">
.field-collect {
  // 共享设计令牌（子组件经 CSS 变量继承）
  --fc-bg: #0a0e27;
  --fc-panel: #14183e;
  --fc-card: #1a1f4e;
  --fc-border: #2a2f5a;
  --fc-text: #e6e6e6;
  --fc-muted: #8b8fa3;
  --fc-accent: #00d4ff;
  --fc-purple: #7b61ff;
  --fc-success: #00c853;
  --fc-danger: #ff5252;
  --fc-warn: #f7ba2a;
  --fc-pink: #ff6ec7;

  min-height: 100vh;
  padding: 20px;
  color: var(--fc-text);
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  background: var(--fc-panel);
  border-radius: 12px;
  margin-bottom: 20px;
  flex-wrap: wrap;
  gap: 12px;

  .header-left {
    display: flex;
    align-items: baseline;
    gap: 14px;
  }

  .title {
    font-size: 20px;
    font-weight: 600;
    background: linear-gradient(135deg, #00d4ff, #7b61ff);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .subtitle {
    color: var(--fc-muted);
    font-size: 13px;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 14px;

    .auto-switch {
      display: inline-flex;
      align-items: center;
      gap: 7px;

      .auto-label {
        font-size: 12px;
        color: var(--fc-muted);
      }
    }
  }
}

// 顶部连接异常横幅
.fc-top-error {
  display: flex;
  align-items: center;
  gap: 10px;
  background: rgba(255, 82, 82, 0.12);
  border: 1px solid rgba(255, 82, 82, 0.55);
  color: #ff8a8a;
  font-size: 13px;
  padding: 10px 16px;
  border-radius: 8px;
  margin-bottom: 16px;

  .fce-icon {
    flex-shrink: 0;
  }

  .fce-msg {
    flex: 1;
    line-height: 1.6;
  }
}

// 标签页样式
.fc-tabs {
  background: var(--fc-panel);
  border-radius: 12px;
  padding: 6px 20px 20px;

  :deep(.el-tabs__header) {
    margin-bottom: 16px;
  }

  :deep(.el-tabs__nav-wrap::after) {
    background-color: var(--fc-border);
    height: 1px;
  }

  :deep(.el-tabs__item) {
    color: var(--fc-muted);
    font-size: 14px;

    &:hover { color: var(--fc-text); }

    &.is-active {
      color: var(--fc-accent);
    }
  }

  :deep(.el-tabs__active-bar) {
    background: linear-gradient(90deg, #00d4ff, #7b61ff);
  }

  .tab-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .tab-badge {
    font-style: normal;
    font-size: 11px;
    line-height: 1.5;
    padding: 0 7px;
    border-radius: 9px;
    background: rgba(0, 212, 255, 0.15);
    color: var(--fc-accent);
    border: 1px solid rgba(0, 212, 255, 0.35);

    &.live {
      background: rgba(255, 82, 82, 0.15);
      color: var(--fc-danger);
      border-color: rgba(255, 82, 82, 0.4);
    }
  }
}
</style>
