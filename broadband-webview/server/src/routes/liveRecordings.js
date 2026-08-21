/**
 * 现场直播录制文件聚合管理（跨流，dualcom 直播页签「录制文件」视图使用）
 *
 *  - GET  /files          聚合列表（筛选/分页/排序）
 *  - POST /files/delete   批量删除（物理删除 ZLM 录制文件）
 *  - POST /files/export   ZIP 导出（选中 ids 或当前筛选）
 *
 * 录制文件物理存储在 ZLM 文件系统，由本路由经 services/recordFiles.js 解析与校验。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
// archiver v8 起为纯 ESM 包且改用类 API（archiver('zip') 工厂函数已移除）
const { ZipArchive } = require('archiver');
const zlmediakit = require('../services/zlmediakit');
const { isBbStream, appForStream } = require('../services/streamRegistry');
const {
  parseId,
  resolveRecordRoot,
  collectMp4RecordFiles,
  resolveRecordFilePath,
  findLiveRecordRoot,
} = require('../services/recordFiles');

const router = express.Router();

const CACHE_TTL_MS = 10000;
let cache = new Map(); // source -> { at, files }

/** 推流来源视角：'bb' = 仅 RV1106 登记流；默认（'dualcom'）= 排除 bb 登记流 */
function parseSource(q) {
  return String(q?.source || 'dualcom').toLowerCase() === 'bb' ? 'bb' : 'dualcom';
}

// ---------- 流枚举（在线 rtmp_push + 磁盘录制目录，覆盖已下线流；按来源过滤） ----------
async function listLiveStreamIds(source) {
  const ids = new Set();
  const names = new Map();

  try {
    const pushed = await zlmediakit.getPushedStreams();
    for (const s of pushed) {
      ids.add(s.streamId);
      names.set(s.streamId, s.name || s.streamId);
    }
  } catch (e) {
    console.warn('[liveRecordings] 获取在线流失败:', e.message);
  }

  // 直接读录制根目录（确定性推导，不依赖在线流）发现全部流（含离线流）
  try {
    const recordRoot = findLiveRecordRoot(source === 'bb' ? 'bb_record' : 'dc_record');
    if (recordRoot && fs.existsSync(recordRoot)) {
      for (const entry of fs.readdirSync(recordRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const id = parseId(entry.name);
        if (id) {
          ids.add(id);
          if (!names.has(id)) names.set(id, id);
        }
      }
    }
  } catch (e) {
    console.warn('[liveRecordings] 扫描录制根目录失败:', e.message);
  }

  // 来源过滤：bb 视角只留登记流；dualcom 视角排除登记流（互不混显）
  const out = [];
  for (const id of ids) {
    const isBb = await isBbStream(id);
    if (source === 'bb' ? isBb : !isBb) out.push(id);
  }
  return { ids: out, names };
}

/** 聚合全部流的录制文件（10s 内存缓存，避免筛选/翻页反复打 ZLM） */
async function buildAllFiles(source, force = false) {
  const now = Date.now();
  const c = cache.get(source);
  if (!force && c && c.files && now - c.at < CACHE_TTL_MS) return c.files;

  const { ids, names } = await listLiveStreamIds(source);
  const out = [];
  const app = source === 'bb' ? 'bb_record' : 'dc_record';
  for (const id of ids) {
    try {
      const { rootPath, files } = await collectMp4RecordFiles(id, app);
      const root = resolveRecordRoot(rootPath);
      for (const f of files) {
        let size = null;
        let modifiedAt = null;
        try {
          const st = fs.statSync(path.resolve(root, f.rel));
          size = st.size;
          modifiedAt = st.mtimeMs;
        } catch (_) { /* 文件可能已被清理，保留 null */ }
        out.push({
          streamId: id,
          streamName: names.get(id) || id,
          name: f.name,
          path: f.rel,
          size,
          modifiedAt,
        });
      }
    } catch (e) {
      console.warn(`[liveRecordings] 获取 ${id} 录制文件失败:`, e.message);
    }
  }

  cache.set(source, { at: now, files: out });
  return out;
}

// ---------- 列表参数与过滤 ----------
function parseFilters(q) {
  return {
    page: Math.max(parseInt(q.page, 10) || 1, 1),
    pageSize: Math.min(Math.max(parseInt(q.pageSize, 10) || 24, 1), 96),
    streamId: String(q.streamId || '').trim() || null,
    keyword: String(q.keyword || '').trim().toLowerCase() || null,
    dateFrom: Number(q.dateFrom) || null,
    dateTo: Number(q.dateTo) || null,
    sort: String(q.sort || 'time').toLowerCase(),
    order: String(q.order || 'desc').toLowerCase() === 'asc' ? 1 : -1,
  };
}

function applyFilters(files, f) {
  let out = files;
  if (f.streamId) out = out.filter((x) => x.streamId === f.streamId);
  if (f.keyword) out = out.filter((x) => x.name.toLowerCase().includes(f.keyword));
  if (f.dateFrom) out = out.filter((x) => (x.modifiedAt || 0) >= f.dateFrom);
  if (f.dateTo) out = out.filter((x) => (x.modifiedAt || 0) <= f.dateTo);
  return [...out].sort((a, b) => {
    if (f.sort === 'size') return f.order * ((a.size || 0) - (b.size || 0));
    if (f.sort === 'name') return f.order * String(a.name).localeCompare(String(b.name));
    return f.order * ((a.modifiedAt || 0) - (b.modifiedAt || 0));
  });
}

// ---------- GET /files ----------
router.get('/files', async (req, res) => {
  try {
    const source = parseSource(req.query);
    const f = parseFilters(req.query);
    const all = applyFilters(await buildAllFiles(source), f);
    const total = all.length;
    const list = all
      .slice((f.page - 1) * f.pageSize, f.page * f.pageSize)
      .map((x) => ({
        streamId: x.streamId,
        streamName: x.streamName,
        name: x.name,
        path: x.path,
        size: x.size,
        modifiedAt: x.modifiedAt,
      }));
    res.json({ success: true, data: { list, total, page: f.page, pageSize: f.pageSize } });
  } catch (e) {
    console.error('[liveRecordings] 获取录制文件列表失败:', e.message);
    res.status(502).json({ success: false, error: e.message });
  }
});

// ---------- POST /files/delete ----------
router.post('/files/delete', async (req, res) => {
  const raw = Array.isArray(req.body?.files) ? req.body.files : [];
  if (!raw.length) return res.status(400).json({ success: false, error: 'files 不能为空' });
  if (raw.length > 200) return res.status(400).json({ success: false, error: '单次最多删除 200 条' });

  const deleted = [];
  const failed = [];
  for (const item of raw) {
    const streamId = parseId(item?.streamId);
    const seg = String(item?.path || '').split('/');
    if (!streamId || seg.length !== 2) {
      failed.push({ streamId: item?.streamId, path: item?.path, error: '非法文件路径' });
      continue;
    }
    // 来源校验：只能删除当前视角（bb/dualcom）所属流的文件
    {
      const isBb = await isBbStream(streamId);
      const source = parseSource(req.query);
      if ((source === 'bb' && !isBb) || (source !== 'bb' && isBb)) {
        failed.push({ streamId, path: item?.path, error: '该流不属于当前来源视角' });
        continue;
      }
    }
    const [dir, name] = seg;
    if (!parseId(dir) || !parseId(name)) {
      failed.push({ streamId, path: `${dir}/${name}`, error: '非法文件路径' });
      continue;
    }
    try {
      const app = await appForStream(streamId);
      const abs = await resolveRecordFilePath(streamId, dir, name, app);
      await fs.promises.unlink(abs);
      deleted.push({ streamId, path: `${dir}/${name}` });
    } catch (e) {
      failed.push({ streamId, path: `${dir}/${name}`, error: e.message || '删除失败' });
    }
  }

  cache.clear(); // 删除后失效缓存
  res.json({ success: true, data: { deleted: deleted.length, failed } });
});

// ---------- POST /files/export ----------
const EXPORT_LIMITS = { maxCount: 50, maxTotalBytes: 2 * 1024 * 1024 * 1024 };

router.post('/files/export', async (req, res) => {
  try {
    const body = req.body || {};
    let targets;
    if (Array.isArray(body.ids)) {
      if (!body.ids.length) return res.status(400).json({ success: false, error: '没有可导出的内容' });
      targets = body.ids;
    } else if (body.filters) {
      targets = applyFilters(await buildAllFiles(parseSource(req.query)), parseFilters(body.filters)).map((x) => ({ streamId: x.streamId, path: x.path }));
    } else {
      return res.status(400).json({ success: false, error: '没有可导出的内容' });
    }
    if (!targets.length) return res.status(400).json({ success: false, error: '没有可导出的内容' });
    if (targets.length > EXPORT_LIMITS.maxCount) {
      return res.status(400).json({ success: false, error: `单次最多导出 ${EXPORT_LIMITS.maxCount} 个，请分批导出` });
    }

    const resolved = [];
    let totalBytes = 0;
    const source = parseSource(req.query);
    for (const item of targets) {
      const streamId = parseId(item?.streamId);
      const seg = String(item?.path || '').split('/');
      if (!streamId || seg.length !== 2) continue;
      const [dir, name] = seg;
      if (!parseId(dir) || !parseId(name)) continue;
      // 来源校验（与 /files/delete 一致，2026-08-16 复盘补漏）：只能导出当前视角
      // （bb/dualcom）所属流的文件，防止 ids 分支跨视角导出 dc_record 等文件
      try {
        const isBb = await isBbStream(streamId);
        if ((source === 'bb' && !isBb) || (source !== 'bb' && isBb)) continue;
      } catch (_) { continue; }
      try {
        const app = await appForStream(streamId);
        const abs = await resolveRecordFilePath(streamId, dir, name, app);
        const st = fs.statSync(abs);
        totalBytes += st.size;
        resolved.push({ streamId, dir, name, abs, size: st.size });
      } catch (_) { /* 跳过不存在/越界 */ }
    }
    if (!resolved.length) return res.status(400).json({ success: false, error: '所选文件不存在或已删除' });
    if (totalBytes > EXPORT_LIMITS.maxTotalBytes) {
      return res.status(400).json({ success: false, error: '总大小超过 2GB 上限，请分批导出' });
    }

    const ts = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const zipName = `live-recordings-${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);

    const archive = new ZipArchive({ zlib: { level: 6 } });
    const used = new Map();
    archive.on('warning', (err) => console.warn('[liveRecordings] 打包警告:', err.message));
    archive.on('error', (err) => {
      console.error('[liveRecordings] 打包失败:', err.message);
      res.destroy();
    });
    res.on('close', () => {
      try { archive.abort(); } catch (_) { /* 已结束则忽略 */ }
    });
    archive.pipe(res);

    for (const f of resolved) {
      let entry = `${f.streamId}/${f.dir}/${f.name}`;
      const n = used.get(entry) || 0;
      used.set(entry, n + 1);
      if (n > 0) entry = `${f.streamId}/${f.dir}/${f.name}(${n})`;
      archive.file(f.abs, { name: entry });
    }
    archive.finalize().catch((e) => console.error('[liveRecordings] finalize 失败:', e.message));
  } catch (e) {
    console.error('[liveRecordings] 导出失败:', e.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
