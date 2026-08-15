/**
 * 素材导出服务：流式 ZIP 打包（archiver）
 *
 * 支持 kind: 'images' | 'videos' | 'snapshots'
 *  - 直接 pipe 到响应，零临时文件、零全量内存缓冲
 *  - 单类型同一时刻仅允许一个导出任务（内存标志位互斥）
 *  - 数量/总大小限额，防止板载 CPU/IO 被单次导出打满
 */

// archiver v8 起为纯 ESM 包且改用类 API（archiver('zip') 工厂函数已移除）
const { ZipArchive } = require('archiver');
const db = require('../db');
const storage = require('../storage');

const LIMITS = {
  images: { maxCount: 300, maxTotalBytes: 1.5 * 1024 * 1024 * 1024 }, // 300 张 / 1.5GB
  videos: { maxCount: 20, maxTotalBytes: 2 * 1024 * 1024 * 1024 },    // 20 条 / 2GB
  snapshots: { maxCount: 200, maxTotalBytes: 512 * 1024 * 1024 },     // 200 张 / 512MB
};

const exporting = { images: false, videos: false, snapshots: false };

const LABELS = { images: '照片', videos: '录像', snapshots: '快照' };

/** 清洗 ZIP 条目名：去路径分隔与非法字符、限长（保留扩展名） */
function sanitizeEntryName(name) {
  const raw = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '');
  const dot = raw.lastIndexOf('.');
  const base = (dot > 0 ? raw.slice(0, dot) : raw).slice(0, 80) || 'file';
  const ext = dot > 0 ? raw.slice(dot).slice(0, 16) : '';
  return base + ext;
}

function getRowsByIds(kind, ids) {
  if (kind === 'images') return db.getImagesByIds(ids);
  if (kind === 'videos') return db.getVideosByIds(ids);
  return db.getLiveSnapshotsByIds(ids);
}

function listRows(kind, f) {
  if (kind === 'images' || kind === 'videos') {
    const listFn = kind === 'images' ? db.listImages : db.listVideos;
    return listFn({
      page: 1,
      pageSize: Math.min(LIMITS[kind].maxCount + 1, 500),
      sort: f.sort,
      order: f.order,
      keyword: f.keyword,
      deviceId: f.deviceId,
      tagIds: f.tagIds,
      dateFrom: Number(f.dateFrom) || undefined,
      dateTo: Number(f.dateTo) || undefined,
    });
  }
  return db.listLiveSnapshots({
    page: 1,
    pageSize: Math.min(LIMITS[kind].maxCount + 1, 500),
    sort: f.sort,
    order: f.order,
    streamId: f.streamId,
    dateFrom: Number(f.dateFrom) || undefined,
    dateTo: Number(f.dateTo) || undefined,
  });
}

/** ZIP 条目名（快照无 original_filename，用 stream_id + 抓取时间命名） */
function entryName(kind, row) {
  if (kind !== 'snapshots') return sanitizeEntryName(row.original_filename);
  const d = new Date(row.captured_at || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return sanitizeEntryName(`${row.stream_id || 'snap'}_${ts}.jpg`);
}

/** 解析导出请求 → { rows, total }；超限/空结果抛带 HTTP 状态码的错误 */
function resolveRows(kind, body) {
  const limit = LIMITS[kind];
  const { ids, filters } = body || {};

  if (Array.isArray(ids)) {
    if (!ids.length) throw httpError(400, '没有可导出的内容');
    const clean = db.sanitizeIdList(ids);
    if (!clean.length) throw httpError(400, '没有可导出的内容');
    if (clean.length > limit.maxCount) {
      throw httpError(400, `${LABELS[kind]}单次最多导出 ${limit.maxCount} 个，请分批导出`);
    }
    const rows = getRowsByIds(kind, clean);
    if (!rows.length) throw httpError(404, '所选素材不存在或已被删除');
    return { rows, total: rows.length };
  }

  const f = filters || {};
  const result = listRows(kind, f);
  if (result.total === 0) throw httpError(400, '当前筛选条件下没有可导出的内容');
  if (result.total > limit.maxCount) {
    throw httpError(400, `当前筛选命中 ${result.total} 个，单次最多导出 ${limit.maxCount} 个，请缩小范围或分批导出`);
  }
  return { rows: result.list, total: result.total };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/**
 * 流式导出 ZIP。
 * res 已由调用方判定可写；body: { ids?: number[] } 或 { filters?: {...列表参数} }
 */
function streamExport(kind, req, res) {
  const limit = LIMITS[kind];
  const label = LABELS[kind];

  if (!limit) return res.status(400).json({ success: false, error: '未知导出类型' });
  if (exporting[kind]) {
    return res.status(429).json({ success: false, error: '已有导出任务进行中，请等待完成后再试' });
  }

  let rows;
  try {
    ({ rows } = resolveRows(kind, req.body));
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, error: e.message });
  }

  const totalBytes = rows.reduce((s, r) => s + (r.size || 0), 0);
  if (totalBytes > limit.maxTotalBytes) {
    const gb = (limit.maxTotalBytes / 1024 / 1024 / 1024).toFixed(1);
    return res.status(400).json({ success: false, error: `${label}总大小超过 ${gb}GB 上限，请分批导出` });
  }

  exporting[kind] = true;

  const ts = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const zipName = `field-${kind}-${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.zip`;

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const usedNames = new Map();

  archive.on('warning', (err) => console.warn(`[export] ${kind} 打包警告:`, err.message));
  archive.on('error', (err) => {
    console.error(`[export] ${kind} 打包失败:`, err.message);
    res.destroy();
  });
  res.on('close', () => {
    exporting[kind] = false;
    try { archive.abort(); } catch (_) { /* 已结束则忽略 */ }
  });

  archive.pipe(res);

  for (const row of rows) {
    const abs = storage.absPath(row.stored_filename);
    if (!abs) continue;
    let name = entryName(kind, row);
    const n = usedNames.get(name) || 0;
    usedNames.set(name, n + 1);
    if (n > 0) {
      const dot = name.lastIndexOf('.');
      name = dot > 0 ? `${name.slice(0, dot)}(${n})${name.slice(dot)}` : `${name}(${n})`;
    }
    archive.file(abs, { name });
  }

  archive.finalize().catch((e) => {
    console.error(`[export] ${kind} finalize 失败:`, e.message);
    exporting[kind] = false;
  });
  return undefined;
}

module.exports = { streamExport, LIMITS };
