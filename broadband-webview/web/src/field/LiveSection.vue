<template>
  <div class="live-section">
    <!-- 子视图切换：直播画面 / 录制文件 / 快照 -->
    <div class="ls-view-switch">
      <el-segmented
        :model-value="subView"
        :options="subViewOptions"
        @update:model-value="subView = $event"
      />
    </div>

    <!-- 直播画面 -->
    <template v-if="subView === 'live'">
    <!-- 工具栏 -->
    <div class="ls-toolbar">
      <el-input
        v-model="live.search.value"
        placeholder="搜索直播流名称"
        clearable
        class="ls-search"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>

      <el-select v-model="live.sortBy.value" class="ls-sort">
        <el-option value="name" label="按名称" />
        <el-option value="viewers" label="按观看数" />
        <el-option value="bandwidth" label="按码率" />
      </el-select>

      <el-segmented
        :model-value="live.viewMode.value"
        :options="viewOptions"
        @update:model-value="onViewModeChange"
      />

      <div class="ls-auto">
        <span class="ls-auto-label">自动画面预览</span>
        <el-switch v-model="live.autoPreview.value" size="small" />
        <el-tooltip
          content="开启后约每分钟自动刷新可见直播卡片的画面（快照缓存 60 秒，在浏览器端解码抽帧，不占用板载资源）"
          placement="top"
        >
          <el-icon class="ls-help"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>

      <div class="ls-auto">
        <span class="ls-auto-label">自动播放</span>
        <el-switch v-model="live.autoPlay.value" size="small" />
        <el-tooltip
          content="开启后所有直播流自动播放（新流出现也会自动播）；多路同时解码会占用客户端资源"
          placement="top"
        >
          <el-icon class="ls-help"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>

      <div class="ls-auto">
        <span class="ls-auto-label">自动录制</span>
        <el-switch v-model="live.autoRecord.value" size="small" />
        <el-tooltip
          content="开关状态保存在服务器，所有页面同步生效；开启后新出现的直播流自动开始录制，关闭会停止由自动录制启动的录制（手动开始的录制不受影响）"
          placement="top"
        >
          <el-icon class="ls-help"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>

      <el-button
        size="small"
        plain
        :disabled="!live.playingCount.value"
        @click="live.refreshAllPlayback()"
      >
        <el-icon><Refresh /></el-icon>刷新全部画面
      </el-button>

      <el-button
        size="small"
        type="warning"
        plain
        :disabled="!live.filteredStreams.value.length"
        @click="onRecordAll"
      >
        全部录制
      </el-button>
      <el-button
        size="small"
        type="danger"
        plain
        :disabled="!live.recordingCount.value"
        @click="live.stopAllRecords()"
      >
        全部停止录制
      </el-button>

      <el-button
        v-if="isGrid"
        size="small"
        :type="selectMode ? 'warning' : 'default'"
        plain
        @click="toggleSelectMode"
      >
        {{ selectMode ? '退出选择' : '选择' }}
      </el-button>
      <el-button v-if="isList || selectMode" size="small" @click="selectAllStreams">选择全部</el-button>
      <el-button v-if="isList || selectMode" size="small" @click="clearStreamSelection">全部取消选择</el-button>
      <el-button
        v-if="selectedIds.size"
        size="small"
        type="primary"
        plain
        :loading="capturingSnaps"
        @click="onBatchCaptureSnaps"
      >
        <el-icon><Camera /></el-icon>抓取快照({{ selectedIds.size }})
      </el-button>

      <span v-if="live.recordingCount.value" class="ls-rec-count">
        ● {{ live.recordingCount.value }} 路录制中
      </span>

      <span class="ls-count">{{ live.liveCount.value }} 路在线</span>
      <span v-if="live.stale.value" class="ls-stale">数据可能已过期</span>

      <el-button
        :loading="live.loading.value"
        title="刷新流列表（重新拉取推流状态）"
        @click="live.fetchLive()"
      >
        <el-icon><Refresh /></el-icon>
      </el-button>
    </div>

    <!-- 错误条 -->
    <div v-if="live.error.value" class="sec-error">
      <span>{{ live.error.value }}</span>
      <el-button size="small" type="primary" plain @click="live.fetchLive()">重试</el-button>
    </div>

    <!-- 网格视图 -->
    <div v-if="live.viewMode.value === 'grid' && live.filteredStreams.value.length" class="ls-grid">
      <LiveCard
        v-for="s in live.filteredStreams.value"
        :key="s.streamId"
        :stream="s"
        :device-names="live.deviceNames.value"
        :playing="live.isPlaying(s.streamId)"
        :snap="live.snapshotMap.value[s.streamId]"
        :recording="!!live.recordingMap.value[s.streamId]"
        :rotation="live.rotations.value[s.streamId] || 0"
        :auto-play="live.autoPlay.value"
        :player-key="live.playerKeys.value[s.streamId] || 0"
        :auto-refresh-sec="live.autoRefreshSec"
        :selectable="selectMode"
        :selected="selectedIds.has(s.streamId)"
        @toggle-play="live.togglePlay(s)"
        @fullscreen="openFullscreen(s)"
        @toggle-record="onToggleRecord(s)"
        @snap="live.saveSnap(s)"
        @download-snap="live.downloadSnap(s.streamId)"
        @record-files="live.openRecordFiles(s)"
        @rotate="live.cycleRotation(s.streamId)"
        @refresh="live.refreshPlayback(s)"
        @select="toggleSelect(s.streamId)"
        @device-control="openDeviceControl(s)"
      />
    </div>

    <!-- 列表视图 -->
    <el-table
      v-else-if="live.filteredStreams.value.length"
      :data="live.filteredStreams.value"
      class="ls-table"
      @row-dblclick="openFullscreen"
      @row-click="onListRowClick"
    >
      <el-table-column width="60">
        <template #header>
          <el-checkbox
            :model-value="allStreamsSelected"
            :indeterminate="someStreamsSelected"
            @change="onToggleAllStreams"
          />
        </template>
        <template #default="{ row }">
          <el-checkbox
            :model-value="selectedIds.has(row.streamId)"
            @click.stop
            @update:model-value="toggleSelect(row.streamId)"
          />
        </template>
      </el-table-column>
      <el-table-column label="画面" width="140">
        <template #default="{ row }">
          <img
            v-if="live.snapshotMap.value[row.streamId]?.dataUrl"
            :src="live.snapshotMap.value[row.streamId].dataUrl"
            class="ls-thumb"
            alt=""
            @click.stop="live.snapShot(row)"
          />
          <div v-else class="ls-thumb ls-thumb-fallback" @click.stop="live.snapShot(row.streamId)">
            <el-icon><Camera /></el-icon>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="设备" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">{{ fmtDevice(row) }}</template>
      </el-table-column>
      <el-table-column label="观看数" width="90">
        <template #default="{ row }">👁 {{ row.readerCount || 0 }}</template>
      </el-table-column>
      <el-table-column label="平均码率" width="110">
        <template #default="{ row }">
          <span :title="`近 1 分钟平均码率（瞬时 ${fmtBandwidth(row.bandwidth)} Mbps）`">
            {{ fmtBandwidth(row.avgBandwidth || row.bandwidth) }} Mbps
          </span>
        </template>
      </el-table-column>
      <el-table-column label="音视频" width="80">
        <template #default="{ row }">
          {{ row.hasVideo ? '视频' : '—' }}{{ row.hasAudio ? ' + 音频' : '' }}
        </template>
      </el-table-column>
      <el-table-column label="状态" width="120">
        <template #default="{ row }">
          <span class="ls-status">
            <i class="ls-status-dot live"></i>直播中
            <span v-if="live.recordingMap.value[row.streamId]" class="ls-status-rec">● REC</span>
          </span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="360" class-name="op-col">
        <template #default="{ row }">
          <el-button
            size="small"
            text
            type="primary"
            :disabled="live.autoPlay.value"
            :title="live.autoPlay.value ? '自动播放已开启' : ''"
            @click.stop="live.togglePlay(row)"
          >
            {{ live.isPlaying(row.streamId) ? '关闭' : '播放' }}
          </el-button>
          <el-button size="small" text @click.stop="openFullscreen(row)">放大</el-button>
          <el-button
            size="small"
            text
            :type="live.recordingMap.value[row.streamId] ? 'danger' : 'default'"
            @click.stop="onToggleRecord(row)"
          >
            {{ live.recordingMap.value[row.streamId] ? '停止录制' : '录制' }}
          </el-button>
          <el-button v-if="row.deviceId" size="small" text type="primary" @click.stop="openDeviceControl(row)">设备控制</el-button>
          <el-button size="small" text @click.stop="live.saveSnap(row)">抓取快照</el-button>
          <el-button size="small" text @click.stop="live.openRecordFiles(row)">文件</el-button>
        </template>
      </el-table-column>
    </el-table>

    <!-- 空态 -->
    <EmptyState
      v-else
      icon="📡"
      title="暂无现场直播"
      desc="等待摄像头设备推流（RTMP 1935），推流后会自动出现在这里，无需手动刷新"
    />

    <!-- 单设备控制（MQTT 下发：启停/重启/参数配置） -->
    <DeviceControlDialog v-model="dcVisible" :device="dcDevice" />

    <!-- 单路放大 -->
    <LiveFullscreenDialog
      v-model="fsVisible"
      :stream="fsStream"
      :device-names="live.deviceNames.value"
      :recording="fsStream ? !!live.recordingMap.value[fsStream.streamId] : false"
      :rotation="fsStream ? (live.rotations.value[fsStream.streamId] || 0) : 0"
      :player-key="fsStream ? (live.playerKeys.value[fsStream.streamId] || 0) : 0"
      :auto-refresh-sec="live.autoRefreshSec"
      @toggle-record="fsStream && onToggleRecord(fsStream)"
      @snap="fsStream && live.saveSnap(fsStream)"
      @download-snap="fsStream && live.downloadSnap(fsStream.streamId)"
      @record-files="fsStream && live.openRecordFiles(fsStream)"
      @rotate="fsStream && live.cycleRotation(fsStream.streamId)"
      @refresh="fsStream && live.refreshPlayback(fsStream)"
    />

    <!-- 录制文件列表 -->
    <LiveRecordFilesDialog
      :model-value="live.recordFilesVisible.value"
      :stream="recordFilesStream"
      @update:model-value="live.recordFilesVisible.value = $event"
    />
    </template>

    <!-- 录制文件聚合视图 -->
    <LiveRecordingsView v-else-if="subView === 'recordings'" :streams="live.streams.value" />

    <!-- 快照聚合视图 -->
    <LiveSnapshotsView v-else :streams="live.streams.value" />
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Refresh, Camera, QuestionFilled } from '@element-plus/icons-vue';
import { useLiveStreams } from './useLiveStreams';
import { api } from './api';
import LiveCard from './LiveCard.vue';
import LiveFullscreenDialog from './LiveFullscreenDialog.vue';
import LiveRecordFilesDialog from './LiveRecordFilesDialog.vue';
import LiveRecordingsView from './LiveRecordingsView.vue';
import DeviceControlDialog from '../components/DeviceControlDialog.vue';
import LiveSnapshotsView from './LiveSnapshotsView.vue';
import EmptyState from './EmptyState.vue';
import { formatBandwidth, formatDevice } from './format';

const props = defineProps({
  active: { type: Boolean, default: false },
});
const emit = defineEmits(['count', 'error']);

const live = useLiveStreams();

const subView = ref('live'); // live | recordings | snapshots
const subViewOptions = [
  { label: '直播画面', value: 'live' },
  { label: '录制文件', value: 'recordings' },
  { label: '快照', value: 'snapshots' },
];

const fmtDevice = (s) => formatDevice(live.deviceNames.value?.[s.deviceId] || s.name, s.streamId);

const viewOptions = [
  { label: '网格', value: 'grid' },
  { label: '列表', value: 'list' },
];

// ---------- 批量抓取快照（多选画面） ----------
const selectMode = ref(false);
const selectedIds = ref(new Set()); // streamId
const capturingSnaps = ref(false);

const isGrid = computed(() => live.viewMode.value === 'grid');
const isList = computed(() => live.viewMode.value === 'list');
const allStreamsSelected = computed(() =>
  live.filteredStreams.value.length > 0 && live.filteredStreams.value.every((s) => selectedIds.value.has(s.streamId)));
const someStreamsSelected = computed(() => selectedIds.value.size > 0 && !allStreamsSelected.value);

function toggleSelect(id) {
  const s = new Set(selectedIds.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  selectedIds.value = s;
}

function toggleSelectMode() {
  selectMode.value = !selectMode.value;
  if (!selectMode.value) selectedIds.value = new Set();
}

function selectAllStreams() {
  selectedIds.value = new Set(live.filteredStreams.value.map((s) => s.streamId));
}

function clearStreamSelection() {
  selectedIds.value = new Set();
}

function onToggleAllStreams(v) {
  if (v) selectAllStreams(); else clearStreamSelection();
}

function onViewModeChange(v) {
  live.viewMode.value = v;
  selectMode.value = false;
  selectedIds.value = new Set();
}

function onListRowClick(row) {
  toggleSelect(row.streamId);
}

async function onBatchCaptureSnaps() {
  const targets = live.streams.value.filter((s) => selectedIds.value.has(s.streamId));
  if (!targets.length) return;
  capturingSnaps.value = true;
  try {
    await live.saveSnaps(targets);
  } finally {
    capturingSnaps.value = false;
  }
  selectMode.value = false;
  selectedIds.value = new Set();
}

// ---------- 单设备控制（MQTT 下发） ----------
const dcVisible = ref(false);
const dcDevice = ref(null);

async function openDeviceControl(stream) {
  if (!stream.deviceId) {
    ElMessage.warning('该流未关联 MQTT 设备，无法控制');
    return;
  }
  // 从设备列表取权威记录（zone/online/ip），列表缺失时回退到流字段
  let dev = null;
  try {
    const sensors = await api.cameraSensors();
    dev = (sensors || []).find((d) => d.device_id === stream.deviceId) || null;
  } catch (_) {
    // 忽略：回退到流字段
  }
  dcDevice.value = {
    device_id: stream.deviceId,
    zone: dev?.zone ?? stream.deviceZone ?? 1,
    ip: dev?.ip || stream.deviceIp || '-',
    online: dev ? !!dev.online : !!stream.deviceOnline,
    streamOnline: dev ? !!dev.streamOnline : !!stream.online,
    streamId: stream.streamId,
    streamName: stream.name
  };
  dcVisible.value = true;
}

// ---------- 标签页可见性 → 快照自动预览启停；切走时停止播放（省流/省 CPU） ----------
watch(() => props.active, (v) => {
  live.setActiveState(v);
  if (!v) live.playingId.value = null;
}, { immediate: true });

// ---------- 在线路数上报（壳统计卡用） ----------
watch(() => live.liveCount.value, (v) => emit('count', v), { immediate: true });

// ---------- 错误状态上报（壳统计卡异常提示） ----------
watch(() => live.error.value, (v) => emit('error', v || ''), { immediate: true });

// ---------- 一键全部录制 ----------
async function onRecordAll() {
  const n = live.filteredStreams.value.length;
  if (!n) return;
  try {
    await ElMessageBox.confirm(
      `将为当前筛选出的 ${n} 路直播开始录制，继续？`,
      '全部录制',
      { type: 'info', confirmButtonText: '开始录制', cancelButtonText: '取消' },
    );
  } catch (_) {
    return;
  }
  await live.recordAll();
}

// ---------- 全屏放大 ----------
const fsVisible = ref(false);
const fsStreamId = ref(null);
const fsStream = computed(() => live.streams.value.find((s) => s.streamId === fsStreamId.value) || null);

const recordFilesStream = computed(() =>
  live.streams.value.find((s) => s.streamId === live.recordFilesStreamId.value) || null);

function openFullscreen(stream) {
  // 全屏期间该流由对话框独占播放，卡片播放器让位（避免同一流双连接、带宽×2）
  live.setFullscreenStream(stream.streamId);
  fsStreamId.value = stream.streamId;
  fsVisible.value = true;
}

// 对话框关闭（含 ESC/关闭按钮，destroy-on-close 已销毁其播放器）→ 解除独占，卡片恢复原播放状态
watch(fsVisible, (v) => {
  if (!v) live.setFullscreenStream(null);
});

// ---------- 录制 ----------
async function onToggleRecord(stream) {
  try {
    await live.toggleRecord(stream);
  } catch (e) {
    ElMessage.error(e.message || '录制操作失败');
  }
}

// ---------- 可见卡片观察（快照按需/自动预览节流） ----------
let io = null;
const visibleSet = new Set();

function setupObserver() {
  if (io) io.disconnect();
  io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const id = e.target.dataset.streamId;
      if (!id) continue;
      if (e.isIntersecting) visibleSet.add(id);
      else visibleSet.delete(id);
    }
    live.setVisibleIds([...visibleSet]);
  }, { rootMargin: '60px' });
  nextTick(() => {
    document.querySelectorAll('.live-card[data-stream-id], .ls-grid [data-stream-id]')
      .forEach((el) => io.observe(el));
  });
}

watch(() => live.filteredStreams.value, () => setupObserver(), { deep: false });

onMounted(() => {
  setupObserver();
});

onUnmounted(() => {
  if (io) io.disconnect();
  io = null;
});

defineExpose({ fetchLive: live.fetchLive });

const fmtBandwidth = (bps) => formatBandwidth(bps);
</script>

<style scoped lang="scss">
.live-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ls-view-switch {
  display: flex;
  align-items: center;
}

.ls-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  overflow-x: auto;
}

.ls-search { width: 150px; flex-shrink: 0; }
.ls-sort { width: 110px; flex-shrink: 0; }

.ls-auto {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  background: var(--fc-card);
  border: 1px solid var(--fc-border);
  border-radius: 6px;

  .ls-auto-label {
    font-size: 12px;
    color: var(--fc-muted);
    white-space: nowrap;
  }

  .ls-help {
    color: var(--fc-muted);
    cursor: help;
  }
}

.ls-count {
  font-size: 13px;
  color: var(--fc-muted);
}

.ls-stale {
  font-size: 12px;
  color: #ffb74d;
  background: rgba(255, 152, 0, 0.12);
  border: 1px solid rgba(255, 152, 0, 0.4);
  padding: 2px 8px;
  border-radius: 10px;
}

.ls-rec-count {
  font-size: 12px;
  color: var(--fc-danger, #ff5252);
  font-weight: 600;
}

// 操作列按钮不换行
:deep(.el-table .op-col) {
  white-space: nowrap;
}

.sec-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: rgba(255, 152, 0, 0.08);
  border: 1px solid rgba(255, 152, 0, 0.4);
  color: #ffb74d;
  font-size: 13px;
  padding: 10px 14px;
  border-radius: 8px;
}

.ls-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
  gap: 16px;

  @media (max-width: 800px) {
    grid-template-columns: 1fr;
  }
}

.ls-thumb {
  width: 120px;
  height: 68px;
  object-fit: cover;
  border-radius: 6px;
  background: #000;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;

  &-fallback {
    background: linear-gradient(135deg, #1a1f4e, #0a0e27);
    color: #3c4484;
    font-size: 18px;
  }
}

.ls-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--fc-text);

  .ls-status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;

    &.live {
      background: var(--fc-danger, #ff5252);
      box-shadow: 0 0 6px var(--fc-danger, #ff5252);
      animation: ls-pulse 1.4s ease-in-out infinite;
    }
  }

  .ls-status-rec {
    color: var(--fc-danger, #ff5252);
    font-weight: 600;
  }
}

@keyframes ls-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
</style>
