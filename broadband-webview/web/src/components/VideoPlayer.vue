<template>
  <div class="video-player" :class="{ playing, error: errorMsg }">
    <video
      ref="videoRef"
      muted
      playsinline
      @error="onVideoError"
      @playing="onPlaying"
      @waiting="onWaiting"
    ></video>
    <div v-if="!playing && !errorMsg" class="play-overlay" @click="togglePlay">
      <span class="play-icon">▶</span>
    </div>
    <div v-if="errorMsg" class="error-overlay">
      <span class="error-text">{{ errorMsg }}</span>
    </div>
    <div class="stream-info">
      <span class="status-indicator" :class="status"></span>
      <span class="stream-name">{{ name }}</span>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, onUnmounted, onActivated } from 'vue';
import Hls from 'hls.js';
import flvjs from 'flv.js';

const props = defineProps({
  url: { type: String, required: true },
  flvUrl: { type: String, default: '' },
  name: { type: String, default: '' },
  autoplay: { type: Boolean, default: false }
});

const emit = defineEmits(['status-change']);

const videoRef = ref(null);
const playing = ref(false);
const status = ref('offline');
const errorMsg = ref('');
const retryCount = ref(0);
const maxRetries = 3;
let hls = null;
let flvPlayer = null;
let retryTimeout = null;
let loadedMetadataHandler = null;

function initPlayer() {
  if (!videoRef.value || !props.url) return;

  errorMsg.value = '';
  destroyPlayer();
  retryCount.value = 0;

  console.log('[VideoPlayer] initPlayer', {
    url: props.url,
    flvUrl: props.flvUrl,
    flvSupported: flvjs.isSupported()
  });

  // 优先使用HTTP-FLV（延迟更低），不支持时回退到HLS
  if (props.flvUrl && flvjs.isSupported()) {
    console.log('[VideoPlayer] Using FLV player');
    initFlvPlayer();
  } else if (props.url.includes('.m3u8')) {
    console.log('[VideoPlayer] Using HLS player');
    initHlsPlayer();
  } else {
    // 直接播放
    console.log('[VideoPlayer] Using direct play');
    videoRef.value.src = props.url;
    loadedMetadataHandler = () => {
      status.value = 'online';
      emit('status-change', 'online');
      if (props.autoplay) {
        playing.value = true;
        videoRef.value.play().catch(() => {
          playing.value = false;
        });
      }
    };
    videoRef.value.addEventListener('loadedmetadata', loadedMetadataHandler);
  }
}

function initFlvPlayer() {
  console.log('[VideoPlayer] Creating FLV player with URL:', props.flvUrl);

  flvPlayer = flvjs.createPlayer({
    type: 'flv',
    url: props.flvUrl
  }, {
    enableWorker: false,
    enableStashBuffer: false,
    stashInitialSize: 128,
    autoCleanupSourceBuffer: true,
    autoCleanupMaxBackwardDuration: 2,
    autoCleanupMinBackwardDuration: 1
  });

  flvPlayer.attachMediaElement(videoRef.value);

  flvPlayer.on(flvjs.Events.ERROR, (err) => {
    console.error('[VideoPlayer] FLV error:', err);
    playing.value = false;
    status.value = 'error';

    if (retryCount.value < maxRetries) {
      const delay = Math.pow(2, retryCount.value) * 1000;
      errorMsg.value = `播放错误，${delay / 1000}秒后重试... (${retryCount.value + 1}/${maxRetries})`;
      retryCount.value++;
      retryTimeout = setTimeout(() => {
        initPlayer();
      }, delay);
    } else {
      errorMsg.value = 'FLV 播放错误: ' + (err.message || JSON.stringify(err)) + ' (重试次数已用完)';
      retryCount.value = 0;
    }
    emit('status-change', 'error');
  });

  flvPlayer.on(flvjs.Events.LOADING_COMPLETE, () => {
    console.log('[VideoPlayer] FLV loading complete');
    playing.value = false;
    errorMsg.value = '流播放结束';
  });

  flvPlayer.on(flvjs.Events.METADATA_ARRIVED, () => {
    console.log('[VideoPlayer] FLV metadata arrived');
    status.value = 'online';
    emit('status-change', 'online');
    // FLV 模式下 autoplay 需要手动触发
    // StreamCard 传 autoplay=true 意味着外部 playing=true，应该播放
    if (props.autoplay) {
      // 先设置 playing.value，避免 UI 状态不一致
      playing.value = true;
      videoRef.value.play().catch((e) => {
        console.log('[VideoPlayer] FLV autoplay failed:', e);
        playing.value = false;
        // autoplay 失败，可能是流有问题，尝试重新初始化
        initPlayer();
      });
    }
  });

  flvPlayer.on(flvjs.Events.MEDIA_INFO, (info) => {
    console.log('[VideoPlayer] FLV media info:', info);
  });

  console.log('[VideoPlayer] Calling flvPlayer.load()');
  flvPlayer.load();
}

function initHlsPlayer() {
  console.log('[VideoPlayer] initHlsPlayer, url:', props.url);

  // Safari 原生 HLS
  if (videoRef.value.canPlayType('application/vnd.apple.mpegurl')) {
    console.log('[VideoPlayer] Using Safari native HLS');
    videoRef.value.src = props.url;
    loadedMetadataHandler = () => {
      status.value = 'online';
      emit('status-change', 'online');
      if (props.autoplay) {
        playing.value = true;
        videoRef.value.play().catch(() => {
          playing.value = false;
        });
      }
    };
    videoRef.value.addEventListener('loadedmetadata', loadedMetadataHandler);
  } else if (Hls.isSupported()) {
    console.log('[VideoPlayer] Using HLS.js');
    // Chrome/Edge 使用 HLS.js 低延迟模式
    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: true,
      backBufferLength: 3,
      maxBufferLength: 5,
      maxMaxBufferLength: 10
    });
    hls.loadSource(props.url);
    hls.attachMedia(videoRef.value);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      console.log('[VideoPlayer] HLS manifest parsed');
      status.value = 'online';
      emit('status-change', 'online');
      if (props.autoplay) {
        playing.value = true;
        videoRef.value.play().catch(() => {
          playing.value = false;
        });
      }
    });
    hls.on(Hls.Events.ERROR, (event, data) => {
      console.error('[VideoPlayer] HLS error:', data);
      if (data.fatal) {
        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            errorMsg.value = '网络错误，正在重试...';
            hls.startLoad();
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
            errorMsg.value = '媒体错误，正在恢复...';
            hls.recoverMediaError();
            break;
          default:
            // 致命错误，尝试重连
            destroyPlayer();
            if (retryCount.value < maxRetries) {
              const delay = Math.pow(2, retryCount.value) * 1000;
              errorMsg.value = `HLS 播放错误，${delay / 1000}秒后重试... (${retryCount.value + 1}/${maxRetries})`;
              retryCount.value++;
              retryTimeout = setTimeout(() => {
                initPlayer();
              }, delay);
            } else {
              errorMsg.value = 'HLS 播放错误: ' + (data.details || '未知错误') + ' (重试次数已用完)';
              retryCount.value = 0;
            }
            emit('status-change', 'error');
            break;
        }
      }
    });
  } else {
    errorMsg.value = '浏览器不支持 HLS 播放';
  }
}

function destroyPlayer() {
  if (retryTimeout) {
    clearTimeout(retryTimeout);
    retryTimeout = null;
  }
  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (flvPlayer) {
    flvPlayer.destroy();
    flvPlayer = null;
  }
  if (videoRef.value) {
    if (loadedMetadataHandler) {
      videoRef.value.removeEventListener('loadedmetadata', loadedMetadataHandler);
      loadedMetadataHandler = null;
    }
    videoRef.value.src = '';
  }
}

function retry() {
  retryCount.value = 0;
  initPlayer();
}

function togglePlay() {
  if (playing.value) {
    pause();
  } else {
    play();
  }
}

function play() {
  if (videoRef.value && status.value === 'online') {
    playing.value = true;
    videoRef.value.play().catch(() => {});
  }
}

function pause() {
  if (videoRef.value) {
    playing.value = false;
    videoRef.value.pause();
  }
}

function onPlaying() {
  playing.value = true;
  errorMsg.value = '';
}

function onWaiting() {
  // 正在缓冲
}

function onVideoError() {
  if (videoRef.value?.error) {
    const err = videoRef.value.error;
    playing.value = false;
    status.value = 'error';

    if (retryCount.value < maxRetries) {
      const delay = Math.pow(2, retryCount.value) * 1000;
      if (err.code === 4 || err.code === 2) {
        errorMsg.value = '无法解码视频流（可能是 H265 不支持），' + delay / 1000 + '秒后重试...';
      } else {
        errorMsg.value = `视频播放错误，${delay / 1000}秒后重试... (${retryCount.value + 1}/${maxRetries})`;
      }
      retryCount.value++;
      retryTimeout = setTimeout(() => {
        initPlayer();
      }, delay);
    } else {
      if (err.code === 4 || err.code === 2) {
        errorMsg.value = '无法解码视频流（可能是 H265 不支持）';
      } else {
        errorMsg.value = '视频播放错误: ' + (err.message || '未知错误') + ' (重试次数已用完)';
      }
      retryCount.value = 0;
    }
  }
  emit('status-change', 'error');
}

watch(() => props.url, () => {
  initPlayer();
});

onMounted(() => {
  if (props.url) {
    initPlayer();
  }
});

onUnmounted(() => {
  destroyPlayer();
});

onActivated(() => {
  // KeepAlive 缓存后重新激活时，尝试恢复播放
  if (props.url) {
    // 如果播放器已存在且之前在播放，直接重新初始化以避免累积缓冲导致的延时
    if (flvPlayer || hls) {
      console.log('[VideoPlayer] onActivated: player exists, checking if need reinit');
      if (videoRef.value && playing.value) {
        // 原本在播放时，切换回来直接重新初始化，从最新内容开始
        console.log('[VideoPlayer] onActivated: was playing, reinitializing for low latency');
        destroyPlayer();
        initPlayer();
      }
    } else {
      // 没有播放器实例，重新初始化
      initPlayer();
    }
  }
});

defineExpose({ play, pause, retry, status });
</script>

<style scoped lang="scss">
.video-player {
  position: relative;
  width: 100%;
  height: 100%;
  background: #000;
  border-radius: 8px;
  overflow: hidden;

  video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  &.playing .play-overlay,
  &.error .play-overlay {
    opacity: 0;
    pointer-events: none;
  }
}

.play-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
  cursor: pointer;
  transition: opacity 0.3s;

  .play-icon {
    width: 60px;
    height: 60px;
    line-height: 60px;
    text-align: center;
    background: rgba(0, 212, 255, 0.8);
    border-radius: 50%;
    font-size: 24px;
    color: #fff;
  }
}

.error-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.7);

  .error-text {
    font-size: 12px;
    color: #ff5252;
    text-align: center;
    padding: 20px;
  }
}

.stream-info {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 8px 12px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.8));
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

  &.offline, &.error {
    background: #ff5252;
    box-shadow: 0 0 6px #ff5252;
  }
}

.stream-name {
  font-size: 12px;
  color: #fff;
}
</style>
