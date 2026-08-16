/**
 * 现场直播录制文件（ZLM MP4）共享助手
 *
 * 由 routes/liveStreams.js 与 routes/liveRecordings.js 共用：
 *  - 路径/ID 安全校验
 *  - ZLM getMp4RecordFile 的「先列日期目录、再逐日取文件」聚合（ZLM 优先，磁盘兜底）
 *  - 录制根目录确定性推导（不依赖在线流，支持离线流发现）
 *  - 流式文件服务（HTTP Range / 206）
 */
const fs = require('fs');
const path = require('path');
const zlmediakit = require('./zlmediakit');
const cleanupConfig = require('../config.cleanup');

/** streamId / 目录名 / 文件名 白名单字符集（防注入） */
function parseId(raw) {
  const s = String(raw || '');
  return /^[A-Za-z0-9_\-.]{1,128}$/.test(s) ? s : null;
}

/** 录制文件根目录解析：优先 ZLM 返回的绝对 rootPath，回退 ZLM 根 + mp4SavePath */
function resolveRecordRoot(rootPath) {
  const cfg = cleanupConfig.getConfig();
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

// ---------- 录制根目录确定性推导（离线流发现用，不依赖在线流） ----------

/** 读取 ZLM config.ini 的 mp4_save_path（缺省 ./www） */
function readZlmMp4SavePath() {
  const cfgPath = path.join(__dirname, '../../../zlmediakit/config/config.ini');
  try {
    const content = fs.readFileSync(cfgPath, 'utf-8');
    const m = content.match(/^[ \t]*mp4_save_path[ \t]*=[ \t]*(.+?)[ \t]*$/m);
    return m ? m[1] : './www';
  } catch (_) {
    return './www';
  }
}

/** 找到 MediaServer 可执行文件所在目录（跨 windows/linux、x64/aarch64）。
 *  仓库内可能同时存在 linux/x64 与 linux/aarch64 两套二进制，
 *  优先选择与当前运行架构匹配的目录，避免录制定制路径写错位置。 */
function findZlmExeDir(zlmRoot) {
  const exeNames = new Set(['MediaServer.exe', 'MediaServer']);
  const found = [];
  let queue = [zlmRoot];
  for (let depth = 0; depth < 4 && queue.length; depth++) {
    const next = [];
    for (const dir of queue) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isFile() && exeNames.has(e.name)) found.push(path.dirname(full));
        if (e.isDirectory()) next.push(full);
      }
    }
    queue = next;
  }
  if (!found.length) return null;
  const archDir = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const preferred = found.find((d) => d.split(path.sep).includes(archDir));
  return preferred || found[0];
}

/** 回退：在 zlmRoot 下扫描「父目录为 record 的 <app> 目录」 */
function scanRecordAppDir(root, appName, maxDepth) {
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    if (depth > maxDepth) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name === appName && path.basename(dir) === 'record') return full;
      stack.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

const _liveRecordRootCache = new Map(); // app -> 根目录（undefined 未解析/null 未找到）
/** 录制根目录：<MediaServer exeDir>/<mp4_save_path>/record/<app>
 *  app 区分来源：bb_record（RV1106）/ dc_record（dualcom）/ live（ZLM 缓存） */
function findLiveRecordRoot(app = 'live') {
  if (_liveRecordRootCache.has(app)) return _liveRecordRootCache.get(app);
  const zlmRoot = path.join(__dirname, '../../../zlmediakit');
  const mp4 = readZlmMp4SavePath();
  const exeDir = findZlmExeDir(zlmRoot);
  let found = null;
  if (exeDir) {
    const base = path.resolve(exeDir, mp4, 'record');
    // app='live'：ZLM 缓存录制标准布局 record/live/<stream>/<date>
    // 来源 app（bb_record/dc_record）：startRecord 带 customized_path=<base>/<app> 的布局
    //   = <base>/<app>/record/live/<stream>/<date>
    const candidate = app === 'live'
      ? path.join(base, 'live')
      : path.join(base, app, 'record', 'live');
    if (fs.existsSync(candidate)) found = candidate;
  }
  if (!found && app === 'live') found = scanRecordAppDir(zlmRoot, 'live', 6);
  // 自定义来源目录（bb_record/dc_record）由首次录制才创建：未命中时不缓存 null，
  // 否则目录创建后仍会命中旧缓存导致列表为空（板端实测踩坑）
  if (found || app === 'live') _liveRecordRootCache.set(app, found);
  return found;
}

/** startRecord customized_path 前缀（绝对路径）：<exeDir>/<mp4>/record/<app> */
function recordCustomizedBase(app) {
  const zlmRoot = path.join(__dirname, '../../../zlmediakit');
  const mp4 = readZlmMp4SavePath();
  const exeDir = findZlmExeDir(zlmRoot);
  if (!exeDir) return null;
  return path.resolve(exeDir, mp4, 'record', app);
}

/** 磁盘直接遍历某流全部日期的 mp4 文件（离线流兜底） */
function collectMp4FilesFromDisk(streamId, app = 'live') {
  const base = findLiveRecordRoot(app);
  if (!base) return { rootPath: null, files: [] };
  const streamDir = path.join(base, streamId);
  const files = [];
  if (fs.existsSync(streamDir)) {
    let dateDirs;
    try { dateDirs = fs.readdirSync(streamDir, { withFileTypes: true }); } catch (_) { dateDirs = []; }
    for (const d of dateDirs) {
      if (!d.isDirectory()) continue;
      const dateDir = path.join(streamDir, d.name);
      let names;
      try { names = fs.readdirSync(dateDir, { withFileTypes: true }); } catch (_) { continue; }
      for (const f of names) {
        if (!f.isFile() || !f.name.toLowerCase().endsWith('.mp4')) continue;
        files.push({ rel: `${d.name}/${f.name}`, name: f.name });
      }
    }
  }
  return { rootPath: streamDir, files };
}

/** 汇总某流全部日期的 mp4 文件：ZLM 优先，磁盘兜底 */
async function collectMp4RecordFiles(id, app = 'live') {
  if (app !== 'live') {
    // 来源录制目录（bb_record/dc_record）由 customized_path 控制，ZLM 列表接口不覆盖，直接磁盘扫描
    return collectMp4FilesFromDisk(id, app);
  }
  try {
    const dirResp = await zlmediakit.getMp4RecordFiles(id, null, app);
    if (dirResp && dirResp.code === 0) {
      const d0 = dirResp.data || {};
      const rootPath = d0.rootPath || d0.root_path || null;
      const dirs = pathEntries(d0.paths).filter((s) => parseId(s));
      const files = [];
      for (const dir of dirs) {
        try {
          const fResp = await zlmediakit.getMp4RecordFiles(id, dir, app);
          if (!fResp || fResp.code !== 0) {
            console.warn(`[recordFiles] 获取 ${id} 在 ${dir} 的录制文件失败:`, fResp?.msg);
            continue;
          }
          const names = pathEntries(fResp?.data?.paths).filter((s) => parseId(s));
          for (const name of names) files.push({ rel: `${dir}/${name}`, name });
        } catch (e) {
          console.warn(`[recordFiles] 获取 ${id} 在 ${dir} 的录制文件失败:`, e.message);
        }
      }
      if (files.length) return { rootPath, files };
    }
  } catch (e) {
    console.warn(`[recordFiles] ZLM 获取 ${id} 录制文件失败，回退文件系统:`, e.message);
  }
  return collectMp4FilesFromDisk(id, app);
}

/**
 * 校验并解析某流某日的单个录制文件 → 绝对路径。
 * 安全：优先 ZLM 列表校验；ZLM 不可用时回退文件系统（存在性 + 越界校验）。
 * 失败抛带 .status 的错误（400/404/502）。
 */
async function resolveRecordFilePath(streamId, dir, name, app = 'live') {
  if (app !== 'live') {
    // 来源录制目录（bb_record/dc_record）：跳过 ZLM 查询，直接磁盘解析
    const base = findLiveRecordRoot(app);
    if (!base) {
      const e = new Error('无法定位录制根目录');
      e.status = 502;
      throw e;
    }
    const abs = path.resolve(base, streamId, dir, name);
    const baseNorm = base.replace(/[\/]+$/, '');
    if (!abs.startsWith(baseNorm + path.sep)) {
      const e = new Error('非法文件路径');
      e.status = 400;
      throw e;
    }
    if (!fs.existsSync(abs)) {
      const e = new Error('录制文件不存在');
      e.status = 404;
      throw e;
    }
    return abs;
  }
  try {
    const r = await zlmediakit.getMp4RecordFiles(streamId, dir, app);
    if (r && r.code === 0) {
      const d = r.data || {};
      if (pathEntries(d.paths).includes(name)) {
        const root = resolveRecordRoot(d.rootPath || d.root_path || null);
        const abs = path.resolve(root, name);
        const base = root.replace(/[\\/]+$/, '');
        if (abs.startsWith(base + path.sep)) return abs;
        const e = new Error('非法文件路径');
        e.status = 400;
        throw e;
      }
    }
  } catch (e) {
    if (e.status) throw e;
    console.warn(`[recordFiles] ZLM 解析 ${streamId}/${dir}/${name} 失败，回退文件系统:`, e.message);
  }

  const base = findLiveRecordRoot(app);
  if (!base) {
    const e = new Error('无法定位录制根目录');
    e.status = 502;
    throw e;
  }
  const abs = path.resolve(base, streamId, dir, name);
  const baseNorm = base.replace(/[\\/]+$/, '');
  if (!abs.startsWith(baseNorm + path.sep)) {
    const e = new Error('非法文件路径');
    e.status = 400;
    throw e;
  }
  if (!fs.existsSync(abs)) {
    const e = new Error('录制文件不存在');
    e.status = 404;
    throw e;
  }
  return abs;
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

module.exports = {
  recordCustomizedBase,
  parseId,
  resolveRecordRoot,
  pathEntries,
  collectMp4RecordFiles,
  resolveRecordFilePath,
  findLiveRecordRoot,
  collectMp4FilesFromDisk,
  serveFile,
};
