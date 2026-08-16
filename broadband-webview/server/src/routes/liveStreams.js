/**
 * 现场直播流辅助接口（dualcom 直播页签使用，经 broadband 后端中转 ZLM）
 *
 * 鉴权：所有 ZLM 调用由 services/zlmediakit.js 自动附带 ?secret=，
 *       浏览器侧不接触 secret、不直连 ZLM 管理端点。
 *
 *  - GET  /auto-record                   自动录制开关（服务器持久化，所有前端共用）
 *  - PUT  /auto-record                   修改自动录制开关 { enabled }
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
const liveRecordWatchdog = require('../services/liveRecordWatchdog');
const {
  parseId,
  resolveRecordRoot,
  collectMp4RecordFiles,
  resolveRecordFilePath,
  serveFile,
  recordCustomizedBase,
} = require('../services/recordFiles');
const { appForStream } = require('../services/streamRegistry');

const router = express.Router();

// ---------- 自动录制开关（服务器端唯一真源，多前端页面状态一致） ----------
const LIVE_CONFIG_FILE = path.join(__dirname, '../data/live_config.json');
let liveConfigWriteLock = false;

async function readLiveConfig() {
  try {
    const raw = await fs.promises.readFile(LIVE_CONFIG_FILE, 'utf-8');
    const cfg = JSON.parse(raw);
    return { autoRecord: !!cfg.autoRecord };
  } catch (_) {
    return { autoRecord: false }; // 默认关闭
  }
}

async function saveLiveConfig(cfg) {
  if (liveConfigWriteLock) throw new Error('配置正在写入，请稍后重试');
  liveConfigWriteLock = true;
  try {
    await fs.promises.mkdir(path.dirname(LIVE_CONFIG_FILE), { recursive: true });
    await fs.promises.writeFile(LIVE_CONFIG_FILE, JSON.stringify(cfg, null, 2));
  } finally {
    liveConfigWriteLock = false;
  }
}

router.get('/auto-record', async (req, res) => {
  try {
    const cfg = await readLiveConfig();
    res.json({ success: true, data: { enabled: cfg.autoRecord } });
  } catch (e) {
    console.error('[liveStreams] 读取自动录制配置失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.put('/auto-record', async (req, res) => {
  try {
    const enabled = !!req.body?.enabled;
    const cfg = await readLiveConfig();
    cfg.autoRecord = enabled;
    await saveLiveConfig(cfg);
    console.log(`[liveStreams] 自动录制开关已更新: ${enabled} (ip=${req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?'})`);
    res.json({ success: true, data: { enabled } });
  } catch (e) {
    console.error('[liveStreams] 保存自动录制配置失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ---------- ZLM on_publish 推流钩子 ----------
/**
 * ZLM 推流时回调（config.ini [hook] on_publish 指向本路由）。
 * ZLM 默认对所有推流自动 MP4 缓存录制（[protocol] enable_mp4=1），
 * 导致 isRecording 恒为 true（前端 REC 徽标永远亮）且 www/record/live 无限堆积。
 * 这里按后端"自动录制"开关回写 enable_mp4：
 *  - 开 → 该路推流从一开始自动录制（服务端行为，不依赖页面在线）
 *  - 关（默认）→ 不缓存录制；现场直播页手动/自动录制仍可随时经 startRecord 显式开启
 */
router.post('/publish-hook', async (req, res) => {
  try {
    const { app, stream, vhost } = req.body || {};
    const cfg = await readLiveConfig();
    const enableMp4 = !!cfg.autoRecord;
    console.log(`[liveStreams] on_publish: ${vhost}/${app}/${stream} → enable_mp4=${enableMp4}`);
    res.json({ code: 0, msg: 'success', enable_mp4: enableMp4 });
  } catch (e) {
    // hook 失败会拒绝推流，务必兜底放行（仅关闭缓存录制）
    console.error('[liveStreams] on_publish 处理失败，放行推流并关闭缓存录制:', e.message);
    res.json({ code: 0, msg: 'success', enable_mp4: false });
  }
});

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

/** 录制启动审计日志：定位"谁在触发录制"（多客户端/旧页面场景诊断用） */
function logRecordAction(action, id, req) {
  try {
    const fs = require('fs');
    const path = require('path');
    const file = path.join(__dirname, '../../log/record-actions.log');
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date();
    const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?';
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    fs.appendFileSync(file, `[${ts}] ${action} stream=${id} ip=${ip} ua=${ua}\n`);
  } catch (_) { /* 审计日志失败不影响主流程 */ }
}

router.post('/:id/record/start', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: '无效的 streamId' });

  logRecordAction('START', id, req);
  try {
    const label = await appForStream(id);   // bb_record / dc_record（两来源物理分离）
    // ZLM 录制源流 app 固定为 live；customized_path 控制落盘目录（<www>/record/<label>）
    const cp = recordCustomizedBase(label);
    if (!cp) {
      return res.status(500).json({ success: false, error: '无法定位录制目录' });
    }

    // 缓存录制（enable_mp4）与显式录制共用 app='live' 录制 key：直接 startRecord 会命中
    // 缓存任务返回"already"，造成显式录制假成功、文件落 live/ 不可见（R3 同根源）。
    // 判断：正在录制但分离目录今日无文件 → 当前是缓存录制，先停后启；否则按幂等处理。
    const rr = await zlmediakit.isRecordStream(id, 'live');
    const recording = !!(rr && rr.code === 0 && rr.status);
    const today = (() => {
      const pad = (n) => String(n).padStart(2, '0');
      const d = new Date();
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    })();
    const { files } = await collectMp4RecordFiles(id, label);
    const hasExplicitToday = files.some((f) => String(f.rel || '').split('/')[0] === today);

    if (recording && hasExplicitToday) {
      // 已是本流的显式录制（含后端重启后仍在录制的场景），幂等返回
      liveRecordWatchdog.markExplicit(id);
      return res.json({ success: true, data: { recording: true, already: true } });
    }
    if (recording) {
      // 缓存录制占用录制 key：停缓存并删除刚停的缓存分片（live/ 只会有缓存文件）
      await liveRecordWatchdog.stopCacheRecording(id);
    }

    const r = await zlmediakit.startRecordStream(id, 'live', cp);
    if (r && (r.code === 0 || /已经|正在|already|exist/i.test(String(r.msg || '')))) {
      liveRecordWatchdog.markExplicit(id); // 用户显式录制：录制看门狗不再干预
    }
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

  logRecordAction('STOP', id, req);

  try {
    const r = await zlmediakit.stopRecordStream(id, 'live');
    if (r && (r.code === 0 || /尚未|未开启|没有录制|not recording|not start|不存在/i.test(String(r.msg || '')))) {
      liveRecordWatchdog.unmarkExplicit(id); // 显式停止：解除看门狗保护
    }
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
    const r = await zlmediakit.isRecordStream(id, 'live');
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
    const label = await appForStream(id);
    const { rootPath, files } = await collectMp4RecordFiles(id, label);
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
    const label = await appForStream(id);
    const abs = await resolveRecordFilePath(id, dir, name, label);
    return serveFile(req, res, abs);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, error: e.message });
    console.error('[liveStreams] 下载录制文件失败:', e.message);
    return res.status(502).json({ success: false, error: e.message });
  }
});

module.exports = router;
