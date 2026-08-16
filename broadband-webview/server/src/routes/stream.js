/**
 * 摄像头流登记（RTMP 推流架构）
 *
 * RTMP 化后不再有服务器主动拉流（addStreamProxy）：
 *  - GET  /api/stream        设备登记列表 + 实际推流在线状态（getMediaList 匹配）
 *  - GET  /api/stream/live   设备主动推上来的现场直播流（rtmp_push 过滤）——前端主接口
 *  - POST/PUT/DELETE         登记条目 CRUD（name/host 用于展示与设备对应关系）
 *
 * 设备在线（MQTT）与推流在线（rtmp_push）是两个维度，前端可分别展示。
 */

const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');
const zlmediaKit = require('../services/zlmediakit');
const cameraSensorStore = require('../services/cameraSensorStore');

const STREAMS_FILE = path.join(__dirname, '../data/streams.json');

let writeLock = false;

/** 读取登记条目 */
async function readStreams() {
  try {
    const dir = path.dirname(STREAMS_FILE);
    await fs.mkdir(dir, { recursive: true });
    const data = await fs.readFile(STREAMS_FILE, 'utf-8');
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
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(STREAMS_FILE, JSON.stringify(streams, null, 2));
  } finally {
    writeLock = false;
  }
}

/** 新版 ZLM getMediaList 已移除 hasVideo/hasAudio 字段，从 tracks[].codec_type 推断 */
function hasVideoTrack(media) {
  return Array.isArray(media?.tracks) && media.tracks.some((t) => t.codec_type === 0);
}

function hasAudioTrack(media) {
  return Array.isArray(media?.tracks) && media.tracks.some((t) => t.codec_type === 1);
}

/** 从 tracks 提取视频轨宽高 */
function videoTrackDims(media) {
  const t = Array.isArray(media?.tracks) ? media.tracks.find((x) => x.codec_type === 0) : null;
  const w = t?.width || media?.videoWidth || null;
  const h = t?.height || media?.videoHeight || null;
  return w && h ? { width: w, height: h } : { width: null, height: null };
}

/** 一次 getMediaList + 按 stream 去重的 rtmp_push 流表（/live 与 / 共用） */
async function collectPushedStreams() {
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
    return pushed;
  } catch (error) {
    console.error('collectPushedStreams failed:', error.message);
    return new Map();
  }
}

/** MQTT 设备表：device_id -> { online, ip, zone } */
function deviceIndex() {
  const idx = {};
  for (const s of cameraSensorStore.getAllSensors()) {
    if (s && s.device_id) {
      idx[s.device_id] = { online: !!s.online, ip: s.ip || null, zone: s.zone ?? 0 };
    }
  }
  return idx;
}

/** 登记条目表：streamId -> { name, host } */
async function registryIndex() {
  const idx = {};
  for (const s of await readStreams()) {
    if (s && s.id) idx[s.id] = s;
  }
  return idx;
}

/** 从 streamId（cam_<device_id>）推导 device_id */
function deviceIdOf(streamId) {
  return /^cam_(\w+)$/.test(streamId) ? RegExp.$1 : null;
}

/** 增强一条推流记录：叠加登记名与 MQTT 设备状态（zone 供前端设备控制命令使用） */
function enrich(entry, registry, devices) {
  const reg = registry[entry.streamId] || {};
  const devId = deviceIdOf(entry.streamId);
  const dev = devId ? devices[devId] : null;
  return {
    ...entry,
    name: reg.name || entry.name,
    deviceId: devId,
    deviceOnline: dev ? dev.online : null,
    deviceIp: dev ? dev.ip : null,
    deviceZone: dev ? dev.zone : null,
    host: reg.host || (dev ? dev.ip : null)
  };
}

/**
 * GET /api/stream/live - 设备主动推上来的现场直播流（主接口）
 *
 * 推流来源区分（2026-08-16 按设备来源拆分）：
 *  - ?source=bb       → 仅 RV1106 摄像头流（streamId 在 streams.json 登记表中，MQTT 自动登记）
 *  - 默认（无参数）    → 仅 dualcom App 现场设备流（rtmp_push 中排除 bb 登记流）
 *                        ——dualcom 现场采集页零改动自动获得正确视角
 * 两种设备来源不同，视频监测页与现场采集页各自只显示自己的流。
 */
router.get('/live', async (req, res) => {
  try {
    const source = req.query.source || 'dualcom';
    const pushed = await collectPushedStreams();
    const registry = await registryIndex();
    const devices = deviceIndex();

    let list = [...pushed.values()];
    if (source === 'bb') {
      // bb 视角：仅登记在 streams.json 的流（RV1106，cam_<device_id>）
      list = list.filter((e) => !!registry[e.streamId]);
    } else {
      // dualcom 视角：排除 bb 登记流（dualcom App 现场设备）
      list = list.filter((e) => !registry[e.streamId]);
    }

    const data = list.map((e) => enrich(e, registry, devices));
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error getting live streams:', error);
    res.status(502).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/stream - 设备登记列表（含实际推流状态）
 */
router.get('/', async (req, res) => {
  try {
    const streams = await readStreams();
    const pushed = await collectPushedStreams();
    const devices = deviceIndex();

    const data = streams.map((stream) => {
      const live = pushed.get(stream.id);
      return {
        ...stream,
        online: !!live,
        hasVideo: live ? live.hasVideo : false,
        hasAudio: live ? live.hasAudio : false,
        readerCount: live ? live.readerCount : 0,
        bandwidth: live ? live.bandwidth : 0,
        width: live ? live.width : null,
        height: live ? live.height : null,
        webrtcUrl: zlmediaKit.getWebrtcUrl(stream.id),
        flvUrl: zlmediaKit.getFlvUrl(stream.id),
        hlsUrl: zlmediaKit.getHlsUrl(stream.id)
      };
    });

    res.json({ success: true, data });
  } catch (error) {
    console.error('Error getting streams:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/stream - 添加设备登记
 */
router.post('/', async (req, res) => {
  try {
    const { id, name, host } = req.body;

    if (!id || !/^[A-Za-z0-9_\-]{1,128}$/.test(id)) {
      return res.status(400).json({ success: false, error: 'id 必填（建议 cam_<device_id>）' });
    }

    const streams = await readStreams();
    if (streams.some((s) => s.id === id)) {
      return res.status(409).json({ success: false, error: '登记 ID 已存在' });
    }

    const entry = {
      id,
      name: name || id,
      host: host || '',
      enabled: true,
      createdAt: new Date().toISOString()
    };
    streams.push(entry);
    await saveStreams(streams);

    res.json({ success: true, data: entry });
  } catch (error) {
    console.error('Error adding stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/stream/:id - 更新设备登记
 */
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, host, enabled } = req.body;

    const streams = await readStreams();
    const index = streams.findIndex((s) => s.id === id);
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }

    if (name !== undefined) streams[index].name = name;
    if (host !== undefined) streams[index].host = host;
    if (enabled !== undefined) streams[index].enabled = enabled;
    await saveStreams(streams);

    res.json({ success: true, data: streams[index] });
  } catch (error) {
    console.error('Error updating stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * DELETE /api/stream/:id - 删除设备登记
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const streams = await readStreams();
    const filtered = streams.filter((s) => s.id !== id);
    if (filtered.length === streams.length) {
      return res.status(404).json({ success: false, error: 'Stream not found' });
    }
    await saveStreams(filtered);
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting stream:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
