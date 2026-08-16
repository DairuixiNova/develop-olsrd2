const mqtt = require('mqtt');

const MQTT_BROKER_URL = 'ws://127.0.0.1:8083/mqtt';
const MQTT_TOPIC = 'camerasensor/status';
const CLIENT_ID = 'camera-sensor-collector';

let client = null;
let connected = false;

// 待处理的命令队列: device_id -> { cmd, timestamp }
const pendingCommands = new Map();
const COMMAND_TIMEOUT_MS = 10000; // 10秒超时

// 处理 camerasensor/status 消息
function handleMessage(topic, payload) {
  let data;
  try {
    const payloadStr = typeof payload === 'string' ? payload : payload.toString();
    data = JSON.parse(payloadStr);
  } catch (e) {
    console.error('[CameraSensorMqtt] Failed to parse message:', e.message);
    return;
  }

  const { device_id, zone, ip, online, timestamp, reason, type, result, stream, transport } = data;

  // 检查是否是命令响应
  if (type === 'response' && device_id && result) {
    // 命令响应消息
    const pending = pendingCommands.get(device_id);
    if (pending) {
      // 更新设备配置缓存
      cameraSensorStore.setDeviceConfig(device_id, zone, result);
      pendingCommands.delete(device_id);
      console.log(`[CameraSensorMqtt] Command response for ${device_id}:`, result);
    } else {
      // 没有待处理的命令，但仍更新缓存（可能是设备主动上报的配置）
      cameraSensorStore.setDeviceConfig(device_id, zone, result);
      console.log(`[CameraSensorMqtt] Device config update for ${device_id}:`, result);
    }
    return;
  }

  // 普通状态消息处理
  if (!device_id) {
    console.log('[CameraSensorMqtt] Missing device_id in message');
    return;
  }

  if (online === true) {
    // 在线消息
    cameraSensorStore.handleOnline(device_id, zone, ip, timestamp);
    console.log(`[CameraSensorMqtt] Device online: ${device_id} (zone: ${zone}, ip: ${ip}, stream: ${stream || `cam_${device_id}`}, transport: ${transport || 'rtmp'})`);

    // 登记制：仅登记设备（streams.json），不再创建 ZLM 拉流代理。
    // 推流在线状态由前端轮询 /api/stream/live（rtmp_push）获得。
    if (cameraSensorStream) {
      cameraSensorStream.createStreamForDevice(device_id, zone, ip).then(result => {
        if (result.success) {
          console.log(`[CameraSensorMqtt] Device ${result.created ? 'registered' : 'already registered'}: ${result.stream.id}`);
          // 主动发送状态查询请求以缓存配置（供设备参数展示）
          publishControl(zone, device_id, 'status');
        } else {
          console.warn(`[CameraSensorMqtt] Device registration failed: ${result.error}`);
        }
      }).catch(e => {
        console.error(`[CameraSensorMqtt] Device registration error: ${e.message}`);
      });
    }
  } else if (online === false) {
    // 离线消息 (遗嘱消息)
    cameraSensorStore.handleOffline(device_id, zone, reason);
    console.log(`[CameraSensorMqtt] Device offline: ${device_id} (reason: ${reason || '-'})`);
  } else {
    console.log('[CameraSensorMqtt] Unknown message format:', data);
  }
}

// 启动 MQTT 客户端
function startMqttClient() {
  // MQTT 重启时，先清空所有设备的在线状态，等待设备重新上报
  cameraSensorStore.clearOnlineStatus();
  console.log(`[CameraSensorMqtt] MQTT client starting, all devices marked offline...`);

  console.log(`[CameraSensorMqtt] Connecting to ${MQTT_BROKER_URL}...`);

  client = mqtt.connect(MQTT_BROKER_URL, {
    clientId: CLIENT_ID,
    clean: true,
    reconnectPeriod: 5000,
    connectTimeout: 30000,
    protocolVersion: 4 // MQTT 3.1.1
  });

  client.on('connect', () => {
    console.log('[CameraSensorMqtt] Connected to broker');
    connected = true;

    client.subscribe(MQTT_TOPIC, { qos: 1 }, (err) => {
      if (err) {
        console.error('[CameraSensorMqtt] Subscribe error:', err);
      } else {
        console.log(`[CameraSensorMqtt] Subscribed to ${MQTT_TOPIC}`);
      }
    });
  });

  client.on('message', (topic, payload) => {
    if (topic === MQTT_TOPIC) {
      handleMessage(topic, payload);
    }
  });

  client.on('error', (err) => {
    console.error('[CameraSensorMqtt] Error:', err.message);
    connected = false;
  });

  client.on('close', () => {
    console.log('[CameraSensorMqtt] Connection closed');
    connected = false;
  });

  client.on('reconnect', () => {
    console.log('[CameraSensorMqtt] Reconnecting...');
    connected = false;
  });

  client.on('offline', () => {
    console.log('[CameraSensorMqtt] Offline');
    connected = false;
  });
}

// 停止 MQTT 客户端
function stopMqttClient() {
  if (client) {
    client.end(true);
    client = null;
    connected = false;
    console.log('[CameraSensorMqtt] Stopped');
  }
}

// 获取连接状态
function isMqttConnected() {
  return connected;
}

// 获取所有传感器数据
function getCameraSensors() {
  return cameraSensorStore.getAllSensors();
}

// 发送控制命令
function publishControl(zone, deviceId, command, params) {
  if (!connected || !client) {
    console.error('[CameraSensorMqtt] Cannot publish: not connected');
    return false;
  }

  // 构建控制主题
  let topic;
  if (deviceId) {
    topic = `camerasensor/control/${zone}/${deviceId}`;
  } else {
    topic = `camerasensor/control/${zone}`;
  }

  // 构建消息
  const msg = {
    type: 'camera',
    cmd: command
  };
  if (params) {
    msg.params = params;
  }

  // 发布命令
  client.publish(topic, JSON.stringify(msg), { qos: 1 }, (err) => {
    if (err) {
      console.error(`[CameraSensorMqtt] Failed to publish command: ${err.message}`);
    } else {
      console.log(`[CameraSensorMqtt] Published command to ${topic}:`, msg);
      // 记录待处理命令
      if (deviceId) {
        pendingCommands.set(deviceId, { cmd: command, timestamp: Date.now() });
        // 设置超时清理
        setTimeout(() => {
          if (pendingCommands.has(deviceId)) {
            const pending = pendingCommands.get(deviceId);
            if (pending.cmd === command) {
              pendingCommands.delete(deviceId);
              console.log(`[CameraSensorMqtt] Command timeout for ${deviceId}: ${command}`);
            }
          }
        }, COMMAND_TIMEOUT_MS);
      }
    }
  });

  return true;
}

// 延迟加载依赖，避免循环引用
let cameraSensorStore = null;
let cameraSensorCleaner = null;
let cameraSensorStream = null;

function setDependencies(store, cleaner, stream) {
  cameraSensorStore = store;
  cameraSensorCleaner = cleaner;
  cameraSensorStream = stream;
}

module.exports = {
  startMqttClient,
  stopMqttClient,
  isMqttConnected,
  getCameraSensors,
  publishControl,
  setDependencies
};
