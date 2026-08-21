/**
 * 录制清理守护进程（RTMP 化后：统一 type=1 体系，只清 ZLM www/record/live）
 *
 * 清理范围白名单：bb_record（RV1106 录制）与 live（ZLM 缓存录制），各为
 * <recordRoot>/<app>/<stream>/<date>/；
 * 由 recordFiles.findLiveRecordRoot() 定位根（其路径必然以 /live 结尾，见下方断言）。
 * ⚠️ 绝不扫描/删除 dc_record（dualcom 现场采集显式录制 app='dc_record' 的落盘目录）——
 * 所有遍历起点都是白名单 app 根，dc_record 不在任何遍历路径上；findLiveRecordRoot
 * 返回值若非对应 app 名结尾则中止（防将来重构误伤）。
 *
 * 职责：
 *  1. 每日凌晨 3 点：按保留天数删除过期「日期目录」（整目录删除，比逐文件更简单可靠）
 *  2. 每小时：磁盘空间低于阈值时，从最旧日期目录开始强制删除
 */

const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const cleanupConfig = require('../config.cleanup');
const { findLiveRecordRoot } = require('./recordFiles');

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

const CLEANUP_STATE_FILE = path.join(__dirname, '../data/cleanup_state.json');

function formatLocalTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
         `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(msg, type = 'INFO') {
  const time = formatLocalTime();
  const line = `[${time}] [${type}] [Cleanup] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

async function readCleanupState() {
  try {
    return JSON.parse(await fsPromises.readFile(CLEANUP_STATE_FILE, 'utf-8'));
  } catch (e) {
    return { lastCleanup: null, totalDeleted: 0, totalFreed: 0 };
  }
}

async function saveCleanupState(state) {
  await fsPromises.mkdir(path.dirname(CLEANUP_STATE_FILE), { recursive: true });
  await fsPromises.writeFile(CLEANUP_STATE_FILE, JSON.stringify(state, null, 2));
}

/** 白名单：允许清理的录制 app 目录（dc_record 属 dualcom 用户显式录制，绝不清理）。
 *  顺序即强制磁盘清理的删除优先级：live（缓存垃圾）先于 bb_record（用户录制）。 */
const CLEANUP_APPS = ['live', 'bb_record'];

/** 安全获取各清理根；断言防重构误伤 dc_record：
 *  - app='live'      → 根 = <record>/live（basename 即 live）
 *  - app='bb_record' → 根 = <record>/bb_record/record/live（上两级 basename 即 bb_record） */
function getCleanupRoots() {
  const roots = [];
  for (const app of CLEANUP_APPS) {
    const root = findLiveRecordRoot(app);
    if (!root) continue;
    const ok = app === 'live'
      ? path.basename(root) === 'live'
      : path.basename(path.dirname(path.dirname(root))) === app;
    if (!ok) {
      log(`安全断言失败：录制根不属于 ${app} 白名单目录（${root}），跳过！`, 'ERROR');
      continue;
    }
    roots.push({ app, root });
  }
  return roots;
}

/**
 * 枚举 live 根下所有「日期目录」：<live>/<stream>/<YYYY-MM-DD>
 * 返回 [{ dir, stream, date, mtimeMs, size }]，按日期字符串升序（最旧在前）
 */
async function listDateDirs(liveRoot) {
  const result = [];
  let streamDirs;
  try {
    streamDirs = await fsPromises.readdir(liveRoot, { withFileTypes: true });
  } catch (e) {
    return result;
  }
  for (const sd of streamDirs) {
    if (!sd.isDirectory()) continue;
    const streamDir = path.join(liveRoot, sd.name);
    let dateDirs;
    try {
      dateDirs = await fsPromises.readdir(streamDir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const dd of dateDirs) {
      if (!dd.isDirectory()) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dd.name)) continue;   // 只认日期目录
      const dir = path.join(streamDir, dd.name);
      let size = 0;
      try {
        const files = await fsPromises.readdir(dir, { withFileTypes: true });
        for (const f of files) {
          if (!f.isFile()) continue;
          try {
            const st = await fsPromises.stat(path.join(dir, f.name));
            size += st.size;
          } catch (_) {}
        }
      } catch (_) {}
      result.push({ dir, stream: sd.name, date: dd.name, mtimeMs: Date.parse(dd.name + 'T00:00:00Z') || 0, size });
    }
  }
  result.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return result;
}

async function removeDateDir(entry) {
  await fsPromises.rm(entry.dir, { recursive: true, force: true });
}

/**
 * 按保留天数删除过期日期目录（保留期按 app 分设：live 用 cacheRetentionDays，
 * bb_record 用 retentionDays；0 表示该 app 永久保存）
 */
async function cleanupExpiredFiles() {
  const roots = getCleanupRoots();
  if (!roots.length) {
    log('未找到可清理的录制根目录，跳过过期清理');
    return { deleted: 0, freed: 0 };
  }

  const config = cleanupConfig.getConfig();
  const retentionFor = (app) => (app === 'live' ? config.cacheRetentionDays : config.retentionDays);

  const now = Date.now();
  log(`开始清理过期录制（${CLEANUP_APPS.map((a) => `${a}=${retentionFor(a)}天`).join('/')}，dc_record 不清理）`);

  let deletedCount = 0;
  let freedBytes = 0;

  for (const { app, root } of roots) {
    const retentionDays = retentionFor(app);
    if (retentionDays === 0) {
      log(`app=${app} 保留天数设置为永久保存，跳过过期清理`);
      continue;
    }
    const cutoffTime = new Date(now - retentionDays * 24 * 60 * 60 * 1000);
    const dateDirs = await listDateDirs(root);
    for (const entry of dateDirs) {
      if (entry.mtimeMs && entry.mtimeMs < cutoffTime.getTime()) {
        try {
          await removeDateDir(entry);
          deletedCount++;
          freedBytes += entry.size;
          log(`已删除过期录制目录: ${app}/${entry.stream}/${entry.date} (${formatBytes(entry.size)})`);
        } catch (e) {
          log(`删除失败: ${entry.dir} - ${e.message}`, 'ERROR');
        }
      }
    }
  }

  log(`过期清理完成: 删除 ${deletedCount} 个日期目录，释放 ${formatBytes(freedBytes)}`);

  const state = await readCleanupState();
  state.lastCleanup = new Date().toISOString();
  state.totalDeleted = (state.totalDeleted || 0) + deletedCount;
  state.totalFreed = (state.totalFreed || 0) + freedBytes;
  await saveCleanupState(state);

  return { deleted: deletedCount, freed: freedBytes };
}

/**
 * 磁盘空间检查与强制清理（从最旧日期目录开始整目录删除）
 */
async function checkDiskSpaceAndCleanup() {
  const roots = getCleanupRoots();
  if (!roots.length) {
    return { success: true };
  }

  const config = cleanupConfig.getConfig();

  let freeSpace;
  try {
    const stats = fs.statfsSync ? fs.statfsSync(roots[0].root) : null;
    freeSpace = stats
      ? (stats.free !== undefined ? stats.free : stats.bfree * stats.bsize)
      : 10 * 1024 * 1024 * 1024;
  } catch (e) {
    log(`获取磁盘空间失败: ${e.message}，使用默认值`, 'WARN');
    freeSpace = 10 * 1024 * 1024 * 1024;
  }

  log(`磁盘空间检测: ${formatBytes(freeSpace)} 可用${freeSpace >= config.diskSpaceThreshold ? '' : '，空间不足'}`);

  if (freeSpace >= config.diskSpaceThreshold) {
    return { success: true, freeSpace, aboveThreshold: true };
  }

  log('磁盘空间不足，开始强制清理（从最旧日期目录删除）', 'WARN');

  let deletedCount = 0;
  let freedBytes = 0;

  for (const { app, root } of roots) {
    const dateDirs = await listDateDirs(root);
    for (const entry of dateDirs) {
      if (freeSpace >= config.diskSpaceThreshold) break;
      try {
        await removeDateDir(entry);
        deletedCount++;
        freedBytes += entry.size;
        freeSpace += entry.size;
        log(`[强制清理] 已删除: ${app}/${entry.stream}/${entry.date} (${formatBytes(entry.size)})`);
      } catch (e) {
        log(`[强制清理] 删除失败: ${entry.dir} - ${e.message}`, 'ERROR');
      }
    }
    if (freeSpace >= config.diskSpaceThreshold) break;
  }

  log(`[强制清理] 完成: 删除 ${deletedCount} 个日期目录，释放 ${formatBytes(freedBytes)}`);
  return { success: true, freeSpace, deleted: deletedCount, freed: freedBytes, aboveThreshold: freeSpace >= config.diskSpaceThreshold };
}

/**
 * 直播快照清理（2026-08-16 复盘补漏：live-snapshots 此前永不回收）
 *
 * 扫描 server/data/live-snapshots/<streamId>/<epoch>_<rand>.jpg，
 * 删除 mtime 超过 snapshotRetentionDays 的文件（0 = 永久保存），
 * 随后清理变空的流目录。只动快照目录，绝不触碰录制目录。
 */
const SNAP_ROOT = path.join(__dirname, '../data/live-snapshots');

async function cleanupSnapshots() {
  const config = cleanupConfig.getConfig();
  const retentionDays = config.snapshotRetentionDays;
  if (retentionDays === 0) {
    log('快照保留天数=永久保存（0），跳过快照清理');
    return { deleted: 0, freed: 0 };
  }
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let deleted = 0;
  let freed = 0;

  let streamDirs;
  try {
    streamDirs = await fsPromises.readdir(SNAP_ROOT, { withFileTypes: true });
  } catch (_) {
    return { deleted: 0, freed: 0 }; // 目录不存在/不可读，视为无快照
  }

  for (const sd of streamDirs) {
    if (!sd.isDirectory()) continue;
    const streamDir = path.join(SNAP_ROOT, sd.name);
    let files;
    try {
      files = await fsPromises.readdir(streamDir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    let removedAny = false;
    for (const f of files) {
      if (!f.isFile() || !f.name.toLowerCase().endsWith('.jpg')) continue;
      const abs = path.join(streamDir, f.name);
      try {
        const st = await fsPromises.stat(abs);
        if (st.mtimeMs < cutoff) {
          await fsPromises.unlink(abs);
          deleted++;
          freed += st.size;
          removedAny = true;
        }
      } catch (_) { /* 文件已被删除等，忽略 */ }
    }
    if (removedAny) {
      // 流目录已空则一并删除，避免残留空目录
      try {
        const rest = await fsPromises.readdir(streamDir);
        if (rest.length === 0) await fsPromises.rmdir(streamDir);
      } catch (_) { /* 忽略 */ }
    }
  }

  if (deleted > 0) {
    log(`快照清理完成: 删除 ${deleted} 个过期快照，释放 ${formatBytes(freed)}（保留期 ${retentionDays} 天）`);
  }
  return { deleted, freed };
}

async function runCleanupTask() {
  log('开始执行清理任务...');
  try {
    const expiredResult = await cleanupExpiredFiles();
    const diskResult = await checkDiskSpaceAndCleanup();
    const snapResult = await cleanupSnapshots();
    return { expired: expiredResult, disk: diskResult, snapshots: snapResult, timestamp: new Date().toISOString() };
  } catch (e) {
    log(`清理任务异常: ${e.message}`, 'ERROR');
    return { error: e.message, timestamp: new Date().toISOString() };
  }
}

// ==================== 定时任务守护进程 ====================

let cleanupIntervalId = null;
let dailyCleanupTimeoutId = null;

function getNext3AM() {
  const now = new Date();
  const next3AM = new Date(now);
  next3AM.setHours(3, 0, 0, 0);
  if (next3AM <= now) {
    next3AM.setDate(next3AM.getDate() + 1);
  }
  return next3AM;
}

function startDailyCleanup() {
  runCleanupTask().catch(e => log(`初始清理任务失败: ${e.message}`, 'ERROR'));

  const next3AM = getNext3AM();
  const delayMs = next3AM.getTime() - Date.now();

  log(`每日清理已启动，下次清理时间: ${formatLocalTime(next3AM)} (${Math.round(delayMs / 1000 / 60)} 分钟后)`);

  dailyCleanupTimeoutId = setTimeout(function scheduleNext() {
    runCleanupTask()
      .then(result => {
        if (result.error) {
          log(`每日清理执行失败: ${result.error}`, 'ERROR');
        } else {
          log(`每日清理执行完成: 删除 ${result.expired.deleted} 个过期日期目录`);
        }
      })
      .catch(e => log(`每日清理异常: ${e.message}`, 'ERROR'));
    dailyCleanupTimeoutId = setTimeout(scheduleNext, 24 * 60 * 60 * 1000);
  }, delayMs);
}

function stopDailyCleanup() {
  if (dailyCleanupTimeoutId) {
    clearTimeout(dailyCleanupTimeoutId);
    dailyCleanupTimeoutId = null;
    log('每日清理已停止');
  }
}

function startDiskSpaceMonitor() {
  const checkInterval = 60 * 60 * 1000; // 1小时
  log(`磁盘空间监控已启动，检查间隔: ${checkInterval / 1000 / 60} 分钟`);
  cleanupIntervalId = setInterval(async () => {
    try {
      const result = await checkDiskSpaceAndCleanup();
      if (result.deleted > 0) {
        log(`磁盘空间告警: 已强制清理 ${result.deleted} 个日期目录`);
      }
    } catch (e) {
      log(`磁盘空间监控异常: ${e.message}`, 'ERROR');
    }
  }, checkInterval);
}

function stopDiskSpaceMonitor() {
  if (cleanupIntervalId) {
    clearInterval(cleanupIntervalId);
    cleanupIntervalId = null;
    log('磁盘空间监控已停止');
  }
}

function startDaemon() {
  log('录像清理守护进程启动（白名单 bb_record/live，dc_record 不清理）...');
  startDailyCleanup();
  startDiskSpaceMonitor();
  log('录像清理守护进程已启动');
}

function stopDaemon() {
  stopDailyCleanup();
  stopDiskSpaceMonitor();
  log('录像清理守护进程已停止');
}

function getDaemonStatus() {
  return {
    running: cleanupIntervalId !== null || dailyCleanupTimeoutId !== null,
    nextCleanup: dailyCleanupTimeoutId ? getNext3AM().toISOString() : null
  };
}

module.exports = {
  startDaemon,
  stopDaemon,
  runCleanupTask,
  cleanupExpiredFiles,
  cleanupSnapshots,
  checkDiskSpaceAndCleanup,
  getDaemonStatus,
  listDateDirs,
  getCleanupRoots,
  log
};
