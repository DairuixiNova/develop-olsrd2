<template>
  <div class="mqtt-dashboard-container">
    <!-- 页面标题 -->
    <header class="dashboard-header">
      <div class="header-left">
        <h1 class="logo">MQTT 监控中心</h1>
      </div>
      <div class="header-right">
        <span class="time">{{ currentTime }}</span>
      </div>
    </header>

    <!-- Broker 状态卡片 -->
    <div class="stats-row">
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #00d4ff, #00d4ff44)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M4 6h18V4H4c-1.1 0-2 .9-2 2v11H0v3h14v-3H4V6zm19 2h-6c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h6c.55 0 1-.45 1-1V9c0-.55-.45-1-1-1zm-1 9h-4v-7h4v7z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ totalConnections }}</div>
          <div class="stats-title">总连接数</div>
        </div>
      </div>
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #67c23a, #67c23a44)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ onlineConnections }}</div>
          <div class="stats-title">在线连接数</div>
        </div>
      </div>
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #e6a23c, #e6a23c44)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm-1 7V3.5L18.5 9H13z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ topicCount }}</div>
          <div class="stats-title">主题数</div>
        </div>
      </div>
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #7b61ff, #7b61ff44)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2zm0 15l-5-2.18L7 18V5h10v13z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ subscriptionCount }}</div>
          <div class="stats-title">订阅数</div>
        </div>
      </div>
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #f56c6c, #f56c6c44)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ msgRecvRate }}</div>
          <div class="stats-title">消息流入速率</div>
        </div>
        <div class="stats-unit">条/秒</div>
      </div>
      <div class="stats-panel dashboard-card">
        <div class="stats-icon" style="background: linear-gradient(135deg, #909399, #90939944)">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
          </svg>
        </div>
        <div class="stats-content">
          <div class="stats-value">{{ msgSentRate }}</div>
          <div class="stats-title">消息流出速率</div>
        </div>
        <div class="stats-unit">条/秒</div>
      </div>
    </div>

    <!-- 设备状态实时图表 -->
    <div class="dashboard-card system-status-card">
      <div class="card-header">
        <h3 class="card-title">实时图表</h3>
        <div class="card-controls">
          <span class="control-label">刷新间隔:</span>
          <el-select v-model="deviceRefreshInterval" size="small" style="width: 100px" @change="handleDeviceRefreshChange">
            <el-option :value="1000" label="1秒" />
            <el-option :value="2000" label="2秒" />
            <el-option :value="5000" label="5秒" />
            <el-option :value="10000" label="10秒" />
          </el-select>
          <span class="control-label" style="margin-left: 12px;">时间范围:</span>
          <el-select v-model="deviceTimeRange" size="small" style="width: 120px" @change="handleTimeRangeChange">
            <el-option :value="10" label="最近10条" />
            <el-option :value="20" label="最近20条" />
            <el-option :value="30" label="最近30条" />
            <el-option :value="60" label="最近60条" />
          </el-select>
        </div>
      </div>
      <div class="chart-section grid-container grid-2">
        <div class="dashboard-card">
          <h3 class="card-title">客户端实时图表</h3>
          <div ref="topicSubChartRef" class="chart-container"></div>
        </div>
        <div class="dashboard-card">
          <h3 class="card-title">消息速率实时图表</h3>
          <div ref="connectionChartRef" class="chart-container"></div>
        </div>
      </div>
    </div>

    <!-- 统计图表区域 -->
    <div class="dashboard-card stats-chart-card" style="margin-top: 24px;">
      <div class="card-header">
        <h3 class="card-title">统计图表</h3>
        <div class="card-controls">
          <span class="control-label">时间范围:</span>
          <el-select v-model="statsTimeRange" size="small" style="width: 120px" @change="handleStatsTimeRangeChange">
            <el-option :value="3600000" label="过去1小时" />
            <el-option :value="21600000" label="过去6小时" />
            <el-option :value="43200000" label="过去12小时" />
            <el-option :value="86400000" label="过去1天" />
            <el-option :value="172800000" label="过去3天" />
            <el-option :value="604800000" label="过去7天" />
          </el-select>
        </div>
      </div>
      <div class="chart-section grid-container grid-3">
        <div class="dashboard-card">
          <h3 class="card-title">客户端统计图表</h3>
          <div ref="connectionTrendChartRef" class="chart-container"></div>
        </div>
        <div class="dashboard-card">
          <h3 class="card-title">消息统计折线图</h3>
          <div ref="messageChartRef" class="chart-container"></div>
        </div>
        <div class="dashboard-card">
          <h3 class="card-title">消息统计圆饼图</h3>
          <div ref="statsChartRef" class="chart-container"></div>
        </div>
      </div>
    </div>

    <!-- 数据列表标签页区域 -->
    <div class="dashboard-card data-list-card" style="margin-top: 24px;">
      <div class="card-header">
        <h3 class="card-title">数据列表</h3>
      </div>
      <div class="tab-header-row">
        <el-tabs v-model="activeDataTab" class="data-tabs">
          <el-tab-pane label="客户端列表" name="clients" />
          <el-tab-pane label="订阅列表" name="subscriptions" />
          <el-tab-pane label="主题列表" name="topics" />
        </el-tabs>
        <div class="tab-controls">
          <!-- 客户端列表控件 -->
          <div v-show="activeDataTab === 'clients'" class="controls-inner">
            <el-input
              v-model="clientSearchFilter"
              placeholder="筛选客户端"
              size="default"
              style="width: 180px;"
              clearable
            />
            <el-select v-model="clientFilter" size="default" style="width: 120px;" @change="handleRefreshClients">
              <el-option value="all" label="全部设备" />
              <el-option value="connected" label="已连接" />
              <el-option value="disconnected" label="已断开" />
            </el-select>
            <el-button size="default" @click="refreshClientsSilent" :loading="clientsLoading" style="width: 70px;">刷新</el-button>
          </div>
          <!-- 订阅列表控件 -->
          <div v-show="activeDataTab === 'subscriptions'" class="controls-inner">
            <el-input
              v-model="subscriptionClientFilter"
              placeholder="筛选客户端"
              size="default"
              style="width: 180px;"
              clearable
            />
            <el-input
              v-model="subscriptionFilter"
              placeholder="筛选主题"
              size="default"
              style="width: 180px;"
              clearable
            />
            <el-button size="default" @click="refreshSubscriptionsSilent" :loading="subscriptionsLoading" style="width: 70px;">刷新</el-button>
          </div>
          <!-- 主题列表控件 -->
          <div v-show="activeDataTab === 'topics'" class="controls-inner">
            <el-input
              v-model="topicFilter"
              placeholder="筛选主题或客户端"
              size="default"
              style="width: 180px;"
              clearable
            />
            <el-button size="default" @click="refreshTopicsSilent" :loading="topicLoading" style="width: 70px;">刷新</el-button>
          </div>
        </div>
      </div>
      <div class="tab-content-wrapper">
        <!-- 客户端列表 -->
        <div v-show="activeDataTab === 'clients'">
          <div class="client-table-container" v-if="clientInitialized">
            <el-table :data="filteredClients" stripe style="width: 100%" height="375">
              <el-table-column prop="client_id" label="客户端ID" min-width="180" show-overflow-tooltip />
              <el-table-column prop="username" label="用户名" min-width="120" show-overflow-tooltip />
              <el-table-column label="连接状态" width="100">
                <template #default="{ row }">
                  <el-tag :type="getConnectionStatusType(row.conn_state)" disable-transitions>
                    {{ getConnectionStatusText(row.conn_state) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="ip" label="IP地址" width="130" />
              <el-table-column label="连接时间" width="170">
                <template #default="{ row }">
                  <span>{{ formatConnectedTime(row.connectedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="断开时间" width="170">
                <template #default="{ row }">
                  <span>{{ formatDisconnectedTime(row.disconnectedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="keepalive" label="心跳(秒)" width="100" align="center" />
              <el-table-column prop="proto_name" label="协议" width="80" align="center" />
              <el-table-column prop="proto_ver" label="版本" width="70" align="center" />
            </el-table>
          </div>
          <div v-else class="table-placeholder">
            <span>加载中...</span>
          </div>
        </div>

        <!-- 订阅列表 -->
        <div v-show="activeDataTab === 'subscriptions'">
          <div class="subscription-table-container" v-if="subscriptionInitialized">
            <el-table :data="filteredSubscriptions" stripe style="width: 100%" height="375">
              <el-table-column prop="clientid" label="客户端ID" min-width="180" show-overflow-tooltip />
              <el-table-column prop="topic" label="主题" min-width="200" show-overflow-tooltip />
              <el-table-column label="QoS" width="100" align="center">
                <template #default="{ row }">
                  <el-tag :type="getQosTagType(row.qos)" disable-transitions>
                    {{ getQosText(row.qos) }}
                  </el-tag>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div v-else class="table-placeholder">
            <span>加载中...</span>
          </div>
        </div>

        <!-- 主题列表 -->
        <div v-show="activeDataTab === 'topics'">
          <div class="topic-tree-container" v-if="topicInitialized">
            <el-tree
              ref="topicTreeRef"
              :data="topicTreeFilteredData"
              :props="topicTreeProps"
              :default-expanded-keys="expandedKeys"
              node-key="topic"
              highlight-current
              @node-expand="handleNodeExpand"
              @node-collapse="handleNodeCollapse"
            >
              <template #default="{ data }">
                <span class="topic-node">
                  <span v-if="data.isDevice" class="device-name">
                    {{ data.topic }}
                  </span>
                  <span v-else class="topic-name">{{ data.fullTopic || data.topic }}</span>
                  <span v-if="data.cld_cnt > 0" class="device-count">{{ data.cld_cnt }} 个设备</span>
                </span>
              </template>
            </el-tree>
          </div>
          <div v-else class="table-placeholder">
            <span>加载中...</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts'
import apiClient, { parsePrometheusMetrics } from '../services/apiClient.js'

// 状态变量
const currentTime = ref('')

// 性能指标
const totalConnections = ref(0)
const onlineConnections = ref(0)
const topicCount = ref(0)
const subscriptionCount = ref(0)
const msgRecvRate = ref(0)
const msgSentRate = ref(0)

// 客户端列表
const clientsList = ref([])
const clientsLoading = ref(false)
const clientInitialized = ref(false) // 是否已完成首次加载
const clientFilter = ref('all') // 客户端筛选: all, connected, disconnected

// 订阅列表
const subscriptionsList = ref([])
const subscriptionsLoading = ref(false)
const subscriptionInitialized = ref(false) // 是否已完成首次加载
const subscriptionFilter = ref('') // 订阅筛选: 按主题筛选
const subscriptionClientFilter = ref('') // 订阅筛选: 按客户端筛选

// 主题树
const topicTreeData = ref([])
const topicTreeDataAll = ref([])
const topicInitialized = ref(false)
const topicFilter = ref('')
const topicLoading = ref(false)

// 数据列表标签页
const activeDataTab = ref('clients') // 'clients' | 'subscriptions' | 'topics'

const topicTreeProps = {
  children: 'children',
  label: 'topic'
}

// 主题树引用和展开状态
const topicTreeRef = ref(null)
const expandedKeys = ref([])

// 记录节点展开状态
function handleNodeExpand(data) {
  if (data.topic && !expandedKeys.value.includes(data.topic)) {
    expandedKeys.value.push(data.topic)
  }
}

// 记录节点折叠状态
function handleNodeCollapse(data) {
  const index = expandedKeys.value.indexOf(data.topic)
  if (index > -1) {
    expandedKeys.value.splice(index, 1)
  }
}

// 过滤后的树数据
const topicTreeFilteredData = computed(() => {
  if (!topicFilter.value) {
    return topicTreeDataAll.value
  }
  // 手动过滤：保留匹配的节点及其所有祖先节点
  function filterTree(nodes, ancestors = []) {
    const result = []
    nodes.forEach(node => {
      const currentPath = [...ancestors, node]
      const children = node.children ? filterTree(node.children, currentPath) : []

      // 如果当前节点匹配，或者有匹配的子节点
      const matches = node.topic && node.topic.toLowerCase().includes(topicFilter.value.toLowerCase())
      if (matches || children.length > 0) {
        result.push({
          ...node,
          children: children.length > 0 ? children : node.children
        })
      }
    })
    return result
  }

  return filterTree(topicTreeDataAll.value)
})

// 客户端搜索筛选
const clientSearchFilter = ref('')

// 根据筛选条件过滤客户端列表
const filteredClients = computed(() => {
  let result = clientsList.value
  // 按连接状态筛选
  if (clientFilter.value !== 'all') {
    result = result.filter(c => c.conn_state === clientFilter.value)
  }
  // 按客户端ID或用户名搜索
  if (clientSearchFilter.value) {
    const keyword = clientSearchFilter.value.toLowerCase()
    result = result.filter(c =>
      (c.client_id && c.client_id.toLowerCase().includes(keyword)) ||
      (c.username && c.username.toLowerCase().includes(keyword))
    )
  }
  return result
})

// 图表引用
const messageChartRef = ref(null)
const statsChartRef = ref(null)
const connectionChartRef = ref(null)
const topicSubChartRef = ref(null)
const connectionTrendChartRef = ref(null)

// 图表实例
let messageChart = null
let statsChart = null
let connectionChart = null
let topicSubChart = null
let connectionTrendChart = null

// 消息统计历史（带时间戳，用于时间范围过滤）
const msgStatsHistory = ref([])

// 连接趋势历史（带时间戳）
const connectionTrendHistory = ref([])

// 统计图表时间范围（默认1小时）
const statsTimeRange = ref(3600000)

// 从后端 API 加载指定时间范围的历史数据
async function loadStatsHistory(start, end) {
  try {
    const params = { limit: 5000 }
    if (start) params.start = start
    if (end) params.end = end

    // 并行获取消息统计历史和连接趋势历史
    const [msgRes, connRes] = await Promise.all([
      apiClient.getStatsHistory('msg', params),
      apiClient.getStatsHistory('connection', params)
    ])

    // 解析消息统计历史
    if (msgRes.data?.code === 0 && msgRes.data?.data?.points) {
      msgStatsHistory.value = msgRes.data.data.points.map(p => ({
        time: p.time,
        recv: p.recv,
        sent: p.sent,
        drop: p.drop
      }))
    }

    // 解析连接趋势历史
    if (connRes.data?.code === 0 && connRes.data?.data?.points) {
      connectionTrendHistory.value = connRes.data.data.points.map(p => ({
        time: p.time,
        connections: p.connections,
        topics: p.topics,
        subscriptions: p.subscriptions
      }))
    }

    // 数据加载完成后立即更新图表
    updateChartsByTimeRange()
  } catch (e) {
    console.error('[stats] load history error:', e)
    ElMessage.error('加载历史数据失败，请检查 mqtt-collector 服务是否启动')
  }
}

// 设备状态历史（仍用于实时图表部分）
const deviceStatsHistory = ref([])
const deviceRefreshInterval = ref(5000)
const deviceTimeRange = ref(20)

let msgRecvTotal = 0
let msgSentTotal = 0
let msgDropTotal = 0
let isFirstMetricsFetch = true

// 定时器
let metricsTimer = null
let timeInterval = null
let deviceChartTimer = null

// 更新时间
function updateTime() {
  const now = new Date()
  currentTime.value = now.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

// 初始化图表
function initCharts() {
  // 消息收发趋势折线图
  if (messageChartRef.value) {
    messageChart = echarts.init(messageChartRef.value)
    messageChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', confine: true },
      legend: { textStyle: { color: '#8b8fa3' }, bottom: 0 },
      xAxis: {
        type: 'category',
        data: [],
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' }
      },
      yAxis: {
        type: 'value',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      grid: { left: 10, right: 20, top: 20, bottom: 40, containLabel: true },
      series: [
        {
          name: '消息流入',
          type: 'line',
          smooth: true,
          data: [],
          lineStyle: { color: '#00d4ff' },
          areaStyle: { color: 'rgba(0, 212, 255, 0.2)' }
        },
        {
          name: '消息发出',
          type: 'line',
          smooth: true,
          data: [],
          lineStyle: { color: '#7b61ff' },
          areaStyle: { color: 'rgba(123, 97, 255, 0.2)' }
        },
        {
          name: '消息丢弃',
          type: 'line',
          smooth: true,
          data: [],
          lineStyle: { color: '#f56c6c' },
          areaStyle: { color: 'rgba(245, 108, 108, 0.2)' }
        }
      ]
    })
  }

  // 消息统计饼图
  if (statsChartRef.value) {
    statsChart = echarts.init(statsChartRef.value)
    statsChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', confine: true },
      series: [{
        type: 'pie',
        radius: ['35%', '60%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: { borderRadius: 8, borderColor: '#0a0e27', borderWidth: 2 },
        label: {
          color: '#8b8fa3',
          fontSize: 12
        },
        labelLine: {
          length: 10,
          length2: 15
        },
        data: [
          { value: 0, name: '消息流入', itemStyle: { color: '#00d4ff' } },
          { value: 0, name: '消息发出', itemStyle: { color: '#7b61ff' } },
          { value: 0, name: '消息丢弃', itemStyle: { color: '#f56c6c' } }
        ]
      }]
    })
  }
}

// 采集统计数据点
function pushStatsData() {
  const now = Date.now()

  // 消息统计
  msgStatsHistory.value.push({
    time: now,
    recv: msgRecvTotal,
    sent: msgSentTotal,
    drop: msgDropTotal
  })

  // 连接趋势统计
  connectionTrendHistory.value.push({
    time: now,
    connections: onlineConnections.value,
    topics: topicCount.value,
    subscriptions: subscriptionCount.value
  })
}

// 更新图表数据（按时间范围过滤）
function updateChartsByTimeRange() {
  const now = Date.now()
  const cutoff = now - statsTimeRange.value

  // X轴范围：根据实际数据范围调整
  // 如果数据范围小于选择的时间范围，X轴起点从最早数据开始
  let xAxisMin = cutoff
  let xAxisMax = now

  // 消息统计
  const msgFiltered = msgStatsHistory.value.filter(h => h.time >= cutoff)
  if (msgFiltered.length > 0) {
    const earliestMsg = msgFiltered[0].time
    const latestMsg = msgFiltered[msgFiltered.length - 1].time
    // 如果数据范围比选择范围小很多，让X轴从数据起点开始
    if (latestMsg - earliestMsg < statsTimeRange.value * 0.8) {
      xAxisMin = earliestMsg
    }
  }

  // 连接统计
  const connFiltered = connectionTrendHistory.value.filter(h => h.time >= cutoff)
  if (connFiltered.length > 0) {
    const earliestConn = connFiltered[0].time
    const latestConn = connFiltered[connFiltered.length - 1].time
    if (latestConn - earliestConn < statsTimeRange.value * 0.8) {
      xAxisMin = Math.min(xAxisMin, earliestConn)
    }
  }

  // 计算时间范围跨度（秒），用于决定标签间隔
  const timeRangeSec = (xAxisMax - xAxisMin) / 1000
  // 根据时间范围调整标签间隔，目标是显示4-6个
  let labelInterval
  if (timeRangeSec <= 300) { // 5分钟内，每30秒
    labelInterval = 6
  } else if (timeRangeSec <= 1800) { // 30分钟内，每1分钟
    labelInterval = 12
  } else if (timeRangeSec <= 3600) { // 1小时内，每5分钟
    labelInterval = 60
  } else if (timeRangeSec <= 21600) { // 6小时内，每15分钟
    labelInterval = 180
  } else if (timeRangeSec <= 43200) { // 12小时内，每30分钟
    labelInterval = 360
  } else if (timeRangeSec <= 86400) { // 1天内，每1小时
    labelInterval = 720
  } else { // 超过1天，每2小时
    labelInterval = 1440
  }

  // 标签格式化：日期在上，时间在下
  const axisLabelConfig = {
    color: '#8b8fa3',
    formatter: (value) => {
      const date = new Date(value)
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const day = String(date.getDate()).padStart(2, '0')
      const h = String(date.getHours()).padStart(2, '0')
      const m = String(date.getMinutes()).padStart(2, '0')
      return `{date|${month}-${day}}\n{time|${h}:${m}}`
    },
    interval: labelInterval,
    rich: {
      date: { color: '#8b8fa3', fontSize: 11, lineHeight: 14 },
      time: { color: '#8b8fa3', fontSize: 12, lineHeight: 16 }
    }
  }

  // 1. 更新消息趋势折线图（图表1）- 直接显示增量数据
  if (messageChart) {
    const filtered = msgStatsHistory.value.filter(h => h.time >= cutoff)
    // 后端返回的已经是增量数据，直接使用
    const recvData = filtered.map(h => [h.time, Math.max(0, h.recv)])
    const sentData = filtered.map(h => [h.time, Math.max(0, h.sent)])
    const dropData = filtered.map(h => [h.time, Math.max(0, h.drop)])
    messageChart.setOption({
      grid: { left: 10, right: 20, top: 20, bottom: 50, containLabel: true },
      xAxis: {
        type: 'time',
        min: xAxisMin,
        max: xAxisMax,
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: axisLabelConfig,
        splitLine: { show: true, lineStyle: { color: '#1a1f4e', type: 'dashed' } }
      },
      series: [
        { data: recvData, showSymbol: false },
        { data: sentData, showSymbol: false },
        { data: dropData, showSymbol: false }
      ]
    }, { notMerge: false })
  }

  // 2. 更新消息统计饼图（图表2）- 直接求和时间范围内的增量数据
  if (statsChart) {
    const msgFiltered = msgStatsHistory.value.filter(h => h.time >= cutoff)
    // 后端返回的已经是增量数据，直接求和
    const recvVal = msgFiltered.reduce((sum, h) => sum + Math.max(0, h.recv), 0)
    const sentVal = msgFiltered.reduce((sum, h) => sum + Math.max(0, h.sent), 0)
    const dropVal = msgFiltered.reduce((sum, h) => sum + Math.max(0, h.drop), 0)

    statsChart.setOption({
      series: [{
        data: [
          { value: recvVal, name: '消息流入', itemStyle: { color: '#00d4ff' } },
          { value: sentVal, name: '消息发出', itemStyle: { color: '#7b61ff' } },
          { value: dropVal, name: '消息丢弃', itemStyle: { color: '#f56c6c' } }
        ]
      }]
    }, { notMerge: false })
  }

  // 3. 更新连接趋势折线图（图表3）
  if (connectionTrendChart) {
    const filtered = connectionTrendHistory.value.filter(h => h.time >= cutoff)
    connectionTrendChart.setOption({
      grid: { left: 10, right: 20, top: 20, bottom: 50, containLabel: true },
      xAxis: {
        type: 'time',
        min: xAxisMin,
        max: xAxisMax,
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: axisLabelConfig,
        splitLine: { show: true, lineStyle: { color: '#1a1f4e', type: 'dashed' } }
      },
      series: [
        { data: filtered.map(h => [h.time, h.connections]), showSymbol: false },
        { data: filtered.map(h => [h.time, h.topics]), showSymbol: false },
        { data: filtered.map(h => [h.time, h.subscriptions]), showSymbol: false }
      ]
    }, { notMerge: false })
  }
}

// 初始化设备状态图表
function initDeviceCharts() {
  // 消息速率实时监控图表 (只保留消息流入/流出速率)
  if (connectionChartRef.value) {
    connectionChart = echarts.init(connectionChartRef.value)
    connectionChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', confine: true },
      legend: { textStyle: { color: '#8b8fa3' }, bottom: 0 },
      xAxis: {
        type: 'category',
        data: [],
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' }
      },
      yAxis: {
        type: 'value',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      grid: { left: 10, right: 20, top: 20, bottom: 40, containLabel: true },
      series: [
        {
          name: '消息流入速率(条/秒)',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#00d4ff' },
          areaStyle: { color: 'rgba(0, 212, 255, 0.2)' }
        },
        {
          name: '消息流出速率(条/秒)',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#7b61ff' },
          areaStyle: { color: 'rgba(123, 97, 255, 0.2)' }
        }
      ]
    })
  }

  // 系统状态实时监控图表 (连接数+主题数+订阅数统一左侧坐标轴)
  if (topicSubChartRef.value) {
    topicSubChart = echarts.init(topicSubChartRef.value)
    topicSubChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', confine: true },
      legend: { textStyle: { color: '#8b8fa3' }, bottom: 0 },
      xAxis: {
        type: 'category',
        data: [],
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' }
      },
      yAxis: {
        type: 'value',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      grid: { left: 10, right: 20, top: 20, bottom: 40, containLabel: true },
      series: [
        {
          name: '连接数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#67c23a' },
          areaStyle: { color: 'rgba(103, 194, 58, 0.2)' }
        },
        {
          name: '主题数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#e6a23c' },
          areaStyle: { color: 'rgba(230, 162, 60, 0.2)' }
        },
        {
          name: '订阅数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#7b61ff' },
          areaStyle: { color: 'rgba(123, 97, 255, 0.2)' }
        }
      ]
    })
  }
}

// 初始化连接趋势图表
function initConnectionTrendChart() {
  if (connectionTrendChartRef.value) {
    connectionTrendChart = echarts.init(connectionTrendChartRef.value)
    connectionTrendChart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', confine: true },
      legend: { textStyle: { color: '#8b8fa3' }, bottom: 0 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' }
      },
      yAxis: {
        type: 'value',
        axisLine: { lineStyle: { color: '#2a2f5a' } },
        axisLabel: { color: '#8b8fa3' },
        splitLine: { lineStyle: { color: '#1a1f4e' } }
      },
      grid: { left: 10, right: 20, top: 20, bottom: 40, containLabel: true },
      series: [
        {
          name: '连接数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#67c23a' },
          areaStyle: { color: 'rgba(103, 194, 58, 0.2)' }
        },
        {
          name: '主题数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#e6a23c' },
          areaStyle: { color: 'rgba(230, 162, 60, 0.2)' }
        },
        {
          name: '订阅数',
          type: 'line',
          smooth: true,
          data: [],
          itemStyle: { color: '#7b61ff' },
          areaStyle: { color: 'rgba(123, 97, 255, 0.2)' }
        }
      ]
    })
  }
}

// 更新设备状态图表
function updateDeviceCharts() {
  const now = new Date()
  const timeLabel = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`

  deviceStatsHistory.value.push({
    time: timeLabel,
    connections: onlineConnections.value,
    topics: topicCount.value,
    subscriptions: subscriptionCount.value,
    msgRecvRate: msgRecvRate.value,
    msgSentRate: msgSentRate.value
  })
  if (deviceStatsHistory.value.length > deviceTimeRange.value) {
    deviceStatsHistory.value.shift()
  }

  // 消息速率图表
  if (connectionChart) {
    connectionChart.setOption({
      xAxis: { data: deviceStatsHistory.value.map(h => h.time) },
      series: [
        { data: deviceStatsHistory.value.map(h => h.msgRecvRate) },
        { data: deviceStatsHistory.value.map(h => h.msgSentRate) }
      ]
    }, { notMerge: false })
  }

  // 系统状态图表
  if (topicSubChart) {
    topicSubChart.setOption({
      xAxis: { data: deviceStatsHistory.value.map(h => h.time) },
      series: [
        { data: deviceStatsHistory.value.map(h => h.connections) },
        { data: deviceStatsHistory.value.map(h => h.topics) },
        { data: deviceStatsHistory.value.map(h => h.subscriptions) }
      ]
    }, { notMerge: false })
  }
}

// 获取 Prometheus 指标
async function fetchPrometheusMetrics() {
  try {
    const res = await apiClient.getPrometheus()
    const metrics = parsePrometheusMetrics(res.data)

    // 解析连接指标
    const connCount = parseInt(metrics.nanomq_connections_count || 0)
    totalConnections.value = connCount
    onlineConnections.value = connCount  // 在线连接数等同于当前连接数

    // 解析主题和订阅指标
    topicCount.value = parseInt(metrics.nanomq_topics_count || 0)
    subscriptionCount.value = parseInt(metrics.nanomq_subscribers_count || 0)

    // 解析消息统计 (broker 全局)
    const newRecvTotal = parseInt(metrics.nanomq_messages_received || 0)
    const newSentTotal = parseInt(metrics.nanomq_messages_sent || 0)
    const newDropTotal = parseInt(metrics.nanomq_messages_dropped || 0)

    // 计算速率 (条/秒) - 每5秒轮询一次
    if (isFirstMetricsFetch) {
      isFirstMetricsFetch = false
    } else {
      const interval = 5 // 秒
      const recvRate = (newRecvTotal - msgRecvTotal) / interval
      const sentRate = (newSentTotal - msgSentTotal) / interval
      msgRecvRate.value = Math.round(Math.max(0, recvRate) * 10) / 10
      msgSentRate.value = Math.round(Math.max(0, sentRate) * 10) / 10
    }

    // 更新累积值
    msgRecvTotal = newRecvTotal
    msgSentTotal = newSentTotal
    msgDropTotal = newDropTotal
  } catch (err) {
    console.error('[metrics] fetch error:', err)
  }
}

// 窗口大小变化时重绘图表
// 2026-04：最小化时视口尺寸归零，ECharts resize 会抛异常（Cannot read properties of null），
// 隐藏/零尺寸时跳过并兜底，避免页面在最小化瞬间进入异常循环
function handleResize() {
  if (document.hidden) return
  try {
    messageChart?.resize()
    statsChart?.resize()
    connectionChart?.resize()
    topicSubChart?.resize()
    connectionTrendChart?.resize()
  } catch {
    /* ECharts 零尺寸/异常状态保护 */
  }
}

// 处理设备状态图表刷新间隔变化
function handleDeviceRefreshChange() {
  // 清除已有的定时器
  if (deviceChartTimer) {
    clearInterval(deviceChartTimer)
  }
  // 设置新的定时器
  deviceChartTimer = setInterval(updateDeviceCharts, deviceRefreshInterval.value)
}

// 处理时间范围变化
function handleTimeRangeChange() {
  // 裁剪历史数据到指定范围
  while (deviceStatsHistory.value.length > deviceTimeRange.value) {
    deviceStatsHistory.value.shift()
  }
  // 更新图表
  updateDeviceCharts()
}

// 处理统计图表时间范围变化 - 重新从后端加载数据
function handleStatsTimeRangeChange() {
  const now = Date.now()
  const start = now - statsTimeRange.value
  loadStatsHistory(start, now)
}

// 获取客户端列表 (带 loading 状态)
async function fetchClients() {
  clientsLoading.value = true
  try {
    const res = await apiClient.getClients()
    let clients = []

    if (res.data?.code === 0 && Array.isArray(res.data.data)) {
      clients = res.data.data
    } else if (Array.isArray(res.data)) {
      clients = res.data
    }

    clientsList.value = clients
  } catch (e) {
    console.error('[clients] fetch error:', e)
    clientsList.value = []
  } finally {
    clientsLoading.value = false
    clientInitialized.value = true // 首次加载完成
  }
}

// 静默刷新客户端列表
async function refreshClientsSilent(showLoading = false) {
  if (showLoading) clientsLoading.value = true
  try {
    const res = await apiClient.getClients()
    let clients = []

    if (res.data?.code === 0 && Array.isArray(res.data.data)) {
      clients = res.data.data
    } else if (Array.isArray(res.data)) {
      clients = res.data
    }

    clientsList.value = clients
    clientInitialized.value = true
  } catch (e) {
    console.error('[clients] refresh error:', e)
  } finally {
    if (showLoading) clientsLoading.value = false
  }
}

// 刷新客户端列表
function handleRefreshClients() {
  fetchClients()
}

// 获取订阅列表
async function fetchSubscriptions() {
  subscriptionsLoading.value = true
  try {
    const res = await apiClient.getSubscriptions()
    let subs = []

    if (res.data?.code === 0 && Array.isArray(res.data.data)) {
      subs = res.data.data
    } else if (Array.isArray(res.data)) {
      subs = res.data
    }

    subscriptionsList.value = subs
  } catch (e) {
    console.error('[subscriptions] fetch error:', e)
    subscriptionsList.value = []
  } finally {
    subscriptionsLoading.value = false
    subscriptionInitialized.value = true
  }
}

// 静默刷新订阅列表
async function refreshSubscriptionsSilent(showLoading = false) {
  if (showLoading) subscriptionsLoading.value = true
  try {
    const res = await apiClient.getSubscriptions()
    let subs = []

    if (res.data?.code === 0 && Array.isArray(res.data.data)) {
      subs = res.data.data
    } else if (Array.isArray(res.data)) {
      subs = res.data
    }

    subscriptionsList.value = subs
    subscriptionInitialized.value = true
  } catch (e) {
    console.error('[subscriptions] refresh error:', e)
  } finally {
    if (showLoading) subscriptionsLoading.value = false
  }
}

// 根据主题筛选订阅列表
const filteredSubscriptions = computed(() => {
  return subscriptionsList.value.filter(s => {
    const matchTopic = !subscriptionFilter.value || s.topic.includes(subscriptionFilter.value)
    const matchClient = !subscriptionClientFilter.value || s.clientid.includes(subscriptionClientFilter.value)
    return matchTopic && matchClient
  })
})

// 将 subscriptions API 数据转换为树形结构（正确的父子关系）
function buildTopicTreeFromSubscriptions(subscriptions) {
  const root = { topic: '所有主题', children: [], cld_cnt: 0, fullTopic: '', isRoot: true }

  subscriptions.forEach(sub => {
    const topic = sub.topic
    const clientId = sub.clientid
    if (!topic || !clientId) return

    // 将主题路径拆分成段
    const segments = topic.split('/')
    let currentNode = root
    let currentPath = ''

    segments.forEach((segment, index) => {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      const isLastSegment = index === segments.length - 1

      // 查找是否已存在该子节点
      let childNode = currentNode.children.find(c => c.topic === segment && !c.isDevice)

      if (!childNode) {
        childNode = {
          topic: segment,
          fullTopic: currentPath,
          children: [],
          cld_cnt: 0
        }
        currentNode.children.push(childNode)
      }

      // 如果是最后一段，添加客户端作为子设备
      if (isLastSegment) {
        if (!childNode.children.find(c => c.topic === clientId)) {
          childNode.children.push({
            topic: clientId,
            fullTopic: currentPath,
            children: [],
            cld_cnt: 0,
            isDevice: true
          })
        }
      }

      currentNode = childNode
    })
  })

  // 计算每个节点的设备数量
  function calculateDeviceCount(node) {
    let count = 0
    node.children.forEach(child => {
      if (child.isDevice) {
        count++
      } else {
        count += calculateDeviceCount(child)
      }
    })
    node.cld_cnt = count
    return count
  }
  calculateDeviceCount(root)

  // 排序：主题在前，设备在后
  function sortChildren(node) {
    node.children.sort((a, b) => {
      if (a.isDevice && !b.isDevice) return 1
      if (!a.isDevice && b.isDevice) return -1
      return a.topic.localeCompare(b.topic)
    })
    node.children.forEach(sortChildren)
  }
  sortChildren(root)

  return [root]
}

async function fetchTopics(showLoading = true) {
  if (showLoading) topicLoading.value = true
  try {
    // 使用 subscriptions API 代替 topic-tree API，因为 subscriptions 有正确的父子关系
    const res = await apiClient.getSubscriptions()
    if (Array.isArray(res.data)) {
      topicTreeDataAll.value = buildTopicTreeFromSubscriptions(res.data)
      // 初始化展开第1、2级节点
      initExpandedKeys(topicTreeDataAll.value)
    }
  } catch (e) {
    console.error('[topics] fetch error:', e)
  } finally {
    if (showLoading) topicLoading.value = false
    topicInitialized.value = true
  }
}

// 初始化展开第1、2级节点
function initExpandedKeys(nodes, level = 1) {
  if (!nodes || level > 2) return
  nodes.forEach(node => {
    if (node.topic && node.children && node.children.length > 0) {
      expandedKeys.value.push(node.topic)
      if (level < 2) {
        initExpandedKeys(node.children, level + 1)
      }
    }
  })
}

async function refreshTopicsSilent() {
  await fetchTopics(true)
}

// 获取连接状态标签类型
function getConnectionStatusType(connState) {
  if (connState === 'connected') return 'success'
  if (connState === 'disconnected') return 'danger'
  return 'warning'
}

// 获取连接状态显示文本
function getConnectionStatusText(connState) {
  if (connState === 'connected') return '已连接'
  if (connState === 'disconnected') return '已断开'
  if (connState === 'idle') return '空闲'
  return connState || '未知'
}

// 获取 QoS 标签类型
function getQosTagType(qos) {
  if (qos === 0) return 'info'
  if (qos === 1) return 'success'
  if (qos === 2) return 'warning'
  return 'info'
}

// 获取 QoS 显示文本
function getQosText(qos) {
  return `QoS ${qos}`
}

// 格式化连接时间
function formatConnectedTime(timestamp) {
  if (!timestamp) return '-'
  const date = new Date(timestamp)
  return date.toLocaleString('zh-CN')
}

// 格式化断开时间
function formatDisconnectedTime(timestamp) {
  if (!timestamp) return '-'
  const date = new Date(timestamp)
  return date.toLocaleString('zh-CN')
}

// 定时获取指标 (每5秒更新；提取为具名函数，供定时器与可见性恢复复用)
async function metricsTick() {
  await Promise.all([
    fetchPrometheusMetrics()
  ])
  // 定期刷新统计图表数据（从后端加载）
  const now = Date.now()
  const start = now - statsTimeRange.value
  await loadStatsHistory(start, now)
  updateChartsByTimeRange()
  // 定期刷新客户端列表
  await refreshClientsSilent(false)
  // 定期刷新订阅列表
  await refreshSubscriptionsSilent(false)
  // 定期刷新主题列表
  await fetchTopics(false)
}

// 2026-04 排查「Edge 无法最小化/任务栏橙闪」：页面隐藏（最小化）时暂停数据轮询，
// 消除「最小化时刻 × 轮询/渲染活动」的竞态；恢复可见时立即刷新并恢复轮询。
function onVisibilityChange() {
  if (document.hidden) {
    if (deviceChartTimer) { clearInterval(deviceChartTimer); deviceChartTimer = null }
    if (metricsTimer) { clearInterval(metricsTimer); metricsTimer = null }
  } else {
    if (!deviceChartTimer) deviceChartTimer = setInterval(updateDeviceCharts, deviceRefreshInterval.value)
    if (!metricsTimer) { metricsTick(); metricsTimer = setInterval(metricsTick, 5000) }
  }
}

// 生命周期
onMounted(async () => {
  // 初始化图表
  initCharts()
  initDeviceCharts()
  initConnectionTrendChart()

  // 加载当前时间范围的历史数据并更新图表
  const now = Date.now()
  const start = now - statsTimeRange.value
  await loadStatsHistory(start, now)
  updateChartsByTimeRange()

  // 获取初始数据
  await Promise.all([
    fetchPrometheusMetrics(),
    fetchClients(),
    fetchSubscriptions(),
    fetchTopics()
  ])
  // 实时图表更新
  updateDeviceCharts()

  // 设备图表定时刷新（根据用户选择的间隔）
  deviceChartTimer = setInterval(updateDeviceCharts, deviceRefreshInterval.value)

  // 定时获取指标 (每5秒更新)
  metricsTimer = setInterval(metricsTick, 5000)
  // 每秒更新时间
  updateTime()
  timeInterval = setInterval(updateTime, 1000)

  // 窗口大小变化
  window.addEventListener('resize', handleResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onUnmounted(() => {
  // 清理定时器
  if (metricsTimer) clearInterval(metricsTimer)
  if (timeInterval) clearInterval(timeInterval)
  if (deviceChartTimer) clearInterval(deviceChartTimer)

  // 移除事件监听
  window.removeEventListener('resize', handleResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)

  // 销毁图表
  messageChart?.dispose()
  statsChart?.dispose()
  connectionChart?.dispose()
  topicSubChart?.dispose()
  connectionTrendChart?.dispose()

  // 清空统计图表缓存数据
  msgStatsHistory.value = []
  connectionTrendHistory.value = []
})
</script>

<style scoped lang="scss">
@use '../styles/dashboard.scss';

// 深色主题颜色
$bg-primary: #0a0e27;
$bg-secondary: #1a1f4e;
$bg-card: #14183e;
$text-primary: #ffffff;
$text-secondary: #8b8fa3;
$accent: #00d4ff;
$accent-secondary: #7b61ff;

.mqtt-dashboard-container {
  width: 100%;
  min-height: 100vh;
  background-color: $bg-primary;
  padding: 20px;
}

// Header 样式
.dashboard-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: nowrap;
  margin-bottom: 24px;
  padding: 16px 24px;
  background: $bg-card;
  border-radius: 12px;

  .header-left {
    flex-shrink: 0;

    .logo {
      font-size: 20px;
      font-weight: 600;
      background: linear-gradient(135deg, $accent, $accent-secondary);
      -webkit-background-clip: text;
      background-clip: text;
      -webkit-text-fill-color: transparent;
      white-space: nowrap;
    }
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 24px;
    flex-shrink: 0;

    .time {
      color: $text-secondary;
      font-size: 14px;
      white-space: nowrap;
    }

    .connection-status {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-shrink: 0;

      .status-dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background-color: #e6a23c;
        animation: pulse 1.5s ease-in-out infinite;

        &.connected {
          background-color: #67c23a;
        }

        &.disconnected {
          background-color: #ff5252;
          animation: none;
        }
      }
    }
  }
}

@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.6; transform: scale(1.1); }
}

// 统计卡片行
.stats-row {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 20px;
  margin-bottom: 24px;

  @media (max-width: 1600px) {
    grid-template-columns: repeat(3, 1fr);
  }

  @media (max-width: 1100px) {
    grid-template-columns: repeat(2, 1fr);
  }

  @media (max-width: 600px) {
    grid-template-columns: 1fr;
  }
}

.stats-panel {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px 24px;
  position: relative;

  .stats-icon {
    width: 56px;
    height: 56px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    font-size: 24px;

    svg {
      width: 28px;
      height: 28px;
      color: #fff;
    }
  }

  .stats-content {
    flex: 1;
    min-width: 0;
  }

  .stats-value {
    font-size: 28px;
    font-weight: 700;
    color: #fff;
    line-height: 1.2;
    font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
  }

  .stats-unit {
    font-size: 14px;
    color: $text-secondary;
  }

  .stats-title {
    font-size: 14px;
    color: $text-secondary;
    margin-top: 4px;
  }

  .stats-tag {
    position: absolute;
    top: 12px;
    right: 12px;
  }
}

// Card Header
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;

  .header-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;

    .el-icon {
      color: $accent;
    }
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 10px;
  }
}

// 系统状态卡片样式
.system-status-card {
  padding-bottom: 16px;

  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    margin-bottom: 16px;

    .card-title {
      margin: 0;
    }

    .card-controls {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;

      .control-label {
        color: #8b8fa3;
        font-size: 13px;
      }
    }
  }

  .chart-section {
    margin-bottom: 0;
    padding: 0 16px;
  }
}

// 图表区域
.chart-section {
  margin-bottom: 24px;

  .dashboard-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 280px;

    .card-title {
      flex-shrink: 0;
    }

    .chart-container {
      flex: 1;
      min-height: 220px;
      overflow: hidden;
    }
  }
}

// Clients & Subscriptions
.clients-subscriptions {
  margin-bottom: 24px;

  .data-card {
    height: 100%;

    .topic-tree {
      background: transparent;
    }
  }
}

// Subscription Form
.subscription-form {
  margin-bottom: 24px;

  .subscribe-card {
    .subscribe-form {
      margin-bottom: 16px;
    }

    .current-subscriptions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.05);

      .label {
        color: $text-secondary;
        font-size: 13px;
      }

      .sub-tag {
        margin: 0;
      }
    }

    .empty-subs {
      display: flex;
      align-items: center;
      gap: 8px;
      color: $text-secondary;
      padding: 12px 0;
      font-size: 13px;

      .el-icon {
        font-size: 16px;
      }
    }
  }
}

// Message Flow
.message-flow {
  margin-bottom: 24px;

  .message-card {
    .message-list {
      max-height: 450px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-right: 8px;

      &::-webkit-scrollbar {
        width: 6px;
      }

      &::-webkit-scrollbar-track {
        background: $bg-secondary;
        border-radius: 3px;
      }

      &::-webkit-scrollbar-thumb {
        background: $accent;
        border-radius: 3px;
      }
    }

    .message-bubble {
      background: $bg-secondary;
      border-radius: 12px;
      padding: 14px 16px;
      border-left: 3px solid $accent;
      transition: transform 0.2s, box-shadow 0.2s;

      &:hover {
        transform: translateX(4px);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      }

      &.topic-0 { border-left-color: #409eff; }
      &.topic-1 { border-left-color: #67c23a; }
      &.topic-2 { border-left-color: #e6a23c; }
      &.topic-3 { border-left-color: #7b61ff; }
      &.topic-4 { border-left-color: #f56c6c; }

      .bubble-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 10px;

        .bubble-time {
          color: $text-secondary;
          font-size: 12px;
        }
      }

      .bubble-payload {
        background: rgba(0, 0, 0, 0.3);
        padding: 12px;
        border-radius: 8px;
        font-size: 13px;
        line-height: 1.6;
        max-height: 180px;
        overflow: auto;
        margin: 0;
        color: $text-primary;
        font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;

        .json-key { color: #7b61ff; }
        .json-string { color: #67c23a; }
        .json-number { color: #e6a23c; }
        .json-boolean { color: #409eff; }
        .json-null { color: #f56c6c; }
      }
    }

    .empty-messages {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 48px 0;
      color: $text-secondary;

      .empty-icon {
        font-size: 48px;
        margin-bottom: 16px;
        opacity: 0.5;
      }

      p {
        margin: 0 0 8px;
        font-size: 16px;
        color: $text-primary;
      }

      span {
        font-size: 13px;
      }
    }
  }
}

// Responsive
@media (max-width: 768px) {
  .mqtt-dashboard-container {
    padding: 16px;
  }

  .dashboard-header {
    gap: 16px;

    .header-right {
      gap: 12px;

      .time {
        min-width: auto;
      }
    }
  }
}

// 数据列表标签页卡片
.data-list-card {
  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);

    .card-title {
      margin: 0;
    }

    .card-controls {
      display: flex;
      align-items: center;
      gap: 12px;
    }
  }

  .tab-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }

  .data-tabs {
    :deep(.el-tabs__header) {
      margin-bottom: 0;
      border-bottom: none;
    }

    :deep(.el-tabs__nav-wrap) {
      &::after {
        display: none;
      }
    }

    :deep(.el-tabs__item) {
      color: $text-secondary !important;
      font-size: 14px !important;
      font-weight: 500 !important;
      padding: 0 16px !important;
      height: 36px !important;
      line-height: 36px !important;
      background: transparent !important;
      border: none !important;
      opacity: 1 !important;

      &:hover {
        color: $accent !important;
      }

      &:active {
        color: $text-secondary !important;
      }

      &.is-active {
        color: $accent !important;
        font-weight: 500 !important;
        background: transparent !important;
        border: none !important;
      }
    }

    :deep(.el-tabs__active-bar) {
      background-color: $accent;
      height: 2px;
    }

    :deep(.el-tabs__nav) {
      border-bottom: none;
    }
  }

  .tab-controls {
    display: flex;
    align-items: center;
    gap: 12px;

    .controls-inner {
      display: flex;
      align-items: center;
      gap: 12px;
    }
  }

  .tab-content-wrapper {
    height: 430px;
    overflow: hidden;
    padding: 12px 20px 0;
  }

  .table-placeholder {
    padding: 60px 16px 16px;
    text-align: center;
    color: #8b8fa3;
  }

  // 客户端表格容器
  .client-table-container {
    height: 410px;
  }

  // 订阅表格容器
  .subscription-table-container {
    height: 410px;
  }

  // 标签页内的主题树
  .topic-tree-container {
    height: 410px;
    overflow-y: auto;

    &::-webkit-scrollbar {
      width: 6px;
    }

    &::-webkit-scrollbar-track {
      background: $bg-secondary;
      border-radius: 3px;
    }

    &::-webkit-scrollbar-thumb {
      background: $accent;
      border-radius: 3px;
    }

    .el-tree {
      background: transparent !important;
      color: #ffffff;
      font-size: 14px;
      --el-tree-current-node-bg-color: transparent !important;
      --el-tree-node-hover-bg-color: rgba(0, 212, 255, 0.15) !important;
      --el-tree-node-bg-color: transparent !important;
      --el-tree-text-color: #ffffff;

      .el-tree-node {
        background: transparent !important;

        .el-tree-node__content {
          height: 36px;
          background: transparent !important;

          &:hover {
            background: rgba(0, 212, 255, 0.15) !important;
          }

          &:focus {
            background: transparent !important;
          }

          &:focus-visible {
            background: transparent !important;
          }

          // 移除所有默认的高亮
          &:active {
            background: transparent !important;
          }
        }

        &.is-current > .el-tree-node__content {
          background-color: transparent !important;
          color: #ffffff;

          &:hover {
            background: rgba(0, 212, 255, 0.15) !important;
          }

          &:active {
            background: transparent !important;
          }
        }
      }

      .el-tree-node__expand-icon {
        color: #8b8fa3;
      }

      .el-tree-node__expand-icon:hover {
        color: #00d4ff;
      }

      .el-tree-node__loading-icon {
        color: #8b8fa3;
      }

      // Element Plus internal selectors
      :deep(.el-tree-node__content:hover) {
        background: rgba(0, 212, 255, 0.15) !important;
      }

      :deep(.el-tree-node.is-current .el-tree-node__content) {
        background-color: transparent !important;
      }

      :deep(.el-tree-node:focus > .el-tree-node__content) {
        background-color: transparent !important;
      }

      :deep(.el-tree-node__content:focus) {
        background-color: transparent !important;
      }

      :deep(.el-tree-node__content:focus-visible) {
        background-color: transparent !important;
      }

      :deep(.el-tree-node__content:active) {
        background-color: transparent !important;
      }

      :deep(.el-tree-node.is-current > .el-tree-node__content:hover) {
        background: rgba(0, 212, 255, 0.15) !important;
      }

      .topic-node {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        font-size: 14px;
        padding-right: 8px;

        .topic-name {
          color: #ffffff;
        }

        .device-name {
          display: flex;
          align-items: center;
          gap: 4px;
          color: #67c23a;
          font-size: 14px;
          background: rgba(103, 194, 58, 0.15);
          padding: 2px 8px;
          border-radius: 4px;
        }

        .device-count {
          color: #67c23a;
          font-size: 12px;
          background: rgba(103, 194, 58, 0.2);
          padding: 2px 8px;
          border-radius: 4px;
          white-space: nowrap;
        }
      }
    }
  }

  // radio-group 样式适配深色主题
  :deep(.el-radio-button__inner) {
    background-color: $bg-secondary;
    border-color: rgba(255, 255, 255, 0.1);
    color: $text-secondary;
    font-size: 15px;
    padding: 12px 20px;
    height: auto;
    line-height: 1;

    &:hover {
      color: $accent;
    }
  }

  :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) {
    background-color: rgba(0, 212, 255, 0.2);
    border-color: $accent;
    color: $accent;
    box-shadow: none;
  }

  // 表格样式
  .el-table {
    --el-table-bg-color: transparent;
    --el-table-tr-bg-color: transparent;
    --el-table-header-bg-color: #1a1f4e;
    --el-table-row-hover-bg-color: rgba(0, 212, 255, 0.05);
    --el-table-border-color: rgba(255, 255, 255, 0.05);
    --el-table-text-color: #ffffff;
    --el-table-header-text-color: #ffffff;

    th.el-table__cell {
      background-color: #1a1f4e !important;
      color: #ffffff !important;
      font-weight: 600;
      padding: 10px 0;
    }

    td.el-table__cell {
      padding: 8px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05) !important;
    }
  }
}

// 订阅表格样式
.subscription-table-container {
  min-height: 400px;
  max-height: 400px;
  overflow-y: auto;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-track {
    background: $bg-secondary;
    border-radius: 3px;
  }

  &::-webkit-scrollbar-thumb {
    background: $accent;
    border-radius: 3px;
  }

  .el-table {
    --el-table-bg-color: transparent;
    --el-table-tr-bg-color: transparent;
    --el-table-header-bg-color: #1a1f4e;
    --el-table-row-hover-bg-color: rgba(0, 212, 255, 0.05);
    --el-table-border-color: rgba(255, 255, 255, 0.05);
    --el-table-text-color: #ffffff;
    --el-table-header-text-color: #ffffff;

    th.el-table__cell {
      background-color: #1a1f4e !important;
      color: #ffffff !important;
      font-weight: 600;
      padding: 12px 0;
    }

    td.el-table__cell {
      padding: 10px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05) !important;
    }
  }
}

// el-tag 样式
:deep(.el-tag) {
  border-radius: 4px;
  font-size: 12px;

  &.el-tag--success {
    background-color: rgba(103, 194, 58, 0.2);
    border-color: #67c23a;
    color: #67c23a;
  }

  &.el-tag--danger {
    background-color: rgba(245, 108, 108, 0.2);
    border-color: #f56c6c;
    color: #f56c6c;
  }

  &.el-tag--warning {
    background-color: rgba(230, 162, 60, 0.2);
    border-color: #e6a23c;
    color: #e6a23c;
  }
}
</style>