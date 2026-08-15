const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');
const zlmediaKit = require('../services/zlmediakit');
const config = require('../config');
const recordingConfig = require('../config.recording');
const recordingService = require('../services/recording');

const STREAMS_FILE = path.join(__dirname, '../data/streams.json');

let writeLock = false;

/**
 * 读取流配置
 */
async function readStreams() {
  try {
    const dir = path.dirname(STREAMS_FILE);
    await fs.mkdir(dir, { recursive: true });
    const data = await fs.readFile(STREAMS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (error) {
    // 文件不存在时返回空数组
    return [];
  }
}

/**
 * 保存流配置
 */
async function saveStreams(streams) {
  if (writeLock) {
    throw new Error('文件正在被写入，请稍后重试');
  }
  writeLock = true;
  try {
    const dir = path.dirname(STREAMS_FILE);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(STREAMS_FILE, JSON.stringify(streams, null, 2));
  } finally {
    writeLock = false;
  }
}

/**
 * 生成唯一ID
 */
function generateId() {
  const uuid = crypto.randomUUID();
  return 'cam_' + uuid.split('-')[0];
}

/**
 * 等待一段时间
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 检查流是否已在 ZLMediaKit 中建立
 */
async function waitForStream(streamId, maxAttempts = 5, interval = 2000) {
  for (let i = 0; i < maxAttempts; i++) {
    await sleep(interval);
    try {
      const result = await zlmediaKit.getMediaList();
      const mediaList = result.data || [];
      const media = mediaList.find(m => m.stream === streamId);
      if (media) {
        return true;
      }
    } catch (e) {
      console.warn(`检查流状态失败 (尝试 ${i + 1}/${maxAttempts}):`, e.message);
    }
  }
  return false;
}

/**
 * 恢复所有已启用的摄像头拉流（服务器启动时调用）
 */
async function restoreStreams() {
  try {
    const streams = await readStreams();
    const enabledStreams = streams.filter(s => s.enabled);

    if (enabledStreams.length === 0) {
      console.log('[Stream] 没有已启用的摄像头需要恢复');
      return;
    }

    console.log(`[Stream] 正在恢复 ${enabledStreams.length} 个已启用的摄像头...`);

    for (const stream of enabledStreams) {
      try {
        // 先删除可能残留的代理对象
        await zlmediaKit.delStreamProxy(stream.id);
      } catch (e) {
        // 忽略关闭错误
      }
      try {
        // 启动拉流
        await zlmediaKit.openRtpServer(stream.id, stream.rtspUrl);
        // 等待流建立
        const online = await waitForStream(stream.id, 5, 2000);
        if (online) {
          console.log(`[Stream] 摄像头 "${stream.name}" 恢复成功`);

          // 流恢复成功，自动开始录像（如果全局录像功能已启用）
          const recConfig = recordingConfig.getConfig();
          if (recConfig.enabled && recConfig.savePath) {
            try {
              await recordingService.startRecording(stream.id, stream.name);
            } catch (e) {
              console.warn(`[Recording] 自动开始录像失败: ${stream.name} - ${e.message}`);
            }
          }
        } else {
          console.warn(`[Stream] 摄像头 "${stream.name}" 恢复超时`);
        }
      } catch (e) {
        console.warn(`[Stream] 摄像头 "${stream.name}" 恢复失败: ${e.message}`);
      }
    }

    console.log('[Stream] 已完成摄像头恢复');
  } catch (error) {
    console.error('[Stream] 恢复摄像头失败:', error.message);
  }
}

// 导出恢复函数供 server 启动时调用
module.exports = router;
module.exports.restoreStreams = restoreStreams;

/**
 * GET /api/stream - 获取所有摄像头配置
 */
router.get('/', async (req, res) => {
  try {
    const streams = await readStreams();

    // 获取ZLMediaKit中的实际流状态
    let mediaList = [];
    try {
      const result = await zlmediaKit.getMediaList();
      mediaList = result.data || [];
    } catch (e) {
      console.warn('Failed to get media list:', e.message);
    }

    // 合并配置与状态
    const streamsWithStatus = streams.map(stream => {
      // 同一个 stream.id 可能有多个 media 条目（不同 schema：ts、fmp4、rtsp、hls、rtmp）
      const mediaListForStream = mediaList.filter(m => m.stream === stream.id);
      // 观看人数可以叠加（不同协议的观众可能不同）
      const totalReaderCount = mediaListForStream.reduce((sum, m) => sum + (m.readerCount || 0), 0);
      // 带宽只取一个代表的值（不同 schema 的 bytesSpeed 代表同一路流的不同出口）
      const media = mediaListForStream[0];

      return {
        ...stream,
        online: mediaListForStream.length > 0,
        hasVideo: hasVideoTrack(media),
        hasAudio: hasAudioTrack(media),
        readerCount: totalReaderCount,
        bandwidth: media?.bytesSpeed || 0,
        hlsUrl: zlmediaKit.getHlsUrl(stream.id),
        flvUrl: zlmediaKit.getFlvUrl(stream.id),
        rtspUrl: zlmediaKit.getRtspUrl(stream.id),
        webrtcUrl: zlmediaKit.getWebrtcUrl(stream.id)
      };
    });

    res.json({ success: true, data: streamsWithStatus });
  } catch (error) {
    console.error('Error getting streams:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * 新版 ZLM getMediaList 已移除 hasVideo/hasAudio 字段，
 * 从 tracks[].codec_type 推断（ZLM TrackType: 0=视频, 1=音频）
 */
function hasVideoTrack(media) {
  return Array.isArray(media?.tracks) && media.tracks.some((t) => t.codec_type === 0);
}

function hasAudioTrack(media) {
  return Array.isArray(media?.tracks) && media.tracks.some((t) => t.codec_type === 1);
}

/** 从 tracks 提取视频轨宽高（缺失返回 null，供前端按真实方向自适应展示） */
function videoTrackDims(media) {
  const t = Array.isArray(media?.tracks) ? media.tracks.find((x) => x.codec_type === 0) : null;
  const w = t?.width || media?.videoWidth || null;
  const h = t?.height || media?.videoHeight || null;
  return w && h ? { width: w, height: h } : { width: null, height: null };
}

/**
 * GET /api/stream/live - 列出设备主动推上来的现场直播流（dualcom 等）
 *
 * ZLMediaKit 中 originTypeStr === "rtmp_push" 的流即设备推流，
 * 与 streams.json 里服务器主动拉的 RTSP 代理流天然区分。
 * 同一推流在 getMediaList 里有多个 schema 条目（hls/rtmp/ts/rtsp/fmp4），
 * 按 stream 去重；readerCount 跨协议求和，带宽/音视频标志取代表条目。
 * 返回的播放 URL 均为相对路径（经统一前端代理访问）。
 */
router.get('/live', async (req, res) => {
  try {
    const result = await zlmediaKit.getMediaList();
    const mediaList = result.data || [];

    const pushed = new Map();
    for (const media of mediaList) {
      if (media.originTypeStr !== 'rtmp_push') continue;
      const id = media.stream;
      if (!id) continue;

      const cur = pushed.get(id);
      if (cur) {
        cur.readerCount += media.readerCount || 0;
        if (!cur.originUrl && media.originUrl) cur.originUrl = media.originUrl;
        if (cur.bandwidth === 0 && media.bytesSpeed) {
          cur.bandwidth = media.bytesSpeed;
          cur.hasVideo = hasVideoTrack(media);
          cur.hasAudio = hasAudioTrack(media);
          const dims = videoTrackDims(media);
          cur.width = dims.width;
          cur.height = dims.height;
        }
      } else {
        const dims = videoTrackDims(media);
        pushed.set(id, {
          streamId: id,
          name: id,
          online: true,
          readerCount: media.readerCount || 0,
          bandwidth: media.bytesSpeed || 0,
          hasVideo: hasVideoTrack(media),
          hasAudio: hasAudioTrack(media),
          width: dims.width,
          height: dims.height,
          originUrl: media.originUrl || null,
          originTypeStr: media.originTypeStr,
          webrtcUrl: zlmediaKit.getWebrtcUrl(id),
          flvUrl: zlmediaKit.getFlvUrl(id),
          hlsUrl: zlmediaKit.getHlsUrl(id)
        });
      }
    }

    res.json({ success: true, data: [...pushed.values()] });
  } catch (error) {
    console.error('Error getting live streams:', error);
    res.status(502).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/stream - 添加摄像头
 */
router.post('/', async (req, res) => {
  try {
    const { name, host, port, path: streamPath, enabled = false } = req.body;

    if (!name || !host) {
      return res.status(400).json({ success: false, error: 'name and host are required' });
    }

    const streams = await readStreams();
    const id = generateId();
    const rtspPort = port || config.stream.defaultRtspPort;
    const rtspPath = streamPath || '/stream';

    const newStream = {
      id,
      name,
      host,
      port: rtspPort,
      path: rtspPath,
      rtspUrl: `rtsp://${host}:${rtspPort}${rtspPath}`,
      enabled,
      createdAt: new Date().toISOString()
    };

    streams.push(newStream);
    await saveStreams(streams);

    // 如果启用，尝试启动拉流并验证
    if (enabled) {
      // 先关闭可能存在的旧流
      try {
        await zlmediaKit.closeStream(id);
      } catch (e) {
        // 忽略关闭错误
      }
      try {
        await zlmediaKit.openRtpServer(id, newStream.rtspUrl);
        // 等待流在 ZLMediaKit 中建立
        const streamOnline = await waitForStream(id, 5, 2000);
        if (!streamOnline) {
          return res.status(200).json({
            success: false,
            error: '流启动超时，请检查 RTSP 地址是否正确或摄像头是否可达',
            data: newStream
          });
        }
      } catch (e) {
        return res.status(200).json({
          success: false,
          error: `流启动失败: ${e.message}`,
          data: newStream
        });
      }
    }

    res.json({ success: true, data: newStream });
  } catch (error) {
    console.error('Error adding stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/stream/:id - 更新摄像头
 */
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, host, port, path: streamPath, enabled } = req.body;

    const streams = await readStreams();
    const index = streams.findIndex(s => s.id === id);

    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    // 更新配置
    if (name !== undefined) streams[index].name = name;
    if (host !== undefined) streams[index].host = host;
    if (port !== undefined) streams[index].port = port;
    if (streamPath !== undefined) streams[index].path = streamPath;
    if (enabled !== undefined) streams[index].enabled = enabled;

    // 重新构建RTSP URL
    streams[index].rtspUrl = `rtsp://${streams[index].host}:${streams[index].port}${streams[index].path}`;

    await saveStreams(streams);

    // 处理启用/禁用
    if (enabled === false) {
      try {
        await zlmediaKit.closeStream(id);
      } catch (e) {
        console.warn('Failed to close stream:', e.message);
      }
    } else if (enabled === true) {
      // 先关闭可能存在的旧流，再启动新流
      try {
        await zlmediaKit.closeStream(id);
      } catch (e) {
        // 忽略关闭错误，继续尝试启动
      }
      try {
        await zlmediaKit.openRtpServer(id, streams[index].rtspUrl);
        // 等待流在 ZLMediaKit 中建立（最多等待 10 秒）
        const streamOnline = await waitForStream(id, 5, 2000);
        if (!streamOnline) {
          return res.status(200).json({
            success: false,
            error: '流启动超时，请检查 RTSP 地址是否正确或摄像头是否可达'
          });
        }
      } catch (e) {
        return res.status(200).json({
          success: false,
          error: `流启动失败: ${e.message}`
        });
      }
    }

    res.json({ success: true, data: streams[index] });
  } catch (error) {
    console.error('Error updating stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * DELETE /api/stream/:id - 删除摄像头
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const streams = await readStreams();
    const index = streams.findIndex(s => s.id === id);

    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    // 先关闭流
    try {
      await zlmediaKit.closeStream(id);
    } catch (e) {
      console.warn('Failed to close stream:', e.message);
    }

    streams.splice(index, 1);
    await saveStreams(streams);

    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/stream/:id/start - 启动拉流
 */
router.post('/:id/start', async (req, res) => {
  try {
    const { id } = req.params;
    const streams = await readStreams();
    const stream = streams.find(s => s.id === id);

    if (!stream) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    // 先删除可能残留的代理对象（delStreamProxy 能彻底删除即使不在线的代理）
    try {
      await zlmediaKit.delStreamProxy(id);
    } catch (e) {
      // 忽略删除错误
    }

    try {
      await zlmediaKit.openRtpServer(id, stream.rtspUrl);
      // 等待流在 ZLMediaKit 中建立（2次 × 600ms = 1.2s）
      const streamOnline = await waitForStream(id, 2, 600);
      if (!streamOnline) {
        return res.status(200).json({
          success: false,
          error: '流启动超时，请检查 RTSP 地址是否正确或摄像头是否可达'
        });
      }

      // 流上线成功，自动开始录像（如果全局录像功能已启用）
      const recConfig = recordingConfig.getConfig();
      if (recConfig.enabled && recConfig.savePath) {
        try {
          await recordingService.startRecording(id, stream.name);
        } catch (e) {
          console.warn(`[Recording] 自动开始录像失败: ${stream.name} - ${e.message}`);
        }
      }

      res.json({ success: true });
    } catch (e) {
      res.status(200).json({
        success: false,
        error: `流启动失败: ${e.message}`
      });
    }
  } catch (error) {
    console.error('Error starting stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/stream/:id/stop - 停止拉流
 */
router.post('/:id/stop', async (req, res) => {
  try {
    const { id } = req.params;

    // 停止录像（如果正在录制）
    try {
      const streams = await readStreams();
      const stream = streams.find(s => s.id === id);
      if (stream) {
        await recordingService.stopRecording(id, stream.name);
      }
    } catch (e) {
      console.warn(`[Recording] 停止录像失败: ${e.message}`);
    }

    await zlmediaKit.closeStream(id);
    res.json({ success: true });
  } catch (error) {
    console.error('Error stopping stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/stream/refresh-offline - 刷新所有离线设备
 */
router.post('/refresh-offline', async (req, res) => {
  try {
    const streams = await readStreams();

    // 获取 ZLMediaKit 中的实际流状态
    let mediaList = [];
    try {
      const result = await zlmediaKit.getMediaList();
      mediaList = result.data || [];
    } catch (e) {
      console.warn('Failed to get media list:', e.message);
    }

    // 只刷新已启用但离线的设备
    const offlineStreams = streams.filter(s => {
      if (!s.enabled) return false;
      const isOnline = mediaList.some(m => m.stream === s.id);
      return !isOnline;
    });

    if (offlineStreams.length === 0) {
      return res.json({ success: true, message: '没有需要刷新的离线设备', count: 0 });
    }

    const results = await Promise.allSettled(
      offlineStreams.map(async (stream) => {
        try {
          // 先彻底删除代理对象（与手动刷新逻辑一致）
          await zlmediaKit.delStreamProxy(stream.id);
          await sleep(200);
          await zlmediaKit.openRtpServer(stream.id, stream.rtspUrl);
          await waitForStream(stream.id, 5, 2000);
          return stream.id;
        } catch (e) {
          throw new Error(`${stream.name}: ${e.message}`);
        }
      })
    );

    const successCount = results.filter(r => r.status === 'fulfilled').length;
    const failCount = results.filter(r => r.status === 'rejected').length;

    res.json({
      success: true,
      message: `刷新完成: ${successCount} 成功, ${failCount} 失败`,
      successCount,
      failCount,
      failures: results
        .filter(r => r.status === 'rejected')
        .map(r => r.reason?.message || r.reason)
    });
  } catch (error) {
    console.error('Error refreshing offline streams:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
