/**
 * 图片接口：POST /api/v1/images（multipart）+ 列表/详情/删除/文件访问
 *
 * 契约与 dualcom 安卓端 ImageRepository/ImageDto 逐字段一致：
 * 请求 form-data：file（image/jpeg）、remark?、deviceId
 * 响应：{ success:true, data: ImageData } / { success:false, error }
 * ImageData: id,url,thumbnailUrl,originalFilename,mimeType,size,width,height,remark,uploadedAt
 */

const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const storage = require('../storage');
const { requireAuth } = require('../auth');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.imageMaxBytes, files: 1 },
});

/** JPEG magic bytes：FF D8 FF */
function isJpeg(buf) {
  return buf && buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
}

/** 数据库行 → dualcom ImageData（相对路径 URL，经统一前端代理可达） */
function toImageDto(row) {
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
    uploadedAt: row.uploaded_at,
  };
}

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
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
      if (!isJpeg(req.file.buffer)) {
        return res.status(400).json({ success: false, error: '仅支持 JPG/JPEG 格式' });
      }

      // 原图元数据 + 缩略图（校 EXIF 方向、剥离 EXIF、宽 400px）
      const metadata = await sharp(req.file.buffer).metadata();
      const thumbnailBuffer = await sharp(req.file.buffer)
        .rotate()
        .resize({ width: config.thumbnailWidth, withoutEnlargement: true })
        .jpeg({ quality: config.thumbnailQuality })
        .toBuffer();

      const remark = String(req.body.remark || '').slice(0, 200) || null;
      const deviceId = String(req.body.deviceId || '').slice(0, 64) || null;
      const uploadedAt = Date.now();

      // 入库前先落盘（相对路径由 db 记录），失败时回滚
      savedRel = await storage.saveBuffer(req.file.buffer, 'images', 'jpg');
      thumbRel = await storage.saveBuffer(thumbnailBuffer, 'images', 'jpg');

      const row = db.insertImage({
        originalFilename: req.file.originalname || 'photo.jpg',
        storedFilename: savedRel,
        mimeType: 'image/jpeg',
        size: req.file.size,
        width: metadata.width || null,
        height: metadata.height || null,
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
 * Query: page(1+), pageSize(1-100, 默认20), order(asc|desc, 默认desc), keyword(按 remark 模糊)
 */
router.get('/', (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 20, 1), 100);
    const order = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    const keyword = String(req.query.keyword || '').trim().slice(0, 100) || null;

    const result = db.listImages({ page, pageSize, order, keyword });
    res.json({
      success: true,
      data: {
        list: result.list.map(toImageDto),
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
  res.json({ success: true, data: toImageDto(row) });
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
    // 按 id 寻址、内容不可变 → 长缓存
    res.setHeader('Cache-Control', 'public, max-age=86400');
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
