/**
 * 视频接口：POST /api/v1/videos（multipart）+ 列表/详情/删除/流式播放（Range）
 *
 * 契约与 dualcom 安卓端 VideoRepository/VideoDto 逐字段一致：
 * 请求 form-data：file（MP4/MOV/3GP）、remark?、deviceId、durationMs?
 * 响应：{ success:true, data: VideoData } / { success:false, error }
 * VideoData: id,url,originalFilename,mimeType,size,durationMs,width,height,remark,uploadedAt
 * 注意：容器按 ftyp major brand 精确识别，按真实格式落盘/记 mime；originalFilename 的
 * 扩展名按真实格式修正（安卓端固定生成 .mp4 名）；文件字节本身不做任何转码。
 */

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const storage = require('../storage');
const { requireAuth } = require('../auth');
const { streamExport } = require('../services/export');
const { decodeUploadName, normalizeOriginalName } = require('../filename');

const router = express.Router();

// 大文件（≤200MB）用磁盘存储：临时目录 → 校验通过后 rename 进存储区
const tempDir = storage.ensureTempDir('videos');
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, tempDir),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`),
  }),
  limits: { fileSize: config.videoMaxBytes, files: 1 },
});

const MP4 = { ext: 'mp4', mime: 'video/mp4' };
const THREE_GP = { ext: '3gp', mime: 'video/3gpp' };

/** ISO BMFF major brand → { ext, mime }（视频容器白名单；avif/heic 等图片品牌刻意不在内） */
const VIDEO_BRANDS = {
  // MP4 家族
  isom: MP4, iso2: MP4, iso3: MP4, iso4: MP4, iso5: MP4, iso6: MP4,
  mp41: MP4, mp42: MP4, avc1: MP4, dash: MP4, mmp4: MP4, msdh: MP4, msix: MP4,
  'M4V ': MP4, 'F4V ': MP4,
  // MOV（QuickTime）
  'qt  ': { ext: 'mov', mime: 'video/quicktime' },
  // 3GP 家族
  '3gp1': THREE_GP, '3gp2': THREE_GP, '3gp3': THREE_GP, '3gp4': THREE_GP, '3gp5': THREE_GP,
  '3g2a': THREE_GP, '3g2b': THREE_GP, '3g2c': THREE_GP,
};

/**
 * 读取文件头识别视频容器（仅读 12 字节，与现 ftyp 校验同成本）。
 * 返回 { ext, mime }；非 ftyp 文件、未知品牌（含图片容器）返回 null → 400。
 */
function inspectVideo(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (n < 12 || buf.toString('ascii', 4, 8) !== 'ftyp') return null;
    return VIDEO_BRANDS[buf.toString('ascii', 8, 12)] || null;
  } catch (_) {
    return null;
  }
}

/** 数据库行 → dualcom VideoData（相对路径 URL） */
function toVideoDto(row, tags = []) {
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
    deviceName: row.device_name,
    uploadedAt: row.uploaded_at,
    tags,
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

/** 解析数值型 query 参数（缺失/非法返回 undefined） */
function parseNumParam(raw) {
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** 解析列表通用参数（与 images 列表一致） */
function parseListParams(query) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const pageSize = Math.min(Math.max(parseInt(query.pageSize, 10) || 24, 1), 96);
  const sort = String(query.sort || 'time').toLowerCase();
  const order = String(query.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const keyword = String(query.keyword || '').trim().slice(0, 100) || null;
  const deviceId = String(query.deviceId || '').trim().slice(0, 64) || null;
  const tagIds = query.tagIds || null;
  return {
    page, pageSize, sort, order, keyword, deviceId, tagIds,
    dateFrom: parseNumParam(query.dateFrom),
    dateTo: parseNumParam(query.dateTo),
  };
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
      const info = inspectVideo(tmpPath);
      if (!info) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        return res.status(400).json({ success: false, error: '仅支持 MP4/MOV/3GP 格式的视频' });
      }

      const remark = String(req.body.remark || '').slice(0, 200) || null;
      const deviceId = String(req.body.deviceId || '').slice(0, 64) || null;
      const deviceName = String(req.body.deviceName || '').slice(0, 64) || null;
      const durationMs = parseIntOrNull(req.body.durationMs);
      const width = parseIntOrNull(req.body.width);
      const height = parseIntOrNull(req.body.height);
      const uploadedAt = Date.now();
      if (deviceId) db.upsertDevice(deviceId, deviceName, uploadedAt);

      const storedRel = await storage.moveFileFrom(tmpPath, 'videos', info.ext);
      const row = db.insertVideo({
        originalFilename: normalizeOriginalName(decodeUploadName(req.file.originalname), info.ext),
        storedFilename: storedRel,
        mimeType: info.mime,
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
 * Query: page(1+), pageSize(1-96, 默认24), sort(time|size|name|duration, 默认time), order(asc|desc),
 *        keyword(文件名或备注模糊), deviceId(精确), tagIds(逗号分隔, AND), dateFrom/dateTo(毫秒)
 */
router.get('/', (req, res) => {
  try {
    const p = parseListParams(req.query);
    const result = db.listVideos(p);
    const tagsMap = db.getTagsForVideos(result.list.map((r) => r.id));
    res.json({
      success: true,
      data: {
        list: result.list.map((row) => toVideoDto(row, tagsMap[row.id] || [])),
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
  const tagsMap = db.getTagsForVideos([id]);
  res.json({ success: true, data: toVideoDto(row, tagsMap[id] || []) });
});

/**
 * GET /api/v1/videos/:id/download - 视频下载（Content-Disposition: attachment）
 */
router.get('/:id/download', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getVideoById(id);
  const abs = row ? storage.absPath(row.stored_filename) : null;
  if (!row || !abs || !fs.existsSync(abs)) {
    return res.status(404).json({ success: false, error: '视频不存在' });
  }
  const fallbackExt = String(row.stored_filename || '').split('.').pop() || 'mp4';
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(row.original_filename || `video-${id}.${fallbackExt}`)}`);
  const total = fs.statSync(abs).size;
  res.writeHead(200, {
    'Content-Length': total,
    'Accept-Ranges': 'bytes',
    'Content-Type': row.mime_type || 'video/mp4',
  });
  fs.createReadStream(abs).pipe(res);
});

/**
 * PUT /api/v1/videos/:id - 编辑备注/标签 { remark?, tagIds? }
 */
router.put('/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const body = req.body || {};
  const patch = {};
  if (body.remark !== undefined) {
    patch.remark = String(body.remark).slice(0, 200);
  }
  if (body.tagIds !== undefined) {
    if (!Array.isArray(body.tagIds)) {
      return res.status(400).json({ success: false, error: 'tagIds 必须为数组' });
    }
    patch.tagIds = db.sanitizeIdList(body.tagIds).slice(0, 30);
  }

  try {
    const row = db.updateVideo(id, patch);
    if (!row) return res.status(404).json({ success: false, error: '视频不存在' });
    const tagsMap = db.getTagsForVideos([id]);
    res.json({ success: true, data: toVideoDto(row, tagsMap[id] || []) });
  } catch (e) {
    console.error('[videos] 编辑失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/videos/batch-delete - 批量删除 { ids: [] }（上限 200）
 */
router.post('/batch-delete', requireAuth, async (req, res) => {
  const ids = db.sanitizeIdList(req.body?.ids);
  if (!ids.length) return res.status(400).json({ success: false, error: 'ids 不能为空' });
  if (ids.length > 200) return res.status(400).json({ success: false, error: '单次最多删除 200 条' });

  try {
    const rows = db.batchDeleteVideos(ids);
    if (!rows.length) return res.status(404).json({ success: false, error: '视频不存在' });
    await Promise.all(rows.map((r) => storage.remove(r.stored_filename)));
    res.json({ success: true, data: { deleted: rows.length } });
  } catch (e) {
    console.error('[videos] 批量删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/videos/batch-tag - 批量打标签 { ids: [], tagIds: [], mode?: 'add'|'set' }
 */
router.post('/batch-tag', requireAuth, (req, res) => {
  const ids = db.sanitizeIdList(req.body?.ids);
  const tagIds = db.sanitizeIdList(req.body?.tagIds);
  const mode = String(req.body?.mode || 'add').toLowerCase() === 'set' ? 'set' : 'add';
  if (!ids.length || !tagIds.length) return res.status(400).json({ success: false, error: 'ids/tagIds 不能为空' });
  if (ids.length > 200) return res.status(400).json({ success: false, error: '单次最多处理 200 条' });

  try {
    const n = db.batchTagVideos(ids, tagIds, mode);
    res.json({ success: true, data: { changed: n, ids: ids.length } });
  } catch (e) {
    console.error('[videos] 批量打标签失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/videos/export - ZIP 导出 { ids?: [] } 或 { filters?: {...列表参数} }
 */
router.post('/export', (req, res) => {
  streamExport('videos', req, res);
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
