/**
 * 现场采集 API 封装
 * 所有接口经 unified-webview Vite 代理访问；写操作后端 requireAuth（默认放行）
 */
import axios from 'axios';

const http = axios.create({ timeout: 12000 });

/** 统一解包 { success, data } / { success, error } */
function unwrap(res) {
  if (res.data && res.data.success) return res.data.data;
  const err = new Error(res.data?.error || '请求失败');
  err.status = res.status;
  throw err;
}

export const api = {
  // ---------- 照片 ----------
  listImages(params) { return http.get('/api/v1/images', { params }).then(unwrap); },
  getImage(id) { return http.get(`/api/v1/images/${id}`).then(unwrap); },
  updateImage(id, patch) { return http.put(`/api/v1/images/${id}`, patch).then(unwrap); },
  deleteImage(id) { return http.delete(`/api/v1/images/${id}`).then(unwrap); },
  batchDeleteImages(ids) { return http.post('/api/v1/images/batch-delete', { ids }).then(unwrap); },
  batchTagImages(ids, tagIds, mode = 'add') {
    return http.post('/api/v1/images/batch-tag', { ids, tagIds, mode }).then(unwrap);
  },
  /** payload: { ids } 或 { filters }；返回 blob 响应 */
  exportImages(payload, opts = {}) {
    return http.post('/api/v1/images/export', payload, { responseType: 'blob', timeout: 0, ...opts });
  },

  // ---------- 录像 ----------
  listVideos(params) { return http.get('/api/v1/videos', { params }).then(unwrap); },
  getVideo(id) { return http.get(`/api/v1/videos/${id}`).then(unwrap); },
  updateVideo(id, patch) { return http.put(`/api/v1/videos/${id}`, patch).then(unwrap); },
  deleteVideo(id) { return http.delete(`/api/v1/videos/${id}`).then(unwrap); },
  batchDeleteVideos(ids) { return http.post('/api/v1/videos/batch-delete', { ids }).then(unwrap); },
  batchTagVideos(ids, tagIds, mode = 'add') {
    return http.post('/api/v1/videos/batch-tag', { ids, tagIds, mode }).then(unwrap);
  },
  exportVideos(payload, opts = {}) {
    return http.post('/api/v1/videos/export', payload, { responseType: 'blob', timeout: 0, ...opts });
  },

  // ---------- 元数据 ----------
  devices() { return http.get('/api/v1/devices').then(unwrap); },
  tags() { return http.get('/api/v1/tags').then(unwrap); },
  createTag(name, color) { return http.post('/api/v1/tags', { name, color }).then(unwrap); },
  deleteTag(id) { return http.delete(`/api/v1/tags/${id}`).then(unwrap); },
  stats() { return http.get('/api/v1/stats', { timeout: 5000 }).then(unwrap); },
  dailyStats(days = 7) { return http.get('/api/v1/stats/daily', { params: { days } }).then(unwrap); },

  // ---------- 现场直播 ----------
  liveStreams() { return http.get('/api/broadband/stream/live', { timeout: 5000 }).then(unwrap); },

  // ---------- 自动录制开关（服务器持久化，所有前端页面共用同一状态） ----------
  liveAutoRecordConfig() {
    return http.get('/api/broadband/stream/live/auto-record', { timeout: 5000 }).then(unwrap);
  },
  liveAutoRecordSet(enabled) {
    return http.put('/api/broadband/stream/live/auto-record', { enabled }, { timeout: 5000 }).then(unwrap);
  },

  // ---------- 直播流辅助（经 broadband 后端中转 ZLM，secret 不进入浏览器） ----------
  // 注意：画面快照由前端经播放链路客户端抽帧（liveFrameCapture.js），
  //       不再使用 ZLM getSnap（板载无 ffmpeg 时 getSnap 只返回 logo 占位图）
  liveRecordStart(streamId) {
    return http.post(`/api/broadband/stream/live/${encodeURIComponent(streamId)}/record/start`, null, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordStop(streamId) {
    return http.post(`/api/broadband/stream/live/${encodeURIComponent(streamId)}/record/stop`, null, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordStatus(streamId) {
    return http.get(`/api/broadband/stream/live/${encodeURIComponent(streamId)}/record/status`, { timeout: 10000 })
      .then(unwrap);
  },
  liveRecordFiles(streamId) {
    return http.get(`/api/broadband/stream/live/${encodeURIComponent(streamId)}/record-files`, { timeout: 10000 })
      .then(unwrap);
  },
  /** 录制文件下载/播放 URL（支持 HTTP Range） */
  liveRecordFileUrl(streamId, filePath) {
    return `/api/broadband/stream/live/${encodeURIComponent(streamId)}/record-files/download?file=${encodeURIComponent(filePath)}`;
  },

  // ---------- 直播录制文件聚合（跨流，经 broadband 后端） ----------
  liveRecordingsList(params) {
    return http.get('/api/broadband/stream/live-recordings/files', { params, timeout: 15000 }).then(unwrap);
  },
  liveRecordingsDelete(files) {
    return http.post('/api/broadband/stream/live-recordings/files/delete', { files }, { timeout: 20000 }).then(unwrap);
  },
  /** payload: { ids:[{streamId,path}] } 或 { filters }；返回 blob 响应 */
  liveRecordingsExport(payload, opts = {}) {
    return http.post('/api/broadband/stream/live-recordings/files/export', payload, { responseType: 'blob', timeout: 0, ...opts });
  },

  // ---------- 直播快照（持久化，经 dualcom 后端） ----------
  liveSnapshotsList(params) { return http.get('/api/v1/live-snapshots', { params }).then(unwrap); },
  liveSnapshotUpload(streamId, dataUrl) {
    return http.post('/api/v1/live-snapshots', { streamId, dataUrl }, { timeout: 15000 }).then(unwrap);
  },
  liveSnapshotFileUrl(id) { return `/api/v1/live-snapshots/${id}/file`; },
  liveSnapshotsDelete(ids) { return http.post('/api/v1/live-snapshots/batch-delete', { ids }).then(unwrap); },
  liveSnapshotsExport(payload, opts = {}) {
    return http.post('/api/v1/live-snapshots/export', payload, { responseType: 'blob', timeout: 0, ...opts });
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
