<template>
  <el-dialog
    :model-value="modelValue"
    :title="stream ? `录制文件 · ${stream.name || stream.streamId}` : '录制文件'"
    width="720px"
    destroy-on-close
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="rf-body">
      <!-- 加载/错误/空态 -->
      <div v-if="loading" class="rf-state">正在加载录制文件列表…</div>
      <div v-else-if="error" class="rf-state rf-error">
        {{ error }}
        <el-button size="small" text type="primary" @click="load">重试</el-button>
      </div>
      <div v-else-if="!files.length" class="rf-state">
        该流还没有录制文件。点击直播卡片上的「录制」开始录制，停止后文件会出现在这里。
      </div>

      <!-- 列表 -->
      <template v-else>
        <el-table :data="files" class="rf-table" @row-click="play">
          <el-table-column label="文件名" min-width="200" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="rf-name">🎞 {{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column label="大小" width="100">
            <template #default="{ row }">{{ fmtSize(row.size) }}</template>
          </el-table-column>
          <el-table-column label="修改时间" width="170">
            <template #default="{ row }">{{ row.modifiedAt ? fmtTime(row.modifiedAt) : '—' }}</template>
          </el-table-column>
          <el-table-column label="操作" width="150" fixed="right">
            <template #default="{ row }">
              <el-button size="small" text type="primary" @click.stop="play(row)">播放</el-button>
              <el-button size="small" text @click.stop="download(row)">下载</el-button>
            </template>
          </el-table-column>
        </el-table>

        <!-- 内嵌播放 -->
        <div v-if="playingFile" class="rf-player">
          <div class="rf-player-head">
            <span class="rf-player-name" :title="playingFile.name">{{ playingFile.name }}</span>
            <el-button size="small" text @click="playingFile = null">收起</el-button>
          </div>
          <video
            :key="playingFile.path"
            class="rf-video"
            :src="playingUrl"
            controls
            autoplay
            playsinline
          ></video>
        </div>
      </template>
    </div>

    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { api } from './api';
import { formatSize, formatTime } from './format';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  stream: { type: Object, default: null },
});
defineEmits(['update:modelValue']);

const files = ref([]);
const loading = ref(false);
const error = ref('');
const playingFile = ref(null);

const streamId = computed(() => props.stream?.streamId || null);
const playingUrl = computed(() =>
  playingFile.value && streamId.value
    ? api.liveRecordFileUrl(streamId.value, playingFile.value.path)
    : '');

watch(() => props.modelValue, (v) => {
  if (v) {
    files.value = [];
    error.value = '';
    playingFile.value = null;
    load();
  }
});

async function load() {
  if (!streamId.value) return;
  loading.value = true;
  error.value = '';
  try {
    const d = await api.liveRecordFiles(streamId.value);
    files.value = d.files || [];
  } catch (e) {
    error.value = e.response?.data?.error || e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

function play(row) {
  playingFile.value = row;
}

function download(row) {
  const a = document.createElement('a');
  a.href = api.liveRecordFileUrl(streamId.value, row.path);
  a.download = row.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const fmtSize = (b) => formatSize(b);
const fmtTime = (ms) => formatTime(ms);
</script>

<style scoped lang="scss">
.rf-body {
  min-height: 180px;
}

.rf-state {
  padding: 36px 16px;
  text-align: center;
  color: var(--fc-muted, #8b8fa3);
  font-size: 13px;
  line-height: 1.8;

  &.rf-error {
    color: #ff8a8a;
  }
}

.rf-name {
  color: var(--fc-text, #e6e6e6);
}

.rf-player {
  margin-top: 14px;
  border: 1px solid var(--fc-border, #2a2f5a);
  border-radius: 8px;
  overflow: hidden;

  .rf-player-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    background: var(--fc-card, #1a1f4e);

    .rf-player-name {
      font-size: 12px;
      color: var(--fc-muted, #8b8fa3);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-right: 12px;
    }
  }

  .rf-video {
    width: 100%;
    max-height: 46vh;
    background: #000;
    display: block;
  }
}
</style>
