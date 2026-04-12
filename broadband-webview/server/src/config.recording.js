/**
 * 录像配置模块
 * 支持热加载的配置管理
 */

const path = require('path');
const fs = require('fs');

// 配置文件路径
const CONFIG_FILE = path.join(__dirname, 'data/recording_config.json');

// 默认配置
const DEFAULT_CONFIG = {
  // 全局录像开关 - 只有开启且配置了保存路径时才能使用录像功能
  enabled: false,

  // 保存路径 - 支持 Windows/Linux 双平台
  // Windows: D:\recordings, Linux: /home/user/recordings
  savePath: process.env.RECORDING_SAVE_PATH || path.join(process.env.USERPROFILE || '/tmp', 'recordings'),

  // 录像保留天数 - 0表示永久保存，默认15天
  retentionDays: 15,

  // 单文件分段时长（秒）- 默认10分钟
  segmentDuration: 600,

  // 磁盘空间预警阈值（字节）- 默认1GB
  diskSpaceThreshold: 1024 * 1024 * 1024,

  // ZLMediaKit mp4_save_path（录像原始保存目录）
  mp4SavePath: process.env.RECORDING_MP4_SAVE_PATH || './www'
};

// 运行时配置（可热更新）
let runtimeConfig = { ...DEFAULT_CONFIG };

/**
 * 从文件加载配置
 */
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf-8');
      const saved = JSON.parse(data);
      runtimeConfig = { ...DEFAULT_CONFIG, ...saved };
      console.log('[Recording Config] 已加载保存的配置');
    }
  } catch (e) {
    console.warn('[Recording Config] 加载配置文件失败，使用默认配置:', e.message);
  }
}

/**
 * 保存配置到文件
 */
function saveConfig() {
  try {
    const dir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(runtimeConfig, null, 2));
  } catch (e) {
    console.error('[Recording Config] 保存配置文件失败:', e.message);
  }
}

// 启动时加载配置
loadConfig();

/**
 * 获取当前配置
 */
function getConfig() {
  return runtimeConfig;
}

/**
 * 更新配置（热加载）
 * @param {Object} newConfig - 部分配置对象
 * @returns {Object} 更新后的完整配置
 */
function updateConfig(newConfig) {
  // 启用录像时，必须有保存路径（可以是已配置的或新提交的）
  const savePath = newConfig.savePath !== undefined ? newConfig.savePath : runtimeConfig.savePath;
  if (newConfig.enabled === true && !savePath) {
    throw new Error('启用录像功能必须配置保存路径');
  }

  runtimeConfig = {
    ...runtimeConfig,
    ...newConfig
  };

  // 保存到文件
  saveConfig();

  return runtimeConfig;
}

/**
 * 获取录像保存根目录
 */
function getRecordingsDir() {
  return path.join(runtimeConfig.savePath, 'recordings');
}

/**
 * 获取指定摄像头的录像目录
 * @param {string} streamId - 摄像头ID
 * @param {string} streamName - 摄像头名称（用于显示）
 */
function getStreamRecordingDir(streamId, streamName) {
  // 使用摄像头名称作为目录名，确保可读性
  const safeName = streamName.replace(/[<>:"/\\|?*]/g, '_');
  return path.join(getRecordingsDir(), safeName);
}

/**
 * 生成录像文件名
 * @param {string} streamId - 摄像头ID
 * @param {Date} startTime - 开始时间
 */
function generateRecordingFileName(streamId, startTime) {
  // 使用本地时间，格式：YYYY-MM-DDTHH-mm-ss
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = startTime.getFullYear();
  const MM = pad(startTime.getMonth() + 1);
  const DD = pad(startTime.getDate());
  const HH = pad(startTime.getHours());
  const mm = pad(startTime.getMinutes());
  const ss = pad(startTime.getSeconds());
  const timeStr = `${yyyy}-${MM}-${DD}T${HH}-${mm}-${ss}`;
  return `${streamId}_${timeStr}.mp4`;
}

/**
 * 验证配置是否有效
 */
function validateConfig() {
  const config = runtimeConfig;

  if (config.enabled) {
    if (!config.savePath) {
      return { valid: false, error: '启用录像功能必须配置保存路径' };
    }

    // 检查保存路径是否可写
    try {
      const dir = path.dirname(config.savePath);
      if (!fs.existsSync(dir)) {
        // 尝试创建父目录
        fs.mkdirSync(dir, { recursive: true });
      }
    } catch (e) {
      return { valid: false, error: `保存路径无效: ${e.message}` };
    }
  }

  if (config.retentionDays < 0) {
    return { valid: false, error: '保留天数不能为负数' };
  }

  if (config.segmentDuration < 60) {
    return { valid: false, error: '分段时长不能少于60秒' };
  }

  if (config.diskSpaceThreshold < 100 * 1024 * 1024) {
    return { valid: false, error: '磁盘空间预警阈值不能少于100MB' };
  }

  return { valid: true };
}

module.exports = {
  DEFAULT_CONFIG,
  getConfig,
  updateConfig,
  getRecordingsDir,
  getStreamRecordingDir,
  generateRecordingFileName,
  validateConfig
};
