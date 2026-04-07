/**
 * 录像核心引擎
 * 负责：
 * 1. 接收 ZLMediaKit on_record_mp4 Hook
 * 2. 移动/重命名文件到自定义目录
 * 3. 管理录像状态
 * 4. 处理录像错误
 */

const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const zlmediakit = require('./zlmediakit');
const recordingConfig = require('../config.recording');

// ZLMediaKit 工作目录（用于解析相对路径的 file_path）
const ZLMediaKit_ROOT = path.join(__dirname, '../../../zlmediakit/windows/Release');

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

// 录像状态持久化文件
const RECORDINGS_STATE_FILE = path.join(__dirname, '../data/recordings.json');

/**
 * 日志记录
 */
function formatLocalTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(msg, type = 'INFO') {
  const time = formatLocalTime();
  const line = `[${time}] [${type}] [Recording] ${msg}`;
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
    log(`创建目录失败: ${dirPath} - ${e.message}`, 'ERROR');
    return false;
  }
}

/**
 * 读取录像状态
 */
async function readRecordingState() {
  try {
    const data = await fsPromises.readFile(RECORDINGS_STATE_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return { streams: {}, lastCleanup: null };
  }
}

/**
 * 保存录像状态
 */
async function saveRecordingState(state) {
  const dir = path.dirname(RECORDINGS_STATE_FILE);
  await ensureDir(dir);
  await fsPromises.writeFile(RECORDINGS_STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * 获取流录像状态
 */
async function getStreamRecordingStatus(streamId) {
  const state = await readRecordingState();
  return state.streams[streamId] || { recording: false, error: null };
}

/**
 * 更新流录像状态
 */
async function updateStreamRecordingStatus(streamId, updates) {
  const state = await readRecordingState();
  if (!state.streams[streamId]) {
    state.streams[streamId] = { recording: false, error: null };
  }
  state.streams[streamId] = { ...state.streams[streamId], ...updates };
  await saveRecordingState(state);
}

/**
 * 开始录像
 * 调用 ZLMediaKit API 开始录制
 */
async function startRecording(streamId, streamName) {
  const config = recordingConfig.getConfig();

  if (!config.enabled) {
    throw new Error('录像功能未启用');
  }

  if (!config.savePath) {
    throw new Error('未配置录像保存路径');
  }

  // 验证配置
  const validation = recordingConfig.validateConfig();
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  try {
    // 创建目标目录
    const targetDir = recordingConfig.getStreamRecordingDir(streamId, streamName);
    await ensureDir(targetDir);

    // 调用 ZLMediaKit 开始录制 API
    // type=0 表示 MP4 录制
    const result = await zlmediakit.request('get', '/index/api/startRecord', {
      type: 0,
      vhost: '__defaultVhost__',
      app: 'live',
      stream: streamId
    });

    if (result.code === 0 || result.code === 200) {
      await updateStreamRecordingStatus(streamId, {
        recording: true,
        error: null,
        startTime: new Date().toISOString(),
        targetDir
      });
      log(`开始录像: ${streamName} (${streamId})`);
      return { success: true };
    } else {
      throw new Error(result.msg || 'ZLMediaKit 开始录制失败');
    }
  } catch (e) {
    log(`开始录像失败: ${streamName} (${streamId}) - ${e.message}`, 'ERROR');
    await updateStreamRecordingStatus(streamId, {
      recording: false,
      error: e.message
    });
    throw e;
  }
}

/**
 * 停止录像
 */
async function stopRecording(streamId, streamName) {
  try {
    // 调用 ZLMediaKit 停止录制 API
    const result = await zlmediakit.request('get', '/index/api/stopRecord', {
      type: 0,
      vhost: '__defaultVhost__',
      app: 'live',
      stream: streamId
    });

    await updateStreamRecordingStatus(streamId, {
      recording: false,
      stopTime: new Date().toISOString()
    });
    log(`停止录像: ${streamName} (${streamId})`);
    return { success: true };
  } catch (e) {
    log(`停止录像失败: ${streamName} (${streamId}) - ${e.message}`, 'ERROR');
    throw e;
  }
}

/**
 * 接收 ZLMediaKit MP4 录制完成 Hook
 * 收到通知后，将文件移动到自定义目录并按规范命名
 */
async function handleRecordMp4Hook(hookData) {
  const config = recordingConfig.getConfig();

  if (!config.enabled) {
    log('收到录像Hook但录像功能未启用，忽略', 'WARN');
    return;
  }

  // hookData 格式示例：
  // {
  //   "start_time": "2026-04-04 10:30:00",
  //   "file_path": "/path/to/record/live/cam_xxx/2026-04-04/10-30-00.mp4",
  //   "app": "live",
  //   "stream": "cam_xxx",
  //   "vhost": "__defaultVhost__",
  //   "file_size": 1234567
  // }

  try {
    const { start_time, file_path, stream, app, file_size } = hookData;

    if (!file_path || !stream) {
      log('收到无效的录像Hook数据', 'WARN');
      return;
    }

    // 读取流配置获取名称
    const streams = await readStreamsFromDisk();
    const streamInfo = streams.find(s => s.id === stream);
    const streamName = streamInfo?.name || stream;

    // 源文件（ZLMediaKit 录制输出，可能是相对路径）
    // file_path 例如: /record/live/cam_xxx/2026-04-04/10-30-00.mp4
    // 需要结合 ZLMediaKit_ROOT 和 mp4_save_path 来解析
    let srcFile = file_path;
    if (!path.isAbsolute(srcFile)) {
      // 相对路径：结合 ZLMediaKit_ROOT + mp4_save_path
      srcFile = path.join(ZLMediaKit_ROOT, config.mp4SavePath || './www', file_path);
    }
    const srcDir = path.dirname(srcFile);

    // 检查源文件是否存在
    try {
      await fsPromises.access(srcFile);
    } catch (e) {
      log(`源录像文件不存在: ${srcFile}`, 'WARN');
      return;
    }

    // 目标目录
    const targetDir = recordingConfig.getStreamRecordingDir(stream, streamName);
    await ensureDir(targetDir);

    // start_time 是 Unix 时间戳（秒），需要 * 1000 转毫秒
    const startTime = start_time ? new Date(start_time * 1000) : new Date();
    const fileName = recordingConfig.generateRecordingFileName(stream, startTime);
    const targetFile = path.join(targetDir, fileName);

    // 移动文件
    await fsPromises.rename(srcFile, targetFile);

    log(`录像文件已保存: ${streamName} -> ${targetFile}`);

    // 触发磁盘空间检查
    checkDiskSpace();

  } catch (e) {
    log(`处理录像Hook失败: ${e.message}`, 'ERROR');
  }
}

/**
 * 从磁盘读取流配置
 */
async function readStreamsFromDisk() {
  const STREAMS_FILE = path.join(__dirname, '../data/streams.json');
  try {
    const data = await fsPromises.readFile(STREAMS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return [];
  }
}

/**
 * 检查磁盘空间
 * 如果空间不足，强制删除最旧的录像
 */
async function checkDiskSpace() {
  const config = recordingConfig.getConfig();
  const recordingsDir = recordingConfig.getRecordingsDir();

  if (!fs.existsSync(recordingsDir)) {
    return;
  }

  try {
    // 获取磁盘可用空间（Windows/Linux 兼容）
    // Unix 返回 { free }，Windows 返回 { bfree, bsize }
    const stats = fs.statfsSync ? fs.statfsSync(recordingsDir) : null;
    const freeSpace = stats
      ? (stats.free !== undefined ? stats.free : stats.bfree * stats.bsize)
      : getDiskSpaceFallback(recordingsDir);

    if (freeSpace >= config.diskSpaceThreshold) {
      log(`磁盘空间检测: ${formatBytes(freeSpace)} 可用，空间充足`);
      return;
    }
    log(`磁盘空间检测: ${formatBytes(freeSpace)} 可用，空间不足`);

    // 获取所有录像文件，按修改时间排序
    const files = await getAllRecordingFiles(recordingsDir);

    for (const file of files) {
      if (freeSpace >= config.diskSpaceThreshold) {
        break;
      }
      try {
        const fileStats = await fsPromises.stat(file);
        await fsPromises.unlink(file);
        freeSpace += fileStats.size;
        log(`已删除最旧录像: ${file}`);
      } catch (e) {
        // 忽略删除失败的文件
      }
    }
  } catch (e) {
    log(`检查磁盘空间失败: ${e.message}`, 'ERROR');
  }
}

/**
 * 获取目录下所有录像文件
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
      files.push(fullPath);
    }
  }

  // 按修改时间排序（最旧的在前）
  files.sort((a, b) => {
    const statA = fs.statSync(a);
    const statB = fs.statSync(b);
    return statA.mtime - statB.mtime;
  });

  return files;
}

/**
 * 获取磁盘空间的兼容方法
 */
function getDiskSpaceFallback(dirPath) {
  // 简单实现，返回足够大的默认值
  // 实际生产环境应使用平台特定API
  return { free: 10 * 1024 * 1024 * 1024 }; // 10GB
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
 * 获取所有录像状态
 */
async function getAllRecordingStatus() {
  const state = await readRecordingState();
  return state.streams;
}

/**
 * 获取录像文件列表
 * @param {string} streamId - 可选，按摄像头筛选
 * @param {number} limit - 限制返回数量
 */
async function getRecordingFiles(streamId = null, limit = 100) {
  const recordingsDir = recordingConfig.getRecordingsDir();

  if (!fs.existsSync(recordingsDir)) {
    return [];
  }

  // 读取流配置获取名称映射
  const streams = await readStreamsFromDisk();
  const nameMap = {};
  streams.forEach(s => { nameMap[s.id] = s.name; });

  let allFiles = await getAllRecordingFiles(recordingsDir);

  // 按摄像头筛选
  if (streamId) {
    allFiles = allFiles.filter(f => path.basename(path.dirname(f)) === streamId);
  }

  // 限制数量
  allFiles = allFiles.slice(-limit);

  // 返回文件信息
  return allFiles.map(file => {
    const stat = fs.statSync(file);
    const dirName = path.basename(path.dirname(file));
    const fileName = path.basename(file);
    return {
      path: file,
      name: fileName,
      streamId: dirName,
      streamName: nameMap[dirName] || dirName,
      size: stat.size,
      sizeFormatted: formatBytes(stat.size),
      modifiedAt: stat.mtime.toISOString(),
      createdAt: stat.birthtime.toISOString()
    };
  });
}

module.exports = {
  startRecording,
  stopRecording,
  handleRecordMp4Hook,
  getStreamRecordingStatus,
  getAllRecordingStatus,
  getRecordingFiles,
  checkDiskSpace,
  log
};
