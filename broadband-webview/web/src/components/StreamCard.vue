<template>
  <div class="stream-card dashboard-card" :class="{ 'has-error': hasError }" @click="handleCardClick">
    <div class="video-wrapper">
      <VideoPlayer
        v-if="playing && (stream.flvUrl || stream.hlsUrl || stream.webrtcUrl)"
        ref="videoPlayerRef"
        :url="stream.hlsUrl"
        :flvUrl="stream.flvUrl"
        :webrtcUrl="stream.webrtcUrl"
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
        <span v-if="refreshing || isRefreshingByAll" class="connecting-hint">正在尝试建立连接...</span>
        <span v-if="streamEndedHint && !refreshing && !isRefreshingByAll" class="stream-ended-hint">{{ streamEndedHint }}</span>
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
          :class="{ refreshing: refreshing || isReconnecting || isRefreshingAll, reconnecting: isReconnecting }"
          @click.stop="handleRefresh"
          :disabled="refreshing || isReconnecting || retryLock || isRefreshingAll"
        >
          ↻
        </button>
        <button v-if="stream.online" class="play-btn" :class="{ playing, error: hasError }">
          {{ playing ? '⏸' : '▶' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, inject, watch } from 'vue';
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
const refreshAll = inject('refreshAll', ref(false));
const refreshingStreams = inject('refreshingStreams', ref(new Set()));  // 正在被刷新的流 ID 集合
const refreshFailures = inject('refreshFailures', ref(new Map()));  // 流ID -> 刷新失败的错误信息

const videoPlayerRef = ref(null);
const hasError = ref(false);
const errorMessage = ref('');
const refreshing = ref(false);
const streamEndedHint = ref('');
const isReconnecting = ref(false);
const retryLock = ref(false);
let retryLockTimer = null;
const userPaused = ref(false);  // 用户是否主动暂停

// 是否处于刷新全部的状态（refreshAll为true时表示正在刷新全部，保持旋转）
const isRefreshingAll = ref(false);
// 是否正在被刷新全部功能刷新（用于显示"正在尝试建立连接..."）
const isRefreshingByAll = ref(false);

// 监听 VideoPlayer 的重连状态（用于重试按钮旋转）
watch(videoPlayerRef, (player) => {
  if (player) {
    watch(() => player.isConnecting, (val) => {
      isReconnecting.value = val;
    }, { immediate: true });
  }
});

// 监听刷新全部状态
watch(refreshAll, (val) => {
  isRefreshingAll.value = val;
});

// 监听正在被刷新的流
watch(() => refreshingStreams.value.has(props.stream.id), (val) => {
  isRefreshingByAll.value = val;
});

// 监听刷新失败的错误信息
watch(refreshFailures, (map) => {
  const errorMsg = map.get(props.stream.id);
  if (errorMsg) {
    streamEndedHint.value = errorMsg;
  }
}, { deep: true });

// isReconnecting 变为 false 时清除重试锁
watch(isReconnecting, (val) => {
  if (!val) {
    if (retryLockTimer) {
      clearTimeout(retryLockTimer);
      retryLockTimer = null;
    }
    retryLock.value = false;
  }
});

function onStatusChange(status) {
  if (status === 'error') {
    hasError.value = true;
    errorMessage.value = '视频播放错误';
    // 非主动暂停，不应自动恢复
    userPaused.value = false;
    emit('play-stopped', props.stream.id);
  } else if (status === 'ended') {
    // 流正常结束/重连耗尽 → 不显示红色错误框，自动跳转暂停状态
    hasError.value = false;
    errorMessage.value = '';
    streamEndedHint.value = '摄像头已断开，请检查摄像头';
    // 非主动暂停，流恢复时应自动播放
    userPaused.value = false;
    emit('play-stopped', props.stream.id);
  } else if (status === 'online') {
    hasError.value = false;
    errorMessage.value = '';
    streamEndedHint.value = '';
    // 非主动暂停，且流在线且有播放地址时，自动恢复播放
    if (props.playing && !userPaused.value && props.stream.online && (props.stream.flvUrl || props.stream.hlsUrl)) {
      emit('play-started', props.stream.id);
    }
  }
}

function handleRetry() {
  videoPlayerRef.value?.retry();
  hasError.value = false;
  errorMessage.value = '';
  streamEndedHint.value = '';
}

function handleCardClick() {
  if (!props.stream.online) {
    handleRefresh();
  } else {
    // 用户点击时，如果当前在播放则标记为主动暂停，否则标记为取消暂停
    if (props.playing) {
      userPaused.value = true;
    } else {
      userPaused.value = false;
    }
    emit('toggle-play');
  }
}

async function handleRefresh() {
  if (refreshing.value || props.stream.online || retryLock.value) return;

  retryLock.value = true;
  retryLockTimer = setTimeout(() => {
    retryLock.value = false;
    retryLockTimer = null;
  }, 10000);

  try {
    refreshing.value = true;
    const res = await axios.post(`${apiPrefix}/stream/${props.stream.id}/start`, null, {
      timeout: 10000  // 10秒超时，等待后端处理
    });
    if (res.data.success) {
      ElMessage.success(`"${props.stream.name}" 刷新成功`);
      // 刷新成功后自动开始播放
      if (!props.playing) {
        emit('play-started', props.stream.id);
      }
    } else {
      ElMessage.error(res.data.error || '刷新失败');
      // 翻译错误消息
      let errorHint = res.data.error || '刷新失败';
      if (errorHint.toLowerCase().includes('timeout')) {
        errorHint = '连接超时，请检查网络是否可达或摄像头是否正常响应';
      }
      streamEndedHint.value = errorHint;
    }
  } catch (e) {
    // 翻译 axios 超时错误
    if (e.code === 'ECONNABORTED' || e.message.toLowerCase().includes('timeout')) {
      ElMessage.error('请求超时，请检查网络或摄像头是否可达');
      streamEndedHint.value = '请求超时，请检查网络或摄像头是否可达';
    } else {
      ElMessage.error(`刷新失败: ${e.message}`);
      let errorHint = e.message || '刷新失败，请检查摄像头是否可达';
      if (errorHint.toLowerCase().includes('timeout')) {
        errorHint = '连接超时，请检查网络是否可达或摄像头是否正常响应';
      }
      streamEndedHint.value = errorHint;
    }
  } finally {
    refreshing.value = false;
    // API返回后清除锁，但如果VideoPlayer正在重连会由watch isReconnecting再次加锁
    if (retryLockTimer) {
      clearTimeout(retryLockTimer);
      retryLockTimer = null;
    }
    retryLock.value = false;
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

  .stream-ended-hint {
    color: #ff9800;
    font-size: 12px;
    text-align: center;
    padding: 0 20px;
    max-width: 340px;
  }

  .connecting-hint {
    color: #ff9800;
    font-size: 12px;
    text-align: center;
    padding: 0 20px;
    max-width: 340px;
    animation: pulse 1.5s ease-in-out infinite;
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

  &.reconnecting {
    background: linear-gradient(135deg, #ff9800, #ff5722);
    animation: spin 1s linear infinite;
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

  &.refreshing,
  &.reconnecting {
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
