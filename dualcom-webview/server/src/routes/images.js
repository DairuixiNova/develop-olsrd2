/**
 * 图片接口：POST /api/v1/images（multipart）+ 列表/详情/删除/文件访问
 *
 * 契约与 dualcom 安卓端 ImageRepository/ImageDto 逐字段一致：
 * 请求 form-data：file（JPG/PNG/GIF/WebP/BMP/TIFF/AVIF/HEIF）、remark?、deviceId
 * 响应：{ success:true, data: ImageData } / { success:false, error }
 * ImageData: id,url,thumbnailUrl,originalFilename,mimeType,size,width,height,remark,uploadedAt
 * 注意：originalFilename 的扩展名按真实内容格式修正（dualcom 安卓端固定生成 .jpg 名，即使内容是 PNG）；文件字节本身不做任何转码。
 */

const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const storage = require('../storage');
const { requireAuth } = require('../auth');
const { streamExport } = require('../services/export');
const { decodeUploadName, normalizeOriginalName } = require('../filename');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.imageMaxBytes, files: 1 },
});

/**
 * 支持的照片格式 → { 落盘扩展名, MIME 类型 }。
 * 探测以 sharp（libvips）实际解码结果为准，不信任客户端声明的 Content-Type 或文件名；
 * SVG 刻意排除：内联下发 image/svg+xml 可携带脚本，存在 XSS 风险。
 */
const FORMATS = {
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  png: { ext: 'png', mime: 'image/png' },
  gif: { ext: 'gif', mime: 'image/gif' },
  webp: { ext: 'webp', mime: 'image/webp' },
  bmp: { ext: 'bmp', mime: 'image/bmp' },
  tiff: { ext: 'tiff', mime: 'image/tiff' },
  avif: { ext: 'avif', mime: 'image/avif' },
  heif: { ext: 'heif', mime: 'image/heif' },
};

const SUPPORTED_LABEL = 'JPG/PNG/GIF/WebP/BMP/TIFF/AVIF/HEIF';

/**
 * libvips 把 AVIF 与 HEIF 统一上报为 'heif'，这里按 ISO BMFF 'ftyp' major brand 细分，
 * 保证 AVIF 落盘扩展名与 MIME（image/avif）正确；识别不出时按 HEIF 兜底。
 */
function heifSubtype(buf) {
  if (buf && buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis') return { ext: 'avif', mime: 'image/avif' };
    if (/^(heic|heix|hevc|hevx|mif1|msf1|hevm|heim|heis|hevs)$/.test(brand)) {
      return { ext: 'heif', mime: 'image/heif' };
    }
  }
  return null;
}

/**
 * 解析图片 Buffer → { ext, mime, width, height }。
 * 只读文件头（metadata 不整帧解码），未知格式/损坏文件/空文件抛错，由调用方转 400。
 */
async function inspectImage(buf) {
  const meta = await sharp(buf).metadata();
  const fmt = (meta.format === 'heif' ? heifSubtype(buf) : null) || FORMATS[meta.format];
  if (!fmt) {
    const e = new Error(`仅支持 ${SUPPORTED_LABEL} 格式的图片`);
    e.status = 400;
    throw e;
  }
  return {
    ext: fmt.ext,
    mime: fmt.mime,
    width: meta.width || null,
    height: meta.height || null,
  };
}

/** 数据库行 → dualcom ImageData（相对路径 URL，经统一前端代理可达） */
function toImageDto(row, tags = []) {
  if (!row) return null;
  return {
    id: row.id,
    url: `/api/v1/images/${row.id}/file`,
    thumbnailUrl: `/api/v1/images/${row.id}/thumbnail`,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    size: row.size,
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

/** 解析数值型 query 参数（缺失/非法返回 undefined） */
function parseNumParam(raw) {
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** 解析列表通用参数（images/videos 共用语义） */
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
 * POST /api/v1/images - 上传图片
 */
router.post('/', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? '文件大小超过限制（最大 10MB）'
        : (err.message || '上传失败');
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
        .json({ success: false, error: msg });
    }

    let savedRel = null;
    let thumbRel = null;
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, error: '缺少文件字段 file' });
      }

      // 按真实解码结果确定格式与宽高（不信任客户端 mimetype/文件名）；未知格式/损坏文件 → 400
      let info;
      try {
        info = await inspectImage(req.file.buffer);
      } catch (e) {
        const msg = e.status === 400 ? e.message : '图片文件无法解析或已损坏';
        return res.status(e.status || 400).json({ success: false, error: msg });
      }

      // 缩略图统一 JPEG：校 EXIF 方向、透明底铺白（PNG/GIF/WebP 透明区域不黑化）、宽 400px
      const thumbnailBuffer = await sharp(req.file.buffer)
        .rotate()
        .resize({ width: config.thumbnailWidth, withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: config.thumbnailQuality })
        .toBuffer();

      const remark = String(req.body.remark || '').slice(0, 200) || null;
      const deviceId = String(req.body.deviceId || '').slice(0, 64) || null;
      const deviceName = String(req.body.deviceName || '').slice(0, 64) || null;
      const uploadedAt = Date.now();
      if (deviceId) db.upsertDevice(deviceId, deviceName, uploadedAt);

      // 入库前先落盘（相对路径由 db 记录），原图按真实格式原样保存，失败时回滚
      savedRel = await storage.saveBuffer(req.file.buffer, 'images', info.ext);
      thumbRel = await storage.saveBuffer(thumbnailBuffer, 'images', 'jpg');

      const row = db.insertImage({
        originalFilename: normalizeOriginalName(decodeUploadName(req.file.originalname), info.ext),
        storedFilename: savedRel,
        mimeType: info.mime,
        size: req.file.size,
        width: info.width,
        height: info.height,
        thumbnailFilename: thumbRel,
        thumbnailSize: thumbnailBuffer.length,
        remark,
        deviceId,
        uploadedAt,
      });

      res.json({ success: true, data: toImageDto(row) });
    } catch (e) {
      console.error('[images] 上传失败:', e.message);
      // 回滚已落盘文件
      if (savedRel) await storage.remove(savedRel).catch(() => {});
      if (thumbRel) await storage.remove(thumbRel).catch(() => {});
      res.status(500).json({ success: false, error: e.message });
    }
  });
});

/**
 * GET /api/v1/images - 分页列表
 * Query: page(1+), pageSize(1-96, 默认24), sort(time|size|name, 默认time), order(asc|desc),
 *        keyword(文件名或备注模糊), deviceId(精确), tagIds(逗号分隔, AND), dateFrom/dateTo(毫秒)
 */
router.get('/', (req, res) => {
  try {
    const p = parseListParams(req.query);
    const result = db.listImages(p);
    const tagsMap = db.getTagsForImages(result.list.map((r) => r.id));
    res.json({
      success: true,
      data: {
        list: result.list.map((row) => toImageDto(row, tagsMap[row.id] || [])),
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
      },
    });
  } catch (e) {
    console.error('[images] 列表查询失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/v1/images/:id - 详情
 */
router.get('/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getImageById(id);
  if (!row) return res.status(404).json({ success: false, error: '图片不存在' });
  const tagsMap = db.getTagsForImages([id]);
  res.json({ success: true, data: toImageDto(row, tagsMap[id] || []) });
});

/**
 * GET /api/v1/images/:id/download - 原图下载（Content-Disposition: attachment）
 */
router.get('/:id/download', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  const row = db.getImageById(id);
  const abs = row ? storage.absPath(row.stored_filename) : null;
  if (!row || !abs) {
    return res.status(404).json({ success: false, error: '图片不存在' });
  }
  const fallbackExt = String(row.stored_filename || '').split('.').pop() || 'jpg';
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(row.original_filename || `photo-${id}.${fallbackExt}`)}`);
  res.sendFile(abs);
});

/**
 * PUT /api/v1/images/:id - 编辑备注/标签 { remark?, tagIds? }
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
    const row = db.updateImage(id, patch);
    if (!row) return res.status(404).json({ success: false, error: '图片不存在' });
    const tagsMap = db.getTagsForImages([id]);
    res.json({ success: true, data: toImageDto(row, tagsMap[id] || []) });
  } catch (e) {
    console.error('[images] 编辑失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/images/batch-delete - 批量删除 { ids: [] }（上限 200）
 */
router.post('/batch-delete', requireAuth, async (req, res) => {
  const ids = db.sanitizeIdList(req.body?.ids);
  if (!ids.length) return res.status(400).json({ success: false, error: 'ids 不能为空' });
  if (ids.length > 200) return res.status(400).json({ success: false, error: '单次最多删除 200 张' });

  try {
    const rows = db.batchDeleteImages(ids);
    if (!rows.length) return res.status(404).json({ success: false, error: '图片不存在' });
    await Promise.all(rows.map((r) => storage.remove(r.stored_filename)));
    await Promise.all(rows.map((r) => (r.thumbnail_filename ? storage.remove(r.thumbnail_filename) : null)));
    res.json({ success: true, data: { deleted: rows.length } });
  } catch (e) {
    console.error('[images] 批量删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/images/batch-tag - 批量打标签 { ids: [], tagIds: [], mode?: 'add'|'set' }
 */
router.post('/batch-tag', requireAuth, (req, res) => {
  const ids = db.sanitizeIdList(req.body?.ids);
  const tagIds = db.sanitizeIdList(req.body?.tagIds);
  const mode = String(req.body?.mode || 'add').toLowerCase() === 'set' ? 'set' : 'add';
  if (!ids.length || !tagIds.length) return res.status(400).json({ success: false, error: 'ids/tagIds 不能为空' });
  if (ids.length > 200) return res.status(400).json({ success: false, error: '单次最多处理 200 张' });

  try {
    const n = db.batchTagImages(ids, tagIds, mode);
    res.json({ success: true, data: { changed: n, ids: ids.length } });
  } catch (e) {
    console.error('[images] 批量打标签失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/v1/images/export - ZIP 导出 { ids?: [] } 或 { filters?: {...列表参数} }
 */
router.post('/export', (req, res) => {
  streamExport('images', req, res);
});

/**
 * DELETE /api/v1/images/:id - 删除（记录 + 原图 + 缩略图）
 */
router.delete('/:id', requireAuth, async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

  try {
    const row = db.deleteImage(id);
    if (!row) return res.status(404).json({ success: false, error: '图片不存在' });
    await storage.remove(row.stored_filename);
    if (row.thumbnail_filename) await storage.remove(row.thumbnail_filename);
    res.json({ success: true, data: { id: row.id } });
  } catch (e) {
    console.error('[images] 删除失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/v1/images/:id/file - 原图（二进制）
 * GET /api/v1/images/:id/thumbnail - 缩略图（二进制）
 */
function serveImageFile(field) {
  return (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: '无效的 id' });

    const row = db.getImageById(id);
    const rel = row ? row[field] : null;
    const abs = rel ? storage.absPath(rel) : null;
    if (!row || !abs) {
      return res.status(404).json({ success: false, error: '图片不存在' });
    }
    // 按 id 寻址、内容不可变 → 长缓存；缩略图恒为 JPEG，原图以入库 mime_type 为准
    const mime = field === 'thumbnail_filename'
      ? 'image/jpeg'
      : (row.mime_type || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(abs, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ success: false, error: '图片不存在' });
      }
    });
  };
}

router.get('/:id/file', serveImageFile('stored_filename'));
router.get('/:id/thumbnail', serveImageFile('thumbnail_filename'));

module.exports = router;
