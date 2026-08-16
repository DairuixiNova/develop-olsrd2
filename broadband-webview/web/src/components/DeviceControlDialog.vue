<template>
  <el-dialog
    v-model="dialogVisible"
    :title="batchMode ? '批量控制' : '设备控制'"
    width="600px"
    :close-on-click-modal="true"
    @close="handleClose"
  >
    <div class="device-control-dialog">
      <!-- 设备信息头部 -->
      <div class="device-header">
        <!-- 单设备模式：设备信息和状态标签同行显示 -->
        <template v-if="!batchMode && device">
          <div class="device-info-row">
            <div class="device-basic">
              <span class="device-id">{{ device.device_id }}</span>
              <span class="device-zone">{{ device.zone }}</span>
            </div>
            <div class="device-status">
              <el-tag :type="device.online ? 'success' : 'danger'" size="small" disable-transitions>
                MQTT {{ device.online ? '在线' : '离线' }}
              </el-tag>
              <el-tag
                v-if="device.online"
                :type="device.streamOnline ? 'success' : 'danger'"
                size="small"
                disable-transitions
              >
                推流 {{ device.streamOnline ? '在线' : '离线' }}
              </el-tag>
              <el-tag v-else type="danger" size="small" disable-transitions>
                推流离线
              </el-tag>
            </div>
          </div>
          <div class="device-detail">
            <span>IP: {{ device.ip }}</span>
          </div>
        </template>

        <!-- 批量模式：设备列表 -->
        <template v-else-if="batchMode">
          <div class="info-item">
            <span class="label">已选设备:</span>
            <span class="value">{{ devices.length }} 台</span>
          </div>
          <div class="device-list">
            <div
              v-for="d in devices.slice(0, 5)"
              :key="d.device_id"
              class="device-tag"
            >
              <span class="device-zone">{{ d.zone }}</span>
              <span class="device-id">{{ d.device_id }}</span>
            </div>
            <div v-if="devices.length > 5" class="device-tag more">
              还有 {{ devices.length - 5 }} 台
            </div>
          </div>
        </template>
      </div>

      <!-- 内联警告（仅单设备模式） -->
      <div v-if="!batchMode && device && device.online && !device.streamOnline" class="inline-warning">
        视频流异常，可尝试发送启动命令
      </div>

      <!-- 当前配置（仅单设备模式） -->
      <div v-if="!batchMode" class="current-config">
        <div class="section-header">
          <span class="section-title">当前配置</span>
          <button
            class="refresh-btn"
            :disabled="sendingCmd !== null"
            @click="refreshStatus"
          >
            {{ sendingCmd !== null ? '加载中...' : '刷新状态' }}
          </button>
        </div>
        <div class="config-display">
          <template v-if="deviceConfig && deviceConfig.config">
            <span><span class="label">分辨率:</span> <span class="value">{{ deviceConfig.config.width }}x{{ deviceConfig.config.height }}</span></span>
            <span><span class="label">码率:</span> <span class="value">{{ deviceConfig.config.bitrate }}</span> kbps</span>
            <span><span class="label">编码:</span> <span class="value">{{ deviceConfig.config.encode || '-' }}</span></span>
            <span><span class="label">GOP:</span> <span class="value">{{ deviceConfig.config.gop || '-' }}</span></span>
            <span><span class="label">FPS:</span> <span class="value">{{ deviceConfig.config.fps || '-' }}</span></span>
          </template>
          <template v-else>
            <span class="no-config">未获取到配置</span>
          </template>
        </div>
      </div>

      <!-- 配置修改表单 -->
      <div class="config-form">
        <div class="section-title">修改配置</div>
        <el-form :model="configForm" label-width="100px" :disabled="!canSendCommand">
          <el-form-item label="分辨率">
            <!-- R1：设备端 VI/ISP 输出尺寸固定（RV1106 传感器模式 1920x1080），
                 在线改分辨率会破坏编码管线（板端实测），当前仅显示、不允许修改 -->
            <div class="resolution-readonly">
              <el-select v-model="configForm.resolution" style="width: 200px" disabled>
                <el-option :value="'2304x1296'" label="2304x1296 (4MP)" />
                <el-option :value="'1920x1080'" label="1920x1080 (FHD)" />
                <el-option :value="'1280x720'" label="1280x720 (HD)" />
                <el-option :value="'640x480'" label="640x480 (VGA)" />
                <el-option :value="'640x360'" label="640x360" />
              </el-select>
              <span class="fps-hint">设备端 ISP 输出固定，分辨率暂不支持在线修改</span>
            </div>
          </el-form-item>
          <el-form-item label="码率(kbps)">
            <el-input-number
              v-model="configForm.bitrate"
              :min="256"
              :max="8192"
              :step="256"
            />
          </el-form-item>
          <el-form-item label="编码">
            <!-- R1：H265 切换板端实测失败（VENC 重建后 VI→VENC 重绑被 MPP 拒绝，
                 重建会瘫痪编码管线），当前固定 H264，仅显示不允许修改 -->
            <div class="resolution-readonly">
              <el-select v-model="configForm.encode" placeholder="编码格式" disabled>
                <el-option value="H264" label="H264" />
                <el-option value="H265" label="H265（实验性，暂不支持）" />
              </el-select>
              <span class="fps-hint">设备端暂固定 H264（H265 切换板端验证未通过）</span>
            </div>
          </el-form-item>
          <el-form-item label="GOP(I帧间隔)">
            <el-input-number
              v-model="configForm.gop"
              :min="1"
              :max="120"
            />
          </el-form-item>
          <el-form-item label="FPS">
            <!-- R1：设备端帧率由传感器固定（30fps），SDK 无 VI 帧率调节接口，
                 仅显示当前值、不允许修改，避免"假成功" -->
            <div class="fps-readonly">
              <el-input-number
                v-model="configForm.fps"
                :min="1"
                :max="30"
                disabled
              />
              <span class="fps-hint">设备端由传感器固定 30fps，暂不支持修改</span>
            </div>
          </el-form-item>
        </el-form>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <button
          class="action-btn primary"
          :class="{ loading: sendingCmd === 'reconfig' }"
          :disabled="!canSendCommand || sendingCmd === 'reconfig'"
          @click="applyConfig"
        >
          <span v-if="sendingCmd === 'reconfig'">应用中...</span>
          <span v-else>应用修改</span>
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch, inject } from 'vue';
import { ElMessage } from 'element-plus';
import axios from 'axios';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  device: { type: Object, default: null },
  devices: { type: Array, default: () => [] },
  batchMode: { type: Boolean, default: false }
});

const emit = defineEmits(['update:modelValue', 'command-sent']);

const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const dialogVisible = ref(false);
const deviceConfig = ref(null);
const sendingCmd = ref(null);
const configForm = ref({
  resolution: '1920x1080',
  bitrate: 2048,
  encode: 'H264',
  gop: 60,
  fps: 30
});

// 解析分辨率字符串为宽高
function parseResolution(res) {
  const [width, height] = res.split('x').map(Number);
  return { width, height };
}

// MQTT连接状态（简化处理，实际应从API获取）
const mqttConnected = computed(() => {
  // 这里假设设备在线就意味着MQTT连接正常
  if (props.batchMode) {
    return props.devices.length > 0 && props.devices.some(d => d.online);
  }
  return props.device?.online ?? false;
});

// 是否可以发送命令
const canSendCommand = computed(() => {
  if (props.batchMode) {
    return props.devices.length > 0 && props.devices.some(d => d.online);
  }
  return props.device?.online ?? false;
});

// 加载设备配置
async function loadDeviceConfig(deviceId) {
  sendingCmd.value = 'loading';
  try {
    const res = await axios.get(`${apiPrefix}/camera-sensor/config/${deviceId}`, {
      timeout: 5000
    });
    if (res.data.success && res.data.data) {
      deviceConfig.value = res.data.data;
      // 更新表单默认值
      if (res.data.data.config) {
        const w = res.data.data.config.width || 1920;
        const h = res.data.data.config.height || 1080;
        configForm.value.resolution = `${w}x${h}`;
        configForm.value.bitrate = res.data.data.config.bitrate || 2048;
        configForm.value.encode = res.data.data.config.encode || 'H264';
        configForm.value.gop = res.data.data.config.gop || 60;
        configForm.value.fps = res.data.data.config.fps || 30;
      }
    } else {
      deviceConfig.value = null;
    }
  } catch (e) {
    console.error('Failed to load device config:', e.message);
    deviceConfig.value = null;
  } finally {
    sendingCmd.value = null;
  }
}

// 发送快捷命令
async function sendQuickCommand(cmd) {
  if (props.batchMode) {
    await sendBatchCommand(cmd);
  } else {
    await sendSingleCommand(cmd);
  }
}

// 发送单设备命令
async function sendSingleCommand(cmd) {
  if (!props.device) return;

  sendingCmd.value = cmd;
  try {
    const res = await axios.post(
      `${apiPrefix}/camera-sensor/control`,
      {
        zone: props.device.zone,
        device_id: props.device.device_id,
        cmd
      },
      { timeout: 5000 }
    );

    if (res.data.success) {
      ElMessage.success(`命令已发送: ${cmd}`);
      emit('command-sent');
      // 如果是 status 命令，刷新配置
      if (cmd === 'status') {
        await loadDeviceConfig(props.device.device_id);
      }
    } else {
      ElMessage.error(res.data.error || '命令发送失败');
    }
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '命令发送失败');
  } finally {
    sendingCmd.value = null;
  }
}

// 发送批量命令
async function sendBatchCommand(cmd) {
  if (props.devices.length === 0) return;

  sendingCmd.value = cmd;
  const results = [];
  const promises = props.devices.map(device => {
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

  try {
    await Promise.all(promises);
    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;
    ElMessage.success(`批量${cmd}: 成功 ${successCount}, 失败 ${failCount}`);
    emit('command-sent');
  } catch (e) {
    ElMessage.error('批量命令执行失败');
  } finally {
    sendingCmd.value = null;
  }
}

// 刷新状态
async function refreshStatus() {
  if (props.batchMode) {
    // 批量模式：向所有选中设备发送 status 命令
    await sendBatchCommand('status');
  } else {
    await sendSingleCommand('status');
  }
}

// 应用配置修改
async function applyConfig() {
  if (props.batchMode) {
    await sendBatchReconfig();
  } else {
    await sendSingleReconfig();
  }
}

// 发送单设备 reconfig
async function sendSingleReconfig() {
  if (!props.device) return;

  sendingCmd.value = 'reconfig';
  const { width, height } = parseResolution(configForm.value.resolution);
  try {
    const res = await axios.post(
      `${apiPrefix}/camera-sensor/control`,
      {
        zone: props.device.zone,
        device_id: props.device.device_id,
        cmd: 'reconfig',
        params: {
          width,
          height,
          bitrate: configForm.value.bitrate,
          encode: configForm.value.encode,
          gop: configForm.value.gop,
          fps: configForm.value.fps
        }
      },
      { timeout: 5000 }
    );

    if (res.data.success) {
      ElMessage.success('配置已应用');
      emit('command-sent');
      // 延迟后刷新状态
      setTimeout(() => {
        loadDeviceConfig(props.device.device_id);
      }, 2000);
    } else {
      ElMessage.error(res.data.error || '配置应用失败');
    }
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '配置应用失败');
  } finally {
    sendingCmd.value = null;
  }
}

// 发送批量 reconfig
async function sendBatchReconfig() {
  if (props.devices.length === 0) return;

  sendingCmd.value = 'reconfig';
  const { width, height } = parseResolution(configForm.value.resolution);
  const results = [];
  const promises = props.devices.map(device => {
    return axios.post(
      `${apiPrefix}/camera-sensor/control`,
      {
        zone: device.zone,
        device_id: device.device_id,
        cmd: 'reconfig',
        params: {
          width,
          height,
          bitrate: configForm.value.bitrate,
          encode: configForm.value.encode,
          gop: configForm.value.gop,
          fps: configForm.value.fps
        }
      },
      { timeout: 5000 }
    ).then(res => {
      results.push({ device_id: device.device_id, success: res.data.success });
    }).catch(e => {
      results.push({ device_id: device.device_id, success: false, error: e.message });
    });
  });

  try {
    await Promise.all(promises);
    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;
    ElMessage.success(`批量配置: 成功 ${successCount}, 失败 ${failCount}`);
    emit('command-sent');
  } catch (e) {
    ElMessage.error('批量配置失败');
  } finally {
    sendingCmd.value = null;
  }
}

function handleClose() {
  deviceConfig.value = null;
  emit('update:modelValue', false);
}

watch(() => props.modelValue, async (val) => {
  dialogVisible.value = val;
  if (val) {
    // 打开时清空旧配置并立即加载新配置
    deviceConfig.value = null;
    if (props.batchMode && props.devices.length > 0) {
      await loadDeviceConfig(props.devices[0].device_id);
    } else if (props.device?.device_id) {
      await loadDeviceConfig(props.device.device_id);
    }
  }
});

watch(dialogVisible, (val) => {
  emit('update:modelValue', val);
});
</script>

<style scoped lang="scss">
.device-control-dialog {
  .device-header {
    margin-bottom: 12px;

    .device-info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;

      .device-basic {
        display: flex;
        align-items: center;
        gap: 12px;

        .device-id {
          color: #00d4ff;
          font-size: 16px;
          font-weight: 600;
        }

        .device-zone {
          color: #ffc107;
          font-size: 13px;
          background: rgba(255, 193, 7, 0.1);
          padding: 2px 8px;
          border-radius: 4px;
        }
      }

      .device-status {
        display: flex;
        gap: 8px;
      }
    }

    .device-detail {
      color: #8b8fa3;
      font-size: 13px;
    }

    .info-item {
      margin-bottom: 8px;

      .label {
        color: #8b8fa3;
        margin-right: 8px;
      }

      .value {
        color: #ffffff;
      }
    }

    .device-list {
      margin-top: 8px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;

      .device-tag {
        display: flex;
        align-items: center;
        gap: 8px;
        background: #2a2f5a;
        border-radius: 4px;
        padding: 4px 10px;
        font-size: 12px;

        .device-zone {
          color: #ffc107;
          background: rgba(255, 193, 7, 0.1);
          padding: 2px 8px;
          border-radius: 4px;
          font-size: 12px;
        }

        .device-id {
          color: #00d4ff;
          font-size: 13px;
          font-weight: 500;
        }

        &.more {
          color: #8b8fa3;
          background: transparent;
          border: 1px dashed #3a3f7a;
        }
      }
    }
  }

  .inline-warning {
    background: rgba(0, 212, 255, 0.1);
    border-left: 3px solid #00d4ff;
    padding: 8px 12px;
    color: #00d4ff;
    font-size: 13px;
    margin-bottom: 12px;
    border-radius: 0 4px 4px 0;
  }

  .current-config {
    background: rgba(26, 31, 78, 0.5);
    border: 1px solid #2a2f5a;
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 16px;

    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;

      .section-title {
        font-size: 14px;
        font-weight: 600;
        color: #ffffff;
      }

      .refresh-btn {
        background: transparent;
        border: 1px solid #00d4ff;
        color: #00d4ff;
        padding: 4px 12px;
        border-radius: 4px;
        font-size: 12px;
        cursor: pointer;
        transition: all 0.2s;

        &:hover:not(:disabled) {
          background: rgba(0, 212, 255, 0.1);
        }

        &:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }
      }
    }

    .config-display {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      font-size: 13px;

      .label {
        color: #8b8fa3;
      }

      .value {
        color: #ffffff;
      }

      .no-config {
        color: #8b8fa3;
      }
    }
  }

  .quick-commands {
    display: flex;
    gap: 8px;
    margin-bottom: 16px;
    padding-bottom: 16px;
    border-bottom: 1px solid #1a1f4e;
  }

  .config-form {
    .section-title {
      font-size: 14px;
      font-weight: 600;
      color: #ffffff;
      margin-bottom: 12px;
    }

    .el-form-item {
      margin-bottom: 16px;
    }

    .fps-readonly,
    .resolution-readonly {
      display: inline-flex;
      align-items: center;
      gap: 8px;

      .fps-hint {
        font-size: 12px;
        color: #8a93c9;
      }
    }
  }
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  align-items: center;
}

.action-btn {
  padding: 6px 16px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  transition: opacity 0.2s;

  &:hover:not(:disabled) {
    opacity: 0.85;
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  &.success {
    background: #00c853;
    color: #fff;
  }

  &.danger {
    background: #ff5252;
    color: #fff;
  }

  &.warning {
    background: #ffc107;
    color: #000;
  }

  &.default {
    background: #3a3f7a;
    color: #fff;
  }

  &.primary {
    background: transparent;
    border: 1px solid #00d4ff;
    color: #00d4ff;

    &:hover:not(:disabled) {
      background: rgba(0, 212, 255, 0.1);
    }
  }
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
</style>
