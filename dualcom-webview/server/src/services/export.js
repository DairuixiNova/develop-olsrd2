/**
 * 素材导出服务：流式 ZIP 打包（archiver）
 *
 * 嵌入式性能红线：
 *  - 直接 pipe 到响应，零临时文件、零全量内存缓冲
 *  - 单类型同一时刻仅允许一个导出任务（内存标志位互斥）
 *  - 数量/总大小限额，防止板载 CPU/IO 被单次导出打满
 */

const archiver = require('archiver');
const db = require('../db');
const storage = require('../storage');

const LIMITS = {
  images: { maxCount: 300, maxTotalBytes: 1.5 * 1024 * 1024 * 1024 }, // 300 张 / 1.5GB
  videos: { maxCount: 20, maxTotalBytes: 2 * 1024 * 1024 * 1024 },    // 20 条 / 2GB
};

const exporting = { images: false, videos: false };

/** 清洗 ZIP 条目名：去路径分隔与非法字符、限长（保留扩展名） */
function sanitizeEntryName(name) {
  const raw = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '');
  const dot = raw.lastIndexOf('.');
  const base = (dot > 0 ? raw.slice(0, dot) : raw).slice(0, 80) || 'file';
  const ext = dot > 0 ? raw.slice(dot).slice(0, 16) : '';
  return base + ext;
}

/** 解析导出请求 → { rows, total }；超限/空结果抛带 HTTP 状态码的错误 */
function resolveRows(kind, body) {
  const limit = LIMITS[kind];
  const { ids, filters } = body || {};

  if (Array.isArray(ids) && ids.length) {
    const clean = db.sanitizeIdList(ids);
    if (!clean.length) throw httpError(400, '没有可导出的内容');
    if (clean.length > limit.maxCount) {
      throw httpError(400, `${kind === 'images' ? '照片' : '录像'}单次最多导出 ${limit.maxCount} 个，请分批导出`);
    }
    const rows = kind === 'images' ? db.getImagesByIds(clean) : db.getVideosByIds(clean);
    if (!rows.length) throw httpError(404, '所选素材不存在或已被删除');
    return { rows, total: rows.length };
  }

  // 按筛选条件导出（"导出当前筛选结果全部"）
  const f = filters || {};
  const listFn = kind === 'images' ? db.listImages : db.listVideos;
  const result = listFn({
    page: 1,
    pageSize: Math.min(limit.maxCount + 1, 500),
    sort: f.sort,
    order: f.order,
    keyword: f.keyword,
    deviceId: f.deviceId,
    tagIds: f.tagIds,
    dateFrom: Number(f.dateFrom) || undefined,
    dateTo: Number(f.dateTo) || undefined,
  });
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
  const label = kind === 'images' ? '照片' : '录像';

  if (exporting[kind]) {
    return res.status(429).json({ success: false, error: '已有导出任务进行中，请等待完成后再试' });
  }

  let rows;
  try {
    ({ rows } = resolveRows(kind, req.body));
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, error: e.message });
  }

  // 总大小校验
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

  const archive = archiver('zip', { zlib: { level: 6 } });
  const usedNames = new Map();

  archive.on('warning', (err) => console.warn(`[export] ${kind} 打包警告:`, err.message));
  archive.on('error', (err) => {
    console.error(`[export] ${kind} 打包失败:`, err.message);
    // 响应头已发出，只能中断连接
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
    let name = sanitizeEntryName(row.original_filename);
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
