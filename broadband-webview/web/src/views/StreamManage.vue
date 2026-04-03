<template>
  <div class="stream-manage">
    <!-- 顶部导航 -->
    <header class="page-header">
      <div class="header-left">
        <el-button @click="$router.push('/')" text>
          <span>&larr; 返回大屏</span>
        </el-button>
        <h1 class="title">流媒体管理</h1>
      </div>
      <el-button type="primary" @click="showAddDialog = true">
        添加摄像头
      </el-button>
    </header>

    <!-- 摄像头列表 -->
    <div class="stream-list">
      <el-table
        :data="streams"
        stripe
        style="width: 100%"
        :row-class-name="tableRowClassName"
      >
        <el-table-column prop="name" label="名称" min-width="120" />
        <el-table-column prop="host" label="IP地址" width="150" />
        <el-table-column prop="port" label="端口" width="100" />
        <el-table-column prop="path" label="路径" min-width="120" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <span class="status-indicator" :class="row.online ? 'online' : 'offline'"></span>
            {{ row.online ? '在线' : '离线' }}
          </template>
        </el-table-column>
        <el-table-column label="观看人数" width="100">
          <template #default="{ row }">
            {{ row.readerCount || 0 }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="260" fixed="right">
          <template #default="{ row }">
            <el-button
              type="info"
              size="small"
              :icon="Refresh"
              :loading="row.refreshing"
              :disabled="row.online || row.refreshing"
              @click="refreshStream(row)"
            >
              刷新
            </el-button>
            <el-button
              :type="row.enabled ? 'warning' : 'success'"
              size="small"
              @click="toggleStream(row)"
            >
              {{ row.enabled ? '停用' : '启用' }}
            </el-button>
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
        <p>暂无摄像头配置</p>
      </div>
    </div>

    <!-- 添加摄像头弹窗 -->
    <el-dialog
      v-model="showAddDialog"
      title="添加摄像头"
      width="500px"
    >
      <el-form :model="streamForm" label-width="80px">
        <el-form-item label="名称">
          <el-input v-model="streamForm.name" placeholder="如：大门摄像头" />
        </el-form-item>
        <el-form-item label="IP地址">
          <el-input v-model="streamForm.host" placeholder="如：192.168.1.100" />
        </el-form-item>
        <el-form-item label="端口">
          <el-input-number v-model="streamForm.port" :min="1" :max="65535" />
          <span class="form-tip">RTSP端口，默认554</span>
        </el-form-item>
        <el-form-item label="路径">
          <el-input v-model="streamForm.path" placeholder="如：/stream" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showAddDialog = false">取消</el-button>
        <el-button type="primary" @click="addStream" :loading="submitting">
          添加
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, inject, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Refresh } from '@element-plus/icons-vue';
import axios from 'axios';

const setError = inject('setError');
const apiBase = inject('apiBase', { broadband: '/api' });
const apiPrefix = apiBase.broadband;

const streams = ref([]);
const showAddDialog = ref(false);
const submitting = ref(false);
let pollInterval = null;

const streamForm = ref({
  name: '',
  host: '',
  port: 554,
  path: '/stream'
});

async function fetchStreams() {
  try {
    const res = await axios.get(`${apiPrefix}/stream`);
    if (res.data.success) {
      streams.value = res.data.data.map(s => ({ ...s, refreshing: false }));
    } else {
      setError({ title: '获取摄像头列表失败', message: res.data.error || '未知错误' });
    }
  } catch (e) {
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '获取摄像头列表失败', message: errMsg });
  }
}

async function addStream() {
  if (!streamForm.value.name || !streamForm.value.host) {
    ElMessage.warning('请填写名称和IP地址');
    return;
  }

  try {
    submitting.value = true;
    const res = await axios.post(`${apiPrefix}/stream`, streamForm.value);
    if (res.data.success) {
      ElMessage.success('添加成功');
      showAddDialog.value = false;
      streamForm.value = { name: '', host: '', port: 554, path: '/stream' };
      fetchStreams();
    } else {
      setError({ title: '添加摄像头失败', message: res.data.error || '未知错误' });
    }
  } catch (e) {
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '添加摄像头失败', message: errMsg });
  } finally {
    submitting.value = false;
  }
}

async function toggleStream(stream) {
  try {
    const res = await axios.put(`${apiPrefix}/stream/${stream.id}`, {
      enabled: !stream.enabled
    });
    if (res.data.success) {
      ElMessage.success(stream.enabled ? '已停用' : '已启用');
    } else {
      setError({ title: '操作失败', message: res.data.error || '流启动失败，请检查摄像头连接' });
    }
    // 操作后始终刷新数据，确保状态同步
    fetchStreams();
  } catch (e) {
    const errMsg = e.response?.data?.error || e.message;
    setError({ title: '操作失败', message: errMsg });
    fetchStreams();
  }
}

async function deleteStream(stream) {
  try {
    await ElMessageBox.confirm(
      `确定要删除摄像头 "${stream.name}" 吗？`,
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

async function refreshStream(stream) {
  if (stream.online || stream.refreshing) return;

  try {
    stream.refreshing = true;
    const res = await axios.post(`${apiPrefix}/stream/${stream.id}/start`);
    if (res.data.success) {
      ElMessage.success(`"${stream.name}" 刷新成功`);
    } else {
      ElMessage.error(res.data.error || '刷新失败');
    }
  } catch (e) {
    ElMessage.error(`刷新失败: ${e.message}`);
  } finally {
    stream.refreshing = false;
    fetchStreams();
  }
}

function tableRowClassName({ row }) {
  return row.online ? '' : 'offline-row';
}

onMounted(() => {
  fetchStreams();
  // 每 10 秒轮询更新状态
  pollInterval = setInterval(fetchStreams, 10000);
});

onUnmounted(() => {
  if (pollInterval) clearInterval(pollInterval);
});
</script>

<style scoped lang="scss">
.stream-manage {
  min-height: 100vh;
  padding: 20px;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  background: #14183e;
  border-radius: 12px;
  margin-bottom: 24px;

  .header-left {
    display: flex;
    align-items: center;
    gap: 20px;
  }

  .title {
    font-size: 20px;
    font-weight: 600;
    color: #fff;
  }
}

.stream-list {
  background: #14183e;
  border-radius: 12px;
  padding: 20px;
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

.form-tip {
  margin-left: 12px;
  color: #8b8fa3;
  font-size: 12px;
}

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: #8b8fa3;
}

:deep(.el-table) {
  --el-table-bg-color: transparent;
  --el-table-tr-bg-color: transparent;
  --el-table-header-bg-color: #1a1f4e;
  --el-table-row-hover-bg-color: rgba(0, 212, 255, 0.05);
  color: #fff;
}

:deep(.offline-row) {
  opacity: 0.6;
}
</style>
