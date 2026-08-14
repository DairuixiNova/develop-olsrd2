/**
 * 视频接口：POST /api/v1/videos（multipart）+ 列表/详情/删除/流式播放（Range）
 *
 * 契约与 dualcom 安卓端 VideoRepository/VideoDto 逐字段一致：
 * 请求 form-data：file（video/mp4）、remark?、deviceId、durationMs?
 * 响应：{ success:true, data: VideoData } / { success:false, error }
 * VideoData: id,url,originalFilename,mimeType,size,durationMs,width,height,remark,uploadedAt
 */

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const storage = require('../storage');
const { requireAuth } = require('../auth');

const router = express.Router();

// 大文件（≤200MB）用磁盘存储：临时目录 → 校验通过后 rename 进存储区
const tempDir = storage.ensureTempDir('videos');
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, tempDir),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.mp4`),
  }),
  limits: { fileSize: config.videoMaxBytes, files: 1 },
});

/** MP4 magic bytes：offset 4 起为 'ftyp' */
function isMp4(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    return buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp';
  } catch (_) {
    return false;
  }
}

/** 数据库行 → dualcom VideoData（相对路径 URL） */
function toVideoDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    url: `/api/v1/videos/${row.id}/file`,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    size: row.size,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    remark: row.remark,
    deviceId: row.device_id,
    uploadedAt: row.uploaded_at,
  };
}

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseIntOrNull(raw) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * POST /api/v1/videos - 上传视频
 */
router.post('/', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? '文件大小超过限制（最大 200MB）'
        : (err.message || '上传失败');
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
        .json({ success: false, error: msg });
    }

    const tmpPath = req.file ? req.file.path : null;
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, error: '缺少文件字段 file' });
      }
      if (!isMp4(tmpPath)) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        return res.status(400).json({ success: false, error: '仅支持 MP4 格式' });
      }

      const remark = String(req.body.remark || '').slice(0, 200) || null;
      const deviceId = String(req.body.deviceId || '').slice(0, 64) || null;
      const durationMs = parseIntOrNull(req.body.durationMs);
      const width = parseIntOrNull(req.body.width);
      const height = parseIntOrNull(req.body.height);
      const uploadedAt = Date.now();

      const storedRel = await storage.moveFileFrom(tmpPath, 'videos', 'mp4');
      const row = db.insertVideo({
        originalFilename: req.file.originalname || 'video.mp4',
        storedFilename: storedRel,
        mimeType: 'video/mp4',
        size: req.file.size,
        durationMs,
        width,
        height,
        remark,
        deviceId,
        uploadedAt,
      });

      res.json({ success: true, data: toVideoDto(row) });
    } catch (e) {
      console.error('[videos] 上传失败:', e.message);
      // 失败时清理临时文件（已入库则记录在案，仅当 move 之后才可能残留）
      if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
      res.status(500).json({ success: false, error: e.message });
    }
  });
});

/**
 * GET /api/v1/videos - 分页列表
 */
router.get('/', (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 20, 1), 100);
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    const keyword = String(req.query.keyword || '').trim().slice(0, 100) || null;

    const result = db.listVideos({ page, pageSize, order, keyword });
    res.json({
      success: true,
      data: {
        list: result.list.map(toVideoDto),
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
      },
    });
  } catch (e) {
    console.error('[videos] 列表查询失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/v1/videos/:id - 详情
 */
router.get('/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getVideoById(id);
  if (!row) return res.status(404).json({ success: false, error: '视频不存在' });
  res.json({ success: true, data: toVideoDto(row) });
});

/**
 * DELETE /api/v1/videos/:id - 删除（记录 + 文件）
 */
router.delete('/:id', requireAuth, async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  try {
    const row = db.deleteVideo(id);
    if (!row) return res.status(404).json({ success: false, error: '视频不存在' });
    await storage.remove(row.stored_filename);
    res.json({ success: true, data: { id: row.id } });
  } catch (e) {
    console.error('[videos] 删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/v1/videos/:id/file - 流式播放，支持 HTTP Range（206 Partial Content）
 * 支持 `bytes=start-end`、`bytes=start-`、后缀式 `bytes=-N`；多段 Range 简化为整文件。
 */
router.get('/:id/file', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getVideoById(id);
  const abs = row ? storage.absPath(row.stored_filename) : null;
  if (!row || !abs || !fs.existsSync(abs)) {
    return res.status(404).json({ success: false, error: '视频不存在' });
  }

  const total = fs.statSync(abs).size;
  const mime = row.mime_type || 'video/mp4';
  const range = req.headers.range;

  if (typeof range === 'string' && !range.includes(',')) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start = null;
    let end = null;

    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
        // 后缀式：bytes=-N → 最后 N 字节
        const suffix = parseInt(m[2], 10);
        if (Number.isFinite(suffix) && suffix > 0) {
          start = Math.max(total - suffix, 0);
          end = total - 1;
        }
      } else {
        start = parseInt(m[1], 10);
        end = m[2] === '' ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
      }
    }

    if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': mime,
      });
      fs.createReadStream(abs, { start, end }).pipe(res);
      return;
    }

    // Range 非法/不可满足
    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    return res.end();
  }

  // 无 Range 或多段 Range：整文件
  res.writeHead(200, {
    'Content-Length': total,
    'Accept-Ranges': 'bytes',
    'Content-Type': mime,
  });
  fs.createReadStream(abs).pipe(res);
});

module.exports = router;
