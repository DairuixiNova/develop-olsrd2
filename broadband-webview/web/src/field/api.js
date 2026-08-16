/**
 * 直播 API 封装（bb 视频监测页用，复制自 dualcom field/api.js 并裁剪）
 *
 * 前缀可注入：standalone 运行 = /api；unified 壳 = /api/broadband（由壳重写为 /api）。
 * 快照持久化（/api/v1/live-snapshots、/api/v1/devices，dualcom 8091 服务）首期不接入。
 */
import axios from 'axios';

const http = axios.create({ timeout: 12000 });

/** 由宿主页面注入 API 前缀（Dashboard.vue setup 中调用 setApiBase） */
let apiBase = '/api';
export function setApiBase(base) {
  apiBase = base || '/api';
}
export function getApiBase() {
  return apiBase;
}

/** 统一解包 { success, data } / { success, error } */
function unwrap(res) {
  if (res.data && res.data.success) return res.data.data;
  const err = new Error(res.data?.error || '请求失败');
  err.status = res.status;
  throw err;
}

export const api = {
  // ---------- 现场直播（rtmp_push，宽带后端 /api/stream/live） ----------
  liveStreams() { return http.get(`${apiBase}/stream/live`, { params: { source: 'bb' }, timeout: 5000 }).then(unwrap); },

  // ---------- 摄像头设备（MQTT 在线状态/区域，供设备控制） ----------
  cameraSensors() { return http.get(`${apiBase}/camera-sensor/list`, { timeout: 5000 }).then(unwrap); },

  // ---------- 自动录制开关（服务器持久化，所有前端页面共用同一状态） ----------
  liveAutoRecordConfig() {
    return http.get(`${apiBase}/stream/live/auto-record`, { timeout: 5000 }).then(unwrap);
  },
  liveAutoRecordSet(enabled) {
    return http.put(`${apiBase}/stream/live/auto-record`, { enabled }, { timeout: 5000 }).then(unwrap);
  },

  // ---------- 直播流辅助（经宽带后端中转 ZLM，secret 不进入浏览器） ----------
  // 注意：画面快照由前端经播放链路客户端抽帧（liveFrameCapture.js）
  liveRecordStart(streamId) {
    return http.post(`${apiBase}/stream/live/${encodeURIComponent(streamId)}/record/start`, null, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordStop(streamId) {
    return http.post(`${apiBase}/stream/live/${encodeURIComponent(streamId)}/record/stop`, null, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordStatus(streamId) {
    return http.get(`${apiBase}/stream/live/${encodeURIComponent(streamId)}/record/status`, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordFiles(streamId) {
    return http.get(`${apiBase}/stream/live/${encodeURIComponent(streamId)}/record-files`, { timeout: 10000 })
      .then(unwrap);
  },
  /** 录制文件下载/播放 URL（支持 HTTP Range） */
  liveRecordFileUrl(streamId, filePath) {
    return `${apiBase}/stream/live/${encodeURIComponent(streamId)}/record-files/download?file=${encodeURIComponent(filePath)}`;
  },

  // ---------- 直播录制文件聚合（跨流，bb 视角 = 仅 RV1106 登记流） ----------
  liveRecordingsList(params) {
    return http.get(`${apiBase}/stream/live-recordings/files`, { params: { source: 'bb', ...params }, timeout: 15000 }).then(unwrap);
  },
  liveRecordingsDelete(files) {
    return http.post(`${apiBase}/stream/live-recordings/files/delete?source=bb`, { files }, { timeout: 20000 }).then(unwrap);
  },
  /** payload: { ids:[{streamId,path}] } 或 { filters }；返回 blob 响应 */
  liveRecordingsExport(payload, opts = {}) {
    return http.post(`${apiBase}/stream/live-recordings/files/export?source=bb`, payload, { responseType: 'blob', timeout: 0, ...opts });
  },

  // ---------- 直播快照（bb 持久化，宽带后端 /api/stream/live-snapshots，独立存储） ----------
  liveSnapshotsList(params) {
    return http.get(`${apiBase}/stream/live-snapshots/files`, { params, timeout: 15000 }).then(unwrap);
  },
  liveSnapshotUpload(streamId, dataUrl) {
    return http.post(`${apiBase}/stream/live-snapshots`, { streamId, dataUrl }, { timeout: 15000 }).then(unwrap);
  },
  liveSnapshotFileUrl(id) {
    const seg = String(id).split('/');
    return `${apiBase}/stream/live-snapshots/files/download/${seg[0]}/${seg[1]}`;
  },
  liveSnapshotsDelete(ids) {
    return http.post(`${apiBase}/stream/live-snapshots/files/delete`, { ids }, { timeout: 20000 }).then(unwrap);
  },
  liveSnapshotsExport(payload, opts = {}) {
    return http.post(`${apiBase}/stream/live-snapshots/files/export`, payload, { responseType: 'blob', timeout: 0, ...opts });
  },
};

/** 从 Content-Disposition 解析 filename（支持 filename*=UTF-8''） */
export function filenameFromDisposition(header) {
  if (!header) return null;
  const utf = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf) {
    try { return decodeURIComponent(utf[1]); } catch (_) { return utf[1]; }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : null;
}

/** 触发浏览器下载 blob；若后端返回 JSON 错误则抛出 */
export async function saveBlob(res, fallbackName) {
  const blob = res.data;
  if (blob && blob.type && blob.type.includes('application/json')) {
    const text = await blob.text();
    let msg = '导出失败';
    try { msg = JSON.parse(text).error || msg; } catch (_) { /* ignore */ }
    throw new Error(msg);
  }
  const name = filenameFromDisposition(res.headers?.['content-disposition']) || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
