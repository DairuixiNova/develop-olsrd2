<template>
  <el-dialog
    :model-value="modelValue"
    width="900px"
    destroy-on-close
    append-to-body
    class="rf-dialog"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="rf-title">{{ stream ? `录制文件 · ${stream.name || stream.streamId}` : '录制文件' }}</div>
    </template>

    <div class="rf-body">
      <!-- 加载/错误/空态 -->
      <div v-if="loading" class="rf-state">正在加载录制文件列表…</div>
      <div v-else-if="error" class="rf-state rf-error">
        {{ error }}
        <el-button size="small" text type="primary" @click="load">重试</el-button>
      </div>
      <div v-else-if="!allFiles.length" class="rf-state">
        该流还没有录制文件。点击直播卡片上的「录制」开始录制，停止后文件会出现在这里。
      </div>

      <template v-else>
        <!-- 工具栏（表格上方） -->
        <div class="rf-toolbar">
          <div class="rf-toolbar-left">
            <el-button size="small" @click="selectAll">选择全部</el-button>
            <el-button size="small" @click="clearSelection">全部取消选择</el-button>
            <el-button
              v-if="selectedCount"
              size="small"
              type="primary"
              plain
              :loading="exporting"
              @click="exportSelected"
            >
              导出所选({{ selectedCount }})
            </el-button>
            <el-button v-if="selectedCount" size="small" type="danger" plain @click="removeSelected">
              删除所选({{ selectedCount }})
            </el-button>
            <el-button size="small" :loading="exporting" @click="exportAll">导出全部</el-button>
          </div>
          <div class="rf-toolbar-right">
            <span class="rf-total">共 {{ allFiles.length }} 条</span>
            <el-select v-model="pageSize" class="rf-size" @change="page = 1">
              <el-option :value="12" label="12 条/页" />
              <el-option :value="24" label="24 条/页" />
              <el-option :value="48" label="48 条/页" />
            </el-select>
          </div>
        </div>

        <!-- 表格 -->
        <el-table :data="pagedFiles" class="rf-table" @row-click="play">
          <el-table-column width="60">
            <template #header>
              <el-checkbox
                :model-value="allSelected"
                :indeterminate="someSelected"
                @change="toggleSelectAll"
              />
            </template>
            <template #default="{ row }">
              <el-checkbox
                :model-value="selected.has(row.path)"
                @click.stop
                @update:model-value="toggleSelect(row.path)"
              />
            </template>
          </el-table-column>
          <el-table-column label="预览" width="96">
            <template #default="{ row }">
              <el-tooltip v-if="thumbOf(row)" placement="right" :hide-after="0">
                <template #content>
                  <img :src="thumbOf(row)" class="rf-tooltip-img" alt="" />
                </template>
                <img :src="thumbOf(row)" class="rf-tb-thumb" loading="lazy" decoding="async" alt="" />
              </el-tooltip>
              <div v-else class="rf-tb-thumb rf-tb-fallback">🎞</div>
            </template>
          </el-table-column>
          <el-table-column label="文件名" min-width="180" show-overflow-tooltip>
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
          <el-table-column label="操作" width="200">
            <template #default="{ row }">
              <el-button size="small" text type="primary" @click.stop="play(row)">播放</el-button>
              <el-button size="small" text @click.stop="download(row)">下载</el-button>
              <el-button size="small" text type="danger" @click.stop="removeOne(row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>

        <!-- 分页（每页条数在表格上方工具栏选择） -->
        <div class="rf-pagination">
          <el-pagination
            :current-page="page"
            :page-size="pageSize"
            :total="allFiles.length"
            layout="prev, pager, next"
            background
            @current-change="page = $event"
          />
        </div>
      </template>
    </div>

    <!-- 播放弹窗（独立窗口，不内嵌在列表底部） -->
    <el-dialog
      v-model="playVisible"
      :title="playFile?.name || '播放录制文件'"
      width="760px"
      destroy-on-close
      append-to-body
      @closed="playFile = null"
    >
      <video v-if="playUrl" :key="playUrl" :src="playUrl" class="rf-video" controls autoplay playsinline />
    </el-dialog>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, saveBlob } from './api';
import { scheduleVideoThumbs, thumbs } from './videoThumbs';
import { formatSize, formatTime } from './format';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  stream: { type: Object, default: null },
});
defineEmits(['update:modelValue']);

const allFiles = ref([]);
const loading = ref(false);
const error = ref('');
const page = ref(1);
const pageSize = ref(12);
const selected = ref(new Set()); // path
const exporting = ref(false);
const playFile = ref(null);
const playVisible = ref(false);

const streamId = computed(() => props.stream?.streamId || null);
const pagedFiles = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return allFiles.value.slice(start, start + pageSize.value);
});
const selectedCount = computed(() => selected.value.size);
const allSelected = computed(() => allFiles.value.length > 0 && selected.value.size >= allFiles.value.length);
const someSelected = computed(() => selected.value.size > 0 && !allSelected.value);
const playUrl = computed(() =>
  playFile.value && streamId.value ? api.liveRecordFileUrl(streamId.value, playFile.value.path) : '');

function thumbKey(path) { return `lr:${streamId.value}::${path}`; }
function thumbOf(row) { return thumbs[thumbKey(row.path)] || ''; }
function scheduleThumbs() {
  if (!streamId.value) return;
  scheduleVideoThumbs(allFiles.value.map((f) => ({
    id: thumbKey(f.path),
    url: api.liveRecordFileUrl(streamId.value, f.path),
  })));
}

watch(() => props.modelValue, (v) => {
  if (v) {
    allFiles.value = [];
    error.value = '';
    page.value = 1;
    pageSize.value = 12;
    selected.value = new Set();
    playFile.value = null;
    playVisible.value = false;
    load();
  } else {
    playVisible.value = false;
  }
});

async function load() {
  if (!streamId.value) return;
  loading.value = true;
  error.value = '';
  try {
    const d = await api.liveRecordFiles(streamId.value);
    allFiles.value = d.files || [];
    page.value = 1;
    // 清理已不存在的选中项
    const valid = new Set(allFiles.value.map((f) => f.path));
    const s = new Set([...selected.value].filter((p) => valid.has(p)));
    if (s.size !== selected.value.size) selected.value = s;
    scheduleThumbs();
  } catch (e) {
    error.value = e.response?.data?.error || e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

// ---------- 选择 ----------
function toggleSelect(path) {
  const s = new Set(selected.value);
  if (s.has(path)) s.delete(path); else s.add(path);
  selected.value = s;
}

function selectAll() {
  selected.value = new Set(allFiles.value.map((f) => f.path));
}

function clearSelection() {
  selected.value = new Set();
}

function toggleSelectAll(v) {
  if (v) selectAll(); else clearSelection();
}

function selectedFiles() {
  return [...selected.value].map((p) => ({ streamId: streamId.value, path: p }));
}

// ---------- 播放 / 下载 ----------
function play(row) {
  playFile.value = row;
  playVisible.value = true;
}

function download(row) {
  const a = document.createElement('a');
  a.href = api.liveRecordFileUrl(streamId.value, row.path);
  a.download = row.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------- 删除 ----------
function removeOne(row) {
  doRemove([{ streamId: streamId.value, path: row.path }]);
}

function removeSelected() {
  if (!selectedCount.value) return;
  doRemove(selectedFiles());
}

async function doRemove(filesToRemove) {
  const n = filesToRemove.length;
  if (!n) return;
  try {
    await ElMessageBox.confirm(
      n === 1 ? '确定删除该录制文件吗？删除后不可恢复。' : `确定删除选中的 ${n} 个录制文件吗？删除后不可恢复。`,
      '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch (_) { return; }

  try {
    const d = await api.liveRecordingsDelete(filesToRemove);
    const failed = d.failed || [];
    ElMessage.success(failed.length
      ? `已删除 ${d.deleted} 个，${failed.length} 个失败`
      : `已删除 ${d.deleted} 个录制文件`);
    const keys = new Set(filesToRemove.map((f) => f.path));
    const s = new Set([...selected.value].filter((p) => !keys.has(p)));
    selected.value = s;
    load();
  } catch (e) {
    ElMessage.error(e.response?.data?.error || `删除失败：${e.message}`);
  }
}

// ---------- 导出 ----------
async function runExport(payloadFn, title) {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const res = await api.liveRecordingsExport(payloadFn());
    await saveBlob(res, `live-${streamId.value || 'stream'}-recordings.zip`);
    ElMessage.success(`${title}完成`);
  } catch (e) {
    ElMessage.error(e.message || '导出失败，请重试');
  } finally {
    exporting.value = false;
  }
}

function exportSelected() {
  if (!selectedCount.value) { ElMessage.warning('请先勾选要导出的内容'); return; }
  runExport(() => ({ ids: selectedFiles() }), `导出 ${selectedCount.value} 个录制文件`);
}

function exportAll() {
  runExport(() => ({ filters: { streamId: streamId.value } }), '导出全部录制文件');
}

const fmtSize = (b) => formatSize(b);
const fmtTime = (ms) => formatTime(ms);
</script>

<style scoped lang="scss">
.rf-title {
  text-align: center;
  font-size: 16px;
  font-weight: 600;
  color: var(--fc-text, #e6e6e6);
}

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

.rf-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;

  .rf-toolbar-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .rf-toolbar-right { display: flex; align-items: center; gap: 8px; }

  .rf-total { font-size: 12px; color: var(--fc-muted, #8b8fa3); white-space: nowrap; }
  .rf-size { width: 110px; }
}

.rf-tb-thumb {
  width: 74px;
  height: 44px;
  object-fit: contain;
  border-radius: 4px;
  background: #000;
  display: block;
}
.rf-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}
.rf-tb-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #3c4484;
  font-size: 18px;
  background: linear-gradient(135deg, #1a1f4e, #0a0e27);
}

.rf-pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

.rf-video {
  width: 100%;
  max-height: 62vh;
  background: #000;
  display: block;
}
</style>
