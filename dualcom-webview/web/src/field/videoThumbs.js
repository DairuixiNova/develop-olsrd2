/**
 * 客户端录像缩略图：<video> 读元数据 → seek 到 10% → canvas 抽帧 → dataURL
 * 服务端不依赖 ffmpeg；浏览器配合服务端 Range 只拉取所需字节（不占板载 CPU）
 * 全局串行队列，避免并发拉流
 */
import { reactive } from 'vue';

const thumbs = reactive({}); // id -> dataURL（'' 表示生成失败，不重试）
let chain = Promise.resolve();
const timers = new Set();

export { thumbs };

export function getVideoThumb(id) {
  return thumbs[id];
}

export function clearVideoThumbs() {
  Object.keys(thumbs).forEach((k) => delete thumbs[k]);
}

export function cancelVideoThumbs() {
  timers.forEach((t) => clearTimeout(t));
  timers.clear();
}

export function scheduleVideoThumbs(list) {
  for (const v of list) {
    if (Object.prototype.hasOwnProperty.call(thumbs, v.id)) continue;
    chain = chain.then(() => generateVideoThumb(v));
  }
}

function generateVideoThumb(v) {
  return new Promise((resolve) => {
    let finished = false;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const timer = setTimeout(() => finish(''), 15000);
    timers.add(timer);

    function finish(dataUrl) {
      if (finished) return;
      finished = true;
      timers.delete(timer);
      clearTimeout(timer);
      video.removeAttribute('src');
      try { video.load(); } catch (_) { /* 释放资源 */ }
      thumbs[v.id] = dataUrl;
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
