<template>
  <div
    class="live-card"
    :class="{ playing, recording, selectable, selected }"
    :data-stream-id="stream.streamId"
  >
    <div class="lc-video">
      <el-checkbox
        v-if="selectable"
        class="lc-check"
        :model-value="selected"
        @click.stop
        @update:model-value="$emit('select')"
      />
      <RotatableMedia
        :width="stream.width"
        :height="stream.height"
        :rotation="rotation"
        max-height="260px"
      >
        <VideoPlayer
          v-if="playing"
          :key="playerKey"
          :url="stream.hlsUrl"
          :flv-url="stream.flvUrl"
          :webrtc-url="stream.webrtcUrl"
          :name="stream.name"
          :autoplay="true"
          :auto-refresh-sec="autoRefreshSec"
          fit="contain"
        />
        <template v-else>
          <img
            v-if="snap?.dataUrl"
            :src="snap.dataUrl"
            class="lc-snap"
            alt="直播画面"
            @click="selectable ? $emit('select') : $emit('fullscreen')"
          />
          <div v-else class="lc-placeholder" @click="selectable ? $emit('select') : $emit('fullscreen')">
            <span v-if="snap?.failed" class="lc-snap-failed" :title="snap?.error || '画面抓取失败'">画面抓取失败</span>
            <span v-else class="lc-snap-loading">正在抓取画面…</span>
            <el-button v-if="snap?.failed" size="small" plain @click.stop="$emit('snap')">重试</el-button>
          </div>
        </template>
      </RotatableMedia>

      <span v-if="!selectable" class="lc-badge live">LIVE</span>
      <span v-if="recording" class="lc-badge rec">
        <i class="rec-dot"></i>REC
      </span>

      <div class="lc-overlay-actions">
        <el-button
          v-if="!snap?.loading"
          size="small"
          circle
          title="抓取最新快照"
          @click="$emit('snap')"
        >
          <el-icon><Camera /></el-icon>
        </el-button>
      </div>
    </div>

    <div class="lc-footer">
      <span class="lc-name" :title="displayName" @click="selectable ? $emit('select') : $emit('fullscreen')">
        {{ displayName }}
      </span>
      <span class="lc-stats">
        <span>👁 {{ stream.readerCount || 0 }}</span>
        <span :title="`近 1 分钟平均码率（瞬时 ${fmtBandwidth(stream.bandwidth)} Mbps）`">
          {{ fmtBandwidth(stream.avgBandwidth || stream.bandwidth) }} Mbps
        </span>
      </span>
      <div class="lc-actions">
        <el-button
          v-if="stream.deviceId"
          size="small"
          type="primary"
          plain
          title="设备控制（启动/停止/重启/参数配置，经 MQTT 下发）"
          @click="$emit('device-control')"
        >
          <el-icon><Setting /></el-icon>
        </el-button>
        <el-button
          size="small"
          :type="recording ? 'danger' : 'default'"
          :title="recording ? '停止录制' : '开始录制'"
          @click="$emit('toggle-record')"
        >
          <el-icon><VideoCamera /></el-icon>
        </el-button>
        <el-button size="small" title="查看本流录制文件" @click="$emit('record-files')">
          <el-icon><FolderOpened /></el-icon>
        </el-button>
        <el-button
          size="small"
          :disabled="!playing"
          :title="playing ? '刷新画面（重新建立播放连接，消除累积延迟）' : '开始播放后可刷新画面'"
          @click="$emit('refresh')"
        >
          <el-icon><Refresh /></el-icon>
        </el-button>
        <el-button
          size="small"
          :title="rotation ? `当前旋转 ${rotation}°，点击旋转画面` : '旋转画面'"
          @click="$emit('rotate')"
        >
          <el-icon><RefreshRight /></el-icon>
        </el-button>
        <el-button size="small" title="下载当前快照" @click="$emit('download-snap')">
          <el-icon><Download /></el-icon>
        </el-button>
        <el-button size="small" title="全屏放大" @click="$emit('fullscreen')">
          <el-icon><FullScreen /></el-icon>
        </el-button>
        <el-button
          size="small"
          :type="playing ? 'info' : 'primary'"
          plain
          :disabled="autoPlay"
          :title="autoPlay ? '自动播放已开启' : ''"
          @click="$emit('toggle-play')"
        >
          {{ playing ? '关闭' : '播放' }}
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { Camera, Download, FullScreen, VideoCamera, FolderOpened, RefreshRight, Refresh, Setting } from '@element-plus/icons-vue';
import VideoPlayer from '../components/VideoPlayer.vue';
import RotatableMedia from './RotatableMedia.vue';
import { formatBandwidth, formatDevice } from './format';

const props = defineProps({
  stream: { type: Object, required: true },
  playing: { type: Boolean, default: false },
  snap: { type: Object, default: null },      // { dataUrl, loading, failed }
  recording: { type: Boolean, default: false },
  rotation: { type: Number, default: 0 },     // 0|90|180|270
  autoPlay: { type: Boolean, default: false }, // 自动播放开启时禁用单卡播放按钮
  deviceNames: { type: Object, default: () => ({}) },
  selectable: { type: Boolean, default: false },
  selected: { type: Boolean, default: false },
  playerKey: { type: Number, default: 0 },     // 变化即重挂 VideoPlayer（刷新画面）
  autoRefreshSec: { type: Number, default: 0 }, // 播放中周期自动重连（秒，0=关闭）
});
defineEmits(['toggle-play', 'fullscreen', 'toggle-record', 'snap', 'download-snap', 'record-files', 'rotate', 'select', 'refresh', 'device-control']);

const fmtBandwidth = (bps) => formatBandwidth(bps);
const displayName = computed(() => formatDevice(props.deviceNames?.[props.stream.deviceId] || props.stream.name, props.stream.streamId));
</script>

<style scoped lang="scss">
.live-card {
  position: relative;
  background: var(--fc-card);
  border: 1px solid var(--fc-border);
  border-radius: 10px;
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;

  &.playing {
    border-color: var(--fc-success, #00c853);
    box-shadow: 0 0 12px rgba(0, 200, 83, 0.3);
  }

  &.recording {
    border-color: var(--fc-danger, #ff5252);
    box-shadow: 0 0 12px rgba(255, 82, 82, 0.3);
  }

  &.selected {
    border-color: var(--fc-accent, #00d4ff);
    box-shadow: 0 0 0 2px rgba(0, 212, 255, 0.45);
  }

  .lc-check {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 6;
    padding: 2px 3px;
    background: rgba(10, 14, 39, 0.7);
    border-radius: 4px;
  }

  .lc-video {
    position: relative;
    background: #000;
  }

  .lc-snap {
    width: 100%;
    height: 100%;
    object-fit: contain; // 竖屏流完整显示，不裁剪
    display: block;
    cursor: pointer;
    background: #000;
  }

  .lc-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    cursor: pointer;
    background: linear-gradient(135deg, #10152f, #0a0e27);
    color: var(--fc-muted);
    font-size: 13px;

    .lc-snap-loading {
      display: inline-flex;
      align-items: center;
      gap: 8px;

      &::before {
        content: '';
        width: 14px;
        height: 14px;
        border: 2px solid rgba(0, 212, 255, 0.3);
        border-top-color: #00d4ff;
        border-radius: 50%;
        animation: lc-spin 0.9s linear infinite;
      }
    }

    .lc-snap-failed {
      color: #ff8a8a;
    }
  }

  .lc-overlay-actions {
    position: absolute;
    right: 8px;
    bottom: 8px;
    display: flex;
    gap: 6px;
    z-index: 5;
  }

  .lc-badge {
    position: absolute;
    top: 8px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.5px;
    padding: 2px 8px;
    border-radius: 4px;
    color: #fff;
    z-index: 5;

    &.live {
      left: 8px;
      background: rgba(255, 82, 82, 0.85);
      animation: lc-pulse 1.6s ease-in-out infinite;
    }

    &.rec {
      right: 8px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: rgba(255, 82, 82, 0.9);

      .rec-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #fff;
        animation: lc-pulse 1.2s ease-in-out infinite;
      }
    }
  }

  .lc-footer {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    flex-wrap: wrap;

    .lc-name {
      flex: 1;
      min-width: 90px;
      font-size: 13px;
      color: var(--fc-text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      cursor: zoom-in;

      &:hover { color: var(--fc-accent, #00d4ff); }
    }

    .lc-stats {
      display: flex;
      gap: 10px;
      font-size: 12px;
      color: var(--fc-muted);
      white-space: nowrap;
    }

    .lc-actions {
      flex: 1 1 100%;             // 固定独占一行：按钮组始终在名称/统计下方整行右对齐，
                                  // 避免与名称/统计挤行导致按钮被拆成两行（现场采集页换行问题）
      display: flex;
      gap: 4px;
      flex-wrap: wrap;            // 极端窄卡仍可换行，但整组右对齐
      justify-content: flex-end;

      // R4 修复：Element Plus 的 .el-button + .el-button { margin-left:12px } 会与
      // gap 叠加造成 ~84px 冗余宽度，把末尾按钮挤到第二行。统一归零、间距只由 gap 控制。
      :deep(.el-button + .el-button) {
        margin-left: 0;
      }
    }
  }
}

@keyframes lc-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}

@keyframes lc-spin {
  to { transform: rotate(360deg); }
}
</style>
