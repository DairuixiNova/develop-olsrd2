/**
 * dualcom 上传存储清理器（嵌入式部署磁盘治理）
 *
 * 背景：dualcom 的图片/视频/直播快照上传仅按 yyyy-mm 目录无限堆积（storage/ 下），
 * 无任何回收机制；嵌入式部署磁盘有限，必须设置保留期自动回收。
 *
 * 策略：
 *  - 按 kind 分设保留期（可通过环境变量覆盖）：
 *      images/videos（用户上传）默认 90 天；snapshots（直播快照）默认 30 天
 *  - 到期月份目录：先级联删除 media.db 对应行（image_tags/video_tags 由外键
 *    ON DELETE CASCADE 自动清理），再删除目录本身——列表/下载不再出现幽灵条目
 *  - storage/<kind>/tmp（multer 临时区）中超过 24h 的残留文件一并清理
 *  - 启动时立即执行一次 + 每 24 小时一次；删除明细写日志
 *
 * 注意：本清理器只动 storage/ 与 media.db，绝不触碰 ZLM 录制目录
 * （www/record/{live,bb_record,dc_record}，由 broadband 的 recordingCleanup 负责）。
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');

const DAY_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = DAY_MS;

// 保留天数解析（安全修复 2026-08-16 复盘）：parseInt 结果必须校验，
// 否则环境变量配成非数字（如 "abc"）会得到 NaN → cutoffMonth 返回 "NaN-NaN"，
// 字符串比较把所有月份目录判为过期 → 全量删除用户上传数据。
function retentionDays(raw, def) {
  const v = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(v) && v >= 0 ? v : def;
}

// kind -> { 表名, 默认保留天数 }（0 = 永久保留）
const KIND_RULES = {
  images: {
    table: 'images',
    retentionDays: retentionDays(process.env.DUALCOM_STORAGE_RETENTION_DAYS, 90),
  },
  videos: {
    table: 'videos',
    retentionDays: retentionDays(process.env.DUALCOM_STORAGE_RETENTION_DAYS, 90),
  },
  snapshots: {
    table: 'live_snapshots',
    retentionDays: retentionDays(process.env.DUALCOM_SNAPSHOT_RETENTION_DAYS, 30),
  },
};

let timer = null;

function log(msg) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  console.log(`[dualcom-cleaner] ${msg}`);
  try {
    const logDir = path.join(__dirname, '../../log');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(
      path.join(logDir, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`),
      `[${time}] [dualcom-cleaner] ${msg}\n`
    );
  } catch (_) { /* 日志写盘失败不影响清理 */ }
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${units[i]}`;
}

/** 当前应过期的月份字符串（含）：如保留 90 天 → 90 天前所在月及更早 */
function cutoffMonth(retentionDays) {
  const d = new Date(Date.now() - retentionDays * DAY_MS);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 删除 storage/<kind>/ 下过期月份目录 + media.db 级联行，返回 {dirs, freed} */
function cleanKind(kind) {
  const rule = KIND_RULES[kind];
  if (!rule) return { dirs: 0, freed: 0 };
  if (rule.retentionDays <= 0) {
    log(`kind=${kind} 保留期=永久（0 天），跳过`);
    return { dirs: 0, freed: 0 };
  }

  const kindDir = path.join(config.storageDir, kind);
  let monthDirs;
  try {
    monthDirs = fs.readdirSync(kindDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d{4}-\d{2}$/.test(e.name));
  } catch (_) {
    return { dirs: 0, freed: 0 };
  }

  const cutoff = cutoffMonth(rule.retentionDays);
  const database = db.getDb();
  const deleteStmt = database.prepare(
    `DELETE FROM ${rule.table} WHERE stored_filename LIKE ?`
  );

  let dirs = 0;
  let freed = 0;
  for (const entry of monthDirs) {
    if (entry.name >= cutoff) continue; // yyyy-mm 字符串比较即日期比较
    const dir = path.join(kindDir, entry.name);
    let size = 0;
    try {
      for (const f of fs.readdirSync(dir)) {
        try { size += fs.statSync(path.join(dir, f)).size; } catch (_) {}
      }
    } catch (_) {}

    // 先删 DB 行（外键级联清 tags），再删目录；DB 失败则跳过该目录避免幽灵条目
    try {
      const info = deleteStmt.run(`${kind}/${entry.name}/%`);
      log(`清理 ${kind}/${entry.name}: 删除 ${info.changes} 条 DB 记录，释放 ${formatBytes(size)}`);
    } catch (e) {
      log(`清理 ${kind}/${entry.name} DB 记录失败，保留目录: ${e.message}`);
      continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      dirs++;
      freed += size;
    } catch (e) {
      log(`删除目录失败 ${dir}: ${e.message}`);
    }
  }
  return { dirs, freed };
}

/** 清理 multer 临时目录中超过 24h 的残留文件 */
function cleanTmp() {
  let count = 0;
  for (const kind of Object.keys(KIND_RULES)) {
    const tmpDir = path.join(config.storageDir, kind, 'tmp');
    let files;
    try { files = fs.readdirSync(tmpDir); } catch (_) { continue; }
    const cutoff = Date.now() - DAY_MS;
    for (const name of files) {
      const abs = path.join(tmpDir, name);
      try {
        if (fs.statSync(abs).mtimeMs < cutoff) {
          fs.unlinkSync(abs);
          count++;
        }
      } catch (_) {}
    }
  }
  if (count > 0) log(`清理临时目录残留文件 ${count} 个`);
}

async function runCleanup() {
  log('开始执行存储清理...');
  let totalDirs = 0;
  let totalFreed = 0;
  for (const kind of Object.keys(KIND_RULES)) {
    const { dirs, freed } = cleanKind(kind);
    totalDirs += dirs;
    totalFreed += freed;
  }
  cleanTmp();
  log(`存储清理完成: 删除 ${totalDirs} 个过期月份目录，释放 ${formatBytes(totalFreed)}`);
  return { dirs: totalDirs, freed: totalFreed };
}

function start() {
  if (timer) return;
  const rules = Object.entries(KIND_RULES)
    .map(([k, r]) => `${k}=${r.retentionDays}天`)
    .join('/');
  log(`dualcom 存储清理器已启动（保留期: ${rules}，每 24h 一次）`);
  runCleanup().catch((e) => log(`启动清理失败: ${e.message}`));
  timer = setInterval(() => {
    runCleanup().catch((e) => log(`周期清理失败: ${e.message}`));
  }, INTERVAL_MS);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
    log('dualcom 存储清理器已停止');
  }
}

module.exports = { start, stop, runCleanup };
