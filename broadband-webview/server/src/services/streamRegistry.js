/**
 * 流登记表共享模块（RV1106 设备登记，streams.json）
 *
 * RTMP 推流来源区分依据：
 *  - bb（视频监测）：streams.json 中的登记流（MQTT 自动登记，id = cam_<device_id>）
 *  - dualcom（现场采集）：rtmp_push 中排除 bb 登记流的部分
 */

const fs = require('fs');
const path = require('path');

const STREAMS_FILE = path.join(__dirname, '../data/streams.json');

let writeLock = false;

/** 读取登记条目 */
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

/** 保存登记条目 */
async function saveStreams(streams) {
  if (writeLock) {
    throw new Error('文件正在被写入，请稍后重试');
  }
  writeLock = true;
  try {
    const dir = path.dirname(STREAMS_FILE);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(STREAMS_FILE, JSON.stringify(streams, null, 2));
  } finally {
    writeLock = false;
  }
}

/** streamId -> 登记条目（含 name/host） */
async function registryIndex() {
  const idx = {};
  for (const s of await readStreams()) {
    if (s && s.id) idx[s.id] = s;
  }
  return idx;
}

/** 是否为 bb 登记流（RV1106，cam_<device_id>） */
async function isBbStream(streamId) {
  const idx = await registryIndex();
  return !!idx[streamId];
}

/**
 * 录制落盘 app 映射（两来源保存位置物理分离）：
 *  - RV1106（bb 登记流）  → www/record/bb_record/<stream>/<date>/
 *  - dualcom App          → www/record/dc_record/<stream>/<date>/（历史目录沿用）
 * ZLM 缓存录制（enable_mp4）始终在 app='live'，由 liveRecordWatchdog 管理，不进这两处。
 */
const APP_BB = 'bb_record';
const APP_DC = 'dc_record';
const APP_CACHE = 'live';

async function appForStream(streamId) {
  return (await isBbStream(streamId)) ? APP_BB : APP_DC;
}

module.exports = {
  STREAMS_FILE,
  readStreams,
  saveStreams,
  registryIndex,
  isBbStream,
  appForStream,
  APP_BB,
  APP_DC,
  APP_CACHE
};
