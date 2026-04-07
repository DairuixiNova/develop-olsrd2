<template>
  <el-dialog
    v-model="visible"
    title="录像配置"
    width="600px"
    :close-on-click-modal="false"
    @close="handleClose"
  >
    <div class="config-form">
      <!-- 保存路径 -->
      <div class="form-item">
        <label class="form-label">保存路径</label>
        <el-input
          v-model="form.savePath"
          placeholder="例如: D:\recordings 或 /home/user/recordings"
          @blur="handleSavePathBlur"
        />
        <span class="form-hint">录像文件将保存在此路径的 /recordings 子目录下</span>
      </div>

      <!-- 保留天数 -->
      <div class="form-item">
        <label class="form-label">保留天数</label>
        <el-input-number
          v-model="form.retentionDays"
          :min="0"
          :max="365"
          :step="1"
                  />
        <span class="form-hint">0 表示永久保存，默认 15 天</span>
      </div>

      <!-- 分段时长 -->
      <div class="form-item">
        <div class="segment-row">
          <label class="form-label">分段时长</label>
          <div class="segment-display">
            <span class="segment-value">{{ mp4MaxSecond }} 秒</span>
          </div>
        </div>
        <span class="form-hint">
          <span class="hint-icon">注意：</span>
          分段时长由 ZLMediaKit 配置（mp4_max_second）控制，修改后需重启服务生效
        </span>
      </div>

      <!-- 磁盘空间阈值 -->
      <div class="form-item">
        <label class="form-label">空间预警阈值</label>
        <el-select v-model="diskSpaceGB" style="width: 150px">
          <el-option :value="1" label="1 GB" />
          <el-option :value="2" label="2 GB" />
          <el-option :value="5" label="5 GB" />
          <el-option :value="10" label="10 GB" />
          <el-option :value="20" label="20 GB" />
        </el-select>
        <span class="form-hint">可用空间低于此值时强制删除最旧录像</span>
      </div>

      <!-- 状态信息 -->
      <div class="status-section">
        <h4 class="section-title">录像状态</h4>

        <!-- 清理守护进程状态 -->
        <div class="status-item">
          <span class="status-label">清理守护进程</span>
          <span class="status-value" :class="{ active: status.daemon?.running }">
            {{ status.daemon?.running ? '运行中' : '未运行' }}
          </span>
        </div>

        <!-- 下次清理时间 -->
        <div class="status-item" v-if="status.daemon?.nextCleanup">
          <span class="status-label">下次清理时间</span>
          <span class="status-value">{{ formatTime(status.daemon.nextCleanup) }}</span>
        </div>

        <!-- 各摄像头录像状态 -->
        <div class="streams-status">
          <div
            v-for="stream in status.streams"
            :key="stream.streamId"
            class="stream-status-item"
          >
            <span class="stream-name">{{ stream.streamName }}</span>
            <span class="stream-recording" :class="{ recording: stream.recording }">
              {{ stream.recording ? '录制中' : '未录制' }}
            </span>
            <span v-if="stream.error" class="stream-error">{{ stream.error }}</span>
          </div>
        </div>

        <div v-if="status.streams?.length === 0" class="no-streams">
          暂无摄像头
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="handleClose">取消</el-button>
        <el-button type="primary" @click="handleSave" :loading="saving">
          保存配置
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, inject } from 'vue';
import axios from 'axios';
import { ElMessage } from 'element-plus';

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false
  }
});

const emit = defineEmits(['update:modelValue', 'close']);

const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const visible = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val)
});

const form = reactive({
  savePath: '',
  retentionDays: 15,
  segmentDuration: 600,
  diskSpaceThreshold: 1073741824
});

const status = ref({
  daemon: { running: false, nextCleanup: null },
  streams: []
});

const saving = ref(false);
const loading = ref(false);
const mp4MaxSecond = ref(300);

// 计算属性：分钟和秒互转（仅用于兼容旧数据）
const segmentMinutes = computed({
  get: () => Math.floor(form.segmentDuration / 60),
  set: (val) => { form.segmentDuration = val * 60; }
});

const diskSpaceGB = computed({
  get: () => Math.floor(form.diskSpaceThreshold / (1024 * 1024 * 1024)),
  set: (val) => { form.diskSpaceThreshold = val * 1024 * 1024 * 1024; }
});

async function fetchConfig() {
  try {
    loading.value = true;
    const res = await axios.get(`${apiPrefix}/recordings/config`);
    if (res.data.success) {
      const data = res.data.data;
      form.savePath = data.savePath || '';
      form.retentionDays = data.retentionDays;
      form.segmentDuration = data.segmentDuration;
      form.diskSpaceThreshold = data.diskSpaceThreshold;
      mp4MaxSecond.value = data.mp4MaxSecond || 300;
    }
  } catch (e) {
    ElMessage.error(`获取录像配置失败: ${e.message}`);
  } finally {
    loading.value = false;
  }
}

async function fetchStatus() {
  try {
    const res = await axios.get(`${apiPrefix}/recordings/status`);
    if (res.data.success) {
      status.value = res.data.data;
    }
  } catch (e) {
    console.error('获取录像状态失败:', e);
  }
}

function handleSavePathBlur() {
  // 确保路径格式正确（去除末尾的反斜杠/斜杠）
  if (form.savePath) {
    form.savePath = form.savePath.replace(/[\\/]+$/, '');
  }
}

async function handleSave() {
  if (!form.savePath) {
    ElMessage.warning('请先配置保存路径');
    return;
  }

  try {
    saving.value = true;
    const res = await axios.put(`${apiPrefix}/recordings/config`, {
      savePath: form.savePath,
      retentionDays: form.retentionDays,
      segmentDuration: form.segmentDuration,
      diskSpaceThreshold: form.diskSpaceThreshold
    });

    if (res.data.success) {
      ElMessage.success('录像配置已保存');
      if (res.data.warning) {
        ElMessage.warning(res.data.warning);
      }
      emit('close');
    } else {
      ElMessage.error(res.data.error || '保存失败');
    }
  } catch (e) {
    ElMessage.error(`保存配置失败: ${e.message}`);
  } finally {
    saving.value = false;
  }
}

function handleClose() {
  visible.value = false;
}

function formatTime(isoString) {
  if (!isoString) return '-';
  const date = new Date(isoString);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

watch(visible, (val) => {
  if (val) {
    fetchConfig();
    fetchStatus();
  }
});
</script>

<style scoped lang="scss">
.config-form {
  padding: 0 10px;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 20px;
}

.segment-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.form-label {
  font-size: 14px;
  font-weight: 500;
  color: #fff;
}

.form-hint {
  font-size: 12px;
  color: #8b8fa3;

  .hint-icon {
    color: #ff9800;
  }
}

.segment-display {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-width: 0;
}

.segment-value {
  font-size: 14px;
  font-weight: 500;
  color: #fff;
  padding: 4px 16px;
  border: 1px solid #3a3f5c;
  border-radius: 4px;
  min-width: 80px;
  text-align: center;
}

.inline-hint {
  display: block;
  margin-top: 0;
}

.warning-text {
  color: #ff9800;
}

.status-section {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid #2a2f5a;
}

.section-title {
  font-size: 14px;
  font-weight: 500;
  color: #fff;
  margin-bottom: 12px;
}

.status-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid rgba(42, 47, 90, 0.5);
}

.status-label {
  font-size: 13px;
  color: #8b8fa3;
}

.status-value {
  font-size: 13px;
  color: #fff;

  &.active {
    color: #00c853;
  }
}

.streams-status {
  margin-top: 12px;
}

.stream-status-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
}

.stream-name {
  flex: 1;
  font-size: 13px;
  color: #fff;
}

.stream-recording {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 4px;
  background: #2a2f5a;
  color: #8b8fa3;

  &.recording {
    background: rgba(0, 200, 83, 0.2);
    color: #00c853;
  }
}

.stream-error {
  font-size: 11px;
  color: #ff5252;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.no-streams {
  text-align: center;
  color: #8b8fa3;
  font-size: 13px;
  padding: 16px 0;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
