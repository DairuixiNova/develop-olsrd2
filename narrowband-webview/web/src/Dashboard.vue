<template>
  <div class="narrowband-dashboard">
    <!-- 告警栏 -->
    <div class="alert-bar" :class="alertClass">{{ alertText }}</div>

    <!-- 顶部导航 -->
    <header class="dashboard-header">
      <div class="header-left">
        <h1 class="logo">传感器数据监控平台</h1>
      </div>
      <div class="header-right">
        <span class="pill" :class="wsStatusClass">{{ wsStatusText }}</span>
        <span class="pill">{{ udpStatusText }}</span>
        <span class="time">{{ currentTime }}</span>
      </div>
    </header>

    <!-- KPI 卡片 -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <p class="kpi-label">报文数</p>
        <p class="kpi-value">{{ metrics.udpPackets }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">解析错误数</p>
        <p class="kpi-value">{{ metrics.frameParseErrors }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">缓存事件数</p>
        <p class="kpi-value">{{ metrics.cachedEvents }}</p>
      </div>
      <div class="kpi-card">
        <p class="kpi-label">未知载荷数</p>
        <p class="kpi-value">{{ metrics.unknownPayloads }}</p>
      </div>
    </div>

    <!-- 内容网格 -->
    <div class="content-grid">
      <!-- 实时趋势面板 -->
      <div class="panel panel-span-2">
        <div class="panel-head">
          <h2 class="card-title">实时趋势</h2>
          <div class="panel-actions">
            <label class="muted">类型</label>
            <select v-model="trendTypeFilter" class="select" @change="onNodeChange">
              <option value="">请选择类型</option>
              <option value="nodesensor">nodesensor</option>
              <option value="camerasensor">camerasensor</option>
            </select>
            <label class="muted">区域</label>
            <select v-model="trendRegionFilter" class="select" :disabled="!isTrendTypeSelected" @change="onNodeChange">
              <option value="">{{ isTrendTypeSelected ? '请选择区域' : '请先选择类型' }}</option>
              <option v-for="region in trendRegionOptions" :key="region" :value="region">区域 {{ region }}</option>
            </select>
            <label class="muted">节点</label>
            <select v-model="selectedNodeKey" class="select" :disabled="!isTrendRegionSelected" @change="onNodeChange">
              <option value="">{{ isTrendRegionSelected ? (trendNodeOptions.length === 0 ? '暂无节点' : '请选择节点') : '请先选择区域' }}</option>
              <option v-for="item in trendNodeOptions" :key="item.key" :value="item.key">{{ item.label }}</option>
            </select>
            <button class="btn" @click="clearHistory">清空缓存</button>
          </div>
        </div>
        <div class="chart-grid" :class="{ 'trend-grid-two': trendTypeFilter === 'camerasensor' }">
          <div class="chart-card">
            <h3>温度 (℃)</h3>
            <div ref="chartTempRef" class="chart-container"></div>
          </div>
          <div class="chart-card">
            <h3>湿度 (%RH)</h3>
            <div ref="chartHumiRef" class="chart-container"></div>
          </div>
          <div class="chart-card" v-show="trendTypeFilter !== 'camerasensor'">
            <h3>光照 (%)</h3>
            <div ref="chartLightRef" class="chart-container"></div>
          </div>
        </div>
      </div>

      <!-- 传感器快照面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">传感器快照</h2>
          <span class="muted">显示 {{ visibleNodeCount }} / {{ nodeSnapshotCount }} 个节点</span>
        </div>
        <div class="sensor-toolbar">
          <label class="command-field">
            <span>类型筛选</span>
            <select v-model="sensorTypeFilter" class="select">
              <option value="all">全部类型</option>
              <option value="nodesensor">nodesensor</option>
              <option value="camerasensor">camerasensor</option>
            </select>
          </label>
          <label class="command-field">
            <span>区域筛选</span>
            <select v-model="sensorRegionFilter" class="select">
              <option value="all">全部区域</option>
              <option v-for="region in regionOptions" :key="region" :value="region">区域 {{ region }}</option>
            </select>
          </label>
          <label class="command-field">
            <span>状态筛选</span>
            <select v-model="sensorStatusFilter" class="select">
              <option value="all">全部状态</option>
              <option value="status-live">在线</option>
              <option value="status-stale">延迟</option>
              <option value="status-offline">离线</option>
            </select>
          </label>
          <label class="command-field sensor-search-field">
            <span>节点/传感器检索</span>
            <input v-model="sensorKeyword" class="command-input" type="text" placeholder="如 200.48 或 1" />
          </label>

          <div class="toolbar-actions">
            <button class="btn" @click="openCsvExportModal">导出 CSV</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>类型</th>
                <th>区域</th>
                <th>节点</th>
                <th>传感器数</th>
                <th>状态</th>
                <th>最近上报</th>
                <th>最近数据</th>
                <th>配置概况</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in filteredNodeSnapshotData" :key="row.key" class="node-summary-row">
                <td>{{ row.typeLabel }}</td>
                <td>{{ row.region }}</td>
                <td>{{ row.node }}</td>
                <td>{{ row.sensorCount }}</td>
                <td><span class="status-badge" :class="row.statusClass">{{ row.statusText }}</span></td>
                <td>{{ formatTime(row.lastRecvTs) }}</td>
                <td>{{ row.recentMetricsText }}</td>
                <td>{{ row.rateSummaryText }}</td>
                <td>
                  <button class="btn" @click="openNodeDetailModal(row)">查看详情</button>
                </td>
              </tr>
              <tr v-if="filteredNodeSnapshotData.length === 0">
                <td colspan="9" style="text-align: center; color: #8b8fa3;">暂无数据</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 最近事件面板 -->
      <div class="panel">
        <div class="panel-head">
          <h2 class="card-title">最近事件</h2>
          <span class="muted">按时间排序</span>
        </div>
        <ul class="event-list">
          <li v-for="event in recentEvents" :key="event.key">
            <div class="event-head">
              <span>{{ formatTime(event.ts) }}</span>
              <span v-if="event.kind === 'telemetry'">{{ event.source }} | 节点 {{ event.node }} | 功能码 {{ event.functionCode }}</span>
              <span v-else>
                command | {{ event.targetLabel }} | 节点 {{ event.nodeAddr }}
              </span>
            </div>
            <div class="event-main" v-if="event.kind === 'telemetry'">
              {{ formatEventMetrics(event) }}
            </div>
            <div class="event-main" v-else>
              {{ formatCommandActivity(event) }}
            </div>
          </li>
          <li v-if="recentEvents.length === 0">
            <div class="event-head" style="color: #8b8fa3;">暂无事件</div>
          </li>
        </ul>
      </div>

      <!-- 快捷指令面板 -->
      <div class="panel panel-span-2">
        <div class="panel-head">
          <h2 class="card-title">快捷指令</h2>
        </div>

        <div class="command-layout">
          <div class="command-config-wrap">
            <div class="command-config-line">
              <label class="command-field command-field-inline">
                <span>类型</span>
                <select v-model="commandForm.target_type" class="select">
                  <option value="nodesensor">nodesensor</option>
                  <option value="camerasensor">camerasensor</option>
                </select>
              </label>

              <label class="command-field command-field-inline">
                <span>区域</span>
                <input v-model="commandForm.region" class="command-input" type="text" list="region-options" placeholder="如 1" />
                <datalist id="region-options">
                  <option v-for="region in regionOptions" :key="region" :value="region"></option>
                </datalist>
              </label>

              <label class="command-field command-field-inline command-search-field" v-if="commandForm.target_type === 'nodesensor'">
                <span>节点检索</span>
                <input v-model="commandNodeKeyword" class="command-input" type="text" placeholder="输入节点地址快速筛选" />
              </label>

              <label class="command-field command-field-inline command-search-field" v-else>
                <span>ID检索</span>
                <input v-model="commandCameraKeyword" class="command-input" type="text" placeholder="输入传感器ID快速筛选" />
              </label>

              <label class="command-field command-field-inline command-field-wide" v-if="commandForm.target_type === 'nodesensor'">
                <span>节点地址</span>
                <input v-model="commandForm.node_addr" class="command-input" type="text" list="node-options" placeholder="如 200.48" />
                <datalist id="node-options">
                  <option v-for="node in commandNodeOptions" :key="node" :value="node"></option>
                </datalist>
              </label>

              <label class="command-field command-field-inline command-field-wide" v-else>
                <span>传感器 ID</span>
                <select v-model="commandForm.camera_id" class="select">
                  <option v-if="commandCameraOptions.length === 0" value="">暂无记录ID</option>
                  <option v-for="cameraId in commandCameraOptions" :key="cameraId" :value="cameraId">{{ cameraId }}</option>
                </select>
              </label>

              <label class="command-field command-field-inline" v-if="commandForm.target_type === 'nodesensor'">
                <span>传感器</span>
                <select v-model="commandForm.sensor_id" class="select">
                  <option v-for="sid in commandSensorOptions" :key="sid" :value="sid">{{ sid === '*' ? '全部(*)' : sid }}</option>
                </select>
              </label>

              <label class="command-field command-field-inline" v-if="commandForm.target_type === 'nodesensor'">
                <span>命令类型</span>
                <select v-model="commandForm.cmd" class="select">
                  <option value="set_rate">采样设置</option>
                  <option value="set_mode">模式切换</option>
                </select>
              </label>

              <label class="command-field command-field-inline" v-else>
                <span>命令类型</span>
                <select v-model="commandForm.camera_cmd" class="select">
                  <option value="set_rate">采样设置</option>
                  <option value="status">状态查询</option>
                </select>
              </label>

              <label class="command-field command-field-inline" v-if="commandForm.target_type === 'nodesensor' && commandForm.cmd === 'set_rate'">
                <span>采样时间(s)</span>
                <input v-model.number="commandForm.rate_sec" class="command-input" type="number" min="30" max="600" step="1" />
              </label>

              <label class="command-field command-field-inline" v-else-if="commandForm.target_type === 'nodesensor'">
                <span>模式</span>
                <select v-model="commandForm.mode" class="select">
                  <option value="normal">普通模式</option>
                  <option value="emg">应急模式</option>
                </select>
              </label>

              <label class="command-field command-field-inline" v-else-if="commandForm.camera_cmd === 'set_rate'">
                <span>采样时间(s)</span>
                <input v-model.number="commandForm.camera_rate_sec" class="command-input" type="number" min="5" max="600" step="1" />
              </label>
            </div>

            <div class="command-target-hint">
              <span class="muted">当前目标主题: {{ commandTopic }}</span>
            </div>

            <div class="command-submit-row">
              <label class="muted command-toggle" v-if="commandForm.target_type === 'nodesensor'">
                <input v-model="commandExpertMode" type="checkbox" />
                专家模式
              </label>
              <button class="btn" :disabled="commandSending" @click="sendCommand">{{ commandSending ? '发送中...' : '发送指令' }}</button>
            </div>

            <div class="command-expert" v-if="commandExpertMode && commandForm.target_type === 'nodesensor'">
              <label class="command-field">
                <span>req_id</span>
                <input v-model="commandForm.req_id" class="command-input" type="text" />
              </label>
              <div class="command-preview">
                <p class="muted">控制载荷预览</p>
                <pre>{{ commandPayloadPreview }}</pre>
              </div>
            </div>
          </div>

          <div class="command-status-wrap command-status-pane">
            <div class="panel-head" style="margin-top: 0;">
              <span class="muted">最近命令状态</span>
              <button class="btn" @click="fetchCommandHistory">刷新</button>
            </div>
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>类型</th>
                  <th>区域</th>
                  <th>节点</th>
                  <th>传感器</th>
                  <th>命令</th>
                  <th>状态</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in commandRows" :key="`${item.targetType || 'narrowband'}-${item.reqId}-${item.updatedAt}`">
                  <td>{{ formatTime(item.updatedAt) }}</td>
                  <td>{{ commandTargetLabel(item) }}</td>
                  <td>{{ item.region }}</td>
                  <td>{{ item.nodeAddr }}</td>
                  <td>{{ item.sensorId }}</td>
                  <td>{{ item.cmd }}</td>
                  <td><span class="status-badge" :class="commandStatusClass(item.status, item.msg)">{{ item.status }}</span></td>
                  <td>{{ item.msg }}</td>
                </tr>
                <tr v-if="commandRows.length === 0">
                  <td colspan="8" style="text-align: center; color: #8b8fa3;">暂无命令记录</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- 窄带消息面板（20260706：手持终端 ↔ 前端交互） -->
    <div class="panel panel-span-2" style="margin-top: 20px;">
      <div class="panel-head">
        <h2 class="card-title">📨 窄带消息</h2>
        <span class="muted" v-if="chatPeerOptions.length === 0">等待终端消息...</span>
        <span class="muted" v-else>{{ chatPeerOptions.length }} 个对端</span>
        <button class="btn btn-sm" v-if="chatSelectedPeer && filteredChatMessages.length > 0"
                @click="clearCurrentChat" title="清空当前会话">🗑 清空</button>
      </div>
      <div class="chat-layout" v-if="chatPeerOptions.length > 0">
        <!-- Peer list -->
        <div class="chat-peer-list">
          <div
            v-for="peer in chatPeerOptions"
            :key="peer.addr"
            class="chat-peer-item"
            :class="{ 'chat-peer-active': chatSelectedPeer === peer.addr }"
            @click="selectChatPeer(peer.addr)"
          >
            <span class="chat-peer-addr">{{ peer.label }}</span>
            <span class="chat-peer-preview">{{ peer.lastText }}</span>
          </div>
        </div>
        <!-- Message area -->
        <div class="chat-message-area">
          <div class="chat-messages" ref="chatMessagesRef">
            <div v-if="filteredChatMessages.length === 0" class="chat-empty">
              选择左侧手持终端查看消息
            </div>
            <div
              v-for="(msg, idx) in filteredChatMessages"
              :key="`${msg.from}-${msg.ts}-${idx}`"
              class="chat-bubble"
              :class="msg.isReply ? 'chat-bubble-sent' : 'chat-bubble-recv'"
            >
              <div class="chat-bubble-meta">
                <span v-if="msg.isReply">后端 → 手持终端 {{ msg.to }}</span>
                <span v-else>{{ msg.from.endsWith('.01') ? '根节点' : '手持终端' }} {{ msg.from }}</span>
                <span class="chat-bubble-time">{{ formatChatTime(msg.ts) }}</span>
                <button class="chat-delete-btn" @click="deleteChatMessage(idx)"
                        title="删除此消息">×</button>
              </div>
              <div class="chat-bubble-text">{{ msg.text }}</div>
            </div>
          </div>
          <!-- Compose bar -->
          <div class="chat-compose" v-if="chatSelectedPeer">
            <input
              v-model="chatInputText"
              class="chat-input"
              type="text"
              placeholder="输入回复消息..."
              @keyup.enter="sendChatReply"
              :disabled="chatSending"
              maxlength="500"
            />
            <button
              class="btn"
              @click="sendChatReply"
              :disabled="chatSending || !chatInputText.trim()"
            >
              {{ chatSending ? '发送中...' : '发送' }}
            </button>
          </div>
          <div class="chat-error" v-if="chatReplyError">{{ chatReplyError }}</div>
        </div>
      </div>
      <div class="chat-empty-hint" v-else>
        <p>暂无窄带消息。当手持终端通过 Mesh 网络向根节点发送消息后，消息将在此处显示。</p>
        <p class="muted">消息路由：手持终端 → Mesh → 根节点 → MQTT → 前端</p>
      </div>
    </div>

    <!-- 网络拓扑面板（在content-grid外部，紧跟在快捷指令下方） -->
    <div class="panel panel-span-2" style="margin-top: 20px;">
      <div class="panel-head">
        <h2 class="card-title">网络拓扑</h2>
        <div class="panel-actions">
          <span class="muted">根节点: {{ ROOT_NODE_ADDR }}</span>
          <span class="muted">版本:{{ topologyState.version }}</span>
          <span class="muted">节点:{{ topologyTableRows.length }} 链路:{{ topologyState.links.length }}</span>
        </div>
      </div>
      <div class="table-wrap">
        <table class="topology-table">
          <thead>
            <tr>
              <th>节点地址</th>
              <th>类型</th>
              <th>距根跳数</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in topologyTableRows" :key="row.id">
              <td>{{ row.id }}</td>
              <td>{{ row.typeText }}</td>
              <td>{{ row.costText }}</td>
              <td><span class="status-badge" :class="row.statusClass">{{ row.statusText }}</span></td>
            </tr>
            <tr v-if="topologyTableRows.length === 0">
              <td colspan="4" style="text-align: center; color: #8b8fa3;">暂无拓扑数据</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="modal-mask" v-if="csvExportModalVisible">
      <div class="modal-card export-modal-card">
        <div class="panel-head">
          <h2 class="card-title">CSV 导出设置</h2>
        </div>
        <div class="command-grid export-modal-grid">
          <label class="command-field">
            <span>导出范围</span>
            <select v-model="csvExportScope" class="select">
              <option value="all">全部数据</option>
              <option value="region">指定区域</option>
              <option value="region-node">指定区域 + 节点</option>
            </select>
          </label>

          <label class="command-field" v-if="csvExportScope !== 'all'">
            <span>导出区域</span>
            <select v-model="csvExportRegion" class="select">
              <option v-for="region in csvExportRegionOptions" :key="region" :value="region">区域 {{ region }}</option>
            </select>
          </label>

          <label class="command-field" v-if="csvExportScope === 'region-node'">
            <span>导出节点</span>
            <select v-model="csvExportNode" class="select">
              <option value="">-- 请选择节点 --</option>
              <option v-for="node in csvExportNodeOptions" :key="node" :value="node">{{ node }}</option>
            </select>
          </label>
        </div>
        <div class="modal-actions">
          <button class="btn" @click="closeCsvExportModal">取消</button>
          <button class="btn" @click="confirmCsvExport">导出</button>
        </div>
      </div>
    </div>

    <div class="modal-mask" v-if="nodeDetailModalVisible" @click.self="closeNodeDetailModal">
      <div class="modal-card modal-card-wide node-detail-modal-card">
        <div class="panel-head">
          <h2 class="card-title">节点详情与指令配置</h2>
          <button class="btn" @click="closeNodeDetailModal">关闭</button>
        </div>

        <template v-if="nodeDetailRow">
          <div class="node-detail-summary">
            <span class="detail-pill">区域 {{ nodeDetailRow.region }}</span>
            <span class="detail-pill">节点 {{ nodeDetailRow.node }}</span>
            <span class="detail-pill">传感器 {{ nodeDetailRow.sensorCount }} 个</span>
            <span class="detail-pill">状态 {{ nodeDetailRow.statusText }}</span>
            <span class="detail-pill">最近 {{ formatTime(nodeDetailRow.lastRecvTs) }}</span>
          </div>

          <div class="node-detail-table-wrap">
            <table class="node-detail-table node-detail-modal-table">
              <thead>
                <tr>
                  <th>传感器</th>
                  <th>状态</th>
                  <th>最近上报</th>
                  <th>温度</th>
                  <th>湿度</th>
                  <th>光照</th>
                  <th>当前采样(s)</th>
                  <th>新采样(s)</th>
                  <th>当前模式</th>
                  <th>新模式</th>
                  <th>操作</th>
                  <th>操作状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="sensor in nodeDetailRow.sensors" :key="sensor.key">
                  <td>{{ sensor.sensorId }}</td>
                  <td><span class="status-badge" :class="sensor.statusClass">{{ sensor.statusText }}</span></td>
                  <td>{{ formatTime(sensor.lastRecvTs) }}</td>
                  <td>{{ fmtNum(sensor.metrics?.temp) }}</td>
                  <td>{{ fmtNum(sensor.metrics?.humi) }}</td>
                  <td>{{ fmtNum(sensor.metrics?.light) }}</td>
                  <td>
                    <span>{{ sensor.rateSecText }}</span>
                  </td>
                  <td>
                    <input
                      v-model.number="nodeRateDrafts[sensor.key]"
                      class="command-input node-rate-input"
                      type="number"
                      min="30"
                      max="600"
                      step="1"
                    />
                  </td>
                  <td>
                    <span>{{ sensor.modeText }}</span>
                  </td>
                  <td>
                    <select v-model="nodeModeDrafts[sensor.key]" class="select node-mode-select">
                      <option value="normal">普通模式</option>
                      <option value="emg">应急模式</option>
                    </select>
                  </td>
                  <td>
                    <div class="node-action-group">
                      <button class="btn" :disabled="Boolean(nodeConfigSubmittingKey)" @click="submitNodeSensorConfig(sensor)">
                        {{ nodeConfigSubmittingKey === sensor.key ? '下发中...' : '下发配置' }}
                      </button>
                    </div>
                  </td>
                  <td>
                    <span
                      class="op-status-badge"
                      :class="`op-status-${resolveNodeOperationStatus(sensor.key).type}`"
                    >
                      {{ resolveNodeOperationStatus(sensor.key).text }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <div class="empty-placeholder" v-else>
          未找到节点详情数据
        </div>
      </div>
    </div>

    <div class="modal-mask" v-if="cameraDetailModalVisible" @click.self="closeCameraDetailModal">
      <div class="modal-card camera-detail-modal-card">
        <div class="panel-head">
          <h2 class="card-title">传感器详情与指令</h2>
          <button class="btn" @click="closeCameraDetailModal">关闭</button>
        </div>

        <template v-if="cameraDetailRow">
          <div class="camera-detail-layout">
            <section class="camera-detail-pane">
              <h3 class="camera-detail-title">设备信息</h3>
              <div class="camera-detail-summary">
                <span class="detail-pill">区域 {{ cameraDetailRow.region }}</span>
                <span class="detail-pill">传感器ID {{ cameraDetailRow.cameraId }}</span>
                <span class="detail-pill">状态:{{ cameraDetailRow.cameraStateText }}</span>
                <span class="detail-pill">最近 {{ formatTime(cameraDetailRow.lastRecvTs) }}</span>
              </div>

              <div class="camera-metrics-grid">
                <div class="camera-metric-item">
                  <span>温度</span>
                  <strong>{{ fmtNum(cameraDetailRow.metrics?.temp) }}℃</strong>
                </div>
                <div class="camera-metric-item">
                  <span>湿度</span>
                  <strong>{{ fmtNum(cameraDetailRow.metrics?.humi) }}%RH</strong>
                </div>
                <div class="camera-metric-item">
                  <span>光照</span>
                  <strong>{{ fmtNum(cameraDetailRow.metrics?.light) }}%</strong>
                </div>
                <div class="camera-metric-item">
                  <span>当前采样时间</span>
                  <strong>{{ cameraDetailRow.rateSecText }}s</strong>
                </div>
              </div>
            </section>

            <section class="camera-detail-pane camera-detail-pane-action">
              <h3 class="camera-detail-title">指令下发</h3>
              <label class="command-field">
                <span>采样时间(s)</span>
                <input v-model.number="cameraRateDraft" class="command-input" type="number" min="5" max="600" step="1" />
              </label>

              <div class="camera-action-row">
                <button class="btn" :disabled="cameraCommandSending" @click="sendCameraStatusQuery">
                  {{ cameraCommandSending ? '执行中...' : '查询状态' }}
                </button>
                <button class="btn" :disabled="cameraCommandSending" @click="sendCameraSetRate">
                  {{ cameraCommandSending ? '执行中...' : '下发采样' }}
                </button>
              </div>

              <div class="camera-rate-feedback-wrap" v-if="cameraSetRateFeedback">
                <span class="op-status-badge" :class="`op-status-${cameraSetRateFeedback.type}`">
                  {{ cameraSetRateFeedback.text }}
                </span>
              </div>
            </section>
          </div>
        </template>

        <div class="empty-placeholder" v-else>
          未找到 camera 详情数据
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import * as echarts from 'echarts';

const MAX_EVENTS = 120;
const DEFAULT_INTERVAL_MS = 24000;
const MIN_INTERVAL_MS = 8000;
const MAX_INTERVAL_MS = 120000;
const STALE_FACTOR = 2.6;
const OFFLINE_FACTOR = 6.0;
const STALE_FLOOR_MS = 30000;
const OFFLINE_FLOOR_MS = 90000;
const TS_MIN_MS = Date.UTC(2020, 0, 1);
const TS_MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000;
const REQ_ID_MIN = 1;
const REQ_ID_MAX = 65535;
const MAX_ACTIVITY_EVENTS = 240;
const WAITING_TEXT = '等待数据传输';
//20260403调整：tooltip避让点位，避免悬停信息遮挡曲线
const CHART_TOOLTIP_GAP_X = 16;
const CHART_TOOLTIP_GAP_Y = 14;
const CHART_TOOLTIP_EDGE_PADDING = 8;

const chartTempRef = ref(null);
const chartHumiRef = ref(null);
const chartLightRef = ref(null);
let chartTemp = null;
let chartHumi = null;
let chartLight = null;

const state = ref({
  events: [],
  nodes: new Map(),
  nodeHealth: new Map(),
  nodeSeries: new Map(),
  selectedNodeKey: null
});

const metrics = ref({
  udpPackets: 0,
  frameParseErrors: 0,
  wsClients: 0,
  cachedEvents: 0,
  jsonPayloads: 0,
  legacyPayloads: 0,
  unknownPayloads: 0
});

const currentTime = ref('--/--/-- --:--:--');
const alertText = ref('系统状态：启动中');
const alertClass = ref('alert-ok');
const wsStatusText = ref('WS：连接中');
const udpStatusText = ref('根节点链路：等待数据');
const wsConnected = ref(false);

let ws = null;
let retryTimer = null;
let metricsInterval = null;
let healthInterval = null;
let clockInterval = null;
let commandHistoryInterval = null;
let cameraStatusInterval = null;
let cameraSetRateFeedbackTimer = null;
let nextReqId = (Date.now() % REQ_ID_MAX) + 1;
let activityOrderSeq = 0;

const commandExpertMode = ref(false);
const commandSending = ref(false);
const commandRows = ref([]);
const activityEvents = ref([]);
const sensorStates = ref(new Map());
const cameraStates = ref(new Map());
const cameraStatusMap = ref(new Map());
const sensorRateProfiles = ref(new Map());
const nodeRateProfiles = ref(new Map());
//20260706: narrowband chat state
const chatMessages = ref([]);
const chatHandheldMap = ref(new Map());
const chatSelectedPeer = ref('');
const chatInputText = ref('');
const chatSending = ref(false);
const chatReplyError = ref('');
const trendTypeFilter = ref('');
const trendRegionFilter = ref('');
const sensorRegionFilter = ref('all');
const sensorTypeFilter = ref('all');
const sensorStatusFilter = ref('all');
const sensorKeyword = ref('');
const csvExportScope = ref('all');
const csvExportRegion = ref('1');
const csvExportNode = ref('');
const csvExportModalVisible = ref(false);
const commandNodeKeyword = ref('');
const commandCameraKeyword = ref('');
const nodeDetailModalVisible = ref(false);
const nodeDetailNodeKey = ref('');
const cameraDetailModalVisible = ref(false);
const cameraDetailKey = ref('');
const cameraRateDraft = ref(60);
const cameraCommandSending = ref(false);
const cameraSetRateFeedback = ref(null);
const nodeRateDrafts = ref({});
const nodeModeDrafts = ref({});
const nodeConfigSubmittingKey = ref('');
const nodeConfigFeedback = ref({});
const nodeConfigFeedbackTimers = new Map();
const nodeConfigPendingExpectations = ref({});
const commandForm = ref({
  target_type: 'nodesensor',
  req_id: '',
  region: '1',
  node_addr: '',
  sensor_id: '*',
  cmd: 'set_rate',
  rate_sec: 60,
  mode: 'normal',
  camera_id: '',
  camera_cmd: 'set_rate',
  camera_rate_sec: 60
});

const isTrendTypeSelected = computed(() => {
  return trendTypeFilter.value === 'nodesensor' || trendTypeFilter.value === 'camerasensor';
});

const isTrendRegionSelected = computed(() => {
  if (!isTrendTypeSelected.value) {
    return false;
  }
  return Boolean(normalizeRegionText(trendRegionFilter.value));
});

const trendRegionOptions = computed(() => {
  if (!isTrendTypeSelected.value) {
    return [];
  }

  const regions = new Set();
  Array.from(state.value.nodeSeries.values()).forEach((series) => {
    if (!hasDrawableSeries(series) || !isTrendSeriesTypeMatched(series)) {
      return;
    }

    const regionText = normalizeRegionText(series?.region);
    if (regionText) {
      regions.add(regionText);
    }
  });

  return Array.from(regions).sort((a, b) => Number(a) - Number(b));
});

const trendNodeOptions = computed(() => {
  if (!isTrendRegionSelected.value) {
    return [];
  }

  return Array.from(state.value.nodeSeries.entries())
    .filter(([, series]) => isTrendSeriesVisible(series))
    .map(([seriesKey, series]) => {
      const parsed = parseTrendSeriesKey(seriesKey);
      const nodeText = String(series?.nodeLabel ?? parsed?.node ?? String(seriesKey));
      return {
        key: seriesKey,
        label: nodeText
      };
    })
    .sort((a, b) => {
      const labelDelta = String(a.label).localeCompare(String(b.label), 'zh-CN');
      if (labelDelta !== 0) {
        return labelDelta;
      }
      return String(a.key).localeCompare(String(b.key), 'zh-CN');
    });
});

const selectedNodeKey = computed({
  get: () => state.value.selectedNodeKey,
  set: (val) => { state.value.selectedNodeKey = val; }
});

const regionOptions = computed(() => {
  const regions = new Set();
  sensorStates.value.forEach((item) => {
    const region = normalizeRegionText(item.region);
    if (region) {
      regions.add(region);
    }
  });
  cameraStates.value.forEach((item) => {
    const region = normalizeRegionText(item.region);
    if (region) {
      regions.add(region);
    }
  });
  const currentRegion = normalizeRegionText(commandForm.value.region);
  if (currentRegion) {
    regions.add(currentRegion);
  }
  return Array.from(regions).sort((a, b) => Number(a) - Number(b));
});

const csvExportRegionOptions = computed(() => {
  const regions = new Set(regionOptions.value);
  const selectedRegion = normalizeRegionText(csvExportRegion.value);
  if (selectedRegion) {
    regions.add(selectedRegion);
  }

  const commandRegion = normalizeRegionText(commandForm.value.region);
  if (commandRegion) {
    regions.add(commandRegion);
  }

  if (regions.size === 0) {
    regions.add('1');
  }

  return Array.from(regions).sort((a, b) => Number(a) - Number(b));
});

const csvExportNodeOptions = computed(() => {
  const region = normalizeRegionText(csvExportRegion.value);
  const nodes = new Set();

  sensorStates.value.forEach((item) => {
    if (region && item.region !== region) {
      return;
    }
    nodes.add(item.node);
  });

  return Array.from(nodes).sort((a, b) => String(a).localeCompare(String(b), 'zh-CN'));
});

const commandNodeOptions = computed(() => {
  const region = normalizeRegionText(commandForm.value.region);
  const keyword = String(commandNodeKeyword.value ?? '').trim().toLowerCase();
  const nodes = new Set();

  sensorStates.value.forEach((item) => {
    if (region && item.region !== region) {
      return;
    }
    if (keyword && !String(item.node).toLowerCase().includes(keyword)) {
      return;
    }
    nodes.add(item.node);
  });

  return Array.from(nodes).sort((a, b) => String(a).localeCompare(String(b), 'zh-CN'));
});

const commandCameraOptions = computed(() => {
  const region = normalizeRegionText(commandForm.value.region);
  const keyword = String(commandCameraKeyword.value ?? '').trim().toLowerCase();
  const cameraIds = new Set();

  cameraStates.value.forEach((item) => {
    const cameraId = normalizeCameraIdText(item.cameraId);
    if (!cameraId) {
      return;
    }
    if (region && item.region !== region) {
      return;
    }
    if (keyword && !cameraId.toLowerCase().includes(keyword)) {
      return;
    }
    cameraIds.add(cameraId);
  });

  cameraStatusMap.value.forEach((item) => {
    const cameraId = normalizeCameraIdText(item.cameraId);
    const itemRegion = normalizeRegionText(item.region);
    if (!cameraId || !itemRegion) {
      return;
    }
    if (region && itemRegion !== region) {
      return;
    }
    if (keyword && !cameraId.toLowerCase().includes(keyword)) {
      return;
    }
    cameraIds.add(cameraId);
  });

  return Array.from(cameraIds).sort((a, b) => String(a).localeCompare(String(b), 'zh-CN'));
});

const commandSensorOptions = computed(() => {
  const region = normalizeRegionText(commandForm.value.region);
  const nodeAddr = String(commandForm.value.node_addr ?? '').trim();
  const sensorSet = new Set(['*']);

  sensorStates.value.forEach((item) => {
    if (region && item.region !== region) {
      return;
    }
    if (nodeAddr && item.node !== nodeAddr) {
      return;
    }
    sensorSet.add(String(item.sensorId));
  });

  return Array.from(sensorSet).sort((a, b) => {
    if (a === '*') return -1;
    if (b === '*') return 1;
    return Number(a) - Number(b);
  });
});

const recentEvents = computed(() => {
  return activityEvents.value
    .slice()
    .sort((a, b) => {
      const tsDelta = Number(b.ts || 0) - Number(a.ts || 0);
      if (tsDelta !== 0) {
        return tsDelta;
      }

      //20260410新增：同时间戳事件按入队顺序稳定倒序，避免列表出现“看起来未按时间排序”的错序
      return Number(b.order || 0) - Number(a.order || 0);
    })
    .slice(0, 40);
});

const sensorDetailData = computed(() => {
  const now = Date.now();
  return Array.from(sensorStates.value.values())
    .map((item) => {
      const rateProfile = resolveSensorRateProfile(item.region, item.node, item.sensorId);
      const status = getSensorStatus(item.lastRecvTs, rateProfile?.appliedRateSec, now);
      return {
        ...item,
        statusClass: status.statusClass,
        statusText: status.statusText,
        rateSec: Number.isFinite(rateProfile?.appliedRateSec) ? Number(rateProfile.appliedRateSec) : undefined,
        rateSecText: Number.isFinite(rateProfile?.appliedRateSec) ? String(rateProfile.appliedRateSec) : '-',
        mode: normalizeModeInput(rateProfile?.appliedMode),
        modeText: localizeNodeModeText(rateProfile?.appliedMode)
      };
    })
    .sort((a, b) => Number(b.lastRecvTs || 0) - Number(a.lastRecvTs || 0));
});

const cameraDetailData = computed(() => {
  const now = Date.now();
  return Array.from(cameraStates.value.values())
    .map((item) => {
      const profile = cameraStatusMap.value.get(item.key);
      const status = getSensorStatus(item.lastRecvTs, profile?.rateSec, now);
      const cameraStateText = localizeCameraStateText(profile?.state, Boolean(profile?.hasQueried));
      return {
        ...item,
        statusClass: status.statusClass,
        statusText: status.statusText,
        cameraStateText,
        rateSec: Number.isFinite(profile?.rateSec) ? Number(profile.rateSec) : undefined,
        rateSecText: Number.isFinite(profile?.rateSec) ? String(profile.rateSec) : '-',
        hasQueried: Boolean(profile?.hasQueried),
        updatedAt: Number(profile?.updatedAt || item.lastRecvTs || 0)
      };
    })
    .sort((a, b) => Number(b.lastRecvTs || 0) - Number(a.lastRecvTs || 0));
});

const nodeSnapshotData = computed(() => {
  const groupMap = new Map();

  sensorDetailData.value.forEach((sensor) => {
    const key = `${sensor.region}|${sensor.node}`;
    const entry = groupMap.get(key);
    if (!entry) {
      groupMap.set(key, {
        key,
        region: sensor.region,
        node: sensor.node,
        sensors: [sensor]
      });
      return;
    }
    entry.sensors.push(sensor);
  });

  return Array.from(groupMap.values())
    .map((group) => {
      const sensors = group.sensors
        .slice()
        .sort((a, b) => Number(a.sensorId) - Number(b.sensorId));
      const latestSensor = sensors
        .slice()
        .sort((a, b) => Number(b.lastRecvTs || 0) - Number(a.lastRecvTs || 0))[0];
      const status = resolveNodeSnapshotStatus(sensors);
      const configuredCount = sensors.filter((sensor) => Number.isFinite(sensor.rateSec)).length;
      let rateSummaryText = `默认配置(设备侧 ${sensors.length}/${sensors.length})`;
      if (configuredCount > 0 && configuredCount < sensors.length) {
        rateSummaryText = `部分自定义(${configuredCount}/${sensors.length})`;
      } else if (configuredCount >= sensors.length) {
        rateSummaryText = `全部自定义(${configuredCount}/${sensors.length})`;
      }

      return {
        key: group.key,
        region: group.region,
        node: group.node,
        sensors,
        sensorCount: sensors.length,
        statusClass: status.statusClass,
        statusText: status.statusText,
        lastRecvTs: latestSensor?.lastRecvTs,
        recentMetricsText: latestSensor
          ? `S${latestSensor.sensorId}: ${formatMetricSummary(latestSensor.metrics)}`
          : '-',
        rateSummaryText,
        searchText: `${group.region} ${group.node} ${sensors.map((sensor) => sensor.sensorId).join(' ')}`.toLowerCase()
      };
    })
    .sort((a, b) => Number(b.lastRecvTs || 0) - Number(a.lastRecvTs || 0))
    .slice(0, 120);
});

const mixedSnapshotData = computed(() => {
  const narrowbandRows = nodeSnapshotData.value.map((item) => ({
    ...item,
    typeLabel: 'nodesensor',
    isCamera: false,
    cameraId: undefined,
    searchText: `${item.searchText} nodesensor`.toLowerCase()
  }));

  const cameraRows = cameraDetailData.value.map((item) => ({
    key: `camera|${item.key}`,
    typeLabel: 'camerasensor',
    isCamera: true,
    cameraId: item.cameraId,
    region: item.region,
    node: `ID ${item.cameraId}`,
    sensors: [],
    sensorCount: 1,
    statusClass: item.statusClass,
    statusText: item.statusText,
    lastRecvTs: item.lastRecvTs,
    recentMetricsText: formatMetricSummary(item.metrics),
    rateSummaryText: item.hasQueried ? `状态:${item.cameraStateText} 采样时间:${item.rateSecText}` : '未查询',
    searchText: `${item.region} ${item.cameraId} camerasensor`.toLowerCase()
  }));

  return [...narrowbandRows, ...cameraRows]
    .sort((a, b) => Number(b.lastRecvTs || 0) - Number(a.lastRecvTs || 0))
    .slice(0, 160);
});

const nodeSnapshotCount = computed(() => mixedSnapshotData.value.length);

const topologyState = ref({
  version: 0,
  nodes: [],
  links: []
});

// 根节点固定地址（协议层 rootAddr = 0x01,0x30 = 1.48），通过网线连接电脑，不参与 Mesh 无线拓扑
const ROOT_NODE_ADDR = '1.48';

// 拓扑表格行数据：以节点为单位，展示「类型 / 距根跳数 / 状态」，
// 替代原 ECharts 散点图，避免重复节点导致 graph 渲染崩溃（20260813）
const topologyTableRows = computed(() => {
  const nodeMap = new Map();
  const sensorNodeIds = new Set(state.value.nodes.keys()); // 上传过传感器遥测的节点

  // 1) 节点按 id 去重（顺带修复重复节点隐患）
  topologyState.value.nodes.forEach((n) => {
    if (nodeMap.has(n.id)) return;
    nodeMap.set(n.id, {
      id: n.id,
      valid: n.valid === 1,
      nodeType: Number(n.node_type) || 0,
      cost: null,
      linkValid: false
    });
  });

  // 2) 匹配路由（两遍遍历，保证非自环 link 永远优先于自环 link）：
  //    第一遍：非自环 link（source≠target），取 cost 最小
  topologyState.value.links.forEach((l) => {
    if (l.source === l.target) return;
    const row = nodeMap.get(l.target);
    if (!row) return;
    if (row.cost === null || l.cost < row.cost) {
      row.cost = l.cost;
      row.linkValid = l.valid === 1;
    }
  });

  //    第二遍：自环 link（cost=0）仅在节点仍无有效路由时标记为「直连根节点」
  topologyState.value.links.forEach((l) => {
    if (l.source !== l.target) return;
    const row = nodeMap.get(l.target);
    if (!row) return;
    if (row.cost === null) {
      row.cost = 0;
      row.linkValid = l.valid === 1;
    }
  });

  // 3) 生成显示字段并按「距根跳数升序 → 地址」排序
  return Array.from(nodeMap.values())
    .map((row) => {
      // 类型：手持终端(3) > 传感器节点(有遥测) > 中继节点
      const typeText = row.nodeType === 3 ? '手持终端' : (sensorNodeIds.has(row.id) ? '传感器节点' : '中继节点');
      const costText = row.cost === null ? '-' : (row.cost === 0 ? '直连' : `${row.cost} 跳`);
      let statusClass = 'status-stale';
      let statusText = '离线';
      if (row.valid && row.linkValid) {
        statusClass = 'status-live';
        statusText = '在线';
      } else if (row.valid && !row.linkValid) {
        statusText = '无路由';
      }
      return { ...row, typeText, costText, statusClass, statusText };
    })
    .sort((a, b) => {
      const ca = a.cost === null ? 999 : a.cost;
      const cb = b.cost === null ? 999 : b.cost;
      if (ca !== cb) return ca - cb;
      return String(a.id).localeCompare(String(b.id), 'zh-CN');
    });
});

const filteredNodeSnapshotData = computed(() => {
  const type = sensorTypeFilter.value;
  const region = sensorRegionFilter.value;
  const status = sensorStatusFilter.value;
  const keyword = String(sensorKeyword.value ?? '').trim().toLowerCase();

  return mixedSnapshotData.value.filter((item) => {
    if (type !== 'all' && item.typeLabel !== type) {
      return false;
    }
    if (region !== 'all' && item.region !== region) {
      return false;
    }
    if (status !== 'all' && item.statusClass !== status) {
      return false;
    }
    if (keyword && !item.searchText.includes(keyword)) {
      return false;
    }
    return true;
  });
});

const visibleNodeCount = computed(() => filteredNodeSnapshotData.value.length);

const nodeDetailRow = computed(() => {
  if (!nodeDetailNodeKey.value) {
    return null;
  }
  return nodeSnapshotData.value.find((item) => item.key === nodeDetailNodeKey.value) ?? null;
});

const cameraDetailRow = computed(() => {
  if (!cameraDetailKey.value) {
    return null;
  }
  return cameraDetailData.value.find((item) => item.key === cameraDetailKey.value) ?? null;
});

const wsStatusClass = computed(() => {
  return wsConnected.value ? 'ws-connected' : 'ws-disconnected';
});

const commandTopic = computed(() => {
  if (commandForm.value.target_type === 'camerasensor') {
    const region = normalizeRegionText(commandForm.value.region) ?? '1';
    const cameraId = normalizeCameraIdText(commandForm.value.camera_id);
    return cameraId ? `camerasensor/control/${region}/${cameraId}` : `camerasensor/control/${region}`;
  }

  return `sensor/control/${commandForm.value.region || '1'}`;
});

const commandPayloadPreview = computed(() => {
  if (commandForm.value.target_type === 'camerasensor') {
    const payload = commandForm.value.camera_cmd === 'set_rate'
      ? {
          type: 'sensor',
          cmd: 'set_rate',
          rate_sec: Number(commandForm.value.camera_rate_sec || 0)
        }
      : {
          type: 'sensor',
          cmd: 'status'
        };
    return JSON.stringify(payload, null, 2);
  }

  const payload = {
    region: commandForm.value.region || '1',
    node_addr: commandForm.value.node_addr,
    sensor_id: commandForm.value.sensor_id,
    req_id: commandForm.value.req_id,
    cmd: commandForm.value.cmd,
    ...(commandForm.value.cmd === 'set_rate'
      ? { rate_sec: Number(commandForm.value.rate_sec || 0) }
      : { mode: commandForm.value.mode })
  };
  return JSON.stringify(payload, null, 2);
});

function fmtNum(value, fallback = '-') {
  if (value === undefined || value === null || Number.isNaN(value)) return fallback;
  return String(value);
}

function fmtWithUnit(value, unit) {
  if (value === undefined || value === null || Number.isNaN(value)) return `-${unit}`;
  return `${value}${unit}`;
}

function fmtTemp(value) {
  return fmtWithUnit(value, '℃');
}

function fmtHumi(value) {
  return fmtWithUnit(value, '%RH');
}

function fmtLight(value) {
  return fmtWithUnit(value, '%');
}

function formatEventMetrics(event) {
  const metrics = [];
  if (Number.isFinite(event?.metrics?.temp)) {
    metrics.push(`温度:${fmtTemp(event.metrics.temp)}`);
  }
  if (Number.isFinite(event?.metrics?.humi)) {
    metrics.push(`湿度:${fmtHumi(event.metrics.humi)}`);
  }
  if (Number.isFinite(event?.metrics?.light)) {
    metrics.push(`光照强度:${fmtLight(event.metrics.light)}`);
  }
  return metrics.length > 0 ? metrics.join(' ') : '无传感器指标';
}

function formatCommandActivity(activity) {
  let commandText = String(activity.cmd ?? '-');
  if (activity.cmd === 'set_rate') {
    commandText = `set_rate(${fmtNum(activity.rateSec, '--')}s)`;
  } else if (activity.cmd === 'set_mode') {
    commandText = `set_mode(${activity.mode ?? '--'})`;
  } else if (activity.cmd === 'status') {
    commandText = 'status';
  }

  return `类型:${activity.targetLabel || 'nodesensor'} 状态:${activity.status} 命令:${commandText} 详情:${activity.msg || '-'}`;
}

function commandTargetLabel(row) {
  return row?.targetType === 'camera' ? 'camerasensor' : 'nodesensor';
}

function formatMetricSummary(metrics) {
  const sections = [];
  if (Number.isFinite(metrics?.temp)) {
    sections.push(`温${fmtTemp(metrics.temp)}`);
  }
  if (Number.isFinite(metrics?.humi)) {
    sections.push(`湿${fmtHumi(metrics.humi)}`);
  }
  if (Number.isFinite(metrics?.light)) {
    sections.push(`光${fmtLight(metrics.light)}`);
  }
  return sections.length > 0 ? sections.join(' ') : '-';
}

function localizeCameraStateText(stateInput, hasQueried) {
  if (!hasQueried) {
    return '未查询';
  }

  const text = String(stateInput ?? '').trim().toLowerCase();
  if (!text) {
    return '未知';
  }

  const stateMap = {
    running: '运行中',
    run: '运行中',
    online: '在线',
    normal: '日常',
    emg: '应急',
    emergency: '应急',
    idle: '空闲',
    stopped: '已停止',
    stop: '已停止',
    offline: '离线',
    unknown: '未知'
  };

  return stateMap[text] ?? stateInput;
}

function resolveNodeSnapshotStatus(sensors) {
  const classSet = new Set(sensors.map((sensor) => sensor.statusClass));
  if (classSet.size === 1) {
    const onlyClass = sensors[0]?.statusClass ?? 'status-offline';
    return {
      statusClass: onlyClass,
      statusText: sensors[0]?.statusText ?? '离线'
    };
  }

  if (classSet.has('status-live')) {
    return { statusClass: 'status-stale', statusText: '部分在线' };
  }

  return { statusClass: 'status-stale', statusText: '部分延迟' };
}

function normalizeRegionText(input) {
  const text = String(input ?? '').trim();
  if (!text) {
    return null;
  }
  if (!/^\d+$/.test(text)) {
    return null;
  }
  return String(Number(text));
}

function normalizeCameraIdText(input) {
  const text = String(input ?? '').trim();
  if (!/^\d{5}$/.test(text)) {
    return null;
  }
  return text;
}

function normalizeNodeAddrText(input) {
  const text = String(input ?? '').trim();
  if (!text) {
    return null;
  }

  const match = text.match(/^(\d{1,3})[._-](\d{1,3})$/);
  if (!match) {
    return null;
  }

  const left = Number(match[1]);
  const right = Number(match[2]);
  if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 || left > 255 || right < 0 || right > 255) {
    return null;
  }

  return `${left}.${right}`;
}

function normalizeModeInput(input) {
  const text = String(input ?? '').trim().toLowerCase();
  if (text === 'normal' || text === 'emg') {
    return text;
  }
  return null;
}

function localizeNodeModeText(input) {
  const mode = normalizeModeInput(input);
  if (mode === 'normal') {
    return '普通模式';
  }
  if (mode === 'emg') {
    return '应急模式';
  }
  return '-';
}

function sensorIdentityKey(region, node, sensorId) {
  return `${region}|${node}|${sensorId}`;
}

function cameraIdentityKey(region, cameraId) {
  return `${region}|${cameraId}`;
}

function nodeIdentityKey(region, node) {
  return `${region}|${node}`;
}

function trendSeriesIdentityKey(region, node) {
  return `nodesensor|${region}|${node}`;
}

function parseTrendSeriesKey(seriesKey) {
  const text = String(seriesKey ?? '').trim();
  if (!text) {
    return null;
  }

  const parts = text.split('|');
  if (parts.length === 3) {
    const typeText = String(parts[0] ?? '').trim().toLowerCase();
    const type = typeText === 'camerasensor' ? 'camerasensor' : 'nodesensor';
    const region = normalizeRegionText(parts[1]);
    if (!region) {
      return null;
    }

    if (type === 'camerasensor') {
      const cameraId = normalizeCameraIdText(parts[2]);
      if (!cameraId) {
        return null;
      }
      return { type, region, node: `ID ${cameraId}`, cameraId };
    }

    const node = normalizeNodeAddrText(parts[2]);
    if (node) {
      return { type, region, node };
    }
    return null;
  }

  if (parts.length === 2) {
    const region = normalizeRegionText(parts[0]);
    const node = normalizeNodeAddrText(parts[1]);
    if (region && node) {
      return { type: 'nodesensor', region, node };
    }
  }

  const node = normalizeNodeAddrText(text);
  if (node) {
    return { type: 'nodesensor', region: null, node };
  }

  return null;
}

function ensureNodeRateProfile(region, node) {
  const key = nodeIdentityKey(region, node);
  let profile = nodeRateProfiles.value.get(key);
  if (!profile) {
    profile = {
      appliedNormalRateSec: undefined,
      pendingNormalRateSec: undefined,
      updatedAt: 0
    };
    nodeRateProfiles.value.set(key, profile);
  }
  return profile;
}

function ensureSensorRateProfile(region, node, sensorId) {
  const key = sensorIdentityKey(region, node, sensorId);
  let profile = sensorRateProfiles.value.get(key);
  if (!profile) {
    profile = {
      appliedRateSec: undefined,
      pendingRateSec: undefined,
      appliedMode: 'normal',
      pendingMode: undefined,
      appliedEmgRateSec: undefined,
      pendingEmgRateSec: undefined,
      updatedAt: 0
    };
    sensorRateProfiles.value.set(key, profile);
  }
  return profile;
}

function resolveSensorMode(region, node, sensorId, preferPending = false) {
  const profile = ensureSensorRateProfile(region, node, sensorId);
  const pendingMode = normalizeModeInput(profile.pendingMode);
  const appliedMode = normalizeModeInput(profile.appliedMode) ?? 'normal';
  if (preferPending && pendingMode) {
    return pendingMode;
  }
  return appliedMode;
}

function resolveSensorRateProfile(region, node, sensorId) {
  const nodeProfile = ensureNodeRateProfile(region, node);
  const sensorProfile = ensureSensorRateProfile(region, node, sensorId);

  const appliedMode = normalizeModeInput(sensorProfile.appliedMode) ?? 'normal';
  const pendingMode = normalizeModeInput(sensorProfile.pendingMode);

  const appliedRateSec = appliedMode === 'emg'
    ? sensorProfile.appliedEmgRateSec
    : nodeProfile.appliedNormalRateSec;

  let pendingRateSec;
  const routingMode = pendingMode ?? appliedMode;
  if (routingMode === 'emg') {
    pendingRateSec = sensorProfile.pendingEmgRateSec;
  } else {
    pendingRateSec = nodeProfile.pendingNormalRateSec;
  }

  return {
    appliedRateSec,
    pendingRateSec,
    appliedMode,
    pendingMode,
    updatedAt: Math.max(Number(sensorProfile.updatedAt || 0), Number(nodeProfile.updatedAt || 0))
  };
}

function formatTime(ts) {
  return formatDateTime(ts);
}

function normalizeEventTimestamp(rawTs, fallbackTs = Date.now()) {
  const fallback = Number(fallbackTs);
  const safeFallback = Number.isFinite(fallback) ? fallback : NaN;
  const raw = Number(rawTs);
  if (!Number.isFinite(raw) || raw <= 0) {
    return safeFallback;
  }

  let candidate = raw;
  if (candidate >= 1_000_000_000_000_000) {
    candidate = Math.round(candidate / 1_000_000);
  } else if (candidate >= 10_000_000_000_000) {
    candidate = Math.round(candidate / 1000);
  } else if (candidate < 10_000_000_000) {
    candidate = Math.round(candidate * 1000);
  } else {
    candidate = Math.round(candidate);
  }

  const maxMs = Date.now() + TS_MAX_FUTURE_SKEW_MS;
  if (candidate < TS_MIN_MS || candidate > maxMs) {
    return safeFallback;
  }
  return candidate;
}

function normalizeMetricValue(input) {
  const value = Number(input);
  return Number.isFinite(value) ? value : undefined;
}

function normalizeIncomingEvent(event) {
  if (!event || typeof event !== 'object') {
    return null;
  }

  const metricsRaw = event.metrics && typeof event.metrics === 'object' ? event.metrics : {};
  const functionCode = Number(event.functionCode);
  const sensorId = Number(event.sensorId);
  const region = normalizeRegionText(event.region) ?? normalizeRegionText(commandForm.value.region) ?? '1';
  const telemetryType = String(event.telemetryType ?? '').trim() === 'camera' ? 'camera' : 'narrowband';

  if (telemetryType === 'camera') {
    const cameraId = normalizeCameraIdText(event.cameraId ?? event.id ?? event.device_id ?? event.sensorId);
    if (!cameraId) {
      return null;
    }

    const cameraKey = cameraIdentityKey(region, cameraId);
    return {
      ...event,
      telemetryType,
      region,
      cameraId,
      cameraKey,
      node: String(event.node ?? `camera.${cameraId}`),
      recvTs: normalizeEventTimestamp(event.recvTs, Date.now()),
      functionCode: Number.isFinite(functionCode) ? functionCode : 0,
      sensorId: undefined,
      metrics: {
        temp: normalizeMetricValue(metricsRaw.temp),
        humi: normalizeMetricValue(metricsRaw.humi),
        light: normalizeMetricValue(metricsRaw.light)
      }
    };
  }

  const node = String(event.node ?? '').trim();
  if (!node) {
    return null;
  }

  return {
    ...event,
    telemetryType,
    node,
    region,
    recvTs: normalizeEventTimestamp(event.recvTs, Date.now()),
    functionCode: Number.isFinite(functionCode) ? functionCode : 0,
    sensorId: Number.isFinite(sensorId) ? sensorId : undefined,
    metrics: {
      temp: normalizeMetricValue(metricsRaw.temp),
      humi: normalizeMetricValue(metricsRaw.humi),
      light: normalizeMetricValue(metricsRaw.light)
    }
  };
}

function isRootSelfEvent(event) {
  if (event?.telemetryType === 'camera') {
    return false;
  }

  const node = String(event?.node ?? '').trim();
  const root = String(event?.root ?? '').trim();
  return node.length > 0 && root.length > 0 && node === root;
}

function hasTelemetryMetrics(event) {
  return Number.isFinite(event?.metrics?.temp)
    || Number.isFinite(event?.metrics?.humi)
    || Number.isFinite(event?.metrics?.light);
}

function isSensorTelemetryEvent(event) {
  if (event?.telemetryType === 'camera') {
    return event?.source === 'json'
      && hasTelemetryMetrics(event)
      && Boolean(normalizeRegionText(event?.region))
      && Boolean(normalizeCameraIdText(event?.cameraId));
  }

  return event?.source === 'json' && hasTelemetryMetrics(event) && !isRootSelfEvent(event);
}

function formatDateTime(ts) {
  const normalizedTs = normalizeEventTimestamp(ts, NaN);
  if (!Number.isFinite(normalizedTs)) {
    return '--';
  }
  const date = new Date(normalizedTs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}/${month}/${day} ${hours}:${minutes}:${seconds}`;
}

function formatClockLabel(ts) {
  const normalizedTs = normalizeEventTimestamp(ts, NaN);
  if (!Number.isFinite(normalizedTs)) {
    return '--:--:--';
  }
  const date = new Date(normalizedTs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

function normalizeReqIdInput(input) {
  const text = String(input ?? '').trim();
  if (!text) {
    return null;
  }
  if (!/^\d+$/.test(text)) {
    return null;
  }

  const value = Number(text);
  if (!Number.isInteger(value) || value < REQ_ID_MIN || value > REQ_ID_MAX) {
    return null;
  }
  return String(value);
}

function generateReqId() {
  nextReqId += 1;
  if (nextReqId > REQ_ID_MAX) {
    nextReqId = REQ_ID_MIN;
  }
  return String(nextReqId);
}

function commandStatusClass(status, msg) {
  // 只有 sensor_applied 才算真正的配置成功（设备已确认应用）
  if (status === 'acked' && msg === 'sensor_applied') return 'status-live';
  if (status === 'failed' || status === 'timeout') return 'status-offline';
  // pending, sent, received, acked (但不是sensor_applied) 都显示为"生效中"
  return 'status-stale';
}

function pushTelemetryActivity(event) {
  const ts = normalizeEventTimestamp(event.recvTs, Date.now());
  activityOrderSeq += 1;
  const key = `telemetry-${event.node}-${ts}-${event.functionCode}-${event.payloadHex || ''}-${activityOrderSeq}`;
  pushLimited(activityEvents.value, {
    kind: 'telemetry',
    key,
    order: activityOrderSeq,
    ts,
    source: event.source,
    node: event.node,
    functionCode: event.functionCode,
    metrics: event.metrics
  }, MAX_ACTIVITY_EVENTS);
}

function pushCommandActivity(row) {
  const ts = normalizeEventTimestamp(row?.updatedAt, Date.now());
  const targetType = row?.targetType === 'camera' ? 'camera' : 'narrowband';
  const key = `command-${targetType}-${row?.reqId || ''}-${row?.updatedAt || 0}-${row?.status || ''}-${row?.retry || 0}`;
  const exists = activityEvents.value.some((item) => item.key === key);
  if (exists) {
    return;
  }

  activityOrderSeq += 1;

  pushLimited(activityEvents.value, {
    kind: 'command',
    key,
    order: activityOrderSeq,
    ts,
    reqId: row?.reqId,
    targetType,
    targetLabel: targetType === 'camera' ? 'camerasensor' : 'nodesensor',
    nodeAddr: row?.nodeAddr,
    cmd: row?.cmd,
    rateSec: row?.rateSec,
    mode: row?.mode,
    status: row?.status,
    msg: row?.msg,
    retry: row?.retry
  }, MAX_ACTIVITY_EVENTS);
}

function syncCommandNodeBySelection() {
  const selectedSeriesKey = state.value.selectedNodeKey;
  const parsedSelected = parseTrendSeriesKey(selectedSeriesKey);
  if (parsedSelected?.region) {
    commandForm.value.region = parsedSelected.region;
  }
  const preferred = parsedSelected?.node ?? selectedSeriesKey;
  if (preferred && commandNodeOptions.value.includes(preferred)) {
    commandForm.value.node_addr = preferred;
    return;
  }

  const first = commandNodeOptions.value[0] ?? '';
  if (!commandForm.value.node_addr && first) {
    commandForm.value.node_addr = first;
  }

  if (commandForm.value.node_addr && !commandNodeOptions.value.includes(commandForm.value.node_addr)) {
    commandForm.value.node_addr = first;
  }
}

function syncCommandByTrendSelection() {
  const selectedSeriesKey = state.value.selectedNodeKey;
  const parsedSelected = parseTrendSeriesKey(selectedSeriesKey);
  if (!parsedSelected?.region) {
    return;
  }

  commandForm.value.region = parsedSelected.region;

  if (parsedSelected.type === 'camerasensor') {
    commandForm.value.target_type = 'camerasensor';
    if (parsedSelected.cameraId) {
      commandForm.value.camera_id = parsedSelected.cameraId;
    }
    syncCommandCameraByTarget();
    return;
  }

  commandForm.value.target_type = 'nodesensor';
  syncCommandNodeBySelection();
  syncCommandSensorByTarget();
}

function syncCommandSensorByTarget() {
  if (commandSensorOptions.value.length === 0) {
    commandForm.value.sensor_id = '*';
    return;
  }

  if (!commandSensorOptions.value.includes(commandForm.value.sensor_id)) {
    commandForm.value.sensor_id = commandSensorOptions.value[0] ?? '*';
  }
}

function syncCommandCameraByTarget() {
  if (commandCameraOptions.value.length === 0) {
    commandForm.value.camera_id = '';
    return;
  }

  if (!commandCameraOptions.value.includes(commandForm.value.camera_id)) {
    commandForm.value.camera_id = commandCameraOptions.value[0] ?? '';
  }
}

function openCsvExportModal() {
  csvExportModalVisible.value = true;
}

function closeCsvExportModal() {
  csvExportModalVisible.value = false;
}

function openNodeDetailModal(row) {
  if (row?.isCamera) {
    const region = normalizeRegionText(row.region);
    const cameraId = normalizeCameraIdText(row.cameraId);
    if (!region || !cameraId) {
      setAlert('warn', '系统状态：camera 标识不完整');
      return;
    }

    cameraDetailKey.value = cameraIdentityKey(region, cameraId);
    cameraDetailModalVisible.value = true;
    const profile = cameraStatusMap.value.get(cameraDetailKey.value);
    cameraRateDraft.value = Number.isFinite(profile?.rateSec) ? Number(profile.rateSec) : 60;
    return;
  }

  nodeDetailNodeKey.value = row.key;
  nodeDetailModalVisible.value = true;

  const drafts = {};
  const modeDrafts = {};
  row.sensors.forEach((sensor) => {
    const fallback = Number(sensor.rateSec ?? 60);
    drafts[sensor.key] = Number.isFinite(fallback) ? fallback : 60;

    const modeFallback = normalizeModeInput(sensor.mode) ?? 'normal';
    modeDrafts[sensor.key] = modeFallback;
  });
  nodeRateDrafts.value = drafts;
  nodeModeDrafts.value = modeDrafts;
}

function closeNodeDetailModal() {
  nodeDetailModalVisible.value = false;
  nodeConfigSubmittingKey.value = '';
}

function closeCameraDetailModal() {
  cameraDetailModalVisible.value = false;
  clearCameraSetRateFeedback();
  cameraCommandSending.value = false;
}

function clearCameraSetRateFeedback() {
  if (cameraSetRateFeedbackTimer) {
    clearTimeout(cameraSetRateFeedbackTimer);
    cameraSetRateFeedbackTimer = null;
  }
  cameraSetRateFeedback.value = null;
}

function setCameraSetRateFeedback(type, text, durationMs = 2200) {
  clearCameraSetRateFeedback();
  cameraSetRateFeedback.value = {
    type: type === 'success' ? 'success' : 'failed',
    text: String(text ?? '')
  };

  cameraSetRateFeedbackTimer = setTimeout(() => {
    clearCameraSetRateFeedback();
  }, durationMs);
}

function upsertCameraStatus(status) {
  const region = normalizeRegionText(status?.region);
  const cameraId = normalizeCameraIdText(status?.cameraId ?? status?.id ?? status?.device_id);
  if (!region || !cameraId) {
    return;
  }

  const key = cameraIdentityKey(region, cameraId);
  const current = cameraStatusMap.value.get(key);
  cameraStatusMap.value.set(key, {
    key,
    region,
    cameraId,
    state: String(status?.state ?? status?.result?.state ?? current?.state ?? '').trim() || undefined,
    rateSec: Number.isFinite(Number(status?.rateSec ?? status?.result?.rate_sec))
      ? Number(status?.rateSec ?? status?.result?.rate_sec)
      : current?.rateSec,
    hasQueried: true,
    updatedAt: normalizeEventTimestamp(status?.updatedAt, Date.now())
  });
}

async function refreshCameraStatus() {
  try {
    const res = await fetch('/api/narrowband/camera/status?limit=500');
    if (!res.ok) {
      return;
    }
    const data = await res.json();
    const statuses = Array.isArray(data.statuses) ? data.statuses : [];
    statuses.forEach((item) => upsertCameraStatus(item));
  } catch {
    // ignore camera status polling errors
  }
}

async function sendCameraStatusQuery() {
  if (cameraCommandSending.value) {
    return;
  }

  const row = cameraDetailRow.value;
  if (!row) {
    setAlert('warn', '系统状态：未选中 camera 设备');
    return;
  }

  cameraCommandSending.value = true;
  try {
    const payload = {
      region: row.region,
      id: row.cameraId
    };
    const res = await fetch('/api/narrowband/camera/status/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data?.command) {
      setAlert('warn', `系统状态：camera 状态查询失败：${data?.error || '请求异常'}`);
      return;
    }

    upsertCommandRow(data.command);
    setAlert('ok', '系统状态：camera 状态查询已发送');
    await refreshCameraStatus();
  } catch {
    setAlert('error', '系统状态：camera 状态查询网络异常');
  } finally {
    cameraCommandSending.value = false;
  }
}

async function sendCameraSetRate() {
  if (cameraCommandSending.value) {
    return;
  }

  const row = cameraDetailRow.value;
  if (!row) {
    setAlert('warn', '系统状态：未选中 camera 设备');
    return;
  }

  const rateSec = Number(cameraRateDraft.value);
  if (!Number.isFinite(rateSec) || rateSec < 5 || rateSec > 600) {
    setAlert('warn', '系统状态：camera 采样周期需在 5-600 秒');
    setCameraSetRateFeedback('failed', '下发失败：采样时间需为 5-600 秒');
    return;
  }

  cameraCommandSending.value = true;
  try {
    const payload = {
      region: row.region,
      id: row.cameraId,
      cmd: 'set_rate',
      rate_sec: Math.round(rateSec)
    };
    const res = await fetch('/api/narrowband/camera/command/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data?.command) {
      setAlert('warn', `系统状态：camera 采样下发失败：${data?.error || '请求异常'}`);
      setCameraSetRateFeedback('failed', `下发失败：${data?.error || '请求异常'}`);
      return;
    }

    upsertCommandRow(data.command);
    setCameraSetRateFeedback('success', `下发成功：采样时间 ${Math.round(rateSec)}s`);
    setAlert('ok', '系统状态：camera 采样命令已下发');
    await refreshCameraStatus();
  } catch {
    setAlert('error', '系统状态：camera 采样命令网络异常');
    setCameraSetRateFeedback('failed', '下发失败：网络异常');
  } finally {
    cameraCommandSending.value = false;
  }
}

function clearNodeConfigFeedback(sensorKey) {
  if (nodeConfigFeedbackTimers.has(sensorKey)) {
    clearTimeout(nodeConfigFeedbackTimers.get(sensorKey));
    nodeConfigFeedbackTimers.delete(sensorKey);
  }

  if (nodeConfigFeedback.value[sensorKey]) {
    const next = { ...nodeConfigFeedback.value };
    delete next[sensorKey];
    nodeConfigFeedback.value = next;
  }
}

function setNodeConfigFeedback(sensorKey, type, text, durationMs = 2200) {
  clearNodeConfigFeedback(sensorKey);
  nodeConfigFeedback.value = {
    ...nodeConfigFeedback.value,
    [sensorKey]: { type, text }
  };

  const timer = setTimeout(() => {
    clearNodeConfigFeedback(sensorKey);
  }, durationMs);
  nodeConfigFeedbackTimers.set(sensorKey, timer);
}

function clearNodeConfigPendingExpectation(sensorKey) {
  if (nodeConfigPendingExpectations.value[sensorKey]) {
    const next = { ...nodeConfigPendingExpectations.value };
    delete next[sensorKey];
    nodeConfigPendingExpectations.value = next;
  }
}

function setNodeConfigPendingExpectation(sensorKey, expectation) {
  clearNodeConfigPendingExpectation(sensorKey);
  nodeConfigPendingExpectations.value = {
    ...nodeConfigPendingExpectations.value,
    [sensorKey]: expectation
  };
}

function isNodeConfigExpectationSettled(sensor, expectation) {
  if (!sensor || !expectation) {
    return false;
  }

  if (expectation.expectedMode) {
    const currentMode = normalizeModeInput(sensor.mode);
    if (currentMode !== expectation.expectedMode) {
      return false;
    }
  }

  if (Number.isFinite(expectation.expectedRateSec)) {
    const currentRate = Number(sensor.rateSec);
    if (!Number.isFinite(currentRate) || Math.round(currentRate) !== Math.round(expectation.expectedRateSec)) {
      return false;
    }
  }

  return true;
}

function evaluateNodeConfigPendingExpectations() {
  const entries = Object.entries(nodeConfigPendingExpectations.value);
  if (entries.length === 0) {
    return;
  }

  const sensorByKey = new Map(sensorDetailData.value.map((sensor) => [sensor.key, sensor]));

  entries.forEach(([sensorKey, expectation]) => {
    const sensor = sensorByKey.get(sensorKey);
    if (!sensor) {
      return;
    }

    if (!isNodeConfigExpectationSettled(sensor, expectation)) {
      return;
    }

    clearNodeConfigPendingExpectation(sensorKey);
    setNodeConfigFeedback(sensorKey, 'success', '配置成功');
    setAlert('ok', `系统状态：节点 ${sensor.node} 传感器 ${sensor.sensorId} 配置成功`);
  });
}

function resolveNodeOperationStatus(sensorKey) {
  if (nodeConfigSubmittingKey.value === sensorKey) {
    return { type: 'pending', text: '下发中' };
  }

  if (nodeConfigPendingExpectations.value[sensorKey]) {
    return { type: 'pending', text: '生效中' };
  }

  const feedback = nodeConfigFeedback.value[sensorKey];
  if (feedback && typeof feedback === 'object') {
    return {
      type: String(feedback.type || 'idle'),
      text: String(feedback.text || '-')
    };
  }

  return { type: 'idle', text: '-' };
}

function upsertCommandRow(row, options = { trackActivity: true, applyProfile: true }) {
  const targetType = row?.targetType === 'camera' ? 'camera' : 'narrowband';
  const idx = commandRows.value.findIndex((item) => {
    const itemType = item?.targetType === 'camera' ? 'camera' : 'narrowband';
    return item.reqId === row.reqId && itemType === targetType;
  });
  if (idx >= 0) {
    commandRows.value[idx] = row;
  } else {
    commandRows.value.unshift(row);
  }

  if (commandRows.value.length > 80) {
    commandRows.value.splice(80);
  }

  commandRows.value.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  if (options.applyProfile) {
    applyCommandProfile(row);
  }

  if (options.trackActivity) {
    pushCommandActivity(row);
  }

  if (row && (row.status === 'failed' || row.status === 'timeout')) {
    const rowNode = String(row.nodeAddr ?? '').trim();
    const rowRegion = String(row.region ?? '').trim();
    const rowSensorId = String(row.sensorId ?? '').trim();

    if (rowSensorId !== '*' && rowSensorId !== '?') {
      const targetSensor = sensorDetailData.value.find((sensor) => {
        return sensor.region === rowRegion && sensor.node === rowNode && String(sensor.sensorId) === rowSensorId;
      });
      if (targetSensor) {
        clearNodeConfigPendingExpectation(targetSensor.key);
        setNodeConfigFeedback(targetSensor.key, 'failed', '配置失败');
      }
    }
  }
}

function resetCommandProfiles() {
  sensorRateProfiles.value.clear();
  nodeRateProfiles.value.clear();
}

function rebuildCommandProfiles(rows) {
  resetCommandProfiles();
  rows
    .slice()
    .sort((a, b) => {
      const timeDelta = Number(a.updatedAt || 0) - Number(b.updatedAt || 0);
      if (timeDelta !== 0) {
        return timeDelta;
      }
      return String(a.reqId || '').localeCompare(String(b.reqId || ''), 'zh-CN');
    })
    .forEach((row) => {
      applyCommandProfile(row);
    });
}

async function fetchCommandHistory() {
  try {
    const res = await fetch('/api/narrowband/command/history?limit=80');
    if (!res.ok) return;
    const data = await res.json();
    const rows = Array.isArray(data.commands) ? data.commands : [];
    commandRows.value = rows
      .slice()
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      .slice(0, 80);
    rebuildCommandProfiles(commandRows.value);
  } catch {
    //20260409新增：命令历史轮询失败不打断实时监控流程
  }
}

async function sendCommand() {
  if (commandSending.value) return;

  const targetType = commandForm.value.target_type;
  if (targetType === 'camerasensor') {
    const region = normalizeRegionText(commandForm.value.region);
    if (!region) {
      setAlert('warn', '系统状态：区域必须为正整数');
      return;
    }
    commandForm.value.region = region;

    const cameraId = normalizeCameraIdText(commandForm.value.camera_id);
    if (!cameraId) {
      setAlert('warn', '系统状态：Camera ID 必须为5位数字');
      return;
    }
    commandForm.value.camera_id = cameraId;

    const cameraCmd = commandForm.value.camera_cmd;
    if (cameraCmd !== 'set_rate' && cameraCmd !== 'status') {
      setAlert('warn', '系统状态：camera 命令类型不支持');
      return;
    }

    if (cameraCmd === 'set_rate') {
      const rateSec = Number(commandForm.value.camera_rate_sec || 0);
      if (!Number.isFinite(rateSec) || rateSec < 5 || rateSec > 600) {
        setAlert('warn', '系统状态：camera 采样周期需在 5-600 秒');
        return;
      }
    }

    const cameraPayload = {
      region,
      id: cameraId,
      ...(cameraCmd === 'set_rate'
        ? { cmd: 'set_rate', rate_sec: Number(commandForm.value.camera_rate_sec || 0) }
        : {})
    };

    commandSending.value = true;
    try {
      const url = cameraCmd === 'set_rate'
        ? '/api/narrowband/camera/command/send'
        : '/api/narrowband/camera/status/query';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cameraPayload)
      });
      const data = await res.json();

      if (!res.ok || !data?.command) {
        const errorText = data?.error || 'camera 命令发送失败';
        setAlert('warn', `系统状态：${errorText}`);
        return;
      }

      upsertCommandRow(data.command);
      setAlert(data.ok ? 'ok' : 'warn', data.ok ? '系统状态：camera 命令已下发' : '系统状态：camera 命令已拒绝');
    } catch {
      setAlert('error', '系统状态：camera 命令发送网络异常');
    } finally {
      commandSending.value = false;
      await fetchCommandHistory();
      await refreshCameraStatus();
    }
    return;
  }

  syncCommandNodeBySelection();

  if (!commandForm.value.node_addr) {
    setAlert('warn', '系统状态：请先选择节点地址');
    return;
  }

  const region = normalizeRegionText(commandForm.value.region);
  if (!region) {
    setAlert('warn', '系统状态：区域必须为正整数');
    return;
  }
  commandForm.value.region = region;

  if (!commandForm.value.req_id) {
    commandForm.value.req_id = generateReqId();
  }

  const reqId = normalizeReqIdInput(commandForm.value.req_id);
  if (!reqId) {
    setAlert('warn', '系统状态：req_id 必须为 1-65535 的整数');
    return;
  }

  commandForm.value.req_id = reqId;

  if (commandForm.value.cmd === 'set_rate') {
    const rateSec = Number(commandForm.value.rate_sec || 0);
    if (!Number.isFinite(rateSec) || rateSec < 30 || rateSec > 600) {
      setAlert('warn', '系统状态：采样周期需在 30-600 秒');
      return;
    }
  }

  const payload = {
    req_id: Number(reqId),
    region,
    node_addr: commandForm.value.node_addr,
    sensor_id: commandForm.value.sensor_id,
    cmd: commandForm.value.cmd,
    ...(commandForm.value.cmd === 'set_rate'
      ? { rate_sec: Number(commandForm.value.rate_sec || 0) }
      : { mode: commandForm.value.mode })
  };

  commandSending.value = true;
  try {
    const res = await fetch('/api/narrowband/command/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (!res.ok || !data?.command) {
      const errorText = data?.error || '命令发送失败';
      setAlert('warn', `系统状态：${errorText}`);
      return;
    }

    upsertCommandRow(data.command);
    commandForm.value.req_id = generateReqId();
    setAlert(data.ok ? 'ok' : 'warn', data.ok ? '系统状态：命令已下发' : '系统状态：命令已拒绝');
  } catch {
    setAlert('error', '系统状态：命令发送网络异常');
  } finally {
    commandSending.value = false;
    await fetchCommandHistory();
  }
}

async function dispatchNodeCommand(payload) {
  const res = await fetch('/api/narrowband/command/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();

  if (!res.ok || !data?.command) {
    return {
      ok: false,
      error: data?.error || '命令发送失败'
    };
  }

  upsertCommandRow(data.command);
  commandForm.value.req_id = generateReqId();
  return { ok: true };
}

async function submitNodeSensorConfig(sensor) {
  if (nodeConfigSubmittingKey.value) return;

  const region = normalizeRegionText(sensor?.region) ?? normalizeRegionText(commandForm.value.region);
  const nodeAddr = String(sensor?.node ?? '').trim();
  const sensorId = String(sensor?.sensorId ?? '').trim();

  if (!region || !nodeAddr || !sensorId) {
    setAlert('warn', '系统状态：配置参数不完整');
    return;
  }

  const rateDraft = Number(nodeRateDrafts.value[sensor.key]);
  const modeDraft = normalizeModeInput(nodeModeDrafts.value[sensor.key]);
  const currentRate = Number(sensor.rateSec);
  const currentMode = normalizeModeInput(sensor.mode);

  const rateValid = Number.isFinite(rateDraft) && rateDraft >= 30 && rateDraft <= 600;
  const rateChanged = rateValid && (!Number.isFinite(currentRate) || Math.round(rateDraft) !== Math.round(currentRate));
  const modeChanged = Boolean(modeDraft && modeDraft !== currentMode);

  if (!rateChanged && !modeChanged) {
    if (!rateValid) {
      setAlert('warn', '系统状态：采样周期需在 30-600 秒');
      return;
    }
    setAlert('warn', '系统状态：配置无变化，无需下发');
    return;
  }

  clearNodeConfigPendingExpectation(sensor.key);
  clearNodeConfigFeedback(sensor.key);
  nodeConfigSubmittingKey.value = sensor.key;

  let successCount = 0;
  let failedCount = 0;
  let lastError = '';
  const shouldModeFirst = modeChanged && rateChanged;
  const commandPlan = [];

  if (shouldModeFirst) {
    commandPlan.push({ cmd: 'set_mode' });
    commandPlan.push({ cmd: 'set_rate' });
  } else {
    if (rateChanged) {
      commandPlan.push({ cmd: 'set_rate' });
    }
    if (modeChanged) {
      commandPlan.push({ cmd: 'set_mode' });
    }
  }

  try {
    for (const item of commandPlan) {
      if (item.cmd === 'set_mode') {
        const modeReqId = generateReqId();
        const modeResult = await dispatchNodeCommand({
          req_id: Number(modeReqId),
          region,
          node_addr: nodeAddr,
          sensor_id: sensorId,
          cmd: 'set_mode',
          mode: modeDraft
        });

        if (modeResult.ok) {
          successCount += 1;
        } else {
          failedCount += 1;
          lastError = modeResult.error;
          if (shouldModeFirst) {
            //20260410新增：模式与采样同时变更时，若模式下发失败则阻断后续采样下发
            break;
          }
        }
        continue;
      }

      const rateReqId = generateReqId();
      const rateResult = await dispatchNodeCommand({
        req_id: Number(rateReqId),
        region,
        node_addr: nodeAddr,
        sensor_id: sensorId,
        cmd: 'set_rate',
        rate_sec: Math.round(rateDraft)
      });

      if (rateResult.ok) {
        successCount += 1;
      } else {
        failedCount += 1;
        lastError = rateResult.error;
      }
    }
  } catch {
    failedCount += 1;
    lastError = '网络异常';
  } finally {
    nodeConfigSubmittingKey.value = '';
    await fetchCommandHistory();
  }

  if (successCount > 0 && failedCount === 0) {
    //20260410新增：仅在当前值追平目标值后才显示“配置成功”，避免下发成功即提前报喜
    setNodeConfigPendingExpectation(sensor.key, {
      expectedMode: modeChanged ? modeDraft : undefined,
      expectedRateSec: rateChanged ? Math.round(rateDraft) : undefined
    });
    setAlert('ok', '系统状态：配置已下发，等待设备生效');
    evaluateNodeConfigPendingExpectations();
    return;
  }

  if (successCount > 0) {
    clearNodeConfigPendingExpectation(sensor.key);
    setNodeConfigFeedback(sensor.key, 'failed', '部分失败');
    setAlert('warn', `系统状态：部分配置下发成功，失败原因：${lastError || '未知异常'}`);
    return;
  }

  clearNodeConfigPendingExpectation(sensor.key);
  setNodeConfigFeedback(sensor.key, 'failed', '配置失败');
  setAlert('warn', `系统状态：配置下发失败：${lastError || '未知异常'}`);
}

function pushLimited(list, item, max) {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

function pushMetricPoint(series, point, recvTs) {
  if (typeof point !== 'number' || Number.isNaN(point)) return;
  const secondTs = Math.floor((Number(recvTs) || Date.now()) / 1000) * 1000;
  const last = series[series.length - 1];
  if (last) {
    // 20260403新增：防止重复快照导致时间回退后再次画出一条历史曲线
    if (secondTs < last.t) return;
    if (secondTs === last.t) {
      last.v = point;
      return;
    }
  }
  pushLimited(series, { t: secondTs, v: point }, MAX_EVENTS);
}

function hasDrawableSeries(series) {
  if (!series) return false;
  return series.temp.length > 0 || series.humi.length > 0 || series.light.length > 0;
}

function normalizeTrendType(input) {
  const text = String(input ?? '').trim().toLowerCase();
  if (text === 'nodesensor' || text === 'camerasensor') {
    return text;
  }
  return 'nodesensor';
}

function isTrendSeriesTypeMatched(series) {
  const selectedType = trendTypeFilter.value;
  if (selectedType !== 'nodesensor' && selectedType !== 'camerasensor') {
    return false;
  }

  return normalizeTrendType(series?.type) === selectedType;
}

function isTrendSeriesVisible(series) {
  if (!hasDrawableSeries(series) || !isTrendSeriesTypeMatched(series)) {
    return false;
  }

  if (!isTrendRegionSelected.value) {
    return false;
  }

  const region = normalizeRegionText(series?.region);
  return region === trendRegionFilter.value;
}

function listDrawableNodeKeys() {
  return Array.from(state.value.nodeSeries.entries())
    .filter(([, series]) => isTrendSeriesVisible(series))
    .map(([key]) => key)
    .sort();
}

function getFirstDrawableSeriesKey(preferNodeKey = null) {
  if (preferNodeKey) {
    const preferredSeries = state.value.nodeSeries.get(preferNodeKey);
    if (hasDrawableSeries(preferredSeries)) {
      return preferNodeKey;
    }
  }

  for (const [seriesKey, series] of state.value.nodeSeries.entries()) {
    if (hasDrawableSeries(series)) {
      return seriesKey;
    }
  }

  return null;
}

function getOrCreateNodeSeries(nodeKey, type = 'nodesensor', region = '1', nodeLabel = '') {
  let series = state.value.nodeSeries.get(nodeKey);
  if (!series) {
    series = { type, region, nodeLabel, temp: [], humi: [], light: [] };
    state.value.nodeSeries.set(nodeKey, series);
    return series;
  }

  if (!series.type) {
    series.type = type;
  }
  if (!series.region) {
    series.region = region;
  }
  if (!series.nodeLabel && nodeLabel) {
    series.nodeLabel = nodeLabel;
  }
  return series;
}

function ensureSelectedDrawableNode(preferNodeKey = null) {
  const inCurrentFilter = (seriesKey) => {
    if (!seriesKey) {
      return false;
    }

    const series = state.value.nodeSeries.get(seriesKey);
    return isTrendSeriesVisible(series);
  };

  if (!isTrendTypeSelected.value || !isTrendRegionSelected.value) {
    const firstDrawableSeriesKey = getFirstDrawableSeriesKey(preferNodeKey);
    if (!firstDrawableSeriesKey) {
      state.value.selectedNodeKey = null;
      return;
    }

    const parsed = parseTrendSeriesKey(firstDrawableSeriesKey);
    if (parsed?.type && trendTypeFilter.value !== parsed.type) {
      trendTypeFilter.value = parsed.type;
    }
    if (parsed?.region && trendRegionFilter.value !== parsed.region) {
      trendRegionFilter.value = parsed.region;
    }
    state.value.selectedNodeKey = firstDrawableSeriesKey;
    //20260410新增：趋势默认自动落到首个可绘制节点，并同步配置栏类型/区域/节点
    syncCommandByTrendSelection();
    return;
  }

  const selected = state.value.selectedNodeKey;
  if (inCurrentFilter(selected)) {
    return;
  }

  if (inCurrentFilter(preferNodeKey)) {
    state.value.selectedNodeKey = preferNodeKey;
    syncCommandByTrendSelection();
    return;
  }

  const firstDrawableNode = listDrawableNodeKeys()[0] ?? null;
  state.value.selectedNodeKey = firstDrawableNode;
  syncCommandByTrendSelection();
}

function updateNodeHealth(event) {
  const nodeKey = event.node;
  const recvTs = normalizeEventTimestamp(event.recvTs, Date.now());
  const existing = state.value.nodeHealth.get(nodeKey);

  if (!existing) {
    state.value.nodeHealth.set(nodeKey, {
      lastRecvTs: recvTs,
      intervalMs: DEFAULT_INTERVAL_MS,
      samples: 1
    });
    return;
  }

  const delta = recvTs - existing.lastRecvTs;
  if (delta > 300 && delta < MAX_INTERVAL_MS * 4) {
    if (existing.samples < 4) {
      const total = existing.intervalMs * existing.samples + delta;
      existing.samples += 1;
      existing.intervalMs = total / existing.samples;
    } else {
      existing.intervalMs = existing.intervalMs * 0.75 + delta * 0.25;
      existing.samples += 1;
    }
  }
  existing.lastRecvTs = recvTs;
  state.value.nodeHealth.set(nodeKey, existing);
}

function getSensorStatus(lastRecvTs, appliedRateSec, nowTs) {
  const baseIntervalMs = Number.isFinite(appliedRateSec)
    ? Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, Number(appliedRateSec) * 1000))
    : DEFAULT_INTERVAL_MS;
  const ageMs = Math.max(0, nowTs - Number(lastRecvTs || 0));
  const staleMs = Math.max(STALE_FLOOR_MS, Math.round(baseIntervalMs * STALE_FACTOR));
  const offlineMs = Math.max(OFFLINE_FLOOR_MS, Math.round(baseIntervalMs * OFFLINE_FACTOR));

  if (ageMs > offlineMs) {
    return { statusClass: 'status-offline', statusText: '离线' };
  }
  if (ageMs > staleMs) {
    return { statusClass: 'status-stale', statusText: '延迟' };
  }
  return { statusClass: 'status-live', statusText: '在线' };
}

function upsertSensorTelemetry(event) {
  if (event.telemetryType === 'camera') {
    const region = normalizeRegionText(event.region) ?? '1';
    const cameraId = normalizeCameraIdText(event.cameraId);
    if (!cameraId) {
      return;
    }

    const key = cameraIdentityKey(region, cameraId);
    const existing = cameraStates.value.get(key);
    cameraStates.value.set(key, {
      key,
      telemetryType: 'camera',
      region,
      cameraId,
      node: `ID ${cameraId}`,
      lastRecvTs: normalizeEventTimestamp(event.recvTs, Date.now()),
      metrics: {
        temp: event.metrics?.temp ?? existing?.metrics?.temp,
        humi: event.metrics?.humi ?? existing?.metrics?.humi,
        light: event.metrics?.light ?? existing?.metrics?.light
      }
    });
    return;
  }

  const region = normalizeRegionText(event.region) ?? '1';
  const sensorId = Number.isFinite(event.sensorId) ? String(event.sensorId) : '?';
  const key = sensorIdentityKey(region, event.node, sensorId);
  const existing = sensorStates.value.get(key);

  sensorStates.value.set(key, {
    key,
    region,
    node: event.node,
    sensorId,
    lastRecvTs: normalizeEventTimestamp(event.recvTs, Date.now()),
    metrics: {
      temp: event.metrics?.temp ?? existing?.metrics?.temp,
      humi: event.metrics?.humi ?? existing?.metrics?.humi,
      light: event.metrics?.light ?? existing?.metrics?.light
    }
  });
}

function resolveCommandTargetSensorIds(region, node, sensorId) {
  const targetSensorIds = sensorId === '*'
    ? Array.from(sensorStates.value.values())
      .filter((item) => item.region === region && item.node === node)
      .map((item) => item.sensorId)
    : [sensorId];

  if (sensorId === '*') {
    targetSensorIds.push('*');
  }

  const uniqueSensorIds = Array.from(new Set(targetSensorIds));
  if (uniqueSensorIds.length === 0) {
    uniqueSensorIds.push(sensorId);
  }

  return uniqueSensorIds;
}

function resolveRateScopeBySensorMode(region, node, sensorId, preferPending = false) {
  if (sensorId === '*') {
    return 'normal';
  }

  const mode = resolveSensorMode(region, node, sensorId, preferPending);
  return mode === 'emg' ? 'emg' : 'normal';
}

function applyCommandProfile(row) {
  if (row?.targetType === 'camera') {
    return;
  }

  if (!row || (row.cmd !== 'set_rate' && row.cmd !== 'set_mode')) {
    return;
  }

  const region = normalizeRegionText(row.region) ?? normalizeRegionText(commandForm.value.region) ?? '1';
  const node = String(row.nodeAddr ?? '').trim();
  const sensorId = String(row.sensorId ?? '').trim();
  const isRateCommand = row.cmd === 'set_rate';
  const isModeCommand = row.cmd === 'set_mode';
  const rateSec = Number(row.rateSec);
  const mode = normalizeModeInput(row.mode);

  if (!node || !sensorId) {
    return;
  }

  if (isRateCommand && (!Number.isFinite(rateSec) || rateSec <= 0)) {
    return;
  }

  if (isModeCommand && !mode) {
    return;
  }

  const uniqueSensorIds = resolveCommandTargetSensorIds(region, node, sensorId);
  const updatedAt = normalizeEventTimestamp(row.updatedAt, Date.now());

  if (isModeCommand) {
    uniqueSensorIds.forEach((sid) => {
      if (sid === '*') {
        return;
      }

      const sensorProfile = ensureSensorRateProfile(region, node, sid);
      // 只有 sensor_applied 才算设备真正确认应用
      const isSensorApplied = row.status === 'acked' && row.msg === 'sensor_applied';

      if (isSensorApplied) {
        sensorProfile.appliedMode = mode;
        sensorProfile.pendingMode = undefined;
      } else if (row.status === 'pending' || row.status === 'sent' || row.status === 'received') {
        sensorProfile.pendingMode = mode;
      } else if (row.status === 'failed' || row.status === 'timeout') {
        sensorProfile.pendingMode = undefined;
      }

      sensorProfile.updatedAt = updatedAt;
      sensorRateProfiles.value.set(sensorIdentityKey(region, node, sid), sensorProfile);
    });
    return;
  }

  uniqueSensorIds.forEach((sid) => {
    const preferPending = row.status === 'pending' || row.status === 'sent' || row.status === 'received';
    // 只有 sensor_applied 才算设备真正确认应用，accepted 只是命令被节点接收
    const isSensorApplied = row.status === 'acked' && row.msg === 'sensor_applied';
    const scope = resolveRateScopeBySensorMode(region, node, sid, preferPending);

    if (scope === 'normal') {
      const nodeProfile = ensureNodeRateProfile(region, node);
      if (isSensorApplied) {
        nodeProfile.appliedNormalRateSec = rateSec;
        nodeProfile.pendingNormalRateSec = undefined;
      } else if (preferPending) {
        nodeProfile.pendingNormalRateSec = rateSec;
      } else if (row.status === 'failed' || row.status === 'timeout') {
        nodeProfile.pendingNormalRateSec = undefined;
      }
      nodeProfile.updatedAt = updatedAt;
      nodeRateProfiles.value.set(nodeIdentityKey(region, node), nodeProfile);
    } else {
      const sensorProfile = ensureSensorRateProfile(region, node, sid);
      if (isSensorApplied) {
        sensorProfile.appliedEmgRateSec = rateSec;
        sensorProfile.pendingEmgRateSec = undefined;
      } else if (preferPending) {
        sensorProfile.pendingEmgRateSec = rateSec;
      } else if (row.status === 'failed' || row.status === 'timeout') {
        sensorProfile.pendingEmgRateSec = undefined;
      }
      sensorProfile.updatedAt = updatedAt;
      sensorRateProfiles.value.set(sensorIdentityKey(region, node, sid), sensorProfile);
    }
  });
}

function consumeEvent(event) {
  const normalizedEvent = normalizeIncomingEvent(event);
  if (!normalizedEvent) {
    return;
  }

  if (!isSensorTelemetryEvent(normalizedEvent)) {
    //20260409新增：控制类/unknown事件不参与节点快照与趋势，避免污染传感器视图
    return;
  }

  pushLimited(state.value.events, normalizedEvent, MAX_EVENTS);
  pushTelemetryActivity(normalizedEvent);
  upsertSensorTelemetry(normalizedEvent);

  if (normalizedEvent.telemetryType === 'camera') {
    const region = normalizeRegionText(normalizedEvent.region) ?? '1';
    const cameraId = normalizeCameraIdText(normalizedEvent.cameraId);
    if (!cameraId) {
      return;
    }

    const seriesKey = `camerasensor|${region}|${cameraId}`;
    const cameraSeries = getOrCreateNodeSeries(seriesKey, 'camerasensor', region, `ID ${cameraId}`);
    const recvTs = normalizeEventTimestamp(normalizedEvent.recvTs, Date.now());
    //20260410新增：camera趋势仅绘制温湿度，光照保持空序列
    pushMetricPoint(cameraSeries.temp, normalizedEvent.metrics?.temp, recvTs);
    pushMetricPoint(cameraSeries.humi, normalizedEvent.metrics?.humi, recvTs);
    ensureSelectedDrawableNode(seriesKey);
    return;
  }

  const nodeKey = normalizedEvent.node;
  const region = normalizeRegionText(normalizedEvent.region) ?? '1';
  const seriesKey = trendSeriesIdentityKey(region, nodeKey);
  const existingNodeEvent = state.value.nodes.get(nodeKey);
  const mergedEvent = {
    ...(existingNodeEvent ?? {}),
    ...normalizedEvent,
    metrics: {
      temp: normalizedEvent.metrics?.temp ?? existingNodeEvent?.metrics?.temp,
      humi: normalizedEvent.metrics?.humi ?? existingNodeEvent?.metrics?.humi,
      light: normalizedEvent.metrics?.light ?? existingNodeEvent?.metrics?.light
    }
  };
  state.value.nodes.set(nodeKey, mergedEvent);

  updateNodeHealth(mergedEvent);

  const nodeSeries = getOrCreateNodeSeries(seriesKey, 'nodesensor', region, nodeKey);
  const recvTs = normalizeEventTimestamp(normalizedEvent.recvTs, Date.now());
  //20260409新增：图表仅使用当前报文中出现的传感器指标，避免旧值在新时间点被重复写入
  pushMetricPoint(nodeSeries.temp, normalizedEvent.metrics?.temp, recvTs);
  pushMetricPoint(nodeSeries.humi, normalizedEvent.metrics?.humi, recvTs);
  pushMetricPoint(nodeSeries.light, normalizedEvent.metrics?.light, recvTs);

  // 20260403新增：仅在节点有可成图数据时才允许成为当前选中节点
  ensureSelectedDrawableNode(seriesKey);
  syncCommandNodeBySelection();
}

async function refreshMetrics() {
  try {
    const res = await fetch('/api/narrowband/metrics');
    const data = await res.json();
    metrics.value = {
      udpPackets: data.udpPackets ?? 0,
      frameParseErrors: data.frameParseErrors ?? 0,
      wsClients: data.wsClients ?? 0,
      cachedEvents: data.cachedEvents ?? 0,
      jsonPayloads: data.jsonPayloads ?? 0,
      legacyPayloads: data.legacyPayloads ?? 0,
      unknownPayloads: data.unknownPayloads ?? 0
    };
    udpStatusText.value = data.lastPacketAt ? '根节点链路：在线' : '根节点链路：等待数据';
  } catch {
    udpStatusText.value = '根节点链路：不可达';
  }
}

async function refreshMqttRegion() {
  try {
    const res = await fetch('/api/narrowband/mqtt/status');
    if (!res.ok) return;
    const data = await res.json();
    const topic = String(data?.bridge?.controlTopic ?? '');
    const regionMatch = topic.match(/\/(\d+)$/);
    if (regionMatch) {
      commandForm.value.region = regionMatch[1];
    }
  } catch {
    // ignore region sync errors
  }
}

function localizeHealthLevel(level) {
  if (level === 'ok') return '正常';
  if (level === 'warn') return '警告';
  if (level === 'error') return '错误';
  return String(level ?? '未知');
}

function localizeHealthAlert(alertText) {
  const text = String(alertText ?? '');
  const inactiveMatch = text.match(/^udp stream inactive for\s+(\d+)s$/i);
  if (inactiveMatch) {
    return `UDP 数据流已中断 ${inactiveMatch[1]} 秒`;
  }

  const parseErrorMatch = text.match(/^parse error rate high\s+\((.+)\)$/i);
  if (parseErrorMatch) {
    return `解析错误率过高（${parseErrorMatch[1]}）`;
  }

  if (/^no udp packets received yet$/i.test(text)) {
    return '尚未接收到 UDP 报文';
  }

  if (/^no events received yet$/i.test(text)) {
    return '尚未接收到数据事件';
  }

  if (/^stream looks healthy$/i.test(text)) {
    return '数据流状态健康';
  }

  return text;
}

async function refreshHealthDetail() {
  try {
    const res = await fetch('/api/narrowband/health/detail');
    const data = await res.json();
    if (!data || !data.level) {
      setAlert('warn', '系统状态：健康详情不可用');
      return;
    }

    const alerts = Array.isArray(data.alerts) && data.alerts.length > 0
      ? data.alerts.map(localizeHealthAlert).join('；')
      : '数据流状态健康';
    setAlert(data.level, `系统状态：${localizeHealthLevel(data.level)} | ${alerts}`);
  } catch {
    setAlert('error', '系统状态：无法获取健康详情');
  }
}

function setAlert(level, text) {
  alertClass.value = `alert-${level === 'ok' ? 'ok' : level === 'warn' ? 'warn' : 'error'}`;
  alertText.value = text;
}

async function exportCsv() {
  try {
    const query = new URLSearchParams({ limit: '5000' });

    if (csvExportScope.value !== 'all') {
      const region = normalizeRegionText(csvExportRegion.value);
      if (!region) {
        setAlert('warn', '导出失败：请选择有效区域');
        return;
      }
      query.set('region', region);

      if (csvExportScope.value === 'region-node') {
        const node = normalizeNodeAddrText(csvExportNode.value);
        if (!node) {
          setAlert('warn', '导出失败：节点格式需为 A.B（0-255）');
          return;
        }
        query.set('node', node);
      }
    }

    const res = await fetch(`/api/narrowband/history.csv?${query.toString()}`);
    if (!res.ok) {
      setAlert('warn', '导出失败：后端响应异常');
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    const scopeText = csvExportScope.value === 'all'
      ? '全部'
      : csvExportScope.value === 'region'
        ? `区域${normalizeRegionText(csvExportRegion.value) ?? '未知'}`
        : `区域${normalizeRegionText(csvExportRegion.value) ?? '未知'}-节点${normalizeNodeAddrText(csvExportNode.value) ?? '未知'}`;
    anchor.download = `根节点历史-${scopeText}-${Date.now()}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    setAlert('warn', '导出失败：网络异常');
    return false;
  }
}

async function confirmCsvExport() {
  const ok = await exportCsv();
  if (ok) {
    closeCsvExportModal();
  }
}

async function clearHistory() {
  // 2026-04 排查「Edge 无法最小化/任务栏橙闪」：原生 confirm 在窗口最小化时会触发
  // 窗口恢复 + 任务栏闪烁，统一替换为页面内 ElMessageBox（不产生窗口级行为）
  try {
    await ElMessageBox.confirm('确定要清空所有缓存数据吗？', '清空缓存', {
      type: 'warning',
      confirmButtonText: '清空',
      cancelButtonText: '取消',
    });
  } catch {
    return; // 用户取消
  }

  try {
    const res = await fetch('/api/narrowband/clear-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    if (!res.ok) {
      setAlert('warn', '清空失败：后端响应异常');
      return;
    }

    state.value.events = [];
    state.value.nodes.clear();
    state.value.nodeHealth.clear();
    state.value.nodeSeries.clear();
    state.value.selectedNodeKey = null;
    activityEvents.value = [];
    commandRows.value = [];
    sensorStates.value.clear();
    cameraStates.value.clear();
    cameraStatusMap.value.clear();
    resetCommandProfiles();
    nodeConfigPendingExpectations.value = {};
    topologyState.value.nodes = [];
    topologyState.value.links = [];
    topologyState.value.version = 0;
    // Clear narrowband chat messages
    chatMessages.value = [];
    chatHandheldMap.value = new Map();
    chatSelectedPeer.value = '';
    chatInputText.value = '';
    chatReplyError.value = '';
    closeNodeDetailModal();
    closeCameraDetailModal();

    setAlert('ok', '系统状态：缓存已清空');
    await refreshMetrics();
    await refreshHealthDetail();
    updateCharts();
  } catch {
    setAlert('warn', '清空失败：网络异常');
  }
}

async function loadSnapshot() {
  try {
    const res = await fetch('/api/narrowband/snapshot');
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    events.forEach((event) => consumeEvent(event));
    ensureSelectedDrawableNode();
    updateCharts();
  } catch {
    // ignore init errors
  }
}

//20260618新增：页面初始化时从后端REST API恢复拓扑图，解决刷新后清空问题
async function loadTopology() {
  try {
    const res = await fetch('/api/narrowband/topology');
    const data = await res.json();
    if (data && data.nodes && data.nodes.length > 0) {
      handleTopologySnapshot(data);
      //20260618新增：使用后端持久化的版本号，解决刷新后版本计数器回退问题
      if (typeof data.version === 'number' && data.version > topologyState.value.version) {
        topologyState.value.version = data.version;
      }
    }
  } catch {
    // ignore init errors; topology will be restored via WS or next MQTT snapshot
  }
}

function connectWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.host;
  const wsUrl = `${protocol}//${host}/ws/narrowband`;

  wsStatusText.value = 'WS：连接中';
  const socket = new WebSocket(wsUrl);
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) {
      socket.close();
      return;
    }
    wsStatusText.value = 'WS：已连接';
    wsConnected.value = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  socket.onmessage = (message) => {
    if (ws !== socket) return;
    try {
      const data = JSON.parse(message.data);
      if (data.type === 'snapshot' && Array.isArray(data.data)) {
        data.data.forEach((event) => consumeEvent(event));
      } else if (data.type === 'event' && data.data) {
        consumeEvent(data.data);
      } else if (data.type === 'command' && data.data) {
        upsertCommandRow(data.data);
      } else if (data.type === 'camera_status' && data.data) {
        upsertCameraStatus(data.data);
      } else if (data.type === 'snapshot' && data.nodes && data.links) {
        handleTopologySnapshot(data);
        //20260618新增：WS握手快照携带后端版本号时，使用其覆盖前端计数器
        if (typeof data.version === 'number' && data.version > topologyState.value.version) {
          topologyState.value.version = data.version;
        }
      } else if (data.type === 'delta') {
        handleTopologyDelta(data);
      } else if (data.type === 'chat') {
        handleChatMessage(data);
      } else if (data.type === 'handheld_online') {
        handleHandheldOnline(data);
      } else if (data.type === 'chat_delivered') {
        handleChatDelivered(data);
      } else if (data.type === 'handheld_snapshot' && Array.isArray(data.handhelds)) {
        handleHandheldSnapshot(data.handhelds);
      }
      updateCharts();
    } catch {
      // ignore malformed ws payload
    }
  };

  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    wsStatusText.value = 'WS：重连中';
    wsConnected.value = false;
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connectWs();
      }, 1200);
    }
  };

  socket.onerror = () => {
    if (ws !== socket) return;
    socket.close();
  };
}

function closeWsConnection() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (!ws) return;
  const socket = ws;
  ws = null;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
    socket.close();
  }
  wsConnected.value = false;
  wsStatusText.value = 'WS：已断开';
}

function tickClock() {
  currentTime.value = formatDateTime(Date.now());
}

function getSelectedSeries() {
  const selected = state.value.selectedNodeKey;
  if (selected && state.value.nodeSeries.has(selected)) {
    const series = state.value.nodeSeries.get(selected);
    if (hasDrawableSeries(series)) {
      return series;
    }
  }
  return null;
}

function resolveChartTooltipPosition(point, size) {
  const contentSize = Array.isArray(size?.contentSize) ? size.contentSize : [0, 0];
  const viewSize = Array.isArray(size?.viewSize) ? size.viewSize : [0, 0];
  const contentWidth = Number(contentSize[0]) || 0;
  const contentHeight = Number(contentSize[1]) || 0;
  const viewWidth = Number(viewSize[0]) || 0;
  const viewHeight = Number(viewSize[1]) || 0;

  const pointerX = Array.isArray(point) ? Number(point[0]) || 0 : 0;
  const pointerY = Array.isArray(point) ? Number(point[1]) || 0 : 0;
  const preferRight = pointerX < viewWidth / 2;

  let left = preferRight
    ? pointerX + CHART_TOOLTIP_GAP_X
    : pointerX - contentWidth - CHART_TOOLTIP_GAP_X;
  let top = pointerY - contentHeight - CHART_TOOLTIP_GAP_Y;

  if (top < CHART_TOOLTIP_EDGE_PADDING) {
    top = pointerY + CHART_TOOLTIP_GAP_Y;
  }

  if (viewWidth > 0) {
    const maxLeft = Math.max(CHART_TOOLTIP_EDGE_PADDING, viewWidth - contentWidth - CHART_TOOLTIP_EDGE_PADDING);
    left = Math.min(maxLeft, Math.max(CHART_TOOLTIP_EDGE_PADDING, left));
  }
  if (viewHeight > 0) {
    const maxTop = Math.max(CHART_TOOLTIP_EDGE_PADDING, viewHeight - contentHeight - CHART_TOOLTIP_EDGE_PADDING);
    top = Math.min(maxTop, Math.max(CHART_TOOLTIP_EDGE_PADDING, top));
  }

  return [left, top];
}

function buildChartOption(metricName, unit, points, yMin, yMax, lineColor, areaColor) {
  const canRenderLine = points.length >= 2;
  const renderPoints = canRenderLine ? points : [];
  return {
    backgroundColor: 'transparent',
    grid: { top: 14, right: 12, bottom: 28, left: 48 },
    xAxis: {
      type: 'time',
      axisLine: { lineStyle: { color: '#2a2f5a' } },
      axisLabel: {
        color: '#8b8fa3',
        show: false
      }
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      name: `${metricName}(${unit})`,
      nameTextStyle: { color: '#8b8fa3', fontSize: 12 },
      axisLine: { lineStyle: { color: '#2a2f5a' } },
      axisLabel: {
        color: '#8b8fa3'
      },
      splitLine: { lineStyle: { color: '#1a1f4e' } }
    },
    series: [{
      name: metricName,
      type: 'line',
      data: renderPoints.map((p) => [p.t, p.v]),
      smooth: true,
      lineStyle: { color: lineColor, width: 2 },
      areaStyle: { color: areaColor },
      showSymbol: false
    }],
    tooltip: {
      trigger: 'axis',
      confine: true,
      position: (point, _params, _dom, _rect, size) => resolveChartTooltipPosition(point, size),
      //20260403调整：tooltip整体缩小，并仅保留时间与数据
      padding: [4, 8],
      textStyle: {
        fontSize: 11,
        lineHeight: 16
      },
      formatter: (params) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const first = params[0];
        const pointValue = Array.isArray(first?.value) ? first.value : null;
        const timeText = pointValue ? formatDateTime(Number(pointValue[0])) : '--';
        const valueText = pointValue ? fmtNum(Number(pointValue[1]), '--') : '--';
        return `${timeText}<br/>${valueText}${unit}`;
      }
    },
    graphic: canRenderLine
      ? []
      : [{
          type: 'text',
          left: 'center',
          top: 'middle',
          style: {
            text: WAITING_TEXT,
            fill: '#8b8fa3',
            fontSize: 14,
            fontWeight: 500
          }
        }]
  };
}

function initCharts() {
  if (chartTempRef.value) {
    const existing = echarts.getInstanceByDom(chartTempRef.value);
    if (existing) existing.dispose();
    chartTemp = echarts.init(chartTempRef.value);
  }
  if (chartHumiRef.value) {
    const existing = echarts.getInstanceByDom(chartHumiRef.value);
    if (existing) existing.dispose();
    chartHumi = echarts.init(chartHumiRef.value);
  }
  if (chartLightRef.value) {
    const existing = echarts.getInstanceByDom(chartLightRef.value);
    if (existing) existing.dispose();
    chartLight = echarts.init(chartLightRef.value);
  }
  updateCharts();
}

function updateCharts() {
  ensureSelectedDrawableNode();
  const series = getSelectedSeries();
  const tempPoints = series?.temp ?? [];
  const humiPoints = series?.humi ?? [];
  const lightPoints = series?.light ?? [];

  if (chartTemp) {
    chartTemp.setOption(buildChartOption('温度', '℃', tempPoints, -20, 60, '#0f766e', 'rgba(15, 118, 110, 0.2)'), true);
  }

  if (chartHumi) {
    chartHumi.setOption(buildChartOption('湿度', '%RH', humiPoints, 5, 95, '#0369a1', 'rgba(3, 105, 161, 0.2)'), true);
  }

  if (chartLight) {
    chartLight.setOption(buildChartOption('光照', '%', lightPoints, 0, 100, '#b45309', 'rgba(180, 83, 9, 0.2)'), true);
  }
}

function handleTopologySnapshot(msg) {
  topologyState.value.links = msg.links ?? [];

  // Ensure nodes are derived from link endpoints if msg.nodes is empty
  if (msg.nodes && msg.nodes.length > 0) {
    topologyState.value.nodes = msg.nodes;
  } else {
    // Infer nodes from link source/target
    const nodeMap = new Map();
    for (const link of topologyState.value.links) {
      if (!nodeMap.has(link.source)) {
        nodeMap.set(link.source, { id: link.source, valid: link.valid });
      }
      if (!nodeMap.has(link.target)) {
        nodeMap.set(link.target, { id: link.target, valid: link.valid });
      }
    }
    topologyState.value.nodes = Array.from(nodeMap.values());
  }

  topologyState.value.version++;
}

function handleTopologyDelta(msg) {
  const { op, dest, nexthop, cost, valid, node_type } = msg;
  const links = topologyState.value.links;

  if (op === 'add' || op === 'update') {
    const idx = links.findIndex((l) => l.target === dest);
    const entry = { source: nexthop, target: dest, cost, valid };
    if (idx >= 0) {
      links.splice(idx, 1, entry);
    } else {
      links.push(entry);
    }

    // Infer and maintain nodes from link endpoints
    const nodeMap = new Map();
    for (const n of topologyState.value.nodes) {
      nodeMap.set(n.id, n);
    }
    if (!nodeMap.has(nexthop)) {
      nodeMap.set(nexthop, { id: nexthop, valid });
    }
    if (!nodeMap.has(dest)) {
      nodeMap.set(dest, { id: dest, valid, node_type });
    } else if (node_type !== undefined) {
      // 更新已存在节点的 node_type（如普通节点后补报手持类型）
      nodeMap.set(dest, { ...nodeMap.get(dest), node_type });
    }
    topologyState.value.nodes = Array.from(nodeMap.values());

  } else if (op === 'remove') {
    const idx = links.findIndex((l) => l.target === dest);
    if (idx >= 0) links.splice(idx, 1);
    // Remove orphan node (the destination), keep nexthop as it may be root
    topologyState.value.nodes = topologyState.value.nodes.filter((n) => n.id !== dest);
  }

  topologyState.value.version++;
}

async function onNodeChange() {
  ensureSelectedDrawableNode(state.value.selectedNodeKey);
  syncCommandByTrendSelection();
  await applyTrendLayoutChange();
}

const resizeHandler = () => {
  // 2026-04：最小化时视口尺寸归零，ECharts resize 会抛异常（Cannot read properties of null），
  // 隐藏/零尺寸时跳过并兜底，避免页面在最小化瞬间进入异常循环
  if (document.hidden) return;
  try {
    chartTemp?.resize();
    chartHumi?.resize();
    chartLight?.resize();
  } catch {
    /* ECharts 零尺寸/异常状态保护 */
  }
};

async function applyTrendLayoutChange() {
  await nextTick();
  resizeHandler();
  updateCharts();
}

watch(
  [() => commandForm.value.region, commandNodeKeyword, commandNodeOptions],
  () => {
    if (commandForm.value.target_type !== 'nodesensor') {
      return;
    }
    syncCommandNodeBySelection();
    syncCommandSensorByTarget();
  },
  { immediate: true }
);

watch(
  [() => commandForm.value.region, commandCameraKeyword, commandCameraOptions],
  () => {
    if (commandForm.value.target_type !== 'camerasensor') {
      return;
    }
    syncCommandCameraByTarget();
  },
  { immediate: true }
);

watch(
  [() => commandForm.value.node_addr, commandSensorOptions],
  () => {
    if (commandForm.value.target_type !== 'nodesensor') {
      return;
    }
    syncCommandSensorByTarget();
  },
  { immediate: true }
);

watch(() => commandForm.value.target_type, (targetType) => {
  if (targetType === 'camerasensor') {
    commandNodeKeyword.value = '';
    commandForm.value.node_addr = '';
    commandForm.value.sensor_id = '*';
    commandExpertMode.value = false;
    syncCommandCameraByTarget();
    return;
  }

  commandCameraKeyword.value = '';
  syncCommandNodeBySelection();
  syncCommandSensorByTarget();
}, { immediate: true });

watch(regionOptions, () => {
  if (sensorRegionFilter.value !== 'all' && !regionOptions.value.includes(sensorRegionFilter.value)) {
    sensorRegionFilter.value = 'all';
  }
});

watch(trendRegionOptions, (options) => {
  //20260410新增：趋势筛选按“类型->区域->节点”级联，未选上游时清空下游
  if (!isTrendTypeSelected.value) {
    trendRegionFilter.value = '';
    state.value.selectedNodeKey = null;
    return;
  }

  if (!trendRegionFilter.value && state.value.selectedNodeKey === null && options.length > 0) {
    trendRegionFilter.value = options[0];
    return;
  }

  if (trendRegionFilter.value && !options.includes(trendRegionFilter.value)) {
    trendRegionFilter.value = options[0] ?? '';
    state.value.selectedNodeKey = null;
  }
}, { immediate: true });

watch(trendRegionFilter, async () => {
  if (!isTrendRegionSelected.value) {
    state.value.selectedNodeKey = null;
    await applyTrendLayoutChange();
    return;
  }

  ensureSelectedDrawableNode(state.value.selectedNodeKey);
  syncCommandByTrendSelection();
  await applyTrendLayoutChange();
});

watch(trendTypeFilter, async () => {
  if (!isTrendTypeSelected.value) {
    trendRegionFilter.value = '';
    state.value.selectedNodeKey = null;
    await applyTrendLayoutChange();
    return;
  }

  const nextRegionOptions = trendRegionOptions.value;
  if (!trendRegionFilter.value && nextRegionOptions.length > 0) {
    trendRegionFilter.value = nextRegionOptions[0];
  }

  ensureSelectedDrawableNode(state.value.selectedNodeKey);
  syncCommandByTrendSelection();
  await applyTrendLayoutChange();
});

watch(csvExportRegionOptions, (options) => {
  const current = normalizeRegionText(csvExportRegion.value);
  if (!current || !options.includes(current)) {
    csvExportRegion.value = options[0] ?? '1';
  } else {
    csvExportRegion.value = current;
  }
}, { immediate: true });

watch([csvExportScope, csvExportNodeOptions], () => {
  if (csvExportScope.value !== 'region-node') {
    return;
  }

  const normalizedNode = normalizeNodeAddrText(csvExportNode.value);
  if (!normalizedNode || !csvExportNodeOptions.value.includes(normalizedNode)) {
    csvExportNode.value = '';
  }
}, { immediate: true });

watch(nodeDetailRow, (row) => {
  if (!row) {
    return;
  }

  const nextDrafts = { ...nodeRateDrafts.value };
  const nextModeDrafts = { ...nodeModeDrafts.value };
  row.sensors.forEach((sensor) => {
    const current = Number(nextDrafts[sensor.key]);
    if (Number.isFinite(current)) {
      const modeCurrent = normalizeModeInput(nextModeDrafts[sensor.key]);
      if (!modeCurrent) {
        nextModeDrafts[sensor.key] = normalizeModeInput(sensor.mode) ?? 'normal';
      }
      return;
    }

    const fallback = Number(sensor.rateSec ?? 60);
    nextDrafts[sensor.key] = Number.isFinite(fallback) ? fallback : 60;
    nextModeDrafts[sensor.key] = normalizeModeInput(sensor.mode) ?? 'normal';
  });
  nodeRateDrafts.value = nextDrafts;
  nodeModeDrafts.value = nextModeDrafts;
});

watch(cameraDetailRow, (row, prevRow) => {
  if (!row) {
    return;
  }

  const switchedCamera = !prevRow || prevRow.key !== row.key;
  if (!switchedCamera) {
    //20260410新增：同一camera的实时状态刷新不再覆盖用户输入采样值
    return;
  }

  const nextRate = Number(row.rateSec ?? 60);
  cameraRateDraft.value = Number.isFinite(nextRate) ? nextRate : 60;
});

watch([sensorDetailData, commandRows], () => {
  evaluateNodeConfigPendingExpectations();
});

// 2026-04 排查「Edge 无法最小化/任务栏橙闪」：页面隐藏（最小化）时暂停全部数据轮询，
// 消除「最小化时刻 × 轮询/渲染活动」的竞态；恢复可见时立即刷新并恢复轮询。
// 注意：必须定义在模块作用域（onMounted/onUnmounted 都要引用，闭包内定义会 ReferenceError）
const onVisibilityChange = () => {
  if (document.hidden) {
    if (metricsInterval) { clearInterval(metricsInterval); metricsInterval = null; }
    if (healthInterval) { clearInterval(healthInterval); healthInterval = null; }
    if (commandHistoryInterval) { clearInterval(commandHistoryInterval); commandHistoryInterval = null; }
    if (cameraStatusInterval) { clearInterval(cameraStatusInterval); cameraStatusInterval = null; }
  } else {
    if (!metricsInterval) { refreshMetrics(); metricsInterval = setInterval(refreshMetrics, 2000); }
    if (!healthInterval) { refreshHealthDetail(); healthInterval = setInterval(refreshHealthDetail, 2500); }
    if (!commandHistoryInterval) { fetchCommandHistory(); commandHistoryInterval = setInterval(fetchCommandHistory, 2500); }
    if (!cameraStatusInterval) { refreshCameraStatus(); cameraStatusInterval = setInterval(refreshCameraStatus, 3000); }
  }
};

onMounted(async () => {
  tickClock();
  clockInterval = setInterval(tickClock, 1000);
  commandForm.value.req_id = generateReqId();

  await refreshMqttRegion();
  await loadSnapshot();
  await loadTopology();
  await refreshMetrics();
  await refreshHealthDetail();
  await fetchCommandHistory();
  await refreshCameraStatus();
  connectWs();

  // 20260731: Load cached handheld terminals so chat peer list
  // survives page refresh (also populated by WS handheld_snapshot)
  try {
    const hhRes = await fetch('/api/narrowband/handhelds');
    if (hhRes.ok) {
      const hhData = await hhRes.json();
      if (hhData.ok && Array.isArray(hhData.handhelds)) {
        handleHandheldSnapshot(hhData.handhelds);
      }
    }
  } catch { /* silent — WS events will fill in later */ }

  await nextTick();
  initCharts();

  metricsInterval = setInterval(refreshMetrics, 2000);
  healthInterval = setInterval(refreshHealthDetail, 2500);
  commandHistoryInterval = setInterval(fetchCommandHistory, 2500);
  cameraStatusInterval = setInterval(refreshCameraStatus, 3000);

  window.addEventListener('resize', resizeHandler);
  document.addEventListener('visibilitychange', onVisibilityChange);
});

onUnmounted(() => {
  if (clockInterval) clearInterval(clockInterval);
  if (metricsInterval) clearInterval(metricsInterval);
  if (healthInterval) clearInterval(healthInterval);
  if (commandHistoryInterval) clearInterval(commandHistoryInterval);
  if (cameraStatusInterval) clearInterval(cameraStatusInterval);
  clearCameraSetRateFeedback();
  nodeConfigFeedbackTimers.forEach((timer) => clearTimeout(timer));
  nodeConfigFeedbackTimers.clear();
  closeWsConnection();
  if (chartTemp) chartTemp.dispose();
  if (chartHumi) chartHumi.dispose();
  if (chartLight) chartLight.dispose();
  window.removeEventListener('resize', resizeHandler);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});

// ===== Narrowband Chat (20260706) =====

function handleChatMessage(msg) {
  if (!msg || typeof msg.from !== 'string' || !msg.text) return;
  const peer = msg.from;
  const entry = {
    ts: msg.ts || Math.floor(Date.now() / 1000),
    from: peer,
    to: msg.to || '',
    text: msg.text,
    isReply: false,
    recvAt: msg.recvAt || Date.now()
  };
  chatMessages.value = [...chatMessages.value.slice(-199), entry];
  // Update handheld map
  const map = new Map(chatHandheldMap.value);
  const existing = map.get(peer);
  // Determine peer type from address: "xx.01" = root, otherwise handheld
  const isRoot = peer.endsWith('.01') || peer.endsWith('.1');
  map.set(peer, {
    addr: peer,
    label: isRoot ? `根节点 ${peer}` : `手持终端 ${peer}`,
    lastText: msg.text.slice(0, 48),
    lastTs: entry.ts,
    count: (existing?.count || 0) + 1,
    isRoot
  });
  chatHandheldMap.value = map;
  // Auto-select if none selected
  if (!chatSelectedPeer.value) {
    chatSelectedPeer.value = peer;
  }
}

/** Handle handheld_online WebSocket event from backend.
 *  Triggered when STM32 root receives HANDHELD_ANNOUNCE and publishes
 *  to MQTT sensor/handheld/online. Auto-populates chat peer list so
 *  the frontend user can see and message the handheld without waiting
 *  for an incoming chat. */
function handleHandheldOnline(data) {
  if (!data || !data.addr) return;
  const addr = String(data.addr);
  const map = new Map(chatHandheldMap.value);
  if (!map.has(addr)) {
    const isRoot = addr.endsWith('.01') || addr.endsWith('.1');
    map.set(addr, {
      addr,
      label: isRoot ? `根节点 ${addr}` : `手持终端 ${addr}`,
      lastText: '(在线)',
      lastTs: data.ts || Math.floor(Date.now() / 1000),
      count: 0,
      isRoot
    });
    chatHandheldMap.value = map;
  }
}

/** Handle chat_delivered WebSocket event from backend.
 *  Triggered when STM32 root publishes to MQTT sensor/chat/delivered
 *  after handheld ACKs a frontend-originated message. */
function handleChatDelivered(data) {
  if (!data || !data.to) return;
  const to = String(data.to);
  const map = new Map(chatHandheldMap.value);
  for (const [addr, info] of map) {
    if (addrToTargetId(addr) === to) {
      map.set(addr, { ...info, deliveredCount: (info.deliveredCount || 0) + 1 });
      break;
    }
  }
  chatHandheldMap.value = map;
}

/** Handle handheld_snapshot WebSocket event (sent on WS connect).
 *  Populates chat peer list from cached backend state so the list
 *  survives page refresh. */
function handleHandheldSnapshot(handhelds) {
  const map = new Map(chatHandheldMap.value);
  for (const h of handhelds) {
    if (h.addr && !map.has(h.addr)) {
      const isRoot = h.addr.endsWith('.01') || h.addr.endsWith('.1');
      map.set(h.addr, {
        addr: h.addr,
        label: isRoot ? `根节点 ${h.addr}` : `手持终端 ${h.addr}`,
        lastText: h.online ? '(在线)' : '(离线)',
        lastTs: h.lastSeen ? Math.floor(h.lastSeen / 1000) : 0,
        count: 0,
        isRoot
      });
    }
  }
  chatHandheldMap.value = map;
}

/** Extract the MQTT target ID from dotted address "128.48" → "80" (hex).
 *  Backend sends decimal dot-notation (e.g. "128.48" from hex "80.30"),
 *  but STM32 root expects hex target ID (e.g. "80").
 *  Same logic as src/views/Dashboard.vue toHandheldShortAddr. */
function addrToTargetId(addr) {
  if (!addr || typeof addr !== 'string') return '';
  const dotIdx = addr.indexOf('.');
  const firstPart = dotIdx > 0 ? addr.substring(0, dotIdx) : addr;
  // Parse as decimal (backend normalized), then convert back to hex
  const numVal = parseInt(firstPart, 10);
  if (isNaN(numVal)) return firstPart.toUpperCase();
  return numVal.toString(16).toUpperCase().padStart(2, '0');
}

async function sendChatReply() {
  const text = chatInputText.value.trim();
  const peer = chatSelectedPeer.value;
  if (!text || !peer || chatSending.value) return;

  chatSending.value = true;
  chatReplyError.value = '';
  // Extract low byte as target ID (matches STM32 convention)
  const targetId = addrToTargetId(peer);
  try {
    const res = await fetch('/api/narrowband/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetAddr: targetId, text })
    });
    const data = await res.json();
    if (!data.ok) {
      chatReplyError.value = data.error || '发送失败';
      return;
    }
    // Add sent message locally (show as "后端 → 手持终端")
    const entry = {
      ts: Math.floor(Date.now() / 1000),
      from: '后端',
      to: peer,
      text,
      isReply: true,
      recvAt: Date.now()
    };
    chatMessages.value = [...chatMessages.value.slice(-199), entry];
    chatInputText.value = '';
  } catch (e) {
    chatReplyError.value = e.message || '网络错误';
  } finally {
    chatSending.value = false;
  }
}

const chatPeerOptions = computed(() => {
  const list = [];
  for (const [addr, info] of chatHandheldMap.value) {
    const icon = info.isRoot ? '🖥' : '📱';
    const delivered = info.deliveredCount ? ` ✓${info.deliveredCount}` : '';
    list.push({ addr, label: `${icon} ${info.label}${delivered}`, lastText: info.lastText });
  }
  list.sort((a, b) => chatHandheldMap.value.get(b.addr)?.lastTs - chatHandheldMap.value.get(a.addr)?.lastTs);
  return list;
});

const filteredChatMessages = computed(() => {
  const peer = chatSelectedPeer.value;
  if (!peer) return [];
  return chatMessages.value.filter(m => m.from === peer || m.to === peer || (m.isReply && m.to === peer));
});

function selectChatPeer(addr) {
  chatSelectedPeer.value = addr;
  chatReplyError.value = '';
}

/** Delete a single chat message by index (in filtered view) */
function deleteChatMessage(filteredIdx) {
  // Map filtered index back to global chatMessages index
  const peer = chatSelectedPeer.value;
  if (!peer) return;
  let globalIdx = -1;
  let matchCount = 0;
  for (let i = 0; i < chatMessages.value.length; i++) {
    const m = chatMessages.value[i];
    if (m.from === peer || m.to === peer || (m.isReply && m.to === peer)) {
      if (matchCount === filteredIdx) { globalIdx = i; break; }
      matchCount++;
    }
  }
  if (globalIdx >= 0) {
    const removed = chatMessages.value[globalIdx];
    chatMessages.value = chatMessages.value.filter((_, i) => i !== globalIdx);
    // Update handheld map count
    const addr = removed.isReply ? removed.to : removed.from;
    const map = new Map(chatHandheldMap.value);
    const existing = map.get(addr);
    if (existing && existing.count > 0) {
      map.set(addr, { ...existing, count: existing.count - 1 });
      if (existing.count <= 1) {
        map.delete(addr);
        if (chatSelectedPeer.value === addr) chatSelectedPeer.value = '';
      }
    }
    chatHandheldMap.value = map;
  }
}

/** Clear all messages for the currently selected peer */
function clearCurrentChat() {
  const peer = chatSelectedPeer.value;
  if (!peer) return;
  chatMessages.value = chatMessages.value.filter(m => {
    if (m.isReply) return m.to !== peer;
    return m.from !== peer;
  });
  chatHandheldMap.value.delete(peer);
  chatHandheldMap.value = new Map(chatHandheldMap.value);
  chatSelectedPeer.value = '';
  chatInputText.value = '';
  chatReplyError.value = '';
}

function formatChatTime(epochSec) {
  if (!epochSec || epochSec <= 0) return '--:--';
  const d = new Date(epochSec * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatChatDate(epochSec) {
  if (!epochSec || epochSec <= 0) return '';
  const d = new Date(epochSec * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
</script>

<style scoped lang="scss">
@use './styles/dashboard.scss';

.narrowband-dashboard {
  min-height: 100vh;
  padding: 20px;
  background:
    radial-gradient(1200px 520px at -10% -20%, rgba(0, 212, 255, 0.14), transparent 60%),
    radial-gradient(880px 500px at 110% -30%, rgba(123, 97, 255, 0.16), transparent 62%),
    linear-gradient(180deg, #0b102b 0%, #090d24 100%);
}

.chart-container {
  width: 100%;
  height: 170px;
}

.chart-grid.trend-grid-two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.ws-connected {
  background: rgba(0, 200, 83, 0.2) !important;
  color: #00c853 !important;
}

.ws-disconnected {
  background: rgba(255, 82, 82, 0.2) !important;
  color: #ff5252 !important;
}

/* ---- Narrowband Chat Panel (20260706) ---- */
.chat-layout {
  display: flex;
  gap: 0;
  height: 360px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.chat-peer-list {
  width: 200px;
  min-width: 160px;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
  overflow-y: auto;
  background: rgba(0, 0, 0, 0.15);
}
.chat-peer-item {
  padding: 10px 12px;
  cursor: pointer;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  transition: background 0.15s;
}
.chat-peer-item:hover {
  background: rgba(255, 255, 255, 0.06);
}
.chat-peer-active {
  background: rgba(0, 180, 255, 0.15) !important;
  border-left: 3px solid #00b4d8;
}
.chat-peer-addr {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #e0e0e0;
  margin-bottom: 2px;
}
.chat-peer-preview {
  display: block;
  font-size: 11px;
  color: #8b8fa3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chat-message-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.chat-empty {
  text-align: center;
  color: #8b8fa3;
  padding: 40px 0;
  font-size: 13px;
}
.chat-bubble {
  max-width: 80%;
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 13px;
}
.chat-bubble-recv {
  align-self: flex-start;
  background: rgba(255, 255, 255, 0.1);
  border-bottom-left-radius: 2px;
}
.chat-bubble-sent {
  align-self: flex-end;
  background: rgba(0, 180, 255, 0.2);
  border-bottom-right-radius: 2px;
}
.chat-bubble-meta {
  font-size: 10px;
  color: #8b8fa3;
  margin-bottom: 4px;
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.chat-bubble-time {
  flex-shrink: 0;
}
.chat-bubble-text {
  color: #e8e8e8;
  line-height: 1.4;
  word-break: break-word;
}
.chat-compose {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.1);
}
.chat-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.3);
  color: #e0e0e0;
  font-size: 13px;
  outline: none;
}
.chat-input:focus {
  border-color: #00b4d8;
}
.chat-input:disabled {
  opacity: 0.5;
}
.chat-error {
  padding: 4px 12px;
  font-size: 11px;
  color: #ff5252;
}
.chat-empty-hint {
  padding: 24px;
  text-align: center;
  color: #8b8fa3;
  font-size: 13px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.chat-empty-hint p {
  margin: 4px 0;
}
.chat-delete-btn {
  background: none;
  border: none;
  color: #8b8fa3;
  font-size: 16px;
  cursor: pointer;
  padding: 0 2px;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.15s;
}
.chat-bubble:hover .chat-delete-btn {
  opacity: 1;
}
.chat-delete-btn:hover {
  color: #ff5252;
}
</style>
