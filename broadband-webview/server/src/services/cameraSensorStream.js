/**
 * 摄像头传感器 ↔ 推流登记（RTMP 化后：登记制）
 *
 * 设备 MQTT 上线时仅登记条目（streams.json），不再调用 ZLM 代理接口。
 * 流是否在线由 getMediaList 中 rtmp_push 流（cam_<device_id>）判断。
 */

const fs = require('fs');
const path = require('path');
const zlmediakit = require('./zlmediakit');

const STREAMS_FILE = path.join(__dirname, '../data/streams.json');

// 延迟加载
let cameraSensorStore = null;

function setDependencies(store) {
  cameraSensorStore = store;
}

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

async function saveStreams(streams) {
  const dir = path.dirname(STREAMS_FILE);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(STREAMS_FILE, JSON.stringify(streams, null, 2));
}

/**
 * 设备上线：登记条目（幂等）。
 * streamId 固定为 cam_<device_id>（与设备端推流 URL 一致）。
 * 返回 { success, stream, created }；不再等待/创建 ZLM 拉流。
 */
async function createStreamForDevice(deviceId, zone, ip) {
  const streamId = `cam_${deviceId}`;
  const name = `camera-${zone}-${deviceId}`;

  const streams = await readStreams();
  const existing = streams.find((s) => s.id === streamId);

  if (existing) {
    // 更新展示字段（host 记录最近一次上报 IP）
    if (ip) existing.host = ip;
    if (!existing.name) existing.name = name;
    existing.enabled = true;
    await saveStreams(streams);
    console.log(`[CameraSensorStream] 设备已登记: ${streamId} (${ip})`);
    return { success: true, stream: existing, created: false };
  }

  const newStream = {
    id: streamId,
    name,
    host: ip || '',
    enabled: true,
    createdAt: new Date().toISOString(),
    source: 'mqtt_auto'
  };
  streams.push(newStream);
  await saveStreams(streams);
  console.log(`[CameraSensorStream] 设备登记完成: ${streamId} (${ip})`);
  return { success: true, stream: newStream, created: true };
}

/**
 * 设备离线：登记条目保留（便于显示友好名），仅返回结果。
 * 流本身随设备断推自动从 ZLM 消失，无需任何操作。
 */
async function removeStreamForDevice(deviceId, ip) {
  const streamId = `cam_${deviceId}`;
  console.log(`[CameraSensorStream] 设备离线，登记条目保留: ${streamId}`);
  return { success: true, streamId };
}

/** 按 device_id 查登记条目 */
async function findStreamByDeviceId(deviceId) {
  const streams = await readStreams();
  return streams.find((s) => s.id === `cam_${deviceId}`);
}

/** 按 host(设备IP) 查登记条目（历史兼容） */
async function findStreamByHost(host) {
  const streams = await readStreams();
  return streams.find((s) => s.host === host);
}

/** 单次 getMediaList：device_id -> rtmp_push 流是否在线 */
async function collectPushedStatus() {
  try {
    const result = await zlmediakit.getMediaList();
    const mediaList = result.data || [];
    const status = {};
    for (const media of mediaList) {
      if (media.originTypeStr !== 'rtmp_push') continue;
      const id = media.stream;
      if (!id || status[id]) continue;
      status[id] = true;
    }
    return status;
  } catch (e) {
    console.error(`[CameraSensorStream] getMediaList 失败: ${e.message}`);
    return {};
  }
}

/** 获取某设备推流状态 */
async function getStreamStatusByHost(host) {
  const streams = await readStreams();
  const stream = streams.find((s) => s.host === host);
  if (!stream) return { exists: false };
  const pushed = await collectPushedStatus();
  return {
    exists: true,
    streamId: stream.id,
    streamName: stream.name,
    online: !!pushed[stream.id]
  };
}

/** 获取所有 MQTT 自动登记设备的推流状态（host -> 状态） */
async function getAllStreamStatuses() {
  const streams = await readStreams();
  const mqttStreams = streams.filter((s) => s.source === 'mqtt_auto');
  const pushed = await collectPushedStatus();

  const statuses = {};
  for (const stream of mqttStreams) {
    statuses[stream.host] = {
      exists: true,
      streamId: stream.id,
      streamName: stream.name,
      online: !!pushed[stream.id]
    };
  }
  return statuses;
}

module.exports = {
  setDependencies,
  createStreamForDevice,
  removeStreamForDevice,
  findStreamByDeviceId,
  findStreamByHost,
  getStreamStatusByHost,
  getAllStreamStatuses
};
