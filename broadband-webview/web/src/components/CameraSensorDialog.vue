<template>
  <el-dialog
    v-model="dialogVisible"
    title="摄像头管理"
    width="1400px"
    :close-on-click-modal="true"
    @close="handleClose"
  >
    <div class="camera-sensor-list">
      <!-- 概览统计卡片 -->
      <div class="stats-cards">
        <div class="stat-card">
          <div class="stat-label">设备总数</div>
          <div class="stat-value">{{ sensors.length }}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">MQTT在线</div>
          <div class="stat-value online">{{ mqttOnlineCount }} <span class="stat-dot online"></span></div>
        </div>
        <div class="stat-card">
          <div class="stat-label">RTSP在线</div>
          <div class="stat-value info">{{ rtspOnlineCount }} <span class="stat-dot info"></span></div>
        </div>
        <div class="stat-card">
          <div class="stat-label">异常设备</div>
          <div class="stat-value danger">{{ errorCount }} <span class="stat-dot danger"></span></div>
        </div>
      </div>

      <!-- 工具栏 -->
      <div class="list-header">
        <div class="header-left">
          <el-dropdown
            ref="batchDropdownRef"
            :disabled="selectedDeviceIds.length === 0"
            trigger="click"
          >
            <el-button type="primary" :disabled="selectedDeviceIds.length === 0">
              批量操作 ({{ selectedDeviceIds.length }}) <el-icon class="el-icon--right"><arrow-down /></el-icon>
            </el-button>
            <template #dropdown>
              <div class="dropdown-actions batch-dropdown">
                <button class="action-btn success" @click.stop="handleBatchCommand('start')">启动</button>
                <button class="action-btn danger" @click.stop="handleBatchCommand('stop')">停止</button>
                <button class="action-btn warning" @click.stop="handleBatchCommand('restart')">重启</button>
                <div class="divider"></div>
                <button class="action-btn default" @click.stop="handleBatchCommand('config')">配置</button>
              </div>
            </template>
          </el-dropdown>
          <el-select
            v-model="filterZone"
            placeholder="区域筛选"
            clearable
            style="width: 120px; margin-left: 8px"
          >
            <el-option label="全部区域" value="" />
            <el-option
              v-for="zone in zoneList"
              :key="zone"
              :label="zone"
              :value="zone"
            />
          </el-select>
          <el-input
            v-model="searchQuery"
            placeholder="搜索设备ID"
            clearable
            style="width: 140px; margin-left: 8px"
          >
            <template #prefix>
              <el-icon><search /></el-icon>
            </template>
          </el-input>
        </div>
        <div class="header-right">
          <span class="last-update">最后更新: {{ lastUpdateText }}</span>
        </div>
      </div>

      <!-- 设备表格（横向滚动） -->
      <div class="table-wrapper">
        <el-table
          ref="tableRef"
          :data="filteredSensors"
          stripe
          row-key="device_id"
          :row-class-name="tableRowClassName"
          @selection-change="handleSelectionChange"
        >
          <el-table-column type="selection" width="50" fixed :selectable="checkSelectable" reserve-selection />
          <el-table-column prop="zone" label="区域" width="80" fixed />
          <el-table-column prop="device_id" label="设备ID" min-width="120" />
          <el-table-column prop="ip" label="IP地址" width="140" />
          <el-table-column label="MQTT" width="100">
            <template #default="{ row }">
              <el-tag :type="row.online ? 'success' : 'danger'" size="small" disable-transitions>
                {{ row.online ? '在线' : '离线' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="RTSP" width="100">
            <template #default="{ row }">
              <el-tag
                v-if="row.online && row.streamOnline"
                type="success"
                size="small"
                disable-transitions
              >在线</el-tag>
              <el-tag
                v-else
                type="danger"
                size="small"
                disable-transitions
              >离线</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="流名称" min-width="150">
            <template #default="{ row }">
              <span v-if="row.streamName" class="stream-name">{{ row.streamName }}</span>
              <span v-else class="no-stream">-</span>
            </template>
          </el-table-column>
          <el-table-column label="MQTT断开时间" width="180">
            <template #default="{ row }">
              <span v-if="!row.online">{{ formatTime(row.disconnectedAt) }}</span>
              <span v-else class="no-stream">-</span>
            </template>
          </el-table-column>
          <el-table-column label="断开原因" width="120">
            <template #default="{ row }">
              <span v-if="!row.online">{{ formatReason(row.reason) }}</span>
              <span v-else class="no-stream">-</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="120" fixed="right">
            <template #default="{ row }">
              <el-dropdown
                ref="dropdownRef"
                trigger="click"
                :disabled="!row.online"
                @command="(cmd) => handleCommand(row, cmd)"
              >
                <el-button size="small" class="operation-btn" :disabled="!row.online">
                  操作 <el-icon class="el-icon--right"><arrow-down /></el-icon>
                </el-button>
                <template #dropdown>
                  <div class="dropdown-actions">
                    <template v-if="row.streamOnline">
                      <button class="action-btn danger" @click="handleAction(row, 'stop')">停止</button>
                      <button class="action-btn warning" @click="handleAction(row, 'restart')">重启</button>
                    </template>
                    <template v-else>
                      <button class="action-btn success" @click="handleAction(row, 'start')">启动</button>
                    </template>
                    <div class="divider"></div>
                    <button class="action-btn default" @click="handleAction(row, 'config')">配置</button>
                  </div>
                </template>
              </el-dropdown>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 设备控制对话框 -->
    <DeviceControlDialog
      v-model="showDeviceConfig"
      :device="selectedDevice"
      @command-sent="handleCommandSent"
    />

    <!-- 批量控制对话框 -->
    <DeviceControlDialog
      v-model="showBatchControl"
      :devices="selectedDevicesObj"
      :batch-mode="true"
      @command-sent="handleCommandSent"
    />
  </el-dialog>
</template>

<script setup>
import { ref, computed, inject, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown, Search } from '@element-plus/icons-vue';
import axios from 'axios';
import DeviceControlDialog from './DeviceControlDialog.vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false }
});

const emit = defineEmits(['update:modelValue', 'close']);

const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const dialogVisible = ref(false);
const sensors = ref([]);
const selectedDeviceIds = ref([]);
const showDeviceConfig = ref(false);
const showBatchControl = ref(false);
const selectedDevice = ref(null);
const sendingCmd = ref(null);
const lastUpdateTime = ref(null);
const filterZone = ref('');
const searchQuery = ref('');
const dropdownRef = ref(null);
const batchDropdownRef = ref(null);
const tableRef = ref(null);

let pollInterval = null;
let isFetching = false;

// 区域列表
const zoneList = computed(() => {
  const zones = new Set(sensors.value.map(s => s.zone));
  return [...zones].sort();
});

// 过滤后的设备列表
const filteredSensors = computed(() => {
  let result = sensors.value;
  if (filterZone.value) {
    result = result.filter(s => s.zone === filterZone.value);
  }
  if (searchQuery.value) {
    const query = searchQuery.value.toLowerCase();
    result = result.filter(s => s.device_id.toLowerCase().includes(query));
  }
  return result;
});

// 统计卡片数据
const mqttOnlineCount = computed(() => sensors.value.filter(s => s.online).length);
const rtspOnlineCount = computed(() => sensors.value.filter(s => s.online && s.streamOnline).length);
const errorCount = computed(() => sensors.value.filter(s => !s.online || (s.online && !s.streamOnline)).length);

// 最后更新时间文本
const lastUpdateText = computed(() => {
  if (!lastUpdateTime.value) return '从未';
  return formatTime(lastUpdateTime.value);
});

// 格式化时间戳
function formatTime(timestamp) {
  if (!timestamp) return '-';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// 格式化断开原因
function formatReason(reason) {
  if (!reason) return '-';
  if (reason === 'disconnect') return '异常断开';
  if (reason === 'manual_disconnect') return '手动断开';
  return reason;
}

// 表格行样式
function tableRowClassName({ row }) {
  if (!row.online) return 'offline-row';
  if (row.online && !row.streamOnline) return 'warning-row';
  return '';
}

// 处理选择变化
function handleSelectionChange(selection) {
  selectedDeviceIds.value = selection.map(s => s.device_id);
}

// 检查行是否可选（只有在线设备可选择）
function checkSelectable(row) {
  return row.online;
}

// 选中的设备对象
const selectedDevicesObj = computed(() => {
  return sensors.value.filter(s => selectedDeviceIds.value.includes(s.device_id));
});

// 处理操作命令
function handleCommand(row, cmd) {
  if (cmd === 'config') {
    selectedDevice.value = row;
    showDeviceConfig.value = true;
  } else {
    sendCommand(row, cmd);
  }
}

// 点击下拉菜单按钮
function handleAction(row, cmd) {
  dropdownRef.value?.handleClose();
  handleCommand(row, cmd);
}

// 发送控制命令
async function sendCommand(row, cmd) {
  if (!row.online) return;

  sendingCmd.value = `${row.device_id}_${cmd}`;
  try {
    const res = await axios.post(
      `${apiPrefix}/camera-sensor/control`,
      {
        zone: row.zone,
        device_id: row.device_id,
        cmd
      },
      { timeout: 5000 }
    );

    if (res.data.success) {
      ElMessage.success(`命令已发送: ${cmd}`);
    } else {
      ElMessage.error(res.data.error || '命令发送失败');
    }
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '命令发送失败');
  } finally {
    sendingCmd.value = null;
  }
}

// 处理批量命令
function handleBatchCommand(cmd) {
  batchDropdownRef.value?.handleClose();
  if (cmd === 'config') {
    showBatchControl.value = true;
  } else {
    // 批量执行命令
    const devices = selectedDevicesObj.value;
    const results = [];
    const promises = devices.map(device => {
      return axios.post(
        `${apiPrefix}/camera-sensor/control`,
        {
          zone: device.zone,
          device_id: device.device_id,
          cmd
        },
        { timeout: 5000 }
      ).then(res => {
        results.push({ device_id: device.device_id, success: res.data.success });
      }).catch(e => {
        results.push({ device_id: device.device_id, success: false, error: e.message });
      });
    });

    Promise.all(promises).then(() => {
      const successCount = results.filter(r => r.success).length;
      const failCount = results.filter(r => !r.success).length;
      ElMessage.success(`批量${cmd}: 成功 ${successCount}, 失败 ${failCount}`);
      fetchData();
    }).catch(() => {
      ElMessage.error('批量命令执行失败');
    });
  }
}

// 命令发送成功回调
function handleCommandSent() {
  fetchData();
}

watch(() => props.modelValue, (val) => {
  dialogVisible.value = val;
});

watch(dialogVisible, (val) => {
  emit('update:modelValue', val);
  if (val) {
    fetchData();
    startPoll();
  } else {
    stopPoll();
  }
});

async function fetchData() {
  if (isFetching) return;
  isFetching = true;
  try {
    const res = await axios.get(`${apiPrefix}/camera-sensor/list`, {
      timeout: 5000
    });
    if (res.data.success) {
      const prevSelectedIds = [...selectedDeviceIds.value];
      sensors.value = res.data.data || [];
      lastUpdateTime.value = Date.now();

      // 同步选中状态：数据刷新后保持之前选中的设备被选中
      if (prevSelectedIds.length > 0) {
        nextTick(() => {
          if (tableRef.value) {
            tableRef.value.clearSelection();
            sensors.value.forEach(s => {
              if (prevSelectedIds.includes(s.device_id)) {
                tableRef.value.toggleRowSelection(s, true);
              }
            });
          }
          selectedDeviceIds.value = prevSelectedIds;
        });
      }
    }
  } catch (e) {
    console.error('Failed to fetch camera sensors:', e.message);
  } finally {
    isFetching = false;
  }
}

function startPoll() {
  stopPoll();
  pollInterval = setInterval(fetchData, 5000);
}

function stopPoll() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

function handleClose() {
  stopPoll();
  isFetching = false;
  selectedDeviceIds.value = [];
  selectedDevice.value = null;
  showDeviceConfig.value = false;
  showBatchControl.value = false;
  filterZone.value = '';
  searchQuery.value = '';
  if (tableRef.value) {
    tableRef.value.clearSelection();
  }
  emit('close');
}

onMounted(() => {
  if (dialogVisible.value) {
    fetchData();
    startPoll();
  }
});

onUnmounted(() => {
  stopPoll();
});
</script>

<style scoped lang="scss">
.camera-sensor-list {
  .stats-cards {
    display: flex;
    gap: 16px;
    margin-bottom: 16px;

    .stat-card {
      flex: 1;
      background: rgba(26, 31, 78, 0.6);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 8px;
      padding: 16px;
      text-align: center;

      .stat-label {
        font-size: 12px;
        color: #8b8fa3;
        margin-bottom: 8px;
      }

      .stat-value {
        font-size: 24px;
        font-weight: 600;
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;

        &.online {
          color: #00c853;
        }

        &.info {
          color: #00d4ff;
        }

        &.danger {
          color: #ff5252;
        }
      }

      .stat-dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;

        &.online {
          background: #00c853;
          box-shadow: 0 0 6px #00c853;
        }

        &.info {
          background: #00d4ff;
          box-shadow: 0 0 6px #00d4ff;
        }

        &.danger {
          background: #ff5252;
          box-shadow: 0 0 6px #ff5252;
        }
      }
    }
  }

  .list-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 16px;

    .header-left {
      display: flex;
      gap: 8px;
      align-items: center;
    }

    .header-right {
      .last-update {
        color: #8b8fa3;
        font-size: 14px;
      }
    }
  }

  .table-wrapper {
    overflow-x: auto;
  }

  .operation-btn {
    background: transparent;
    border: 1px solid #00d4ff;
    color: #00d4ff;

    &:hover:not(:disabled) {
      background: rgba(0, 212, 255, 0.1);
      color: #00d4ff;
    }

    &:disabled {
      border-color: #555;
      color: #555;
    }
  }

  .stream-name {
    color: #00d4ff;
    font-size: 12px;
  }

  .no-stream {
    color: #8b8fa3;
  }
}

:deep(.el-table__row.offline-row) {
  opacity: 0.6;
}

:deep(.el-table__row.warning-row) {
  background-color: rgba(255, 193, 7, 0.05);
}

:deep(.el-dropdown-menu) {
  background: #2a2f5a;
  border: 1px solid #3a3f7a;
  padding: 0;
  min-width: 100px;
}

.dropdown-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  min-width: 100px;

  .action-btn {
    width: 100%;
    padding: 6px 12px;
    border: none;
    border-radius: 4px;
    cursor: pointer;
    font-size: 13px;
    text-align: center;
    transition: opacity 0.2s;

    &:hover {
      opacity: 0.85;
    }

    &.danger {
      background: #ff5252;
      color: #fff;
    }

    &.warning {
      background: #ffc107;
      color: #000;
    }

    &.success {
      background: #00c853;
      color: #fff;
    }

    &.default {
      background: #3a3f7a;
      color: #fff;
    }
  }

  .divider {
    height: 1px;
    background: #3a3f7a;
    margin: 4px 0;
  }

  &.batch-dropdown {
    min-width: 100px;
  }
}
</style>
