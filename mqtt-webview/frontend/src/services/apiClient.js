import axios from 'axios'

const api = axios.create({
  baseURL: '/api/v4',
  auth: {
    username: 'admin',
    password: 'public'
  },
  timeout: 10000
})

const prometheusApi = axios.create({
  baseURL: '/api/v4',
  auth: {
    username: 'admin',
    password: 'public'
  },
  timeout: 10000
})

// 从 API 响应中提取数据
// NanoMQ API 响应格式: { code: 0, data: [...] }
function extractData(res) {
  if (res.data && res.data.data !== undefined) {
    return res.data.data
  }
  return res.data
}

export default {
  // 获取 Broker 基本信息
  getBrokers() {
    return api.get('/brokers').then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取客户端列表
  getClients(params = {}) {
    return api.get('/clients', { params }).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取指定客户端信息
  getClient(clientId) {
    return api.get(`/clients/${encodeURIComponent(clientId)}`).then(res => ({ ...res, data: extractData(res) }))
  },

  // 通过用户名获取客户端
  getClientsByUsername(username) {
    return api.get(`/clients/username/${encodeURIComponent(username)}`).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取订阅列表
  getSubscriptions(params = {}) {
    return api.get('/subscriptions', { params }).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取指定客户端的订阅
  getClientSubscriptions(clientId) {
    return api.get(`/subscriptions/${encodeURIComponent(clientId)}`).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取主题树
  getTopicTree() {
    return api.get('/topic-tree').then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取订阅列表（用于构建主题树）
  getSubscriptions(params = {}) {
    return api.get('/subscriptions', { params }).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取指标
  getMetrics() {
    return api.get('/metrics').then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取 Prometheus 格式指标
  getPrometheus() {
    return prometheusApi.get('/prometheus')
  },

  // 发布消息
  publish(data) {
    return api.post('/mqtt/publish', data)
  },

  // 批量发布消息
  publishBatch(data) {
    return api.post('/mqtt/publish_batch', data)
  },

  // 获取配置
  getConfiguration() {
    return api.get('/configuration').then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取热更新配置
  getReloadConfig() {
    return api.get('/reload').then(res => ({ ...res, data: extractData(res) }))
  },

  // 设置热更新配置
  setReloadConfig(data) {
    return api.post('/reload', data)
  },

  // 获取桥接配置
  getBridges() {
    return api.get('/bridges').then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取指定桥接配置
  getBridge(bridgeName) {
    return api.get(`/bridges/${encodeURIComponent(bridgeName)}`).then(res => ({ ...res, data: extractData(res) }))
  },

  // 获取规则列表
  getRules() {
    return api.get('/rules').then(res => ({ ...res, data: extractData(res) }))
  },

  // Broker 控制 (stop/restart)
  ctrlBroker(action) {
    return api.post(`/ctrl/${action}`)
  },

  // Stats Collector API - 获取历史统计数据
  getStatsHistory(type = 'msg', params = {}) {
    return axios.get('/api/stats/history', { params: { type, ...params } })
  },

  // 获取最新统计数据
  getStatsLatest(type = 'msg') {
    return axios.get('/api/stats/latest', { params: { type } })
  },

  // ===== Client APIs (from mqtt-collector) =====

  // 获取当前在线客户端列表
  getClients(params = {}) {
    return axios.get('/api/clients', { params }).then(res => ({ ...res, data: res.data }))
  },

  // 获取客户端历史记录
  getClientsHistory(params = {}) {
    return axios.get('/api/clients/history', { params }).then(res => ({ ...res, data: res.data }))
  },

  // 获取指定客户端详情
  getClient(clientId) {
    return axios.get(`/api/clients/${encodeURIComponent(clientId)}`).then(res => ({ ...res, data: res.data }))
  },

  // 获取指定客户端的历史记录
  getClientHistory(clientId, params = {}) {
    return axios.get(`/api/clients/${encodeURIComponent(clientId)}/history`, { params }).then(res => ({ ...res, data: res.data }))
  },

  // 获取客户端统计摘要
  getClientsStats() {
    return axios.get('/api/clients/stats/summary').then(res => ({ ...res, data: res.data }))
  }
}

// 解析 Prometheus 指标文本为对象
export function parsePrometheusMetrics(text) {
  const metrics = {}
  const lines = text.split('\n')

  for (const line of lines) {
    if (!line || line.startsWith('#')) continue

    const idx = line.indexOf(' ')
    if (idx === -1) continue

    const metric = line.substring(0, idx)
    const value = parseFloat(line.substring(idx + 1))

    if (!isNaN(value)) {
      metrics[metric] = value
    }
  }

  return metrics
}