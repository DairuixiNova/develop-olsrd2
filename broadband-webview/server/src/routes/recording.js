/**
 * 录像管理 API 路由
 *
 * GET  /api/recordings/config      - 获取录像配置
 * PUT  /api/recordings/config      - 更新录像配置
 * GET  /api/recordings/status      - 获取所有摄像头录像状态
 * GET  /api/recordings/status/:streamId - 获取指定摄像头录像状态
 * POST /api/recordings/:streamId/start  - 开始单摄像头录像
 * POST /api/recordings/:streamId/stop   - 停止单摄像头录像
 * GET  /api/recordings/files       - 获取录像文件列表
 * POST /api/recordings/hook        - ZLMediaKit on_record_mp4 回调
 * POST /api/recordings/cleanup    - 手动触发清理
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs').promises;
const recordingService = require('../services/recording');
const recordingCleanup = require('../services/recordingCleanup');
const recordingConfig = require('../config.recording');

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

/**
 * 日志记录
 */
function formatLocalTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(msg, type = 'INFO') {
  const time = formatLocalTime();
  const line = `[${time}] [${type}] [RecordingAPI] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

/**
 * 从 streams.json 读取流配置
 */
async function readStreams() {
  const STREAMS_FILE = path.join(__dirname, '../data/streams.json');
  try {
    const data = await fsPromises.readFile(STREAMS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return [];
  }
}

/**
 * 读取 ZLMediaKit 配置中的 mp4_max_second
 */
function getZlmediaKitMp4MaxSecond() {
  const configPath = path.join(__dirname, '../../../zlmediakit/config/config.ini');
  try {
    const content = fs.readFileSync(configPath, 'utf-8');
    const match = content.match(/mp4_max_second\s*=\s*(\d+)/);
    return match ? parseInt(match[1], 10) : 300;
  } catch (e) {
    log(`读取 ZLMediaKit 配置失败: ${e.message}`, 'WARN');
    return 300;
  }
}

// ==================== 配置相关 ====================

/**
 * GET /api/recordings/config - 获取录像配置
 */
router.get('/config', (req, res) => {
  try {
    const config = recordingConfig.getConfig();
    // 验证配置有效性
    const validation = recordingConfig.validateConfig();
    // 读取 ZLMediaKit 的 mp4_max_second 配置
    const mp4MaxSecond = getZlmediaKitMp4MaxSecond();

    res.json({
      success: true,
      data: {
        ...config,
        configValid: validation.valid,
        validationError: validation.error || null,
        mp4MaxSecond
      }
    });
  } catch (error) {
    log(`获取录像配置失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/recordings/config - 更新录像配置（热加载）
 */
router.put('/config', async (req, res) => {
  try {
    const {
      enabled,
      savePath,
      retentionDays,
      segmentDuration,
      diskSpaceThreshold
    } = req.body;

    // 构建新配置（只更新提供的字段）
    const newConfig = {};
    if (enabled !== undefined) newConfig.enabled = enabled;
    if (savePath !== undefined) newConfig.savePath = savePath;
    if (retentionDays !== undefined) newConfig.retentionDays = parseInt(retentionDays, 10);
    if (segmentDuration !== undefined) newConfig.segmentDuration = parseInt(segmentDuration, 10);
    if (diskSpaceThreshold !== undefined) newConfig.diskSpaceThreshold = parseInt(diskSpaceThreshold, 10);

    // 更新配置
    const updatedConfig = recordingConfig.updateConfig(newConfig);

    // 验证配置
    const validation = recordingConfig.validateConfig();
    if (!validation.valid) {
      // 配置无效但已保存，返回警告
      log(`录像配置更新但验证失败: ${validation.error}`, 'WARN');
      return res.json({
        success: true,
        warning: validation.error,
        data: updatedConfig
      });
    }

    // 如果启用了录像功能，确保目录存在
    if (updatedConfig.enabled && updatedConfig.savePath) {
      const recordingsDir = recordingConfig.getRecordingsDir();
      try {
        await fsPromises.mkdir(recordingsDir, { recursive: true });
        log(`录像目录已创建: ${recordingsDir}`);
      } catch (e) {
        log(`创建录像目录失败: ${e.message}`, 'ERROR');
      }
    }

    log(`录像配置已更新: ${JSON.stringify(newConfig)}`);
    res.json({
      success: true,
      data: updatedConfig
    });
  } catch (error) {
    log(`更新录像配置失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 状态相关 ====================

/**
 * GET /api/recordings/status - 获取所有摄像头录像状态
 */
router.get('/status', async (req, res) => {
  try {
    const streams = await readStreams();
    const recordingStatus = await recordingService.getAllRecordingStatus();
    const daemonStatus = recordingCleanup.getDaemonStatus();
    const globalEnabled = recordingConfig.getConfig().enabled;

    const statusList = streams.map(stream => ({
      streamId: stream.id,
      streamName: stream.name,
      // 只有全局录像开关开启且流正在录制时才显示"录制中"
      recording: globalEnabled && (recordingStatus[stream.id]?.recording || false),
      error: recordingStatus[stream.id]?.error || null,
      startTime: recordingStatus[stream.id]?.startTime || null
    }));

    res.json({
      success: true,
      data: {
        streams: statusList,
        daemon: daemonStatus,
        globalEnabled
      }
    });
  } catch (error) {
    log(`获取录像状态失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/recordings/status/:streamId - 获取指定摄像头录像状态
 */
router.get('/status/:streamId', async (req, res) => {
  try {
    const { streamId } = req.params;
    const streams = await readStreams();
    const stream = streams.find(s => s.id === streamId);

    if (!stream) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    const status = await recordingService.getStreamRecordingStatus(streamId);

    res.json({
      success: true,
      data: {
        streamId,
        streamName: stream.name,
        ...status
      }
    });
  } catch (error) {
    log(`获取录像状态失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 录像控制 ====================

/**
 * POST /api/recordings/:streamId/start - 开始单摄像头录像
 */
router.post('/:streamId/start', async (req, res) => {
  try {
    const { streamId } = req.params;
    const streams = await readStreams();
    const stream = streams.find(s => s.id === streamId);

    if (!stream) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    const result = await recordingService.startRecording(streamId, stream.name);
    res.json(result);
  } catch (error) {
    log(`开始录像失败: ${error.message}`, 'ERROR');
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/recordings/:streamId/stop - 停止单摄像头录像
 */
router.post('/:streamId/stop', async (req, res) => {
  try {
    const { streamId } = req.params;
    const streams = await readStreams();
    const stream = streams.find(s => s.id === streamId);

    if (!stream) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    const result = await recordingService.stopRecording(streamId, stream.name);
    res.json(result);
  } catch (error) {
    log(`停止录像失败: ${error.message}`, 'ERROR');
    res.status(400).json({ success: false, error: error.message });
  }
});

// ==================== 文件相关 ====================

/**
 * GET /api/recordings/files - 获取录像文件列表
 * Query: streamId (optional), limit (default 100)
 */
router.get('/files', async (req, res) => {
  try {
    const { streamId, limit = 100 } = req.query;
    const files = await recordingService.getRecordingFiles(streamId, parseInt(limit, 10));

    res.json({
      success: true,
      data: {
        files,
        count: files.length
      }
    });
  } catch (error) {
    log(`获取录像文件列表失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== Hook 回调 ====================

/**
 * POST /api/recordings/hook - ZLMediaKit on_record_mp4 回调
 * ZLMediaKit 在 MP4 录制完成后会调用此接口
 */
router.post('/hook', async (req, res) => {
  try {
    // ZLMediaKit 可能通过不同的Content-Type发送数据
    const hookData = req.body;

    log(`收到录像Hook: ${JSON.stringify(hookData)}`);

    // 立即返回 code:0，让 ZLMediaKit 知道我们收到了通知
    // （此前返回 {success:true} 无 code 字段，ZLM 日志一直告警 "code not int"）
    res.json({ code: 0, msg: 'success' });

    // 异步处理文件移动
    await recordingService.handleRecordMp4Hook(hookData);

  } catch (error) {
    log(`处理录像Hook失败: ${error.message}`, 'ERROR');
    // 即使处理失败也返回 code:0，避免 ZLMediaKit 重试
    res.json({ code: 0, msg: 'success' });
  }
});

// ==================== 手动清理 ====================

/**
 * POST /api/recordings/cleanup - 手动触发清理任务
 */
router.post('/cleanup', async (req, res) => {
  try {
    log('手动触发清理任务');
    const result = await recordingCleanup.runCleanupTask();
    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    log(`手动清理失败: ${error.message}`, 'ERROR');
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
