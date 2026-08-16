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
  // 录像保留天数：0 表示永久保存，默认 15 天
  retentionDays: 15,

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
