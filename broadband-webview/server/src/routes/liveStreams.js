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

/** 从 getMp4RecordFile 的 paths 提取条目名（字符串或 {file_path,...} 对象条目均兼容） */
function pathEntries(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((p) => (typeof p === 'string' ? p : String(p?.file_path || p?.path || p?.file_name || p?.name || '')))
    .map((s) => s.replace(/\\/g, '/'))
    .filter(Boolean);
}

/** 汇总某流全部日期的 mp4 文件（先列日期目录，再逐日取实际文件） */
async function collectMp4RecordFiles(id) {
  const dirResp = await zlmediakit.getMp4RecordFiles(id);
  if (!dirResp || dirResp.code !== 0) {
    throw new Error(dirResp?.msg || '获取录制文件失败');
  }
  const d0 = dirResp.data || {};
  const rootPath = d0.rootPath || d0.root_path || null;
  const dirs = pathEntries(d0.paths).filter((s) => parseId(s)); // 日期目录须通过白名单
  const files = [];
  for (const dir of dirs) {
    try {
      const fResp = await zlmediakit.getMp4RecordFiles(id, dir);
      if (!fResp || fResp.code !== 0) {
        console.warn(`[liveStreams] 获取 ${id} 在 ${dir} 的录制文件失败:`, fResp?.msg);
        continue;
      }
      const names = pathEntries(fResp?.data?.paths).filter((s) => parseId(s));
      for (const name of names) files.push({ rel: `${dir}/${name}`, name });
    } catch (e) {
      console.warn(`[liveStreams] 获取 ${id} 在 ${dir} 的录制文件失败:`, e.message);
    }
  }
  return { rootPath, files };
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
    // 安全：文件名必须出现在 ZLM 对应日期目录的列表中，且解析后不越界
    const r = await zlmediakit.getMp4RecordFiles(id, dir);
    if (!r || r.code !== 0) {
      return res.status(502).json({ success: false, error: r?.msg || '获取录制文件失败' });
    }
    const d = r.data || {};
    if (!pathEntries(d.paths).includes(name)) {
      return res.status(404).json({ success: false, error: '录制文件不存在' });
    }

    const root = resolveRecordRoot(d.rootPath || d.root_path || null);
    const abs = path.resolve(root, name);
    // root 可能带尾部分隔符（ZLM rootPath 以 / 结尾），先剥离再拼 path.sep，避免双分隔符导致误判越界
    const base = root.replace(/[\\/]+$/, '');
    if (!abs.startsWith(base + path.sep)) {
      return res.status(400).json({ success: false, error: '非法文件路径' });
    }
    return serveFile(req, res, abs);
  } catch (e) {
    console.error('[liveStreams] 下载录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

module.exports = router;
