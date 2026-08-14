<template>
  <div class="field-collect">
    <!-- 页头 -->
    <header class="page-header">
      <div class="header-left">
        <h1 class="title">现场采集</h1>
        <span class="subtitle">dualcom 设备：照片 / 录像 / 现场直播</span>
      </div>
      <div class="header-right">
        <el-button :loading="refreshing" @click="refreshAll">刷新全部</el-button>
      </div>
    </header>

    <main class="page-body">
      <!-- ============ 顶部统计栏 ============ -->
      <section class="stats-row">
        <div class="stat-card" style="--accent: #00d4ff">
          <span class="stat-label">照片总数</span>
          <span class="stat-value">{{ displayStats.imagesTotal }}</span>
          <span class="stat-sub">累计上传</span>
        </div>
        <div class="stat-card" style="--accent: #7b61ff">
          <span class="stat-label">今日照片</span>
          <span class="stat-value">{{ displayStats.imagesToday }}</span>
          <span class="stat-sub">今日 00:00 起</span>
        </div>
        <div class="stat-card" style="--accent: #00c853">
          <span class="stat-label">录像总数</span>
          <span class="stat-value">{{ displayStats.videosTotal }}</span>
          <span class="stat-sub">累计上传</span>
        </div>
        <div class="stat-card" style="--accent: #f7ba2a">
          <span class="stat-label">今日录像</span>
          <span class="stat-value">{{ displayStats.videosToday }}</span>
          <span class="stat-sub">今日 00:00 起</span>
        </div>
        <div class="stat-card" style="--accent: #ff6ec7">
          <span class="stat-label">上传设备数</span>
          <span class="stat-value">{{ displayStats.devicesTotal }}</span>
          <span class="stat-sub">去重设备</span>
        </div>
        <div class="stat-card live" style="--accent: #ff5252">
          <span class="stat-label">当前直播路数</span>
          <span class="stat-value"><i class="pulse-dot"></i>{{ liveCount }}</span>
          <span class="stat-sub">实时</span>
        </div>
      </section>

      <!-- ============ 照片区 ============ -->
      <section class="section">
        <div class="section-header">
          <h2 class="section-title">照片 <span class="count">共 {{ imageTotal }} 张</span></h2>
          <div class="section-actions">
            <el-input
              v-model="imageKeyword"
              placeholder="按备注搜索，回车生效"
              clearable
              style="width: 220px"
              @keyup.enter="loadImages(true)"
              @clear="loadImages(true)"
            />
            <el-button size="small" @click="loadImages(true)">刷新</el-button>
          </div>
        </div>

        <div v-if="images.length" class="strip">
          <div
            v-for="img in images"
            :key="img.id"
            class="photo-card"
            @click="openImageDetail(img)"
          >
            <img :src="img.thumbnailUrl" :alt="img.originalFilename" loading="lazy" />
            <div class="photo-meta">
              <span class="name" :title="img.originalFilename">{{ img.originalFilename }}</span>
              <span class="time">{{ formatTime(img.uploadedAt) }}</span>
            </div>
          </div>
          <div v-if="images.length < imageTotal" class="load-more" @click="loadMoreImages">
            加载更多（{{ images.length }}/{{ imageTotal }}）
          </div>
        </div>
        <div v-else class="empty">暂无照片，等待设备上传…</div>
      </section>

      <!-- ============ 录像区 ============ -->
      <section class="section">
        <div class="section-header">
          <h2 class="section-title">录像 <span class="count">共 {{ videoTotal }} 条</span></h2>
          <div class="section-actions">
            <el-button size="small" @click="loadVideos(true)">刷新</el-button>
          </div>
        </div>

        <div v-if="videos.length" class="strip">
          <div v-for="v in videos" :key="v.id" class="video-card" @click="openVideoPlay(v)">
            <div class="video-thumb">
              <img v-if="videoThumbs[v.id]" :src="videoThumbs[v.id]" alt="视频预览" />
            </div>
            <div class="video-meta">
              <span class="name" :title="v.originalFilename">{{ v.originalFilename }}</span>
              <span class="time">
                {{ formatDuration(v.durationMs) }} · {{ formatSize(v.size) }}
              </span>
              <span class="time">{{ formatTime(v.uploadedAt) }}</span>
            </div>
            <div class="video-actions">
              <el-button size="small" type="danger" text @click.stop="deleteVideo(v)">删除</el-button>
            </div>
          </div>
          <div v-if="videos.length < videoTotal" class="load-more" @click="loadMoreVideos">
            加载更多（{{ videos.length }}/{{ videoTotal }}）
          </div>
        </div>
        <div v-else class="empty">暂无录像，等待设备上传…</div>
      </section>

      <!-- ============ 直播区 ============ -->
      <section class="section">
        <div class="section-header">
          <h2 class="section-title">
            现场直播
            <span class="count">{{ liveStreams.length }} 路在线</span>
            <span v-if="liveError" class="live-error">{{ liveError }}</span>
          </h2>
          <span class="poll-hint">每 5 秒自动刷新</span>
        </div>

        <div v-if="liveStreams.length" class="live-grid">
          <div
            v-for="s in liveStreams"
            :key="s.streamId"
            class="live-card"
            :class="{ playing: playingLiveId === s.streamId }"
          >
            <div class="live-video">
              <VideoPlayer
                v-if="playingLiveId === s.streamId"
                :url="s.hlsUrl"
                :flvUrl="s.flvUrl"
                :webrtcUrl="s.webrtcUrl"
                :name="s.name"
                :autoplay="true"
              />
              <div v-else class="live-placeholder" @click="toggleLivePlay(s)">
                <span class="play-icon">▶</span>
                <span class="live-dot"></span>
              </div>
            </div>
            <div class="live-footer">
              <span class="live-name" :title="s.streamId">{{ s.name }}</span>
              <span class="live-stats">
                <span>👁 {{ s.readerCount }}</span>
                <span>{{ formatBandwidth(s.bandwidth) }} Mbps</span>
              </span>
              <el-button
                v-if="playingLiveId === s.streamId"
                size="small"
                text
                type="info"
                @click="toggleLivePlay(s)"
              >
                关闭
              </el-button>
            </div>
          </div>
        </div>
        <div v-else class="empty">暂无现场直播，等待设备推流…（页面自动刷新，无需操作）</div>
      </section>
    </main>

    <!-- 照片详情 -->
    <el-dialog
      v-model="showImageDetail"
      title="照片详情"
      width="80%"
      destroy-on-close
      @closed="currentImage = null"
    >
      <div v-if="currentImage" class="image-detail">
        <img :src="currentImage.url" :alt="currentImage.originalFilename" class="detail-img" />
        <div class="detail-info">
          <p><b>文件名：</b>{{ currentImage.originalFilename }}</p>
          <p><b>备注：</b>{{ currentImage.remark || '（无）' }}</p>
          <p><b>设备号：</b>{{ currentImage.deviceId || '（无）' }}</p>
          <p><b>尺寸：</b>{{ currentImage.width || '?' }} × {{ currentImage.height || '?' }}</p>
          <p><b>大小：</b>{{ formatSize(currentImage.size) }}</p>
          <p><b>上传时间：</b>{{ formatTime(currentImage.uploadedAt) }}</p>
        </div>
      </div>
      <template #footer>
        <el-button
          v-if="currentImage"
          type="danger"
          @click="deleteImage(currentImage)"
        >
          删除
        </el-button>
        <el-button @click="showImageDetail = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 视频播放 -->
    <el-dialog
      v-model="showVideoPlay"
      :title="currentVideo ? currentVideo.originalFilename : '视频播放'"
      width="80%"
      destroy-on-close
      @closed="currentVideo = null"
    >
      <video
        v-if="currentVideo"
        class="detail-video"
        :src="currentVideo.url"
        controls
        autoplay
        playsinline
      ></video>
      <div v-if="currentVideo" class="detail-info video-info">
        <p><b>备注：</b>{{ currentVideo.remark || '（无）' }}</p>
        <p><b>设备号：</b>{{ currentVideo.deviceId || '（无）' }}</p>
        <p><b>时长：</b>{{ formatDuration(currentVideo.durationMs) }}</p>
        <p><b>大小：</b>{{ formatSize(currentVideo.size) }}</p>
        <p><b>上传时间：</b>{{ formatTime(currentVideo.uploadedAt) }}</p>
      </div>
    </el-dialog>
  </div>
</template>

<script setup>
defineOptions({ name: 'FieldCollect' });

import { ref, reactive, computed, watch, onMounted, onUnmounted, onActivated, onDeactivated } from 'vue';
import axios from 'axios';
import { ElMessage, ElMessageBox } from 'element-plus';
import VideoPlayer from '../../../broadband-webview/web/src/components/VideoPlayer.vue';

// ---------- 照片区 ----------
const images = ref([]);
const imageTotal = ref(0);
const imagePage = ref(0);
const imageKeyword = ref('');
const IMAGE_PAGE_SIZE = 20;

async function loadImages(reset = false) {
  try {
    if (reset) {
      imagePage.value = 1;
      images.value = [];
    }
    const page = reset ? 1 : imagePage.value + 1;
    const res = await axios.get('/api/v1/images', {
      params: {
        page,
        pageSize: IMAGE_PAGE_SIZE,
        order: 'desc',
        keyword: imageKeyword.value || undefined,
      },
      timeout: 8000,
    });
    if (res.data && res.data.success) {
      const d = res.data.data;
      imageTotal.value = d.total;
      imagePage.value = d.page;
      images.value = reset ? d.list : [...images.value, ...d.list];
    }
  } catch (e) {
    console.error('[FieldCollect] 加载照片失败:', e);
    if (reset) {
      images.value = [];
      imageTotal.value = 0;
    }
  }
}

function loadMoreImages() {
  if (images.value.length < imageTotal.value) loadImages(false);
}

// ---------- 录像区 ----------
const videos = ref([]);
const videoTotal = ref(0);
const videoPage = ref(0);
const VIDEO_PAGE_SIZE = 20;

// 客户端视频缩略图：<video> 读元数据 → seek 到 0.1s → canvas 抽帧 → dataURL
// 服务端不依赖 ffmpeg；浏览器配合服务端 Range 只拉取所需字节
const videoThumbs = ref({});   // id -> dataURL（'' 表示生成失败，不重试）
let thumbChain = Promise.resolve();  // 串行队列，避免并发拉流
const thumbTimers = new Set();

function generateVideoThumb(v) {
  return new Promise((resolve) => {
    let finished = false;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const timer = setTimeout(() => finish(''), 15000);
    thumbTimers.add(timer);

    function finish(dataUrl) {
      if (finished) return;
      finished = true;
      thumbTimers.delete(timer);
      clearTimeout(timer);
      video.removeAttribute('src');
      try { video.load(); } catch (_) { /* 释放资源 */ }
      videoThumbs.value = { ...videoThumbs.value, [v.id]: dataUrl };
      resolve(dataUrl);
    }

    video.addEventListener('error', () => finish(''));
    video.addEventListener('loadedmetadata', () => {
      const t = Math.min(1, (video.duration || 1) * 0.1);
      try { video.currentTime = t; } catch (_) { finish(''); }
    });
    video.addEventListener('seeked', () => {
      try {
        const w = 320;
        const ratio = video.videoWidth ? video.videoHeight / video.videoWidth : 9 / 16;
        const h = Math.max(1, Math.round(w * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, w, h);
        finish(canvas.toDataURL('image/jpeg', 0.6));
      } catch (_) {
        finish('');
      }
    });

    video.src = v.url;
  });
}

function scheduleVideoThumbs(list) {
  for (const v of list) {
    if (Object.prototype.hasOwnProperty.call(videoThumbs.value, v.id)) continue;
    thumbChain = thumbChain.then(() => generateVideoThumb(v));
  }
}

async function loadVideos(reset = false) {
  try {
    if (reset) {
      videoPage.value = 1;
      videos.value = [];
      videoThumbs.value = {};  // 手动刷新时清空缓存，重新生成
    }
    const page = reset ? 1 : videoPage.value + 1;
    const res = await axios.get('/api/v1/videos', {
      params: { page, pageSize: VIDEO_PAGE_SIZE, order: 'desc' },
      timeout: 8000,
    });
    if (res.data && res.data.success) {
      const d = res.data.data;
      videoTotal.value = d.total;
      videoPage.value = d.page;
      videos.value = reset ? d.list : [...videos.value, ...d.list];
      scheduleVideoThumbs(d.list);
    }
  } catch (e) {
    console.error('[FieldCollect] 加载录像失败:', e);
    if (reset) {
      videos.value = [];
      videoTotal.value = 0;
      videoThumbs.value = {};
    }
  }
}

function loadMoreVideos() {
  if (videos.value.length < videoTotal.value) loadVideos(false);
}

// ---------- 直播区 ----------
const liveStreams = ref([]);
const liveError = ref('');
const playingLiveId = ref(null);
let livePollTimer = null;
let livePollRunning = false;

async function fetchLive() {
  try {
    const res = await axios.get('/api/broadband/stream/live', { timeout: 5000 });
    if (res.data && res.data.success) {
      liveError.value = '';
      const list = res.data.data || [];
      liveStreams.value = list;
      // 正在播放的流下线 → 停止播放
      if (playingLiveId.value && !list.some((s) => s.streamId === playingLiveId.value)) {
        playingLiveId.value = null;
      }
    } else {
      liveError.value = res.data?.error || '获取直播流失败';
    }
  } catch (e) {
    console.error('[FieldCollect] 获取直播流失败:', e);
    liveError.value = e.response?.data?.error || e.message || '获取直播流失败';
    // 服务不可达时保持旧列表展示，仅提示错误
  }
}

function startLivePoll() {
  if (livePollTimer) return;
  livePollRunning = true;
  fetchLive();
  livePollTimer = setInterval(fetchLive, 5000);
}

function stopLivePoll() {
  if (livePollTimer) {
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
  livePollRunning = false;
}

function toggleLivePlay(stream) {
  playingLiveId.value = playingLiveId.value === stream.streamId ? null : stream.streamId;
}

// ---------- 顶部统计（后端 SQL 聚合 + 5s 定时刷新 + 数字滚动动画） ----------
const stats = ref({
  imagesTotal: 0,
  imagesToday: 0,
  videosTotal: 0,
  videosToday: 0,
  devicesTotal: 0,
});
const displayStats = reactive({
  imagesTotal: 0,
  imagesToday: 0,
  videosTotal: 0,
  videosToday: 0,
  devicesTotal: 0,
});
const statAnimFrames = {};
const liveCount = computed(() => liveStreams.value.length);
let statsPollTimer = null;
// 最近一次 stats 里的图片/视频总数，用于「有新上传才刷新」的增量检测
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
      const d = res.data.data;
      stats.value = { ...stats.value, ...d };

      // 增量刷新：图片/视频总数相对上次发生变化 → 只重载对应列表（有新上传才刷新）
      // 首次仅记录基线，避免与 onMounted 的初始 loadImages/loadVideos 重复
      const prev = lastStatsCounts.value;
      lastStatsCounts.value = { imagesTotal: d.imagesTotal, videosTotal: d.videosTotal };
      if (prev === null) return;
      if (d.imagesTotal !== prev.imagesTotal) loadImages(true);
      if (d.videosTotal !== prev.videosTotal) loadVideos(true);
    }
  } catch (e) {
    // 静默失败：保留上次数值，等待下个周期重试
    console.warn('[FieldCollect] 获取统计失败:', e.message);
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

// ---------- 弹窗与操作 ----------
const showImageDetail = ref(false);
const currentImage = ref(null);
const showVideoPlay = ref(false);
const currentVideo = ref(null);

function openImageDetail(img) {
  currentImage.value = img;
  showImageDetail.value = true;
}

function openVideoPlay(v) {
  currentVideo.value = v;
  showVideoPlay.value = true;
}

async function deleteImage(img) {
  try {
    await ElMessageBox.confirm(`确定删除照片 "${img.originalFilename}" 吗？`, '删除确认', {
      type: 'warning',
    });
    await axios.delete(`/api/v1/images/${img.id}`, { timeout: 8000 });
    ElMessage.success('已删除');
    showImageDetail.value = false;
    loadImages(true);
  } catch (e) {
    if (e === 'cancel' || e === 'close') return;
    ElMessage.error(e.response?.data?.error || `删除失败: ${e.message}`);
  }
}

async function deleteVideo(v) {
  try {
    await ElMessageBox.confirm(`确定删除录像 "${v.originalFilename}" 吗？`, '删除确认', {
      type: 'warning',
    });
    await axios.delete(`/api/v1/videos/${v.id}`, { timeout: 8000 });
    ElMessage.success('已删除');
    loadVideos(true);
  } catch (e) {
    if (e === 'cancel' || e === 'close') return;
    ElMessage.error(e.response?.data?.error || `删除失败: ${e.message}`);
  }
}

// ---------- 汇总刷新 ----------
const refreshing = ref(false);

async function refreshAll() {
  refreshing.value = true;
  try {
    await Promise.all([loadImages(true), loadVideos(true), fetchLive(), fetchStats()]);
    ElMessage.success('刷新完成');
  } finally {
    refreshing.value = false;
  }
}

// ---------- 格式化 ----------
function pad(n) {
  return String(n).padStart(2, '0');
}

function formatTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatSize(bytes) {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDuration(ms) {
  if (!ms) return '—';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

function formatBandwidth(bytesPerSec) {
  if (!bytesPerSec) return '0.0';
  return ((bytesPerSec / 1024 / 1024) * 8).toFixed(1);
}

// ---------- 生命周期 ----------
onMounted(() => {
  loadImages(true);
  loadVideos(true);
  startLivePoll();
  startStatsPoll();
});

onActivated(() => {
  // KeepAlive 恢复：立即刷新一次并恢复轮询
  loadImages(true);
  loadVideos(true);
  startLivePoll();
  startStatsPoll();
});

onDeactivated(() => {
  stopLivePoll();
  stopStatsPoll();
});

onUnmounted(() => {
  stopLivePoll();
  stopStatsPoll();
  playingLiveId.value = null;
  thumbTimers.forEach((t) => clearTimeout(t));
  thumbTimers.clear();
  Object.values(statAnimFrames).forEach((f) => cancelAnimationFrame(f));
});
</script>

<style scoped lang="scss">
.field-collect {
  min-height: 100vh;
  padding: 20px;
}

// 顶部统计卡片：横排 6 张，渐隐底部光条 + 数字滚动
.stats-row {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 16px;
  margin-bottom: 24px;

  @media (max-width: 1200px) {
    grid-template-columns: repeat(3, 1fr);
  }

  @media (max-width: 640px) {
    grid-template-columns: repeat(2, 1fr);
  }
}

.stat-card {
  --accent: #00d4ff;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px 12px;
  background: linear-gradient(160deg, rgba(26, 31, 78, 0.9), rgba(10, 14, 39, 0.9));
  border: 1px solid #2a2f5a;
  border-radius: 10px;
  overflow: hidden;

  &::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    background: linear-gradient(90deg, transparent, var(--accent), transparent);
    opacity: 0.8;
  }

  .stat-label {
    font-size: 12px;
    letter-spacing: 1px;
    color: #8b8fa3;
  }

  .stat-value {
    font-size: 30px;
    font-weight: 600;
    line-height: 1.15;
    color: #fff;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .stat-sub {
    font-size: 11px;
    color: var(--accent);
    opacity: 0.75;
  }

  &.live {
    border-color: rgba(255, 82, 82, 0.45);

    .pulse-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
      box-shadow: 0 0 8px var(--accent);
      animation: stat-pulse 1.6s ease-in-out infinite;
    }
  }
}

@keyframes stat-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.8); }
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  background: #14183e;
  border-radius: 12px;
  margin-bottom: 24px;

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
    color: #8b8fa3;
    font-size: 13px;
  }
}

.page-body {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.section {
  background: #14183e;
  border-radius: 12px;
  padding: 20px;

  .section-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 16px;

    .section-title {
      font-size: 16px;
      color: #fff;
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 0;

      .count {
        font-size: 12px;
        font-weight: normal;
        color: #8b8fa3;
      }

      .live-error {
        font-size: 12px;
        font-weight: normal;
        color: #ff9800;
      }
    }

    .section-actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .poll-hint {
      color: #8b8fa3;
      font-size: 12px;
    }
  }
}

// 横向滚动条
.strip {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  padding-bottom: 8px;

  &::-webkit-scrollbar {
    height: 6px;
  }
  &::-webkit-scrollbar-thumb {
    background: #2a2f5a;
    border-radius: 3px;
  }
}

.photo-card {
  flex: 0 0 180px;
  background: #1a1f4e;
  border: 1px solid #2a2f5a;
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease;

  &:hover {
    transform: translateY(-3px);
    border-color: #00d4ff;
  }

  img {
    width: 100%;
    height: 130px;
    object-fit: cover;
    display: block;
    background: #000;
  }

  .photo-meta {
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;

    .name {
      font-size: 12px;
      color: #e6e6e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .time {
      font-size: 11px;
      color: #8b8fa3;
    }
  }
}

.video-card {
  flex: 0 0 220px;
  background: #1a1f4e;
  border: 1px solid #2a2f5a;
  border-radius: 8px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease;

  &:hover {
    transform: translateY(-3px);
    border-color: #00d4ff;
  }

  .video-thumb {
    height: 110px;
    background: linear-gradient(135deg, #1a1f4e, #0a0e27);
    display: flex;
    align-items: center;
    justify-content: center;

    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      background: #000;
    }
  }

  .video-meta {
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;

    .name {
      font-size: 12px;
      color: #e6e6e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .time {
      font-size: 11px;
      color: #8b8fa3;
    }
  }

  .video-actions {
    display: flex;
    justify-content: flex-end;
    padding: 4px 8px 8px;
    gap: 4px;
  }
}

.load-more {
  flex: 0 0 140px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #00d4ff;
  font-size: 13px;
  cursor: pointer;
  border: 1px dashed #2a2f5a;
  border-radius: 8px;

  &:hover {
    border-color: #00d4ff;
  }
}

.live-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 16px;

  @media (max-width: 800px) {
    grid-template-columns: 1fr;
  }
}

.live-card {
  background: #1a1f4e;
  border: 1px solid #2a2f5a;
  border-radius: 8px;
  overflow: hidden;

  &.playing {
    border-color: #00c853;
    box-shadow: 0 0 12px rgba(0, 200, 83, 0.35);
  }

  .live-video {
    height: 230px;
    background: #000;
    position: relative;
  }

  .live-placeholder {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    cursor: pointer;
    background: linear-gradient(135deg, #10152f, #0a0e27);

    &:hover .play-icon {
      background: rgba(0, 212, 255, 1);
    }

    .play-icon {
      width: 54px;
      height: 54px;
      line-height: 54px;
      text-align: center;
      border-radius: 50%;
      background: rgba(0, 212, 255, 0.75);
      color: #fff;
      font-size: 20px;
      transition: background 0.15s ease;
    }

    .live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #ff5252;
      box-shadow: 0 0 8px #ff5252;
      animation: pulse 1.2s infinite;
    }
  }

  .live-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    gap: 8px;

    .live-name {
      font-size: 13px;
      color: #e6e6e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
    }

    .live-stats {
      display: flex;
      gap: 10px;
      font-size: 12px;
      color: #8b8fa3;
      white-space: nowrap;
    }
  }
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.empty {
  text-align: center;
  padding: 40px 20px;
  color: #8b8fa3;
  font-size: 14px;
  border: 1px dashed #2a2f5a;
  border-radius: 8px;
}

.image-detail {
  display: flex;
  gap: 20px;
  align-items: flex-start;

  @media (max-width: 800px) {
    flex-direction: column;
  }

  .detail-img {
    max-width: 60%;
    max-height: 60vh;
    border-radius: 8px;
    background: #000;

    @media (max-width: 800px) {
      max-width: 100%;
    }
  }

  .detail-info {
    color: #8b8fa3;
    font-size: 13px;
    line-height: 2;

    b {
      color: #e6e6e6;
      font-weight: 500;
    }
  }
}

.detail-video {
  width: 100%;
  max-height: 60vh;
  border-radius: 8px;
  background: #000;
}

.video-info {
  margin-top: 14px;
}
</style>
