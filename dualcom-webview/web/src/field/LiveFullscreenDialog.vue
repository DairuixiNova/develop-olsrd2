<template>
  <el-dialog
    :model-value="modelValue"
    :title="displayName"
    width="86%"
    destroy-on-close
    append-to-body
    class="live-fs-dialog"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div v-if="stream" ref="stageRef" class="lf-stage">
      <RotatableMedia
        :width="stream.width"
        :height="stream.height"
        :rotation="rotation"
        max-height="100%"
      >
        <VideoPlayer
          :key="playerKey"
          :url="stream.hlsUrl"
          :flv-url="stream.flvUrl"
          :webrtc-url="stream.webrtcUrl"
          :name="stream.name"
          :autoplay="true"
          :auto-refresh-sec="autoRefreshSec"
          fit="contain"
        />
      </RotatableMedia>

      <div class="lf-topbar">
        <span class="lf-title">
          <i class="lf-dot"></i>{{ displayName }}
        </span>
        <span class="lf-stats">👁 {{ stream.readerCount || 0 }} · {{ fmtBandwidth(stream.bandwidth) }} Mbps</span>
        <el-button
          size="small"
          circle
          :title="isFs ? '退出全屏' : '全屏'"
          @click="toggleFullscreen"
        >
          <el-icon><FullScreen /></el-icon>
        </el-button>
      </div>

      <div class="lf-actions">
        <el-button
          size="small"
          :type="recording ? 'danger' : 'default'"
          plain
          @click="$emit('toggle-record')"
        >
          <el-icon><VideoCamera /></el-icon>
          {{ recording ? '停止录制' : '开始录制' }}
        </el-button>
        <el-button size="small" plain @click="$emit('record-files')">
          <el-icon><FolderOpened /></el-icon>录制文件
        </el-button>
        <el-button
          size="small"
          plain
          title="刷新画面（重新建立播放连接，消除累积延迟）"
          @click="$emit('refresh')"
        >
          <el-icon><Refresh /></el-icon>刷新画面
        </el-button>
        <el-button
          size="small"
          plain
          :title="rotation ? `当前旋转 ${rotation}°，点击旋转画面` : '旋转画面'"
          @click="$emit('rotate')"
        >
          <el-icon><RefreshRight /></el-icon>旋转画面
        </el-button>
        <el-button size="small" plain @click="$emit('snap')">
          <el-icon><Camera /></el-icon>抓取快照
        </el-button>
        <el-button size="small" plain @click="$emit('download-snap')">
          <el-icon><Download /></el-icon>下载快照
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<script setup>
import { ref, watch, onMounted, onUnmounted, computed } from 'vue';
import { FullScreen, Camera, Download, VideoCamera, FolderOpened, RefreshRight, Refresh } from '@element-plus/icons-vue';
import VideoPlayer from '../../../../broadband-webview/web/src/components/VideoPlayer.vue';
import RotatableMedia from './RotatableMedia.vue';
import { formatBandwidth, formatDevice } from './format';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  stream: { type: Object, default: null },
  recording: { type: Boolean, default: false },
  rotation: { type: Number, default: 0 },
  deviceNames: { type: Object, default: () => ({}) },
  playerKey: { type: Number, default: 0 },     // 变化即重挂 VideoPlayer（刷新画面）
  autoRefreshSec: { type: Number, default: 0 }, // 播放中周期自动重连（秒，0=关闭）
});
defineEmits(['update:modelValue', 'toggle-record', 'snap', 'download-snap', 'record-files', 'rotate', 'refresh']);

const stageRef = ref(null);
const isFs = ref(false);

const fmtBandwidth = (bps) => formatBandwidth(bps);
const displayName = computed(() => props.stream
  ? formatDevice(props.deviceNames?.[props.stream.name], props.stream.name)
  : '现场直播');

function onFsChange() {
  isFs.value = !!document.fullscreenElement;
}

async function toggleFullscreen() {
  const el = stageRef.value;
  if (!el) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await el.requestFullscreen();
  } catch (_) {
    /* 忽略全屏失败 */
  }
}

watch(() => props.modelValue, (v) => {
  if (!v) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
});

// 2026-04 排查「Edge 无法最小化/任务栏橙闪」：窗口最小化（页面隐藏）时若仍处于
// HTML5 全屏，Edge/Windows 会拒绝保持最小化并自动恢复窗口 + 任务栏橙闪。
// 页面一隐藏即主动退出全屏，保证窗口可以正常最小化。
function onVisibilityHidden() {
  if (document.hidden && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

onMounted(() => {
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('visibilitychange', onVisibilityHidden);
});

onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onFsChange);
  document.removeEventListener('visibilitychange', onVisibilityHidden);
});
</script>

<style scoped lang="scss">
.lf-stage {
  position: relative;
  background: #000;
  border-radius: 8px;
  overflow: hidden;
  height: 68vh;
  display: flex;
  align-items: center;
  justify-content: center;

  // RotatableMedia 在舞台内居中，按真实宽高比展示（竖屏流完整显示）
  :deep(.rot-media) {
    width: 100%;
  }
}

.lf-topbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  background: linear-gradient(rgba(0, 0, 0, 0.7), transparent);
  z-index: 5;

  .lf-title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: #fff;
    font-size: 14px;
  }

  .lf-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ff5252;
    box-shadow: 0 0 8px #ff5252;
    animation: lf-pulse 1.4s ease-in-out infinite;
  }

  .lf-stats {
    flex: 1;
    color: #cfd4ec;
    font-size: 12px;
  }
}

.lf-actions {
  position: absolute;
  right: 14px;
  bottom: 14px;
  display: flex;
  gap: 8px;
  z-index: 5;
  flex-wrap: wrap;
  justify-content: flex-end;
}

@keyframes lf-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
</style>
