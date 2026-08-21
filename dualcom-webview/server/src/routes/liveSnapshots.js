/**
 * 现场直播快照接口（持久化 JPEG）
 *
 *  - POST /                上传快照（base64 dataURL）
 *  - GET  /                分页列表（streamId / 时间范围 / 排序）
 *  - GET  /:id/file        访问图片
 *  - DELETE /:id           删除
 *  - POST /batch-delete    批量删除
 *  - POST /export          ZIP 导出
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const db = require('../db');
const storage = require('../storage');
const { requireAuth } = require('../auth');
const { streamExport } = require('../services/export');

const router = express.Router();

const MAX_BYTES = 2 * 1024 * 1024; // 2MB

function parseId(raw) {
  const s = String(raw || '');
  return /^[A-Za-z0-9_\-.]{1,128}$/.test(s) ? s : null;
}

function parsePositiveInt(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    streamId: row.stream_id,
    url: `/api/v1/live-snapshots/${row.id}/file`,
    mimeType: row.mime_type,
    size: row.size,
    width: row.width,
    height: row.height,
    capturedAt: row.captured_at,
  };
}

/** 解析 dataURL：仅接受 image/jpeg，返回 Buffer */
function decodeJpegDataUrl(dataUrl) {
  const m = /^data:image\/(jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_BYTES) return null;
  // JPEG 魔数校验
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  return buf;
}

// POST / - 上传快照
router.post('/', requireAuth, async (req, res) => {
  const streamId = parseId(req.body?.streamId);
  const buf = decodeJpegDataUrl(req.body?.dataUrl);
  if (!streamId) return res.status(400).json({ success: false, error: '无效的 streamId' });
  if (!buf) return res.status(400).json({ success: false, error: '仅支持 2MB 以内的 JPEG 快照' });

  try {
    let width = null;
    let height = null;
    try {
      const meta = await sharp(buf).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;
    } catch (_) { /* 忽略尺寸读取失败 */ }

    const storedRel = await storage.saveBuffer(buf, 'snapshots', 'jpg');
    const row = db.insertLiveSnapshot({
      streamId,
      storedFilename: storedRel,
      mimeType: 'image/jpeg',
      size: buf.length,
      width,
      height,
      capturedAt: Date.now(),
    });
    res.json({ success: true, data: toDto(row) });
  } catch (e) {
    console.error('[liveSnapshots] 上传失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// GET / - 列表
router.get('/', (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 24, 1), 96);
    const sort = String(req.query.sort || 'time').toLowerCase();
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    const result = db.listLiveSnapshots({
      page,
      pageSize,
      sort,
      order,
      streamId: String(req.query.streamId || '').trim() || null,
      dateFrom: Number(req.query.dateFrom) || undefined,
      dateTo: Number(req.query.dateTo) || undefined,
    });
    res.json({
      success: true,
      data: {
        list: result.list.map(toDto),
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
      },
    });
  } catch (e) {
    console.error('[liveSnapshots] 列表查询失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// GET /:id/file - 图片
router.get('/:id/file', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getLiveSnapshotById(id);
  const abs = row ? storage.absPath(row.stored_filename) : null;
  if (!row || !abs || !fs.existsSync(abs)) {
    return res.status(404).json({ success: false, error: '快照不存在' });
  }
  res.setHeader('Content-Type', row.mime_type || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  fs.createReadStream(abs).pipe(res);
});

// DELETE /:id
router.delete('/:id', requireAuth, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });
  try {
    const row = db.deleteLiveSnapshot(id);
    if (!row) return res.status(404).json({ success: false, error: '快照不存在' });
    await storage.remove(row.stored_filename);
    res.json({ success: true, data: { id: row.id } });
  } catch (e) {
    console.error('[liveSnapshots] 删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /batch-delete
router.post('/batch-delete', requireAuth, async (req, res) => {
  const ids = db.sanitizeIdList(req.body?.ids);
  if (!ids.length) return res.status(400).json({ success: false, error: 'ids 不能为空' });
  if (ids.length > 200) return res.status(400).json({ success: false, error: '单次最多删除 200 条' });
  try {
    const rows = db.batchDeleteLiveSnapshots(ids);
    await Promise.all(rows.map((r) => storage.remove(r.stored_filename)));
    res.json({ success: true, data: { deleted: rows.length } });
  } catch (e) {
    console.error('[liveSnapshots] 批量删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /export - ZIP
router.post('/export', (req, res) => {
  streamExport('snapshots', req, res);
});

module.exports = router;
