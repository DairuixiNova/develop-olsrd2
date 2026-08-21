/**
 * bb 直播快照持久化（RV1106 视角，独立存储，与 dualcom 8091 快照体系互不干扰）
 *
 *  - POST /                    上传快照 {streamId, dataUrl}（仅 bb 登记流）
 *  - GET  /files               聚合列表（筛选/分页/排序）
 *  - GET  /files/:id/download  快照文件（id = "<streamId>/<filename>"）
 *  - POST /files/delete        批量删除
 *  - POST /files/export        ZIP 导出（选中 ids 或当前筛选）
 *
 * 存储位置：server/data/live-snapshots/<streamId>/<epochMs>_<rand>.jpg
 * （与录制文件、dualcom 快照均物理分离）
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { ZipArchive } = require('archiver');
const { isBbStream } = require('../services/streamRegistry');

const router = express.Router();

const SNAP_ROOT = path.join(__dirname, '../data/live-snapshots');
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 单张快照上限 4MB（1080p JPEG 通常 <500KB）

function parseId(raw) {
  const s = String(raw || '');
  return /^[A-Za-z0-9_\-.]{1,128}$/.test(s) ? s : null;
}

/** 枚举磁盘上全部快照（小规模目录扫描，直接遍历） */
function scanSnapshots() {
  const out = [];
  if (!fs.existsSync(SNAP_ROOT)) return out;
  for (const sd of fs.readdirSync(SNAP_ROOT, { withFileTypes: true })) {
    if (!sd.isDirectory()) continue;
    const streamId = parseId(sd.name);
    if (!streamId) continue;
    const streamDir = path.join(SNAP_ROOT, sd.name);
    for (const f of fs.readdirSync(streamDir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.toLowerCase().endsWith('.jpg')) continue;
      const abs = path.join(streamDir, f.name);
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = fs.statSync(abs);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch (_) { continue; }
      const m = /^(\d+)_.+\.jpg$/.exec(f.name);
      const capturedAt = m ? Number(m[1]) : mtimeMs;
      out.push({
        id: `${streamId}/${f.name}`,
        streamId,
        size,
        capturedAt,
        modifiedAt: mtimeMs,
      });
    }
  }
  return out;
}

/** 解析快照 id（"<streamId>/<filename>"），防穿越 */
function resolveSnapFile(id) {
  const seg = String(id || '').split('/');
  if (seg.length !== 2) return null;
  const [streamId, name] = seg;
  if (!parseId(streamId) || !parseId(name)) return null;
  // 安全修复（2026-08-16 复盘）：parseId 允许 "." 导致 ".." 可通过校验，
  // 且旧校验的 base 由用户可控的 streamId 派生，可上探到 SNAP_ROOT 的父目录
  // （server/data/ 下的 streams.json / live_config.json 可被读/删/导出）。
  // 1) 显式拒绝 "." / ".." 段；2) 越界校验改用固定根 SNAP_ROOT。
  if (streamId === '.' || streamId === '..' || name === '.' || name === '..') return null;
  const abs = path.resolve(SNAP_ROOT, streamId, name);
  const base = path.resolve(SNAP_ROOT) + path.sep;
  if (!abs.startsWith(base)) return null;
  return abs;
}

// ---------- POST / 上传（抽帧 base64 JPEG） ----------
router.post('/', async (req, res) => {
  try {
    const streamId = parseId(req.body?.streamId);
    const dataUrl = String(req.body?.dataUrl || '');
    if (!streamId) return res.status(400).json({ success: false, error: '无效的 streamId' });
    if (!dataUrl.startsWith('data:image/')) {
      return res.status(400).json({ success: false, error: 'dataUrl 必须是 data:image/* 格式' });
    }
    if (!(await isBbStream(streamId))) {
      return res.status(403).json({ success: false, error: '该流不属于 bb（RV1106）登记设备，不允许上传快照' });
    }

    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > MAX_UPLOAD_BYTES) {
      return res.status(400).json({ success: false, error: '快照数据为空或超过 4MB 上限' });
    }

    const streamDir = path.join(SNAP_ROOT, streamId);
    await fs.promises.mkdir(streamDir, { recursive: true });
    const name = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    await fs.promises.writeFile(path.join(streamDir, name), buf);

    res.json({ success: true, data: { id: `${streamId}/${name}`, capturedAt: Date.now() } });
  } catch (e) {
    console.error('[liveSnapshots] 上传失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ---------- GET /files 聚合列表 ----------
router.get('/files', (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 12, 1), 96);
    const streamId = String(req.query.streamId || '').trim() || null;
    const dateFrom = Number(req.query.dateFrom) || null;
    const dateTo = Number(req.query.dateTo) || null;
    const sort = String(req.query.sort || 'time').toLowerCase();
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 1 : -1;

    let all = scanSnapshots();
    if (streamId) all = all.filter((x) => x.streamId === streamId);
    if (dateFrom) all = all.filter((x) => (x.capturedAt || 0) >= dateFrom);
    if (dateTo) all = all.filter((x) => (x.capturedAt || 0) <= dateTo);
    all.sort((a, b) => {
      if (sort === 'size') return order * (a.size - b.size);
      if (sort === 'name') return order * String(a.id).localeCompare(String(b.id));
      return order * ((a.capturedAt || 0) - (b.capturedAt || 0));
    });

    const total = all.length;
    const list = all.slice((page - 1) * pageSize, page * pageSize);
    res.json({ success: true, data: { list, total, page, pageSize } });
  } catch (e) {
    console.error('[liveSnapshots] 列表失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ---------- GET /files/download/:streamId/:name ----------
router.get('/files/download/:streamId/:name', (req, res) => {
  const abs = resolveSnapFile(`${req.params.streamId}/${req.params.name}`);
  if (!abs || !fs.existsSync(abs)) {
    return res.status(404).json({ success: false, error: '快照不存在' });
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  fs.createReadStream(abs).pipe(res);
});

// ---------- POST /files/delete ----------
router.post('/files/delete', async (req, res) => {
  const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!raw.length) return res.status(400).json({ success: false, error: 'ids 不能为空' });
  if (raw.length > 200) return res.status(400).json({ success: false, error: '单次最多删除 200 张' });

  let deleted = 0;
  const failed = [];
  for (const id of raw) {
    const abs = resolveSnapFile(id);
    if (!abs) {
      failed.push({ id, error: '非法 id' });
      continue;
    }
    try {
      await fs.promises.unlink(abs);
      deleted++;
    } catch (e) {
      failed.push({ id, error: e.message || '删除失败' });
    }
  }
  res.json({ success: true, data: { deleted, failed } });
});

// ---------- POST /files/export ----------
const EXPORT_LIMITS = { maxCount: 200, maxTotalBytes: 512 * 1024 * 1024 };

router.post('/files/export', async (req, res) => {
  try {
    const body = req.body || {};
    let ids;
    if (Array.isArray(body.ids)) {
      if (!body.ids.length) return res.status(400).json({ success: false, error: '没有可导出的内容' });
      ids = body.ids;
    } else if (body.filters) {
      // 与服务端列表相同的筛选（不含分页）
      const q = body.filters || {};
      const streamId = String(q.streamId || '').trim() || null;
      const dateFrom = Number(q.dateFrom) || null;
      const dateTo = Number(q.dateTo) || null;
      let all = scanSnapshots();
      if (streamId) all = all.filter((x) => x.streamId === streamId);
      if (dateFrom) all = all.filter((x) => (x.capturedAt || 0) >= dateFrom);
      if (dateTo) all = all.filter((x) => (x.capturedAt || 0) <= dateTo);
      ids = all.map((x) => x.id);
    } else {
      return res.status(400).json({ success: false, error: '没有可导出的内容' });
    }
    if (!ids.length) return res.status(400).json({ success: false, error: '没有可导出的内容' });
    if (ids.length > EXPORT_LIMITS.maxCount) {
      return res.status(400).json({ success: false, error: `单次最多导出 ${EXPORT_LIMITS.maxCount} 张，请分批导出` });
    }

    const resolved = [];
    let totalBytes = 0;
    for (const id of ids) {
      const abs = resolveSnapFile(id);
      if (!abs || !fs.existsSync(abs)) continue;
      const st = fs.statSync(abs);
      totalBytes += st.size;
      resolved.push({ id, abs, size: st.size });
    }
    if (!resolved.length) return res.status(400).json({ success: false, error: '所选快照不存在或已删除' });
    if (totalBytes > EXPORT_LIMITS.maxTotalBytes) {
      return res.status(400).json({ success: false, error: '总大小超过 512MB 上限，请分批导出' });
    }

    const ts = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const zipName = `live-snapshots-${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);

    const archive = new ZipArchive({ zlib: { level: 6 } });
    archive.on('error', (err) => {
      console.error('[liveSnapshots] 打包失败:', err.message);
      res.destroy();
    });
    res.on('close', () => {
      try { archive.abort(); } catch (_) { /* 已结束则忽略 */ }
    });
    archive.pipe(res);

    const used = new Map();
    for (const f of resolved) {
      let entry = f.id;
      const n = used.get(entry) || 0;
      used.set(entry, n + 1);
      if (n > 0) entry = `${entry.slice(0, -4)}(${n}).jpg`;
      archive.file(f.abs, { name: entry });
    }
    archive.finalize().catch((e) => console.error('[liveSnapshots] finalize 失败:', e.message));
  } catch (e) {
    console.error('[liveSnapshots] 导出失败:', e.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
