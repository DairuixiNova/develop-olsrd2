const fs = require('fs');
const path = require('path');
const zlmediakit = require('./zlmediakit');

const STREAMS_FILE = path.join(__dirname, '../data/streams.json');

// 延迟加载
let cameraSensorStore = null;

function setDependencies(store) {
  cameraSensorStore = store;
}

/**
 * 读取流配置
 */
async function readStreams() {
  try {
    const dir = path.dirname(STREAMS_FILE);
    await fs.promises.mkdir(dir, { recursive: true });
    const data = await fs.promises.readFile(STREAMS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (error) {
    return [];
  }
}

/**
 * 保存流配置
 */
async function saveStreams(streams) {
  const dir = path.dirname(STREAMS_FILE);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(STREAMS_FILE, JSON.stringify(streams, null, 2));
}

/**
 * 生成唯一ID
 */
function generateId() {
  const uuid = require('crypto').randomUUID();
  return 'cam_' + uuid.split('-')[0];
}

/**
 * 等待流建立
 */
async function waitForStream(streamId, maxAttempts = 5, interval = 2000) {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(resolve => setTimeout(resolve, interval));
    try {
      const result = await zlmediakit.getMediaList();
      const mediaList = result.data || [];
      const media = mediaList.find(m => m.stream === streamId);
      if (media) {
        return true;
      }
    } catch (e) {
      console.warn(`[CameraSensorStream] 检查流状态失败 (尝试 ${i + 1}/${maxAttempts}):`, e.message);
    }
  }
  return false;
}

/**
 * 根据设备IP查找已有流
 */
async function findStreamByHost(host) {
  const streams = await readStreams();
  return streams.find(s => s.host === host);
}

/**
 * 创建设备对应的流媒体配置并开始拉流
 */
async function createStreamForDevice(deviceId, zone, ip) {
  // 检查是否已存在
  const existingStream = await findStreamByHost(ip);
  if (existingStream) {
    console.log(`[CameraSensorStream] 流已存在: ${existingStream.id} for ${ip}`);
    // 确保流正在运行：先删除旧代理，稍等再重启
    try {
      await zlmediakit.delStreamProxy(existingStream.id);
      // 等待 ZLMediaKit 完成异步清理
      await new Promise(resolve => setTimeout(resolve, 800));
    } catch (e) {
      // 忽略
    }
    // 重试启动，处理 "already exists" 冲突
    for (let retry = 0; retry < 3; retry++) {
      try {
        await zlmediakit.openRtpServer(existingStream.id, existingStream.rtspUrl);
        const online = await waitForStream(existingStream.id, 5, 2000);
        if (online) {
          console.log(`[CameraSensorStream] 流恢复成功: ${existingStream.id}`);
          return { success: true, stream: existingStream, created: false };
        }
        break;
      } catch (e) {
        if (e.message && e.message.includes('already exists') && retry < 2) {
          console.log(`[CameraSensorStream] 流代理删除未完成，重试中... (${retry + 1}/3)`);
          try { await zlmediakit.delStreamProxy(existingStream.id); } catch {}
          await new Promise(resolve => setTimeout(resolve, 1500));
          continue;
        }
        console.error(`[CameraSensorStream] 流恢复失败: ${e.message}`);
        return { success: false, error: e.message };
      }
    }
  }

  // 创建新流
  const streamId = `cam_${deviceId}`;
  const rtspUrl = `rtsp://${ip}:554/live/0`;
  const name = `camera-${zone}-${deviceId}`;

  const newStream = {
    id: streamId,
    name,
    host: ip,
    port: 554,
    path: '/live/0',
    rtspUrl,
    enabled: true,
    createdAt: new Date().toISOString(),
    source: 'mqtt_auto' // 标记为MQTT自动创建
  };

  try {
    const streams = await readStreams();
    streams.push(newStream);
    await saveStreams(streams);

    // 启动拉流
    await zlmediakit.openRtpServer(streamId, rtspUrl);
    const online = await waitForStream(streamId, 5, 2000);

    if (online) {
      console.log(`[CameraSensorStream] 流创建并启动成功: ${streamId} for ${ip}`);
      return { success: true, stream: newStream, created: true };
    } else {
      console.warn(`[CameraSensorStream] 流创建成功但拉流超时: ${streamId}`);
      return { success: true, stream: newStream, created: true, warning: '拉流超时' };
    }
  } catch (e) {
    console.error(`[CameraSensorStream] 流创建失败: ${e.message}`);
    // 如果创建失败，尝试从文件中移除
    try {
      const streams = await readStreams();
      const filtered = streams.filter(s => s.id !== streamId);
      await saveStreams(filtered);
    } catch (err) {
      // 忽略
    }
    return { success: false, error: e.message };
  }
}

/**
 * 停止并删除设备对应的流
 */
async function removeStreamForDevice(deviceId, ip) {
  const streamId = `cam_${deviceId}`;

  try {
    // 从流列表中移除
    const streams = await readStreams();
    const stream = streams.find(s => s.id === streamId || s.host === ip);
    if (stream) {
      const filtered = streams.filter(s => s.id !== stream.id);
      await saveStreams(filtered);

      // 关闭ZLMediaKit中的流
      try {
        await zlmediakit.closeStream(stream.id);
        await zlmediakit.delStreamProxy(stream.id);
      } catch (e) {
        // 忽略关闭错误
      }

      console.log(`[CameraSensorStream] 流已删除: ${stream.id}`);
      return { success: true };
    }
    return { success: true, message: '流不存在' };
  } catch (e) {
    console.error(`[CameraSensorStream] 删除流失败: ${e.message}`);
    return { success: false, error: e.message };
  }
}

/**
 * 获取设备对应的流状态
 */
async function getStreamStatusByHost(host) {
  try {
    const streams = await readStreams();
    const stream = streams.find(s => s.host === host);
    if (!stream) {
      return { exists: false };
    }

    // 检查ZLMediaKit中是否在线
    const result = await zlmediakit.getMediaList();
    const mediaList = result.data || [];
    const media = mediaList.find(m => m.stream === stream.id || m.stream?.includes(host));

    return {
      exists: true,
      streamId: stream.id,
      streamName: stream.name,
      online: !!media,
      media: media || null
    };
  } catch (e) {
    console.error(`[CameraSensorStream] 获取流状态失败: ${e.message}`);
    return { exists: false, error: e.message };
  }
}

/**
 * 获取所有摄像头传感器的流状态
 */
async function getAllStreamStatuses() {
  try {
    const streams = await readStreams();
    const mqttStreams = streams.filter(s => s.source === 'mqtt_auto');

    const result = await zlmediakit.getMediaList();
    const mediaList = result.data || [];

    const statuses = {};
    for (const stream of mqttStreams) {
      const media = mediaList.find(m => m.stream === stream.id);
      statuses[stream.host] = {
        exists: true,
        streamId: stream.id,
        streamName: stream.name,
        online: !!media
      };
    }

    return statuses;
  } catch (e) {
    console.error(`[CameraSensorStream] 获取所有流状态失败: ${e.message}`);
    return {};
  }
}

module.exports = {
  setDependencies,
  createStreamForDevice,
  removeStreamForDevice,
  getStreamStatusByHost,
  getAllStreamStatuses
};
