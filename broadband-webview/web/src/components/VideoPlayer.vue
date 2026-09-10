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
import { sanitizeWebrtcAnswerSdp } from './webrtcSdp.js';

/**
 * 会话级「WebRTC 在本浏览器不可用」缓存（模块作用域，同页面所有实例共享）。
 * 现场直播页每张卡片、每次离屏抽帧都会新建一个 VideoPlayer 实例；若不缓存，
 * 每个实例都要先花 webrtcTimeoutMs 等 WebRTC 超时才开始降级（5 张卡片 ≈ 25s）。
 * 首次 WebRTC 失败即置位，后续实例直接从 FLV 起步；WebRTC 真正出流后清除。
 */
const WEBRTC_UNAVAILABLE_TTL_MS = 10 * 60 * 1000;
let webrtcUnavailableUntil = 0;
function markWebrtcUnavailable() {
  webrtcUnavailableUntil = Date.now() + WEBRTC_UNAVAILABLE_TTL_MS;
}
function clearWebrtcUnavailable() {
  webrtcUnavailableUntil = 0;
}
function isWebrtcUnavailable() {
  return Date.now() < webrtcUnavailableUntil;
}

const props = defineProps({
  url: { type: String, required: true },
  flvUrl: { type: String, default: '' },
  webrtcUrl: { type: String, default: '' },
  name: { type: String, default: '' },
  autoplay: { type: Boolean, default: false },
  // 画面填充方式：cover 铺满裁切（宽带大屏默认）/ contain 完整显示（竖屏直播等）
  fit: { type: String, default: 'cover' },
  // 自动周期重连（秒）：>0 时播放中每 N 秒静默重建会话，消除长时间观看累积的延迟。
  // 默认 0 = 关闭（宽带页不受影响）；现场直播页传 600。
  autoRefreshSec: { type: Number, default: 0 },
  // WebRTC 建连看门狗（毫秒）：起播后该时间内未收到远端媒体即判定 WebRTC 失败，
  // 立即降级到下一协议（FLV/HLS）。0 = 关闭看门狗。默认 5000。
  webrtcTimeoutMs: { type: Number, default: 5000 },
  // 协议偏好：把指定协议（'webrtc' | 'flv' | 'hls' | 'direct'）提到降级链最前。
  // 现场直播页的离屏抽帧传 'flv'，不让每张卡片都为 WebRTC 握手白等看门狗超时。
  preferProtocol: { type: String, default: '' }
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
let autoRefreshTimer = null;  // timer for periodic auto reconnect (autoRefreshSec)
let loadedMetadataHandler = null;
let attemptId = 0;           // monotonic attempt counter to discard stale handlers
let isDestroying = false;    // prevents onVideoError from interfering with destroy
let protocolIdx = 0;         // 当前协议在 protocolList 中的下标（webrtc→flv→hls→direct）
let protocolStartTs = 0;     // 首协议开始时间戳（仅用于日志诊断）
let chainRounds = 0;         // 降级链已完整走完的轮数（防同一会话内无限换协议）
const MAX_CHAIN_ROUNDS = 2;
let webrtcWatchdog = null;   // WebRTC 建连看门狗定时器

/**
 * 重连风暴保护（同一次会话内滑动窗口计数）。
 *
 * 背景：FLV 元数据到达后会把 retryCount 归零，若「能收到元数据、但随即解码失败」
 * （典型场景：离屏抽帧容器浏览器不解码），就会形成
 *   元数据 → retryCount=0 → 报错 → 延迟 0 立即重连 → destroyPlayer 中断旧请求
 *   → 再拉一条新连接 → 元数据又到 …
 * 的无上限紧密循环。实测每秒可发起 45 次 FLV 拉流，每次都在服务端留下一条
 * 未释放的连接，最终吃满 Windows 仅 16384 个动态端口并让整个平台报 ENOBUFS。
 *
 * 这里用「30 秒内最多重建 N 次」替代单纯的重试计数：正常抖动足够用，
 * 紧密循环会被立刻掐断并转入协议降级。
 */
const RETRY_WINDOW_MS = 30000;
const MAX_RETRY_IN_WINDOW = 6;
let retryStamps = [];

function allowRetry() {
  const now = Date.now();
  retryStamps = retryStamps.filter((t) => now - t < RETRY_WINDOW_MS);
  if (retryStamps.length >= MAX_RETRY_IN_WINDOW) {
    console.warn('[VideoPlayer] 30s 内重连次数已达上限 %d，判定为循环并停止重连', MAX_RETRY_IN_WINDOW);
    return false;
  }
  retryStamps.push(now);
  return true;
}

/** 仅「全新会话」时清空重连窗口；健康播放时由追帧检查顺带清空 */
function resetRetryWindow() {
  retryStamps = [];
}
let webrtcMediaReady = false;// 本次 WebRTC 会话是否已拿到远端媒体（区分「从未连上」与「播放中掉线」）
const lagSec = ref(0);       // 当前播放延迟（秒，仅 FLV 可测；WebRTC/HLS 恒为 0）
const protoName = ref('');   // 当前使用协议：webrtc | flv | hls | direct（诊断用）

/**
 * 可用协议降级链：WebRTC（最低延迟）→ HTTP-FLV → HLS → 直连。
 * 与 initPlayer 的选择顺序一致；失败耗尽后按此顺序降级（advanceProtocol）。
 *  - WebRTC 在本浏览器已被判定不可用（本会话内）时不再排入链首；
 *  - preferProtocol 可把指定协议提到最前（现场直播抽帧传 'flv'）。
 */
function getProtocolList() {
  const list = [];
  if (props.webrtcUrl && typeof ZLMRTCClient !== 'undefined' && !isWebrtcUnavailable()) {
    list.push('webrtc');
  }
  if (props.flvUrl && flvjs.isSupported()) list.push('flv');
  if (props.url.includes('.m3u8')) list.push('hls');
  if (props.url && !props.url.includes('.m3u8')) list.push('direct');
  if (props.preferProtocol) {
    const i = list.indexOf(props.preferProtocol);
    if (i > 0) list.unshift(list.splice(i, 1)[0]);
  }
  return list;
}

/**
 * 当前协议重试耗尽 → 降级到下一协议并立即重建。
 * 返回 true 表示已降级（调用方应直接 return，不再走自身的终止 UI）；
 * 返回 false 表示无可降级，调用方按原逻辑终止。
 *
 * 注意：这里**不再**用「累计 60s 总超时」作为闸门。WebRTC 单次失败约需 15s
 * （ZLM 侧 timeoutSec=15，浏览器侧 ICE 超时同量级），4 次重试叠加必然越过 60s，
 * 于是降级链会在真正尝试 FLV/HLS 之前被整体关死——这正是「现场直播加载不出
 * 画面」的直接原因：日志统计 14 次 WebRTC 请求 / 0 次 .live.flv 请求。
 */
function advanceProtocol() {
  const list = getProtocolList();
  // 按「当前正在用的协议名」定位，而不是直接用 protocolIdx：
  // 降级途中链本身可能变短（例如 WebRTC 刚被判定不可用而被移出链），
  // 沿用旧下标会直接跳过 FLV 落到 HLS。
  const currentIdx = list.indexOf(protoName.value);
  if (currentIdx + 1 < list.length) {
    protocolIdx = currentIdx + 1;
    retryCount.value = 0;
    console.log('[VideoPlayer] 降级到协议:', list[protocolIdx], '(当前:', protoName.value || '无', ')');
    initPlayer(true);
    return true;
  }
  // 已到链尾：整轮结束。累计轮次超限说明本会话内反复换协议也无济于事，终止。
  protocolIdx = 0;
  chainRounds += 1;
  if (chainRounds >= MAX_CHAIN_ROUNDS) {
    console.warn('[VideoPlayer] 协议降级链已走完', chainRounds, '轮，终止重试');
  }
  return false;
}

function clearWebrtcWatchdog() {
  if (webrtcWatchdog) {
    clearTimeout(webrtcWatchdog);
    webrtcWatchdog = null;
  }
}

function clearAutoRefresh() {
  if (autoRefreshTimer) {
    clearTimeout(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

/** 按 autoRefreshSec 安排周期静默重连（消除长时间观看累积的延迟） */
function scheduleAutoRefresh(myAttempt) {
  clearAutoRefresh();
  const sec = props.autoRefreshSec;
  if (!sec || sec <= 0) return;
  autoRefreshTimer = setTimeout(() => {
    if (attemptId !== myAttempt) return;
    console.log('[VideoPlayer] 自动周期重连（', sec, 's）以消除累积延迟');
    initPlayer(false, true);
  }, sec * 1000);
}

/** 保持当前协议重建会话（不清空错误 UI，供自动重连/追帧失败兜底使用） */
function reconnect() {
  initPlayer(false, true);
}

function initPlayer(isRetry = false, keepProtocol = false) {
  // Increment attemptId: handlers with stale attemptId are discarded
  const myAttempt = ++attemptId;

  if (!isRetry) {
    if (!keepProtocol) {
      // 全新会话：回到协议链起点，重置降级链轮次与重连窗口
      protocolIdx = 0;
      protocolStartTs = Date.now();
      chainRounds = 0;
      resetRetryWindow();
    }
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

  const list = getProtocolList();
  if (!list.length) {
    errorMsg.value = '没有可用的播放协议';
    status.value = 'error';
    return;
  }
  if (protocolIdx >= list.length) protocolIdx = 0;
  const proto = list[protocolIdx];
  protoName.value = proto;
  lagSec.value = 0;

  console.log('[VideoPlayer] initPlayer', {
    url: props.url,
    flvUrl: props.flvUrl,
    protocol: proto,
    flvSupported: flvjs.isSupported(),
    attempt: myAttempt
  });

  // 优先使用 WebRTC（最低延迟），不支持时降级到 HTTP-FLV / HLS（失败耗尽后经 advanceProtocol 切换）
  if (proto === 'webrtc') {
    console.log('[VideoPlayer] Using WebRTC player');
    initWebrtcPlayer(myAttempt);
  } else if (proto === 'flv') {
    console.log('[VideoPlayer] Using FLV player');
    initFlvPlayer(myAttempt);
  } else if (proto === 'hls') {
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

  scheduleAutoRefresh(myAttempt);
}

function initFlvPlayer(myAttempt) {
  console.log('[VideoPlayer] initFlvPlayer start', {
    myAttempt,
    retryCount: retryCount.value
  });

  isConnecting.value = true;

  flvPlayer = flvjs.createPlayer({
    type: 'flv',
    url: props.flvUrl,
    isLive: true // 关键：声明直播流，flv.js 按直播分支处理 stash/缓冲策略（此前缺省为 VOD）
  }, {
    enableWorker: false,
    enableStashBuffer: false, // 直播流不需要点播 stash 缓冲（stash 会延迟首帧且无益）
    stashInitialSize: 128,
    autoCleanupSourceBuffer: true,
    autoCleanupMaxBackwardDuration: 0.8,
    autoCleanupMinBackwardDuration: 0.4
    // 注意：flv.js 1.6.2 不支持 liveBufferLatencyChasing/liveBufferLatencyMaxLatency
    // 等配置键（传了也无效），直播边缘追帧由下方 lagCheckInterval 实现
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

    if (retryCount.value <= maxRetries && allowRetry()) {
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
      // 重试耗尽：降级到下一协议（FLV→HLS→direct），无下一协议才终止
      if (advanceProtocol()) return;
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

    if (retryCount.value <= maxRetries && allowRetry()) {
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
    // 注意：这里曾经 retryCount.value = 0。那会让重试上限形同虚设——
    // 只要流能出元数据但随即解码失败，就会形成无上限的紧密重连循环
    // （实测 45 次/秒的 FLV 拉流，最终耗尽系统端口）。重连额度改为由
    // allowRetry() 的时间窗口统一控制，健康播放的额度由追帧检查回收。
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

  // 定期检查并修正直播延迟：先无缝跳直播边缘，连续追帧失败（seek 失效/append 排队）才重建播放器
  clearLagCheck();
  let chaseCount = 0;
  lagCheckInterval = setInterval(() => {
    if (attemptId !== myAttempt) return;
    const video = videoRef.value;
    if (!video || !flvPlayer || !playing.value) return;
    const buffered = video.buffered;
    if (!buffered || buffered.length === 0) return;
    const bufferEnd = buffered.end(buffered.length - 1);
    const lag = bufferEnd - video.currentTime;
    lagSec.value = lag;
    if (lag > 2) {
      console.log('[VideoPlayer] Stream lag detected:', lag.toFixed(1), 's, chasing live edge...');
      try { video.currentTime = bufferEnd - 0.4; } catch (_) { /* ignore */ }
      chaseCount += 1;
    } else if (lag <= 1) {
      chaseCount = 0; // 追帧成功，计数衰减
      // 播放健康（延迟正常且已出画面）→ 回收重连额度，避免长时间运行后误判为循环
      resetRetryWindow();
    }
    // 连续两次追帧后仍严重落后（如 SourceBuffer append 排队导致 seek 无效）→ 重建
    if (chaseCount >= 2) {
      const remain = video.buffered.length
        ? (video.buffered.end(video.buffered.length - 1) - video.currentTime)
        : 0;
      if (remain > 3) {
        console.log('[VideoPlayer] Lag chase failed (remain', remain.toFixed(1), 's), reinitializing...');
        clearLagCheck();
        destroyPlayer();
        initPlayer(false, true); // 保持当前协议重建
        return;
      }
      chaseCount = 0;
    }
  }, 3000);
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
      return;
    }
    // 无法再重试：此前这里直接 return，既不重连也不降级，播放器会永久卡在错误态
    // （降级链因此走不下去）。改为推进降级链；已是链尾则明确落到终止态。
    console.warn('[VideoPlayer] startCountdown: 已无重试额度，转入协议降级');
    retryMessage.value = '';
    reconnecting.value = false;
    status.value = 'error';
    if (attemptId === myAttempt && advanceProtocol()) return;
    errorMsg.value = '播放失败，已无可用的备用协议';
    emit('status-change', 'error');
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
              // 重试耗尽：降级链末尾（无下一协议时 advanceProtocol 返回 false，走原终止逻辑）
              if (advanceProtocol()) break;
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

  // 每一次 WebRTC 会话都从「未拿到媒体」开始
  webrtcMediaReady = false;

  // 跟踪 ICECandidate 收集
  let iceGatherStart = 0;
  let iceCandidates = 0;

  // WebRTC 建连看门狗：ZLM 侧 ICE 超时约 15s；若信令协商失败被静默吞掉，浏览器
  // 侧可能一直停在 connecting 且永不报错。超时即判定失败 → 立即降级 FLV/HLS。
  clearWebrtcWatchdog();
  const webrtcTimeoutMs = Number(props.webrtcTimeoutMs) || 0;
  if (webrtcTimeoutMs > 0) {
    webrtcWatchdog = setTimeout(() => {
      webrtcWatchdog = null;
      if (attemptId !== myAttempt || webrtcMediaReady) return;
      log(`WebRTC ${webrtcTimeoutMs}ms 内未建立媒体通道，判定失败并降级`);
      handleWebrtcError('WebRTC 建连超时', myAttempt);
    }, webrtcTimeoutMs);
  }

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
    // 包装 setRemoteDescription（两步，缺一不可）：
    //  1) ZLM 的 externIP 含多个 IP 时，answer SDP 的 o=/c=/a=rtcp/a=candidate 会写成
    //     逗号拼接的地址串，浏览器无法解析 → 候选全废 → ICE 永不连通。这里在交给
    //     浏览器前把地址列表展开成合法 SDP（单 IP 部署时原样返回，零影响）。
    //  2) ZLMRTCClient 的 receive() 里 setRemoteDescription 只 .catch(e => 打日志)，
    //     不派发 WEBRTC_OFFER_ANWSER_EXCHANGE_FAILED，上层因此永远不知道协商失败、
    //     也就永远不会降级（现场直播黑屏的直接原因）。这里补上失败回调。
    const nativeSetRemoteDescription = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = (desc) => {
      let next = desc;
      try {
        next = { ...desc, sdp: sanitizeWebrtcAnswerSdp((desc && desc.sdp) || '') };
      } catch (e) {
        console.warn('[VideoPlayer] answer SDP 规整失败，按原样提交:', e && e.message);
      }
      return nativeSetRemoteDescription(next).catch((e) => {
        console.warn('[VideoPlayer] setRemoteDescription 失败:', (e && e.message) || e);
        if (attemptId === myAttempt) handleWebrtcError('信令协商失败', myAttempt);
        throw e;
      });
    };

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
    // 远端媒体已到达：撤销看门狗，并清除「WebRTC 不可用」会话缓存
    webrtcMediaReady = true;
    clearWebrtcWatchdog();
    clearWebrtcUnavailable();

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
          // 组件可能已卸载（videoRef 为 null），判空避免回调竞态抛错
          videoRef.value?.removeEventListener('timeupdate', onFirstFrame);
        };
        videoRef.value.addEventListener('timeupdate', onFirstFrame, { once: false });
        // 兜底：3s 后还没首帧也不再无条件谎报 online（会掩盖黑屏）。
        // 有下一协议就降级重试；已是链尾才退回原兜底，保证 UI 不卡在 connecting。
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
            log('WARN: 3s 内无可渲染首帧，尝试降级到下一协议');
            if (attemptId !== myAttempt) return;
            if (advanceProtocol()) return;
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
  console.log('[VideoPlayer] handleWebrtcError', {
    reason, myAttempt, retryCount: retryCount.value, mediaReady: webrtcMediaReady
  });
  if (attemptId !== myAttempt) return;
  isConnecting.value = false;
  playing.value = false;
  status.value = 'error';
  clearWebrtcWatchdog();

  // 「从未拿到过远端媒体」= WebRTC 在本环境不可用（SDP 候选不可达、UDP 8000 被拦、
  // 跨子网等）。这类失败基本不会自愈，而原逻辑要等 15s/次 × 4 次 ≈ 1 分钟才降级，
  // 期间用户一直盯着黑屏。这里立即降级，把重试预算留给 FLV/HLS，并记入会话级缓存，
  // 后续新建的播放器/抽帧实例直接从 FLV 起步。
  if (!webrtcMediaReady) {
    markWebrtcUnavailable();
    retryMessage.value = '';
    if (advanceProtocol()) return;
    errorMsg.value = `${reason} (重试次数已用完)`;
    retryCount.value = 0;
    reconnecting.value = false;
    destroyPlayer();
    status.value = 'offline';
    emit('status-change', 'ended');
    return;
  }

  // 播放中掉线：连接曾经建立过，沿用原有重试逻辑（短暂抖动可自愈）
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
    // WebRTC 重试耗尽：降级到 FLV/HLS（如 UDP 受限、老浏览器等场景），无下一协议才终止
    if (advanceProtocol()) return;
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
  clearAutoRefresh();
  clearWebrtcWatchdog();
  webrtcMediaReady = false;
  lagSec.value = 0;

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
  protocolIdx = 0;          // 手动重试回到协议链起点（优先 WebRTC）
  protocolStartTs = Date.now();
  chainRounds = 0;          // 手动重试重置降级链轮次上限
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

watch(() => props.autoRefreshSec, () => {
  if (document.hidden) return;
  scheduleAutoRefresh(attemptId);
});

let pageHidden = false;

function onVisibilityChange() {
  pageHidden = document.hidden;
  if (pageHidden) {
    // 页面隐藏时暂停所有定时器，避免 Chrome 任务栏标红告警
    clearCountdown();
    clearLagCheck();
    clearAutoRefresh();
  } else if (flvPlayer || hls) {
    // FLV/HLS：页面重新可见时重建，清除隐藏期间累积的缓冲延迟（与 onActivated 同策略）
    if (videoRef.value && playing.value) {
      console.log('[VideoPlayer] onVisible: reinit for low latency');
      destroyPlayer();
      initPlayer(false, true);
    } else {
      scheduleAutoRefresh(attemptId);
    }
  } else {
    // WebRTC：恢复播放（连接一直活着）
    scheduleAutoRefresh(attemptId);
    if (playing.value && webrtcPlayer && videoRef.value) {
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
      scheduleAutoRefresh(attemptId);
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
      initPlayer(false, true);
    }
    return;
  }

  // 无播放器实例
  initPlayer();
});

defineExpose({ play, pause, retry, reconnect, status, isConnecting, reconnecting, lagSec, protoName, videoEl: videoRef });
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
