/**
 * 录像清理守护进程
 * 负责：
 * 1. 每日定时清理过期录像
 * 2. 磁盘空间检查与强制清理
 * 3. 录像状态持久化
 */

const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const recordingConfig = require('../config.recording');

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

// 清理状态文件
const CLEANUP_STATE_FILE = path.join(__dirname, '../data/cleanup_state.json');

/**
 * 日志记录
 */
// function formatLocalTime(date = new Date()) {
//   const pad = (n) => String(n).padStart(2, '0');
//   return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
// }

function log(msg, type = 'INFO') {
  const time = formatLocalTime();
  const line = `[${time}] [${type}] [Cleanup] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

/**
 * 确保目录存在
 */
async function ensureDir(dirPath) {
  try {
    await fsPromises.mkdir(dirPath, { recursive: true });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 读取清理状态
 */
async function readCleanupState() {
  try {
    const data = await fsPromises.readFile(CLEANUP_STATE_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return { lastCleanup: null, totalDeleted: 0, totalFreed: 0 };
  }
}

/**
 * 保存清理状态
 */
async function saveCleanupState(state) {
  await ensureDir(path.dirname(CLEANUP_STATE_FILE));
  await fsPromises.writeFile(CLEANUP_STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * 获取录像目录所有文件
 */
async function getAllRecordingFiles(dir, files = []) {
  if (!fs.existsSync(dir)) {
    return files;
  }

  const entries = await fsPromises.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await getAllRecordingFiles(fullPath, files);
    } else if (entry.isFile() && (entry.name.endsWith('.mp4') || entry.name.endsWith('.flv'))) {
      const stat = await fsPromises.stat(fullPath);
      files.push({
        path: fullPath,
        name: entry.name,
        size: stat.size,
        mtime: stat.mtime,
        ctime: stat.ctime
      });
    }
  }

  return files;
}

/**
 * 格式化字节大小
 */
function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * 删除过期录像
 * 根据保留天数删除超期文件（按修改时间 mtime 判断）
 */
async function cleanupExpiredFiles() {
  const config = recordingConfig.getConfig();
  const recordingsDir = recordingConfig.getRecordingsDir();

  if (!config.enabled) {
    log('录像功能未启用，跳过清理');
    return { deleted: 0, freed: 0 };
  }

  if (!fs.existsSync(recordingsDir)) {
    log('录像目录不存在，跳过清理');
    return { deleted: 0, freed: 0 };
  }

  // 保留天数 0 表示永久保存
  if (config.retentionDays === 0) {
    log('保留天数设置为永久保存，跳过过期清理');
    return { deleted: 0, freed: 0 };
  }

  const now = Date.now();
  const maxAge = config.retentionDays * 24 * 60 * 60 * 1000; // 转换为毫秒
  const cutoffTime = new Date(now - maxAge);

  log(`开始清理过期录像，阈值: ${config.retentionDays} 天前 (${cutoffTime.toISOString()})`);

  const allFiles = await getAllRecordingFiles(recordingsDir);

  let deletedCount = 0;
  let freedBytes = 0;
  const errors = [];

  for (const file of allFiles) {
    if (file.mtime < cutoffTime) {
      try {
        await fsPromises.unlink(file.path);
        deletedCount++;
        freedBytes += file.size;
        log(`已删除过期录像: ${file.path} (修改时间: ${file.mtime.toISOString()})`);
      } catch (e) {
        errors.push(`${file.path}: ${e.message}`);
      }
    }
  }

  if (errors.length > 0) {
    log(`清理过程出现错误: ${errors.join('; ')}`, 'ERROR');
  }

  log(`过期清理完成: 删除 ${deletedCount} 个文件，释放 ${formatBytes(freedBytes)}`);

  // 更新清理状态
  const state = await readCleanupState();
  state.lastCleanup = new Date().toISOString();
  state.totalDeleted = (state.totalDeleted || 0) + deletedCount;
  state.totalFreed = (state.totalFreed || 0) + freedBytes;
  await saveCleanupState(state);

  return { deleted: deletedCount, freed: freedBytes, errors };
}

/**
 * 磁盘空间检查与强制清理
 */
async function checkDiskSpaceAndCleanup() {
  const config = recordingConfig.getConfig();
  const recordingsDir = recordingConfig.getRecordingsDir();

  if (!config.enabled || !fs.existsSync(recordingsDir)) {
    return { success: true };
  }

  try {
    // 获取磁盘可用空间
    let freeSpace;
    try {
      // Unix 返回 { free }，Windows 返回 { bfree, bsize }
      const stats = fs.statfsSync ? fs.statfsSync(recordingsDir) : null;
      freeSpace = stats
        ? (stats.free !== undefined ? stats.free : stats.bfree * stats.bsize)
        : getDefaultFreeSpace();
    } catch (e) {
      log(`获取磁盘空间失败: ${e.message}，使用默认值`, 'WARN');
      freeSpace = getDefaultFreeSpace();
    }

    log(`磁盘空间检测: ${formatBytes(freeSpace)} 可用${freeSpace >= config.diskSpaceThreshold ? '' : '，空间不足'}`);

    if (freeSpace >= config.diskSpaceThreshold) {
      return { success: true, freeSpace, aboveThreshold: true };
    }

    log(`磁盘空间不足，开始强制清理`, 'WARN');

    // 获取所有录像文件，按修改时间排序（最旧的在前）
    let allFiles = await getAllRecordingFiles(recordingsDir);
    allFiles.sort((a, b) => a.mtime - b.mtime);

    let deletedCount = 0;
    let freedBytes = 0;

    for (const file of allFiles) {
      if (freeSpace >= config.diskSpaceThreshold) {
        break;
      }

      try {
        await fsPromises.unlink(file.path);
        deletedCount++;
        freedBytes += file.size;
        freeSpace += file.size;
        log(`[强制清理] 已删除: ${file.path}`);
      } catch (e) {
        log(`[强制清理] 删除失败: ${file.path} - ${e.message}`, 'ERROR');
      }
    }

    log(`[强制清理] 完成: 删除 ${deletedCount} 个文件，释放 ${formatBytes(freedBytes)}`);

    return {
      success: true,
      freeSpace,
      deleted: deletedCount,
      freed: freedBytes,
      aboveThreshold: freeSpace >= config.diskSpaceThreshold
    };

  } catch (e) {
    log(`磁盘空间检查失败: ${e.message}`, 'ERROR');
    return { success: false, error: e.message };
  }
}

/**
 * 获取默认磁盘空间（兼容方法）
 */
function getDefaultFreeSpace() {
  // 返回足够大的默认值，让清理不阻塞
  return 10 * 1024 * 1024 * 1024; // 10GB
}

/**
 * 执行完整清理任务
 */
async function runCleanupTask() {
  log('开始执行清理任务...');

  try {
    // 1. 删除过期文件
    const expiredResult = await cleanupExpiredFiles();

    // 2. 磁盘空间检查
    const diskResult = await checkDiskSpaceAndCleanup();

    return {
      expired: expiredResult,
      disk: diskResult,
      timestamp: new Date().toISOString()
    };
  } catch (e) {
    log(`清理任务异常: ${e.message}`, 'ERROR');
    return { error: e.message, timestamp: new Date().toISOString() };
  }
}

// ==================== 定时任务守护进程 ====================

let cleanupIntervalId = null;
let dailyCleanupTimeoutId = null;

/**
 * 格式化日期时间为指定时区的本地时间字符串
 */
function formatLocalTime(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
         `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 计算下一个凌晨3点的时间
 */
function getNext3AM() {
  const now = new Date();
  const next3AM = new Date(now);
  next3AM.setHours(3, 0, 0, 0);

  // 如果今天3点已过，则设为明天3点
  if (next3AM <= now) {
    next3AM.setDate(next3AM.getDate() + 1);
  }

  return next3AM;
}

/**
 * 启动每日定时清理
 * 每天凌晨3点执行一次完整清理
 */
function startDailyCleanup() {
  // 立即执行一次清理
  runCleanupTask().catch(e => log(`初始清理任务失败: ${e.message}`, 'ERROR'));

  // 计算距离下一个凌晨3点的时间
  const next3AM = getNext3AM();
  const delayMs = next3AM.getTime() - Date.now();

  log(`每日清理已启动，下次清理时间: ${formatLocalTime(next3AM)} (${Math.round(delayMs / 1000 / 60)} 分钟后)`);

  // 设置定时器
  dailyCleanupTimeoutId = setTimeout(function scheduleNext() {
    // 执行清理
    runCleanupTask()
      .then(result => {
        if (result.error) {
          log(`每日清理执行失败: ${result.error}`, 'ERROR');
        } else {
          log(`每日清理执行完成: 删除 ${result.expired.deleted} 个过期文件`);
        }
      })
      .catch(e => log(`每日清理异常: ${e.message}`, 'ERROR'));

    // 安排下一次（24小时后）
    dailyCleanupTimeoutId = setTimeout(scheduleNext, 24 * 60 * 60 * 1000);
  }, delayMs);
}

/**
 * 停止每日清理
 */
function stopDailyCleanup() {
  if (dailyCleanupTimeoutId) {
    clearTimeout(dailyCleanupTimeoutId);
    dailyCleanupTimeoutId = null;
    log('每日清理已停止');
  }
}

/**
 * 启动磁盘空间监控
 * 每小时检查一次磁盘空间
 */
function startDiskSpaceMonitor() {
  const checkInterval = 60 * 60 * 1000; // 1小时

  log(`磁盘空间监控已启动，检查间隔: ${checkInterval / 1000 / 60} 分钟`);

  cleanupIntervalId = setInterval(async () => {
    try {
      const result = await checkDiskSpaceAndCleanup();
      if (!result.aboveThreshold && result.deleted > 0) {
        log(`磁盘空间告警: 已强制清理 ${result.deleted} 个文件`);
      }
    } catch (e) {
      log(`磁盘空间监控异常: ${e.message}`, 'ERROR');
    }
  }, checkInterval);
}

/**
 * 停止磁盘空间监控
 */
function stopDiskSpaceMonitor() {
  if (cleanupIntervalId) {
    clearInterval(cleanupIntervalId);
    cleanupIntervalId = null;
    log('磁盘空间监控已停止');
  }
}

/**
 * 启动守护进程
 */
function startDaemon() {
  log('录像清理守护进程启动...');
  startDailyCleanup();
  startDiskSpaceMonitor();
  log('录像清理守护进程已启动');
}

/**
 * 停止守护进程
 */
function stopDaemon() {
  stopDailyCleanup();
  stopDiskSpaceMonitor();
  log('录像清理守护进程已停止');
}

/**
 * 获取守护进程状态
 */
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
  checkDiskSpaceAndCleanup,
  getDaemonStatus,
  getAllRecordingFiles,
  log
};
