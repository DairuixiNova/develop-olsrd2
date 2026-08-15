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
const {
  parseId,
  resolveRecordRoot,
  collectMp4RecordFiles,
  resolveRecordFilePath,
  serveFile,
} = require('../services/recordFiles');

const router = express.Router();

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
    if (r && r.code === 0) return res.json({ success: true, data: { recording: true } });
    if (r && /已经|正在|already|exist/i.test(String(r.msg || ''))) {
      return res.json({ success: true, data: { recording: true, already: true } });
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
    if (r && r.code === 0) return res.json({ success: true, data: { recording: false } });
    if (r && /尚未|未开启|没有录制|not recording|not start|不存在/i.test(String(r.msg || ''))) {
      return res.json({ success: true, data: { recording: false, already: true } });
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
    if (r && r.code === 0) return res.json({ success: true, data: { recording: !!r.status } });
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
    const { rootPath, files } = await collectMp4RecordFiles(id);
    const root = resolveRecordRoot(rootPath);
    const list = files
      .map((f) => {
        let size = null;
        let modifiedAt = null;
        try {
          const st = fs.statSync(path.resolve(root, f.rel));
          size = st.size;
          modifiedAt = st.mtimeMs;
        } catch (_) { /* 文件可能已被清理，保留 null */ }
        return { name: f.name, path: f.rel, size, modifiedAt };
      })
      .sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));

    res.json({ success: true, data: { rootPath, files: list } });
  } catch (e) {
    console.error('[liveStreams] 获取录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

router.get('/:id/record-files/download', async (req, res) => {
  const id = parseId(req.params.id);
  const file = String(req.query.file || '');
  if (!id || !file) return res.status(400).json({ success: false, error: '缺少 file 参数' });

  // file 形如 "<日期目录>/<文件名>"（由 record-files 返回的 path 构造）
  const seg = file.split('/');
  if (seg.length !== 2) return res.status(400).json({ success: false, error: '非法文件路径' });
  const [dir, name] = seg;
  if (!parseId(dir) || !parseId(name)) {
    return res.status(400).json({ success: false, error: '非法文件路径' });
  }

  try {
    const abs = await resolveRecordFilePath(id, dir, name);
    return serveFile(req, res, abs);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, error: e.message });
    console.error('[liveStreams] 下载录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

module.exports = router;
