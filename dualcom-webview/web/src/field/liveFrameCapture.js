/**
 * 直播画面客户端抽帧（替代 ZLM getSnap）
 *
 * 背景：板载 ZLM 无 ffmpeg 二进制，getSnap 只会返回 logo 占位图；
 *       改为在客户端浏览器用现有播放链路（WebRTC→FLV→HLS）离屏解码后
 *       canvas 抽帧——真实画面、零板载 CPU 开销。
 *
 * 复用 VideoPlayer 组件（含自动协议降级）；抽帧实例用完即卸载释放资源。
 */
import { createApp } from 'vue';
import VideoPlayer from '../../../../broadband-webview/web/src/components/VideoPlayer.vue';

const activeCleanups = new Set();

/**
 * 抓取一路直播流的当前画面
 * @param {Object} stream - /api/stream/live 返回的流对象（含 flvUrl/webrtcUrl/hlsUrl）
 * @param {Object} opts - { timeoutMs=12000, maxWidth=640 }
 * @returns {Promise<string|null>} JPEG dataURL，失败返回 null
 */
export function captureLiveFrame(stream, { timeoutMs = 12000, maxWidth = 640 } = {}) {
  return new Promise((resolve) => {
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;left:-9999px;top:0;width:480px;height:270px;z-index:-1;pointer-events:none;';
    document.body.appendChild(container);

    const app = createApp(VideoPlayer, {
      url: stream.hlsUrl || '',
      flvUrl: stream.flvUrl || '',
      webrtcUrl: stream.webrtcUrl || '',
      name: stream.name || '',
      autoplay: true,
      fit: 'contain',
      // 抽帧确定性优先：FLV 经同源代理、不依赖 UDP/ICE，首帧最稳；WebRTC 留给
      // 用户主动播放的卡片（那里才需要低延迟）。避免每张卡片都为 WebRTC 握手
      // 白等看门狗超时（5 张卡片串行抽帧 ≈ 25s）。
      preferProtocol: stream.flvUrl ? 'flv' : '',
      webrtcTimeoutMs: 3000,
    });
    let inst = null;
    try {
      inst = app.mount(container);
    } catch (e) {
      console.warn('[liveFrameCapture] 播放器挂载失败:', e.message);
      container.remove();
      resolve(null);
      return;
    }

    let done = false;
    const cleanup = () => {
      activeCleanups.delete(cleanup);
      clearInterval(timer);
      try { app.unmount(); } catch (_) { /* ignore */ }
      container.remove();
    };
    activeCleanups.add(cleanup);

    const started = Date.now();
    const timer = setInterval(() => {
      if (done) return;
      const video = inst && inst.videoEl;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        done = true;
        try {
          const w = Math.min(maxWidth, video.videoWidth);
          const h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.75));
        } catch (e) {
          console.warn('[liveFrameCapture] 抽帧失败:', e.message);
          resolve(null);
        }
        cleanup();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        done = true;
        resolve(null);
        cleanup();
      }
    }, 120);
  });
}

/** 取消全部进行中的抽帧（页面卸载/失活时调用） */
export function cancelAllLiveCaptures() {
  for (const c of [...activeCleanups]) c();
}
