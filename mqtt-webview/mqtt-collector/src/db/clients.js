import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DB_DIR = join(__dirname, '../../data');
const CLIENTS_FILE = join(DB_DIR, 'clients.json');
const CLIENT_HISTORY_FILE = join(DB_DIR, 'client_history.json');

// 确保目录存在
function ensureDir() {
  try {
    mkdirSync(DB_DIR, { recursive: true });
  } catch (e) {
    // ignore
  }
}

// 加载当前客户端数据
export function loadClientsData() {
  ensureDir();
  if (existsSync(CLIENTS_FILE)) {
    try {
      return JSON.parse(readFileSync(CLIENTS_FILE, 'utf8'));
    } catch (e) {
      console.error('[DB] Failed to load clients:', e.message);
    }
  }
  return { clients: {}, lastUpdate: Date.now() };
}

// 保存当前客户端数据
export function saveClientsData(data) {
  ensureDir();
  data.lastUpdate = Date.now();
  try {
    writeFileSync(CLIENTS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('[DB] Failed to save clients:', e.message);
  }
}

// 加载客户端历史数据
function loadHistoryData() {
  ensureDir();
  if (existsSync(CLIENT_HISTORY_FILE)) {
    try {
      return JSON.parse(readFileSync(CLIENT_HISTORY_FILE, 'utf8'));
    } catch (e) {
      console.error('[DB] Failed to load client history:', e.message);
    }
  }
  return { records: [] };
}

// 保存客户端历史数据
function saveHistoryData(data) {
  ensureDir();
  try {
    writeFileSync(CLIENT_HISTORY_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('[DB] Failed to save client history:', e.message);
  }
}

// 获取所有当前连接的客户端
export function getClients() {
  const data = loadClientsData();
  return Object.values(data.clients);
}

// 获取客户端映射 (key by client_id)
export function getClientsMap() {
  const data = loadClientsData();
  return data.clients;
}

// 获取指定客户端
export function getClient(clientId) {
  const data = loadClientsData();
  return data.clients[clientId] || null;
}

// 添加或更新客户端 (在线)
export function upsertClient(clientInfo) {
  const data = loadClientsData();
  const clientId = clientInfo.client_id;

  const existingClient = data.clients[clientId];

  // 计算新值
  let newIp = '-';
  let newConnectedAt = Date.now();

  if (existingClient) {
    // 如果已有数据，检查是否是从断线状态重新连接
    if (existingClient.conn_state === 'disconnected') {
      // 断线重连，使用新的连接时间
      newConnectedAt = clientInfo.connectedAt || Date.now();
    } else {
      // 保持原有连接时间
      newConnectedAt = existingClient.connectedAt;
    }

    // 如果新数据有有效 IP（不是 '-'），更新 IP
    if (clientInfo.ip && clientInfo.ip !== '-') {
      newIp = clientInfo.ip;
    } else if (existingClient.ip && existingClient.ip !== '-') {
      // 保留已有的有效 IP
      newIp = existingClient.ip;
    }
  } else {
    // 新客户端，使用传入的值
    newIp = (clientInfo.ip && clientInfo.ip !== '-') ? clientInfo.ip : '-';
    newConnectedAt = clientInfo.connectedAt || Date.now();
  }

  // 计算用户名
  const rawUsername = clientInfo.username || existingClient?.username || '';
  const displayUsername = (!rawUsername || rawUsername === '(null)' || rawUsername === 'null' || rawUsername === '') ? '-' : rawUsername;

  data.clients[clientId] = {
    client_id: clientId,
    username: displayUsername,
    ip: newIp,
    connectedAt: newConnectedAt,
    disconnectedAt: null,
    keepalive: clientInfo.keepalive || 0,
    proto_name: clientInfo.proto_name || 'MQTT',
    proto_ver: clientInfo.proto_ver || 4,
    conn_state: 'connected'
  };

  saveClientsData(data);
  return data.clients[clientId];
}

// 客户端断开 - 更新状态为 disconnected（不删除）
export function removeClient(clientId) {
  const data = loadClientsData();
  const client = data.clients[clientId];

  if (client) {
    // 更新状态为已断开，保留在列表中
    data.clients[clientId] = {
      ...client,
      conn_state: 'disconnected',
      disconnectedAt: Date.now()
    };
    saveClientsData(data);
  }

  return client;
}

// 启动时清空当前客户端数据 (与 mqtt-collector 行为一致)
export function clearAllClientData() {
  ensureDir();
  saveClientsData({ clients: {}, lastUpdate: Date.now() });
  console.log('[DB] Cleared all client data');
}

// 获取客户端统计信息
export function getClientStats() {
  const data = loadClientsData();
  return {
    online: Object.keys(data.clients).length,
    lastUpdate: data.lastUpdate
  };
}

// 关闭 (无操作，文件存储不需要关闭)
export function closeClientsDb() {
  // nothing to close for file storage
}

// 保存客户端数据（用于同步）
export function setClientsData(clients) {
  const data = {
    clients: clients,
    lastUpdate: Date.now()
  };
  saveClientsData(data);
}
