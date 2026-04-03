<template>
  <div class="stream-card dashboard-card" :class="{ 'has-error': hasError }" @click="$emit('toggle-play')">
    <div class="video-wrapper">
      <VideoPlayer
        v-if="playing && (stream.flvUrl || stream.hlsUrl)"
        ref="videoPlayerRef"
        :url="stream.hlsUrl"
        :flvUrl="stream.flvUrl"
        :name="stream.name"
        :autoplay="true"
        @status-change="onStatusChange"
      />
      <div v-else class="video-placeholder">
        <div class="placeholder-icon">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"/>
          </svg>
        </div>
        <span class="placeholder-text">{{ stream.name }}</span>
      </div>
      <div v-if="hasError && playing" class="error-overlay" @click.stop="handleRetry">
        <span class="error-text">{{ errorMessage }}</span>
        <button class="retry-btn">重试</button>
      </div>
    </div>
    <div class="stream-footer">
      <div class="stream-info">
        <span class="status-indicator" :class="{ online: stream.online && !hasError, offline: !stream.online || hasError }"></span>
        <span class="stream-name">{{ stream.name }}</span>
      </div>
      <div class="stream-actions">
        <button
          v-if="!stream.online"
          class="refresh-btn"
          :class="{ refreshing }"
          @click.stop="handleRefresh"
          :disabled="refreshing"
        >
          {{ refreshing ? '...' : '↻' }}
        </button>
        <button class="play-btn" :class="{ playing, error: hasError }">
          {{ playing ? '⏸' : '▶' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, inject } from 'vue';
import axios from 'axios';
import { ElMessage } from 'element-plus';
import VideoPlayer from './VideoPlayer.vue';

const props = defineProps({
  stream: { type: Object, required: true },
  playing: { type: Boolean, default: false }
});

const emit = defineEmits(['toggle-play', 'play-started', 'play-stopped']);

const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const videoPlayerRef = ref(null);
const hasError = ref(false);
const errorMessage = ref('');
const refreshing = ref(false);

function onStatusChange(status) {
  if (status === 'error') {
    hasError.value = true;
    errorMessage.value = '视频播放错误';
    emit('play-stopped', props.stream.id);
  } else if (status === 'online') {
    hasError.value = false;
    errorMessage.value = '';
    // 视频实际开始播放，通知父组件
    if (props.playing) {
      emit('play-started', props.stream.id);
    }
  }
}

function handleRetry() {
  videoPlayerRef.value?.retry();
  hasError.value = false;
  errorMessage.value = '';
}

async function handleRefresh() {
  if (refreshing.value || props.stream.online) return;

  try {
    refreshing.value = true;
    const res = await axios.post(`${apiPrefix}/stream/${props.stream.id}/start`);
    if (res.data.success) {
      ElMessage.success(`"${props.stream.name}" 刷新成功`);
    } else {
      ElMessage.error(res.data.error || '刷新失败');
    }
  } catch (e) {
    ElMessage.error(`刷新失败: ${e.message}`);
  } finally {
    refreshing.value = false;
  }
}
</script>

<style scoped lang="scss">
.stream-card {
  cursor: pointer;
  will-change: transform;
  transition: transform 0.2s ease;

  &:hover {
    transform: translateY(-4px);
  }
}

.video-wrapper {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  margin-bottom: 12px;
}

.video-placeholder {
  width: 100%;
  height: 100%;
  background: #0a0e27;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;

  .placeholder-icon {
    width: 48px;
    height: 48px;
    color: #3a3f6a;

    svg {
      width: 100%;
      height: 100%;
    }
  }

  .placeholder-text {
    color: #8b8fa3;
    font-size: 14px;
  }
}

.stream-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.stream-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;

  &.online {
    background: #00c853;
    box-shadow: 0 0 6px #00c853;
  }

  &.offline {
    background: #ff5252;
    box-shadow: 0 0 6px #ff5252;
  }
}

.stream-name {
  font-size: 14px;
  color: #fff;
  font-weight: 500;
}

.stream-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.viewer-count {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #8b8fa3;
  font-size: 12px;
}

.play-btn {
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  background: linear-gradient(135deg, #00d4ff, #7b61ff);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
  transition: transform 0.15s ease;

  &:hover {
    transform: scale(1.1);
  }

  &.playing {
    background: #ff5252;
  }

  &.error {
    background: #ff5252;
    animation: pulse 1s infinite;
  }
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}

.error-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 10;

  .error-text {
    font-size: 12px;
    color: #ff5252;
    text-align: center;
    padding: 0 20px;
  }

  .retry-btn {
    padding: 6px 16px;
    border: none;
    border-radius: 4px;
    background: #00d4ff;
    color: #fff;
    font-size: 12px;
    cursor: pointer;
    transition: background 0.15s ease;

    &:hover {
      background: #00b8e6;
    }
  }
}

.refresh-btn {
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  background: linear-gradient(135deg, #ff9800, #ff5722);
  color: #fff;
  font-size: 16px;
  cursor: pointer;
  transition: transform 0.15s ease;
  display: flex;
  align-items: center;
  justify-content: center;

  &:hover {
    transform: scale(1.1);
  }

  &.refreshing {
    background: linear-gradient(135deg, #ff9800, #ff5722);
    animation: spin 1s linear infinite;
  }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.stream-card.has-error {
  .video-wrapper {
    border: 1px solid rgba(255, 82, 82, 0.5);
  }
}
</style>
