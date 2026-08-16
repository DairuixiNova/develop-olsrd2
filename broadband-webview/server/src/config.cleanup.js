/**
 * 录制目录清理配置（RTMP 化后精简版）
 *
 * 取代原 config.recording.js：type=0 录像链路已删除，仅保留
 * 清理守护进程所需的保留天数/磁盘阈值/ ZLM mp4 保存路径。
 */

const path = require('path');
const fs = require('fs');

const CONFIG_FILE = path.join(__dirname, 'data/cleanup_config.json');

const DEFAULT_CONFIG = {
  // 用户录制（bb_record，RV1106 显式/自动录制）保留天数：0 表示永久保存，默认 15 天
  retentionDays: 15,

  // ZLM 缓存录制（live，enable_mp4 自动产物，用户列表不可见、无分离落盘价值）
  // 保留天数：0 表示永久保存，默认 1 天（嵌入式部署磁盘敏感，缓存应尽快回收）
  // dc_record（dualcom 用户录制）按设计不变量绝不清理，无需配置
  cacheRetentionDays: 1,

  // 直播快照（server/data/live-snapshots/）保留天数：0 表示永久保存，默认 30 天
  snapshotRetentionDays: 30,

  // 磁盘空间预警阈值（字节），默认 1GB
  diskSpaceThreshold: 1024 * 1024 * 1024,

  // ZLMediaKit mp4_save_path（录制原始保存目录，www/record/live 的相对根）
  mp4SavePath: process.env.RECORDING_MP4_SAVE_PATH || './www'
};

let runtimeConfig = { ...DEFAULT_CONFIG };

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      runtimeConfig = { ...DEFAULT_CONFIG, ...saved };
      console.log('[Cleanup Config] 已加载保存的清理配置');
    }
  } catch (e) {
    console.warn('[Cleanup Config] 加载配置文件失败，使用默认配置:', e.message);
  }
}

function saveConfig() {
  try {
    const dir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(runtimeConfig, null, 2));
  } catch (e) {
    console.warn('[Cleanup Config] 保存配置失败:', e.message);
  }
}

function getConfig() {
  return { ...runtimeConfig };
}

function updateConfig(partial) {
  runtimeConfig = { ...runtimeConfig, ...partial };
  saveConfig();
  return runtimeConfig;
}

loadConfig();

module.exports = {
  DEFAULT_CONFIG,
  getConfig,
  updateConfig,
  saveConfig,
  loadConfig
};
