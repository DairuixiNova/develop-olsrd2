<template>
  <div class="video-player" :class="{ playing, error: errorMsg }">
    <video
      ref="videoRef"
      muted
      playsinline
      :style="{ objectFit: fit }"
      @error="onVideoError"
      @playing="onPlaying"
      @waiting="onWaiting"
    ></video>
    <div v-if="!playing && !errorMsg && !isConnecting" class="play-overlay" @click="togglePlay">
      <span class="play-icon">▶</span>
    </div>
    <div class="stream-info">
      <span class="status-indicator" :class="[status, { reconnecting }]"></span>
      <span v-if="retryMessage" class="stream-reconnecting">{{ retryMessage }}</span>
      <span v-else-if="reconnecting" class="stream-reconnecting">检测到流断开，正在重新尝试连接中...</span>
      <span v-else-if="errorMsg" class="stream-error-hint">{{ errorMsg }}</span>
      <span v-else class="stream-name">{{ name }}</span>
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
  webrtcUrl: { type: String, default: '' },
  name: { type: String, default: '' },
  autoplay: { type: Boolean, default: false },
  // 画面填充方式：cover 铺满裁切（宽带大屏默认）/ contain 完整显示（竖屏直播等）
  fit: { type: String, default: 'cover' }
});

const emit = defineEmits(['status-change']);

const videoRef = ref(null);
const playing = ref(false);
const status = ref('offline');
const errorMsg = ref('');
const retryCount = ref(0);
const maxRetries = 2;
const reconnecting = ref(false);  // 重试中状态（用于状态标动画）
const isConnecting = ref(false);  // 正在建立连接中状态
const retryMessage = ref('');     // 重试倒计时消息（优先级高于 reconnecting 提示）
let hls = null;
let flvPlayer = null;
let webrtcPlayer = null;
let countdownInterval = null; // interval for dynamic countdown display
let lagCheckInterval = null;  // interval for live stream lag detection
let loadedMetadataHandler = null;
let attemptId = 0;           // monotonic attempt counter to discard stale handlers
let isDestroying = false;    // prevents onVideoError from interfering with destroy

function initPlayer(isRetry = false) {
  // Increment attemptId: handlers with stale attemptId are discarded
  const myAttempt = ++attemptId;

  if (!isRetry) {
    errorMsg.value = '';
    retryMessage.value = '';
    retryCount.value = 0;
    clearCountdown();
    reconnecting.value = false;
    isConnecting.value = false;
  } else {
    retryMessage.value = '';
    reconnecting.value = true;
  }
  // Note: retryCount is NOT reset when isRetry=true, so attempt numbering stays correct

  if (!videoRef.value || !props.url) return;

  destroyPlayer();

  console.log('[VideoPlayer] initPlayer', {
    url: props.url,
    flvUrl: props.flvUrl,
    flvSupported: flvjs.isSupported(),
    attempt: myAttempt
  });

  // 优先使用 WebRTC（最低延迟），不支持时降级到 HTTP-FLV / HLS
  if (props.webrtcUrl && typeof ZLMRTCClient !== 'undefined') {
    console.log('[VideoPlayer] Using WebRTC player');
    initWebrtcPlayer(myAttempt);
  } else if (props.flvUrl && flvjs.isSupported()) {
    console.log('[VideoPlayer] Using FLV player');
    initFlvPlayer(myAttempt);
  } else if (props.url.includes('.m3u8')) {
    console.log('[VideoPlayer] Using HLS player');
    initHlsPlayer(myAttempt);
  } else {
    // 直接播放
    console.log('[VideoPlayer] Using direct play');
    videoRef.value.src = props.url;
    loadedMetadataHandler = () => {
      if (attemptId !== myAttempt) return; // stale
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

function initFlvPlayer(myAttempt) {
  console.log('[VideoPlayer] initFlvPlayer start', {
    myAttempt,
    retryCount: retryCount.value
  });

  isConnecting.value = true;

  flvPlayer = flvjs.createPlayer({
    type: 'flv',
    url: props.flvUrl
  }, {
    enableWorker: false,
    enableStashBuffer: true,
    stashInitialSize: 128,
    autoCleanupSourceBuffer: true,
    autoCleanupMaxBackwardDuration: 2,
    autoCleanupMinBackwardDuration: 1,
    liveBufferLatencyChasing: true,
    liveBufferLatencyMaxLatency: 1.0,
    liveBufferLatencyMinRemain: 0.5
  });

  flvPlayer.attachMediaElement(videoRef.value);

  flvPlayer.on(flvjs.Events.ERROR, (err) => {
    console.log('[VideoPlayer] FLV ERROR event', {
      err,
      attemptId,
      myAttempt,
      attemptIdMatches: attemptId === myAttempt,
      retryCount: retryCount.value
    });
    if (attemptId !== myAttempt) return;
    isConnecting.value = false;
    console.error('[VideoPlayer] FLV error:', err);
    playing.value = false;
    status.value = 'error';

    if (retryCount.value <= maxRetries) {
      const delay = retryCount.value ? Math.pow(2, retryCount.value) * 1000 : 0;
      const currentAttempt = retryCount.value;
      const delayText = delay === 0 ? '立即' : `${delay / 1000}`;
      const maxWaitRetries = maxRetries;  // 延迟重试次数上限
      // delay=0 时不显示重试次数，否则显示 (currentAttempt/maxWaitRetries)
      retryMessage.value = delay === 0
        ? `播放错误，${delayText}后重试...`
        : `播放错误，${delayText}秒后重试... (${currentAttempt}/${maxWaitRetries})`;
      startCountdown(delay, myAttempt, currentAttempt);
      // Don't emit status-change during retry, otherwise parent will destroy VideoPlayer
    } else {
      retryMessage.value = '';
      errorMsg.value = 'FLV 播放错误: ' + (err.message || JSON.stringify(err)) + ' (重试次数已用完)';
      retryCount.value = 0;
      reconnecting.value = false;
      // 回退到初始状态，销毁播放器
      destroyPlayer();
      playing.value = false;
      status.value = 'offline';
      emit('status-change', 'ended');
    }
  });

  flvPlayer.on(flvjs.Events.LOADING_COMPLETE, () => {
    console.log('[VideoPlayer] FLV LOADING_COMPLETE event', {
      attemptId,
      myAttempt,
      attemptIdMatches: attemptId === myAttempt,
      retryCount: retryCount.value
    });
    if (attemptId !== myAttempt) return;
    isConnecting.value = false;
    console.log('[VideoPlayer] FLV loading complete', {
      myAttempt,
      retryCount: retryCount.value,
      currentAttempt: retryCount.value + 1,
      maxRetries
    });
    playing.value = false;

    if (retryCount.value <= maxRetries) {
      const delay = retryCount.value ? Math.pow(2, retryCount.value) * 1000 : 0;
      const currentAttempt = retryCount.value;
      const delayText = delay === 0 ? '立即' : `${delay / 1000}`;
      const maxWaitRetries = maxRetries;  // 延迟重试次数上限
      // delay=0 时不显示重试次数，否则显示 (currentAttempt/maxWaitRetries)
      errorMsg.value = delay === 0
        ? `RTSP 断开，${delayText}后重连...`
        : `RTSP 断开，${delayText}秒后重连... (${currentAttempt}/${maxWaitRetries})`;
      // Do NOT increment retryCount here; let startCountdown handle it when countdown fires
      startCountdown(delay, myAttempt, currentAttempt);
    } else {
      errorMsg.value = '摄像头已断开，请检查摄像头';
      status.value = 'ended';
      retryCount.value = 0;
      reconnecting.value = false;
      emit('status-change', 'ended');
    }
  });

  flvPlayer.on(flvjs.Events.METADATA_ARRIVED, () => {
    if (attemptId !== myAttempt) return;
    console.log('[VideoPlayer] FLV metadata arrived');
    status.value = 'online';
    reconnecting.value = false;
    isConnecting.value = false;
    retryCount.value = 0;  // 重置重试计数
    emit('status-change', 'online');
    if (props.autoplay) {
      playing.value = true;
      videoRef.value.play().catch((e) => {
        if (attemptId !== myAttempt) return;
        console.log('[VideoPlayer] FLV autoplay failed:', e);
        playing.value = false;
        initPlayer();
      });
    }
  });

  flvPlayer.on(flvjs.Events.MEDIA_INFO, (info) => {
    console.log('[VideoPlayer] FLV media info:', info);
  });

  console.log('[VideoPlayer] Calling flvPlayer.load()');
  flvPlayer.load();

  // 定期检查并修正直播延迟
  clearLagCheck();
  lagCheckInterval = setInterval(() => {
    if (videoRef.value && playing.value && flvPlayer) {
      const buffered = videoRef.value.buffered;
      if (buffered.length > 0) {
        const bufferEnd = buffered.end(buffered.length - 1);
        const videoTime = videoRef.value.currentTime;
        const lag = bufferEnd - videoTime;
        if (lag > 3) {
          console.log('[VideoPlayer] Stream lag detected:', lag.toFixed(1), 's, reinitializing...');
          clearLagCheck();
          destroyPlayer();
          initPlayer();
        }
      }
    }
  }, 15000);
}

// Dynamic countdown: updates errorMsg every second, then calls initPlayer(true)
// delaySeconds must be in milliseconds; remaining is displayed in seconds
function startCountdown(delaySeconds, myAttempt, currentAttempt) {
  console.log('[VideoPlayer] startCountdown called', { delaySeconds, myAttempt, currentAttempt });
  // Guard: reject invalid delay values (but allow 0 for immediate retry)
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
    console.warn('[VideoPlayer] startCountdown skipped: invalid delaySeconds', delaySeconds);
    return;
  }

  clearCountdown();

  // delay=0 means immediate retry
  if (delaySeconds === 0) {
    if (attemptId === myAttempt && retryCount.value < maxRetries) {
      console.log('[VideoPlayer] immediate retry, calling initPlayer(true), retryCount before:', retryCount.value);
      retryCount.value++;
      initPlayer(true);
    }
    return;
  }

  // Convert milliseconds to whole seconds for display
  let remaining = Math.ceil(delaySeconds / 1000);

  // Immediately update message with full delay shown
  updateCountdownMessage(remaining, myAttempt, currentAttempt);

  countdownInterval = setInterval(() => {
    remaining--;
    console.log('[VideoPlayer] countdown tick:', { remaining, attemptId, myAttempt, retryCount: retryCount.value });
    if (remaining <= 0) {
      clearCountdown();
      // Guard: only proceed if this attempt is still current and we haven't exhausted retries
      if (attemptId === myAttempt && retryCount.value <= maxRetries) {
        console.log('[VideoPlayer] countdown expired, calling initPlayer(true), retryCount before:', retryCount.value);
        // Increment retryCount here (NOT in event handlers), so late-arriving events
        // from the previous player can't double-increment
        retryCount.value++;
        initPlayer(true);
      }
    } else {
      updateCountdownMessage(remaining, myAttempt, currentAttempt);
    }
  }, 1000);
}

function updateCountdownMessage(remaining, myAttempt, currentAttempt) {
  if (attemptId !== myAttempt) {
    console.log('[VideoPlayer] updateCountdownMessage skipped: attemptId mismatch', { attemptId, myAttempt });
    return;
  }
  if (!Number.isFinite(remaining)) {
    console.warn('[VideoPlayer] updateCountdownMessage skipped: invalid remaining', remaining);
    return;
  }
  retryMessage.value = `RTSP 断开，${remaining}秒后重连... (${currentAttempt}/${maxRetries})`;
}

function initHlsPlayer(myAttempt) {
  console.log('[VideoPlayer] initHlsPlayer, url:', props.url);

  // Safari 原生 HLS
  if (videoRef.value.canPlayType('application/vnd.apple.mpegurl')) {
    console.log('[VideoPlayer] Using Safari native HLS');
    videoRef.value.src = props.url;
    loadedMetadataHandler = () => {
      if (attemptId !== myAttempt) return;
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
    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: true,
      backBufferLength: 2,
      maxBufferLength: 3,
      maxMaxBufferLength: 5,
      liveSyncDuration: 1,
      liveMaxLatencyDuration: 3
    });
    hls.loadSource(props.url);
    hls.attachMedia(videoRef.value);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (attemptId !== myAttempt) return;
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
      if (attemptId !== myAttempt) return;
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
            destroyPlayer();
            if (retryCount.value < maxRetries) {
              const delay = Math.pow(2, retryCount.value + 1) * 1000;
              const currentAttempt = retryCount.value + 1;
              errorMsg.value = `HLS 播放错误，${delay / 1000}秒后重试... (${currentAttempt}/${maxRetries})`;
              retryCount.value++;
              startCountdown(delay, myAttempt, currentAttempt);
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

function initWebrtcPlayer(myAttempt) {
  const t0 = performance.now();
  const log = (...args) => console.log(`[VideoPlayer][${props.name || 'stream'}] ${(performance.now() - t0).toFixed(0)}ms`, ...args);

  log('initWebrtcPlayer', { url: props.webrtcUrl });

  isConnecting.value = true;
  const videoEl = videoRef.value;
  if (!videoEl) return;

  // 监听 video 元素事件
  const videoEvents = ['loadstart','loadedmetadata','loadeddata','canplay','playing','waiting','stalled','suspend','pause','ended','error'];
  const videoLog = (e) => log(`video.${e.type}`);
  videoEvents.forEach(evt => videoEl.addEventListener(evt, videoLog, { once: false }));
  // 清理函数（destroyPlayer 调用）
  const cleanupVideoLog = () => videoEvents.forEach(evt => videoEl.removeEventListener(evt, videoLog));

  // 跟踪 ICECandidate 收集
  let iceGatherStart = 0;
  let iceCandidates = 0;

  webrtcPlayer = new ZLMRTCClient.Endpoint({
    element: videoEl,
    debug: true,
    zlmsdpUrl: props.webrtcUrl,
    useCamera: false,
    audioEnable: false,
    videoEnable: true,
    recvOnly: true,
    simulcast: false,
    usedatachannel: false,
    rtcConfiguration: { iceCandidatePoolSize: 0, iceTransportPolicy: 'all' }
  });

  // 挂接 PC 原生事件获取详细调试信息
  const pc = webrtcPlayer.pc;
  if (pc) {
    pc.addEventListener('icecandidate', (e) => {
      if (!iceGatherStart) iceGatherStart = performance.now();
      if (e.candidate) {
        iceCandidates++;
        log(`ICE candidate #${iceCandidates} ${e.candidate.type}/${e.candidate.protocol} ${e.candidate.address || '(end)'}`);
      } else {
        log(`ICE gathering complete (${iceCandidates} candidates, ${(performance.now() - iceGatherStart).toFixed(0)}ms)`);
      }
    });
    pc.addEventListener('iceconnectionstatechange', () => log(`ICE state: ${pc.iceConnectionState}`));
    pc.addEventListener('connectionstatechange', () => log(`Connection state: ${pc.connectionState}`));
    pc.addEventListener('icegatheringstatechange', () => log(`ICE gathering: ${pc.iceGatheringState}`));
    pc.addEventListener('signalingstatechange', () => log(`Signaling: ${pc.signalingState}`));
    pc.addEventListener('track', (e) => {
      const t = e.track;
      log(`Track: kind=${t.kind} id=${t.id} readyState=${t.readyState}`);
      if (t.kind === 'video' && e.streams?.[0]) {
        setTimeout(() => {
          const st = e.streams[0];
          const vt = st.getVideoTracks()[0];
          if (vt) {
            log(`VideoTrack: enabled=${vt.enabled} muted=${vt.muted} readyState=${vt.readyState}`);
            const settings = vt.getSettings ? vt.getSettings() : null;
            if (settings) log(`VideoTrack.settings: ${JSON.stringify(settings)}`);
          }
        }, 500);
      }
    });
  }

  webrtcPlayer.on(ZLMRTCClient.Events.WEBRTC_ON_REMOTE_STREAMS, () => {
    log(`Remote stream arrived (${(performance.now() - t0).toFixed(0)}ms total)`);
    if (attemptId !== myAttempt) return;
    isConnecting.value = false;
    retryCount.value = 0;
    playing.value = true;

    // 最小化播放缓冲，加速首帧渲染 (Chrome)
    try {
      const pc = webrtcPlayer && webrtcPlayer.pc;
      const receivers = pc ? pc.getReceivers() : [];
      for (const r of receivers) {
        if (r.track.kind !== 'video') continue;
        try { r.playoutDelayHint = 0.05; } catch {}
        try { r.jitterBufferTarget = 0.05; } catch {}
        log(`Receiver: jitterBuffer=${r.jitterBufferTarget} playoutDelay=${r.playoutDelayHint}`);
      }
    } catch {}

    if (videoRef.value) {
      videoRef.value.play().then(() => {
        log('play() resolved');
        const onFirstFrame = () => {
          if (attemptId !== myAttempt) return;
          const dt = (performance.now() - t0).toFixed(0);
          status.value = 'online';
          reconnecting.value = false;
          emit('status-change', 'online');
          log(`FIRST FRAME RENDERED at ${dt}ms`);
          videoRef.value.removeEventListener('timeupdate', onFirstFrame);
          // 首帧后开始定期统计
          startStatsLogging();
        };
        videoRef.value.addEventListener('timeupdate', onFirstFrame, { once: false });
        // 兜底：3s 后还没首帧也报 online，并输出详细诊断
        setTimeout(async () => {
          if (attemptId === myAttempt && status.value !== 'online') {
            log('WARN: 3s timeout, no first frame yet!');
            log(`  video.readyState=${videoRef.value?.readyState} video.paused=${videoRef.value?.paused} video.networkState=${videoRef.value?.networkState}`);
            log(`  video.srcObject=${videoRef.value?.srcObject ? 'set' : 'null'}`);
            // 获取 RTP 收包统计
            try {
              const pc = webrtcPlayer && webrtcPlayer.pc;
              const stats = pc ? await pc.getStats() : null;
              if (stats) {
                stats.forEach(r => {
                  if (r.type === 'inbound-rtp' && r.kind === 'video') {
                    log(`  RTP stats: packetsReceived=${r.packetsReceived} packetsLost=${r.packetsLost} framesReceived=${r.framesReceived} framesDecoded=${r.framesDecoded} bytesReceived=${r.bytesReceived} jitter=${r.jitter?.toFixed(4)} nackCount=${r.nackCount} pliCount=${r.pliCount} firCount=${r.firCount}`);
                    log(`  RTP codec: mimeType=${r.mimeType} codecId=${r.codecId}`);
                  }
                  if (r.type === 'remote-inbound-rtp' && r.kind === 'video') {
                    log(`  Remote RTP: packetsSent=${r.packetsSent} roundTripTime=${r.roundTripTime}`);
                  }
                  if (r.type === 'candidate-pair' && r.state === 'succeeded') {
                    log(`  ICE pair: local=${r.localCandidateType} remote=${r.remoteCandidateType} rtt=${r.currentRoundTripTime?.toFixed(3)}s`);
                  }
                  if (r.type === 'track' && r.kind === 'video') {
                    log(`  Track stats: detached=${r.detached} ended=${r.ended} totalFrames=${r.framesReceived} frameWidth=${r.frameWidth} frameHeight=${r.frameHeight} framesPerSecond=${r.framesPerSecond}`);
                  }
                });
              }
            } catch (e) { log('  stats error:', e.message); }
            status.value = 'online';
            reconnecting.value = false;
            emit('status-change', 'online');
          }
        }, 3000);
      }).catch((e) => {
        if (attemptId !== myAttempt) return;
        log('play() rejected:', e.name, e.message);
      });
    }
  });

  webrtcPlayer.on(ZLMRTCClient.Events.WEBRTC_ICE_CANDIDATE_ERROR, (e) => {
    console.log('[VideoPlayer] WebRTC ICE error:', e);
    if (attemptId !== myAttempt) return;
    handleWebrtcError('ICE 连接失败', myAttempt);
  });

  webrtcPlayer.on(ZLMRTCClient.Events.WEBRTC_OFFER_ANWSER_EXCHANGE_FAILED, (e) => {
    console.log('[VideoPlayer] WebRTC offer/answer failed:', e);
    if (attemptId !== myAttempt) return;
    handleWebrtcError('信令交换失败', myAttempt);
  });

  webrtcPlayer.on(ZLMRTCClient.Events.WEBRTC_ON_CONNECTION_STATE_CHANGE, (state) => {
    console.log('[VideoPlayer] WebRTC state:', state);
    if (attemptId !== myAttempt) return;
    if (state === 'connected') {
      reconnecting.value = false;
    } else if (state === 'failed') {
      handleWebrtcError('连接断开(failed)', myAttempt);
    } else if (state === 'disconnected') {
      handleWebrtcError('连接断开(disconnected)', myAttempt);
    }
  });
}

function handleWebrtcError(reason, myAttempt) {
  console.log('[VideoPlayer] handleWebrtcError', { reason, myAttempt, retryCount: retryCount.value });
  if (attemptId !== myAttempt) return;
  isConnecting.value = false;
  playing.value = false;
  status.value = 'error';

  if (retryCount.value <= maxRetries) {
    const delay = retryCount.value ? Math.pow(2, retryCount.value) * 1000 : 0;
    const currentAttempt = retryCount.value;
    const delayText = delay === 0 ? '立即' : `${delay / 1000}`;
    retryMessage.value = delay === 0
      ? `${reason}，${delayText}后重试...`
      : `${reason}，${delayText}秒后重试... (${currentAttempt}/${maxRetries})`;
    startCountdown(delay, myAttempt, currentAttempt);
  } else {
    retryMessage.value = '';
    errorMsg.value = `${reason} (重试次数已用完)`;
    retryCount.value = 0;
    reconnecting.value = false;
    destroyPlayer();
    status.value = 'offline';
    emit('status-change', 'ended');
  }
}

function clearCountdown() {
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  retryMessage.value = '';
}

function clearLagCheck() {
  if (lagCheckInterval) {
    clearInterval(lagCheckInterval);
    lagCheckInterval = null;
  }
}

function destroyPlayer() {
  isDestroying = true;
  clearCountdown();
  clearLagCheck();

  // 先重置 video 元素状态
  if (videoRef.value) {
    videoRef.value.pause();
    videoRef.value.srcObject = null;  // 清理 WebRTC MediaStream
    videoRef.value.removeAttribute('src');
    videoRef.value.load();  // 强制重置 MediaSource
    if (loadedMetadataHandler) {
      videoRef.value.removeEventListener('loadedmetadata', loadedMetadataHandler);
      loadedMetadataHandler = null;
    }
  }

  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (flvPlayer) {
    flvPlayer.destroy();
    flvPlayer = null;
  }
  if (webrtcPlayer) {
    try { webrtcPlayer.close(); } catch {}
    webrtcPlayer = null;
  }

  isDestroying = false;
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
  // Guard: ignore video errors during player destroy/retry (may fire from src='')
  if (isDestroying) return;
  if (videoRef.value?.error) {
    const err = videoRef.value.error;
    playing.value = false;
    status.value = 'error';

    if (retryCount.value < maxRetries) {
      const delay = Math.pow(2, retryCount.value + 1) * 1000;
      const currentAttempt = retryCount.value + 1;
      if (err.code === 4 || err.code === 2) {
        errorMsg.value = '无法解码视频流（可能是 H265 不支持），' + delay / 1000 + '秒后重试... (' + currentAttempt + '/' + maxRetries + ')';
      } else {
        errorMsg.value = `视频播放错误，${delay / 1000}秒后重试... (${currentAttempt}/${maxRetries})`;
      }
      retryCount.value++;
      startCountdown(delay, attemptId, currentAttempt);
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

let pageHidden = false;

function onVisibilityChange() {
  pageHidden = document.hidden;
  if (pageHidden) {
    // 页面隐藏时暂停所有定时器，避免 Chrome 任务栏标红告警
    clearCountdown();
    clearLagCheck();
  } else if (playing.value && !flvPlayer && !hls) {
    // WebRTC：恢复播放（连接一直活着）
    if (webrtcPlayer && videoRef.value) {
      videoRef.value.play().catch(() => {});
    }
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (props.url) {
    initPlayer();
  }
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  destroyPlayer();
});

onActivated(() => {
  if (!props.url) return;

  // WebRTC：连接是活的，不需要重建，直接恢复播放
  if (webrtcPlayer) {
    const pc = webrtcPlayer.pc;
    const alive = pc && (pc.connectionState === 'connected' || pc.connectionState === 'connecting');
    if (alive) {
      console.log('[VideoPlayer] onActivated: WebRTC alive, resuming');
      if (videoRef.value) videoRef.value.play().catch(() => {});
      return;
    }
    console.log('[VideoPlayer] onActivated: WebRTC dead, reinit');
    destroyPlayer();
    initPlayer();
    return;
  }

  // FLV / HLS：重建以清除累积缓冲延迟
  if (flvPlayer || hls) {
    if (videoRef.value && playing.value) {
      console.log('[VideoPlayer] onActivated: reinit for low latency');
      destroyPlayer();
      initPlayer();
    }
    return;
  }

  // 无播放器实例
  initPlayer();
});

defineExpose({ play, pause, retry, status, isConnecting, reconnecting, videoEl: videoRef });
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
  z-index: 10;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 12px;
  background: linear-gradient(rgba(0, 0, 0, 0.7), transparent);

  .error-text {
    font-size: 12px;
    color: #ff9800;
    text-align: center;
    padding: 0 20px;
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

  &.ended {
    background: #ff9800;
    box-shadow: 0 0 6px #ff9800;
  }

  &.reconnecting {
    background: #ffc107;
    box-shadow: 0 0 6px #ffc107;
    animation: pulse 1s infinite;
  }
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}

.stream-name {
  font-size: 12px;
  color: #fff;
}

.stream-error-hint {
  font-size: 12px;
  color: #ff9800;
}

.stream-reconnecting {
  font-size: 12px;
  color: #ffc107;
}
</style>
