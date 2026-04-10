const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../../data');
const DATA_FILE = path.join(DATA_DIR, 'camera_sensors.json');

// 内存缓存: device_id -> sensorRecord
const cache = new Map();

// 设备配置缓存: device_id -> { device_id, zone, state, config, lastUpdate }
const deviceConfigCache = new Map();

// 确保数据目录存在
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

// 从文件加载数据
function loadFromFile() {
  ensureDataDir();
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      if (data && Array.isArray(data.records)) {
        for (const record of data.records) {
          if (record.device_id) {
            cache.set(record.device_id, record);
          }
        }
      }
      console.log('[CameraSensorStore] Loaded', cache.size, 'records from file');
    }
  } catch (e) {
    console.error('[CameraSensorStore] Failed to load from file:', e.message);
  }
}

// 保存数据到文件
function saveToFile() {
  ensureDataDir();
  try {
    const data = {
      records: Array.from(cache.values()),
      lastUpdate: Date.now()
    };
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[CameraSensorStore] Failed to save to file:', e.message);
  }
}

// 更新或插入设备记录
function upsertSensor(record) {
  const existing = cache.get(record.device_id);
  const now = Date.now();

  if (existing) {
    const isReconnect = record.online && !existing.online;

    // 更新现有记录
    const updated = {
      ...existing,
      ...record,
      updatedAt: now
    };

    if (record.online) {
      // 在线消息
      if (isReconnect) {
        // 断线重连，使用新的连接时间
        updated.connectedAt = record.timestamp || now;
        // 清空断开连接相关信息
        updated.disconnectedAt = null;
        updated.reason = null;
      }
      // else: 保持原有 connectedAt 不变
    } else {
      // 离线消息，保留之前的 connectedAt，断开时间使用收到消息的时间
      if (existing.connectedAt) {
        updated.connectedAt = existing.connectedAt;
      }
      updated.disconnectedAt = record.useReceivedTime ? now : (record.timestamp || now);
    }
    cache.set(record.device_id, updated);
  } else {
    // 新增记录
    cache.set(record.device_id, {
      device_id: record.device_id,
      zone: record.zone || 0,
      ip: record.ip || '-',
      online: record.online,
      connectedAt: record.online ? (record.timestamp || now) : null,
      disconnectedAt: record.online ? null : now,  // 新增离线记录时使用当前时间
      reason: record.reason || null,
      updatedAt: now
    });
  }

  saveToFile();
}

// 处理在线消息
function handleOnline(deviceId, zone, ip, timestamp) {
  // 如果时间戳是秒级（小于10^12），转换为毫秒
  if (timestamp && timestamp < 10000000000) {
    timestamp = timestamp * 1000;
  }
  upsertSensor({
    device_id: deviceId,
    zone,
    ip,
    online: true,
    timestamp
  });
}

// 处理离线消息
function handleOffline(deviceId, zone, reason) {
  const existing = cache.get(deviceId);
  upsertSensor({
    device_id: deviceId,
    zone: zone || (existing ? existing.zone : 0),
    ip: existing ? existing.ip : '-',
    online: false,
    reason,
    timestamp: Date.now(),  // 断开时间固定为收到消息时的时间戳
    useReceivedTime: true    // 标记使用收到消息的时间
  });
}

// 获取所有设备列表
function getAllSensors() {
  return Array.from(cache.values());
}

// 获取单个设备
function getSensor(deviceId) {
  return cache.get(deviceId);
}

// 清理过期数据 (7天前的)
function cleanOldData(cutoffTime) {
  let cleaned = 0;
  for (const [deviceId, record] of cache) {
    if (record.updatedAt < cutoffTime) {
      cache.delete(deviceId);
      cleaned++;
    }
  }
  if (cleaned > 0) {
    saveToFile();
    console.log('[CameraSensorStore] Cleaned', cleaned, 'old records');
  }
  return cleaned;
}

// 清空所有数据
function clearAll() {
  cache.clear();
  saveToFile();
  console.log('[CameraSensorStore] Cleared all records');
}

// 清空所有设备的在线状态（MQTT重连时调用）
function clearOnlineStatus() {
  for (const [deviceId, record] of cache) {
    if (record.online) {
      record.online = false;
      record.disconnectedAt = Date.now();
      record.reason = null;
    }
  }
  saveToFile();
  console.log('[CameraSensorStore] Cleared all online status');
}

// 获取统计数据
function getStats() {
  const sensors = Array.from(cache.values());
  const online = sensors.filter(s => s.online).length;
  const offline = sensors.filter(s => !s.online).length;
  return {
    total: sensors.length,
    online,
    offline,
    lastUpdate: sensors.length > 0
      ? Math.max(...sensors.map(s => s.updatedAt))
      : null
  };
}

// 设置设备配置（收到命令响应时调用）
function setDeviceConfig(deviceId, zone, result) {
  deviceConfigCache.set(deviceId, {
    device_id: deviceId,
    zone,
    state: result.state || 'unknown',
    config: result.config || {},
    lastUpdate: Date.now()
  });
  console.log(`[CameraSensorStore] Updated device config: ${deviceId}, state: ${result.state}`);
}

// 获取设备配置
function getDeviceConfig(deviceId) {
  return deviceConfigCache.get(deviceId) || null;
}

// 清空设备配置
function clearDeviceConfig(deviceId) {
  deviceConfigCache.delete(deviceId);
}

// 清空所有设备配置
function clearAllDeviceConfig() {
  deviceConfigCache.clear();
}

// 初始化: 加载数据
loadFromFile();

module.exports = {
  upsertSensor,
  handleOnline,
  handleOffline,
  getAllSensors,
  getSensor,
  cleanOldData,
  clearAll,
  clearOnlineStatus,
  getStats,
  setDeviceConfig,
  getDeviceConfig,
  clearDeviceConfig,
  clearAllDeviceConfig
};
