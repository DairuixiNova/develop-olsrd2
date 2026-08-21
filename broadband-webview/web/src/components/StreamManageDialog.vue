<template>
  <el-dialog
    v-model="dialogVisible"
    title="设备登记"
    width="700px"
    :close-on-click-modal="true"
    @close="handleClose"
  >
    <div class="stream-list">
      <div class="list-header">
        <el-button type="primary" @click="openAddDialog">
          添加登记
        </el-button>
        <span class="list-tip">设备 MQTT 上线会自动登记（cam_&lt;设备ID&gt;）；此处用于手动补充</span>
      </div>
      <el-table
        :data="streams"
        stripe
        style="width: 100%"
        :row-class-name="tableRowClassName"
      >
        <el-table-column prop="id" label="推流ID" min-width="140" />
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column prop="host" label="设备IP" width="140" />
        <el-table-column label="推流状态" width="100">
          <template #default="{ row }">
            <span class="status-indicator" :class="row.online ? 'online' : 'offline'"></span>
            {{ row.online ? '在线' : '离线' }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button
              type="danger"
              size="small"
              @click="deleteStream(row)"
            >
              删除
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="streams.length === 0" class="empty-state">
        <p>暂无登记设备（设备上线后自动登记）</p>
      </div>
    </div>

    <!-- 添加登记弹窗 -->
    <el-dialog
      v-model="addDialogVisible"
      title="添加登记"
      width="500px"
      append-to-body
      :close-on-click-modal="true"
    >
      <el-form :model="streamForm" label-width="80px">
        <el-form-item label="推流ID">
          <el-input v-model="streamForm.id" placeholder="如：cam_28751（需与设备推流一致）" />
        </el-form-item>
        <el-form-item label="名称">
          <el-input v-model="streamForm.name" placeholder="如：大门摄像头" />
        </el-form-item>
        <el-form-item label="设备IP">
          <el-input v-model="streamForm.host" placeholder="可选，如：192.168.1.100" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="addStream" :loading="submitting">
          添加
        </el-button>
      </template>
    </el-dialog>
  </el-dialog>
</template>

<script setup>
import { ref, inject, onMounted, onUnmounted, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import axios from 'axios';

const props = defineProps({
  modelValue: { type: Boolean, default: false }
});

const emit = defineEmits(['update:modelValue', 'close']);

const setError = inject('setError');
const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const dialogVisible = ref(false);
const addDialogVisible = ref(false);
const streams = ref([]);
const submitting = ref(false);
let pollInterval = null;
let isFetching = false;

watch(() => props.modelValue, (val) => {
  dialogVisible.value = val;
});

watch(dialogVisible, (val) => {
  emit('update:modelValue', val);
  if (val) {
    fetchStreams();
    startPoll();
  } else {
    stopPoll();
  }
});

const streamForm = ref({
  id: '',
  name: '',
  host: ''
});

function openAddDialog() {
  streamForm.value = { id: '', name: '', host: '' };
  addDialogVisible.value = true;
}

async function fetchStreams() {
  if (isFetching) return;
  isFetching = true;
  try {
    const res = await axios.get(`${apiPrefix}/stream`);
    if (res.data.success) {
      streams.value = res.data.data;
    } else {
      setError({ title: '获取登记列表失败', message: res.data.error || '未知错误' });
    }
  } catch (e) {
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '获取登记列表失败', message: errMsg });
  } finally {
    isFetching = false;
  }
}

async function addStream() {
  if (!streamForm.value.id) {
    ElMessage.warning('请填写推流ID（如 cam_28751）');
    return;
  }

  try {
    submitting.value = true;
    const res = await axios.post(`${apiPrefix}/stream`, streamForm.value);
    if (res.data.success) {
      ElMessage.success('添加成功');
      addDialogVisible.value = false;
      fetchStreams();
    } else {
      setError({ title: '添加登记失败', message: res.data.error || '未知错误' });
    }
  } catch (e) {
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '添加登记失败', message: errMsg });
  } finally {
    submitting.value = false;
  }
}

async function deleteStream(stream) {
  try {
    await ElMessageBox.confirm(
      `确定要删除登记 "${stream.name || stream.id}" 吗？`,
      '删除确认',
      { type: 'warning' }
    );
    const res = await axios.delete(`${apiPrefix}/stream/${stream.id}`);
    if (res.data.success) {
      ElMessage.success('已删除');
      fetchStreams();
    }
  } catch (e) {
    if (e !== 'cancel') {
      const errMsg = e.response?.data?.error || e.message;
      setError({ title: '删除失败', message: errMsg });
    }
  }
}

function tableRowClassName({ row }) {
  return row.online ? '' : 'offline-row';
}

function startPoll() {
  stopPoll();
  pollInterval = setInterval(fetchStreams, 5000);
}

function stopPoll() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

function handleClose() {
  addDialogVisible.value = false;
  emit('close');
}

onMounted(() => {
  if (dialogVisible.value) {
    fetchStreams();
    startPoll();
  }
});

onUnmounted(() => {
  stopPoll();
});
</script>

<style scoped lang="scss">
.stream-list {
  .list-header {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 16px;
  }

  .list-tip {
    color: #8b8fa3;
    font-size: 12px;
  }
}

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: #8b8fa3;
}

.status-indicator {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 8px;

  &.online {
    background: #00c853;
    box-shadow: 0 0 8px #00c853;
  }

  &.offline {
    background: #ff5252;
    box-shadow: 0 0 8px #ff5252;
  }
}

:deep(.el-table__row.offline-row) {
  opacity: 0.6;
}
</style>
