import mqtt from 'mqtt';
import axios from 'axios';
import http from 'http';
import { upsertClient, removeClient, clearAllClientData, setClientsData } from '../db/clients.js';
import { config } from '../config.js';

// 同 collector.js：禁用 keep-alive，避免 axios 复用 socket 时的假超时
const nanomqAgent = new http.Agent({ keepAlive: false });

let client = null;
let reconnectTimer = null;
let connected = false;

// 获取 NanoMQ REST API 的客户端列表
async function fetchClientsFromApi() {
  try {
    const response = await axios.get(
      `${config.NANOMQ_API_URL}${config.NANOMQ_API_PATH}/clients`,
      {
        timeout: 5000,
        httpAgent: nanomqAgent,
        auth: {
          username: 'admin',
          password: 'public'
        }
      }
    );

    const data = response.data;
    let clients = [];

    if (data?.code === 0 && Array.isArray(data.data)) {
      clients = data.data;
    } else if (Array.isArray(data)) {
      clients = data;
    }

    return clients;
  } catch (error) {
    console.error('[MQTT Client] Failed to fetch clients from API:', error.message);
    return [];
  }
}

// 启动时从 REST API 同步当前已连接的客户端
async function syncCurrentClientsFromApi() {
  console.log('[MQTT Client] Syncing current clients from API...');
  const apiClients = await fetchClientsFromApi();
  console.log(`[MQTT Client] API returned ${apiClients.length} clients`);

  const clientsMap = {};

  for (const apiClient of apiClients) {
    const username = apiClient.username;
    const displayUsername = (!username || username === '(null)' || username === 'null' || username === '') ? '-' : username;
    // mqtt-collector 设置为 127.0.0.1
    const ip = (apiClient.client_id === 'mqtt-collector') ? '127.0.0.1' : '-';

    clientsMap[apiClient.client_id] = {
      client_id: apiClient.client_id,
      username: displayUsername,
      ip: ip,
      connectedAt: Date.now(),
      keepalive: apiClient.keepalive || 0,
      proto_name: apiClient.proto_name || 'MQTT',
      proto_ver: apiClient.proto_ver || 4,
      conn_state: 'connected'
    };
    console.log(`[MQTT Client] Added from API: ${apiClient.client_id}`);
  }

  console.log(`[MQTT Client] Total clients to save: ${Object.keys(clientsMap).length}`);
  setClientsData(clientsMap);
  console.log(`[MQTT Client] Synced ${apiClients.length} clients from API`);
}

// 处理 $SYS 主题消息
function handleSysMessage(topic, payload) {
  // NanoMQ 发布的主题格式:
  // - $SYS/brokers/connected    - 客户端连接
  // - $SYS/brokers/disconnected - 客户端断开
  let clientId;
  let data;

  try {
    const payloadStr = typeof payload === 'string' ? payload : payload.toString();
    data = JSON.parse(payloadStr);
  } catch (e) {
    console.error('[MQTT Client] Failed to parse message:', e.message);
    return;
  }

  if (topic.endsWith('/connected')) {
    // 客户端上线
    clientId = data.client_id;
    if (!clientId) {
      console.log(`[MQTT Client] Missing client_id in connected message`);
      return;
    }
    upsertClient({
      client_id: clientId,
      username: data.username || '-',
      ip: data.IPv4 || '-',
      connectedAt: data.ts || Date.now(),
      keepalive: data.keepalive,
      proto_name: data.proto_name,
      proto_ver: data.proto_ver
    });
    console.log(`[MQTT Client] Client online: ${clientId} (${data.IPv4 || '-'})`);
  } else if (topic.endsWith('/disconnected')) {
    // 客户端下线
    clientId = data.client_id;
    if (!clientId) {
      console.log(`[MQTT Client] Missing client_id in disconnected message`);
      return;
    }
    const removed = removeClient(clientId);
    if (removed) {
      console.log(`[MQTT Client] Client offline: ${clientId}`);
    }
  } else {
    console.log(`[MQTT Client] Unknown SYS topic: ${topic}`);
  }
}

// 启动 MQTT 客户端
export function startMqttClient() {
  // 启动时清空旧数据 (与 collector 行为一致)
  clearAllClientData();

  console.log(`[MQTT Client] Connecting to ${config.MQTT_BROKER_URL}...`);

  client = mqtt.connect(config.MQTT_BROKER_URL, {
    clientId: 'mqtt-collector',
    clean: true,
    reconnectPeriod: 5000,
    connectTimeout: 30000,
    protocolVersion: 4 // MQTT 3.1.1
  });

  client.on('connect', () => {
    console.log('[MQTT Client] Connected to broker');
    connected = true;

    // 订阅 $SYS 主题 (NanoMQ 使用 $SYS/brokers/connected 和 $SYS/brokers/disconnected)
    client.subscribe('$SYS/brokers/#', { qos: 2 }, (err) => {
      if (err) {
        console.error('[MQTT Client] Subscribe error:', err);
      } else {
        console.log('[MQTT Client] Subscribed to $SYS/brokers/#');
      }
    });

    // 订阅成功后，从 REST API 同步当前已连接的客户端
    console.log('[MQTT Client] Calling syncCurrentClientsFromApi...');
    syncCurrentClientsFromApi().then(() => {
      console.log('[MQTT Client] syncCurrentClientsFromApi completed');
    }).catch((err) => {
      console.error('[MQTT Client] syncCurrentClientsFromApi error:', err);
    });
  });

  client.on('message', (topic, payload) => {
    console.log(`[MQTT Client] Received topic: ${topic}, payload:`, payload.toString());
    handleSysMessage(topic, payload);
  });

  client.on('error', (err) => {
    console.error('[MQTT Client] Error:', err.message);
    connected = false;
  });

  client.on('close', () => {
    console.log('[MQTT Client] Connection closed');
    connected = false;
  });

  client.on('reconnect', () => {
    console.log('[MQTT Client] Reconnecting...');
    connected = false;
  });

  client.on('offline', () => {
    console.log('[MQTT Client] Offline');
    connected = false;
  });
}

// 停止 MQTT 客户端
export function stopMqttClient() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (client) {
    client.end(true);
    client = null;
    connected = false;
    console.log('[MQTT Client] Stopped');
  }
}

// 获取连接状态
export function isMqttConnected() {
  return connected;
}
