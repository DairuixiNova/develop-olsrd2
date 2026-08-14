/**
 * 现场直播流辅助接口（dualcom 直播页签使用，经 broadband 后端中转 ZLM）
 *
 * 鉴权：所有 ZLM 调用由 services/zlmediakit.js 自动附带 ?secret=，
 *       浏览器侧不接触 secret、不直连 ZLM 管理端点。
 *
 *  - GET  /:id/snap                      实时截图（image/jpeg 直通）
 *  - POST /:id/record/start              开始 MP4 录制（幂等）
 *  - POST /:id/record/stop               停止录制（幂等）
 *  - GET  /:id/record/status             录制状态 {recording}
 *  - GET  /:id/record-files              历史录制文件列表（getMp4RecordFile）
 *  - GET  /:id/record-files/download     下载/播放录制文件（支持 HTTP Range）
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const zlmediakit = require('../services/zlmediakit');
const recordingConfig = require('../config.recording');

const router = express.Router();

/** streamId 白名单字符集（防注入） */
function parseId(raw) {
  const s = String(raw || '');
  return /^[A-Za-z0-9_\-.]{1,128}$/.test(s) ? s : null;
}

/** 录制文件根目录解析：优先 ZLM 返回的绝对 rootPath，回退 ZLM 根 + mp4SavePath */
function resolveRecordRoot(rootPath) {
  const cfg = recordingConfig.getConfig();
  const ZLM_ROOT = path.join(__dirname, '../../../zlmediakit');
  if (rootPath && path.isAbsolute(rootPath)) return path.normalize(rootPath);
  const rel = rootPath || cfg.mp4SavePath || './www';
  return path.normalize(path.join(ZLM_ROOT, rel));
}

/** 归一化 getMp4RecordFile 的 paths 条目（字符串或 {path,size,time} 对象均兼容） */
function normalizeRecordPaths(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .map((p) => {
      if (typeof p === 'string') return { rel: p.replace(/\\/g, '/') };
      const rel = String(p?.path || p?.name || '').replace(/\\/g, '/');
      return { rel, size: p?.size || 0, time: p?.time || null };
    })
    .filter((p) => p.rel);
}

/** 流式返回文件（支持单段 Range / 206，模式同 dualcom videos 路由） */
function serveFile(req, res, abs) {
  let total;
  try {
    total = fs.statSync(abs).size;
  } catch (_) {
    return res.status(404).json({ success: false, error: '录制文件不存在' });
  }

  const mime = 'video/mp4';
  const range = req.headers.range;

  if (typeof range === 'string' && !range.includes(',')) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start = null;
    let end = null;

    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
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

    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    return res.end();
  }

  res.writeHead(200, {
    'Content-Length': total,
    'Accept-Ranges': 'bytes',
    'Content-Type': mime,
  });
  fs.createReadStream(abs).pipe(res);
}

// ---------- 实时截图 ----------
router.get('/:id/snap', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  let upstream;
  try {
    upstream = await zlmediakit.getSnap(id);
  } catch (e) {
    console.error('[liveStreams] 截图请求失败:', e.message);
    return res.status(502).json({ success: false, error: `截图请求失败: ${e.message}` });
  }

  const ct = String(upstream.headers['content-type'] || 'image/jpeg');
  if (upstream.statusCode !== 200 || ct.includes('json')) {
    // ZLM 返回 JSON 错误（-100 鉴权失败 / 流不存在等）
    let body = '';
    upstream.on('data', (c) => { body += c; });
    upstream.on('end', () => {
      let msg = '截图失败';
      try { msg = JSON.parse(body).msg || msg; } catch (_) { /* ignore */ }
      res.status(502).json({ success: false, error: msg });
    });
    return;
  }

  res.setHeader('Content-Type', ct);
  res.setHeader('Cache-Control', 'no-store');
  upstream.pipe(res);
  upstream.on('error', () => {
    if (!res.headersSent) res.status(502).json({ success: false, error: '截图传输中断' });
    else res.destroy();
  });
});

// ---------- 录制控制 ----------
router.post('/:id/record/start', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  try {
    const r = await zlmediakit.startRecordStream(id);
    if (r && r.code === 0) return res.json({ success: true, recording: true });
    if (r && /已经|正在|already|exist/i.test(String(r.msg || ''))) {
      return res.json({ success: true, recording: true, already: true });
    }
    return res.status(400).json({ success: false, error: r?.msg || '开始录制失败' });
  } catch (e) {
    console.error('[liveStreams] 开始录制失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

router.post('/:id/record/stop', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  try {
    const r = await zlmediakit.stopRecordStream(id);
    if (r && r.code === 0) return res.json({ success: true, recording: false });
    if (r && /尚未|未开启|没有录制|not recording|not start|不存在/i.test(String(r.msg || ''))) {
      return res.json({ success: true, recording: false, already: true });
    }
    return res.status(400).json({ success: false, error: r?.msg || '停止录制失败' });
  } catch (e) {
    console.error('[liveStreams] 停止录制失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

router.get('/:id/record/status', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  try {
    const r = await zlmediakit.isRecordStream(id);
    if (r && r.code === 0) return res.json({ success: true, recording: !!r.status });
    return res.status(502).json({ success: false, error: r?.msg || '查询录制状态失败' });
  } catch (e) {
    console.error('[liveStreams] 查询录制状态失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

// ---------- 录制文件 ----------
router.get('/:id/record-files', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  try {
    const r = await zlmediakit.getMp4RecordFiles(id);
    if (!r || r.code !== 0) {
      return res.status(502).json({ success: false, error: r?.msg || '获取录制文件失败' });
    }
    const files = normalizeRecordPaths(r.paths || r.files)
      .map((p) => ({
        name: path.posix.basename(p.rel),
        path: p.rel,
        size: p.size,
        modifiedAt: p.time,
      }))
      .sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));

    res.json({ success: true, data: { rootPath: r.rootPath || r.root_path || null, files } });
  } catch (e) {
    console.error('[liveStreams] 获取录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

router.get('/:id/record-files/download', async (req, res) => {
  const id = parseId(req.params.id);
  const file = String(req.query.file || '');
  if (!id || !file) return res.status(400).json({ success: false, error: '缺少 file 参数' });

  try {
    // 安全：文件必须出现在 ZLM 当次返回的列表中，且解析后不越界
    const r = await zlmediakit.getMp4RecordFiles(id);
    if (!r || r.code !== 0) {
      return res.status(502).json({ success: false, error: r?.msg || '获取录制文件失败' });
    }
    const all = normalizeRecordPaths(r.paths || r.files);
    const matched = all.find((p) => p.rel === file || p.rel.endsWith(`/${file}`));
    if (!matched) return res.status(404).json({ success: false, error: '录制文件不存在' });

    const root = resolveRecordRoot(r.rootPath || r.root_path || null);
    const abs = path.resolve(root, matched.rel);
    if (!abs.startsWith(root + path.sep)) {
      return res.status(400).json({ success: false, error: '非法文件路径' });
    }
    return serveFile(req, res, abs);
  } catch (e) {
    console.error('[liveStreams] 下载录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

module.exports = router;
