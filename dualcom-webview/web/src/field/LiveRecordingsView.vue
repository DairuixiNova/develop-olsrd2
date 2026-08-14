<template>
  <div class="lr-view">
    <!-- 工具栏 -->
    <div class="lr-toolbar">
      <el-select v-model="store.streamId.value" placeholder="全部流" clearable filterable class="lr-stream">
        <el-option v-for="s in streams" :key="s.streamId" :value="s.streamId" :label="s.name || s.streamId" />
      </el-select>

      <el-input v-model="store.keyword.value" placeholder="搜索文件名" clearable class="lr-search">
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>

      <el-date-picker
        v-model="store.dateRange.value"
        type="datetimerange"
        range-separator="~"
        start-placeholder="开始"
        end-placeholder="结束"
        class="lr-date"
      />

      <el-select v-model="store.sort.value" class="lr-sort">
        <el-option value="time" label="时间" />
        <el-option value="size" label="大小" />
        <el-option value="name" label="文件名" />
      </el-select>
      <el-button class="lr-order" @click="store.order.value = store.order.value === 'desc' ? 'asc' : 'desc'">
        <el-icon><Top v-if="store.order.value === 'desc'" /><Bottom v-else /></el-icon>
      </el-button>

      <el-segmented
        :model-value="store.viewMode.value"
        :options="viewOptions"
        @update:model-value="onViewModeChange"
      />

      <el-button :loading="store.loading.value" @click="store.reload()">
        <el-icon><Refresh /></el-icon>
      </el-button>

      <el-button v-if="isGrid" size="small" :type="store.selectMode.value ? 'warning' : 'default'" plain @click="store.toggleSelectMode()">
        {{ store.selectMode.value ? '退出选择' : '选择' }}
      </el-button>
      <el-button v-if="isList || store.selectMode.value" size="small" @click="store.selectAllPage()">选择全部</el-button>
      <el-button v-if="isList || store.selectMode.value" size="small" @click="store.clearSelection()">全部取消选择</el-button>
      <el-button v-if="store.hasFilters.value" size="small" text type="primary" @click="clearFilters">清除筛选</el-button>
    </div>

    <!-- 错误 / 空态 -->
    <div v-if="store.error.value" class="sec-error">
      <span>加载失败：{{ store.error.value }}</span>
      <el-button size="small" type="primary" plain @click="store.reload()">重试</el-button>
    </div>

    <SkeletonCard v-if="store.loading.value && !store.items.value.length" :count="8" />
    <EmptyState
      v-else-if="!store.loading.value && !store.items.value.length"
      icon="🎬"
      :title="store.hasFilters.value ? '没有匹配的录制文件' : '暂无录制文件'"
      :desc="store.hasFilters.value ? '试试调整流或时间筛选' : '点直播卡片上的「录制」开始录制，停止后文件会出现在这里'"
    >
      <el-button v-if="store.hasFilters.value" @click="clearFilters">清除筛选</el-button>
    </EmptyState>

    <!-- 网格 -->
    <template v-else-if="store.viewMode.value === 'grid'">
      <div class="lr-grid">
        <div v-for="f in store.items.value" :key="store.keyOf(f)" class="lr-card" @click="onCardClick(f)">
          <el-checkbox
            v-if="store.selectMode.value"
            :model-value="store.selected.value.has(store.keyOf(f))"
            class="lr-check"
            @click.stop
            @update:model-value="store.toggleSelect(f)"
          />
          <div class="lr-thumb">
            <el-tooltip v-if="thumbOf(f)" placement="right" :hide-after="0">
              <template #content>
                <img :src="thumbOf(f)" class="lr-tooltip-img" alt="" />
              </template>
              <img :src="thumbOf(f)" class="lr-thumb-img" alt="预览" />
            </el-tooltip>
            <span v-else>🎞</span>
          </div>
          <div class="lr-meta">
            <div class="lr-name" :title="f.name">{{ f.name }}</div>
            <div class="lr-sub">{{ f.streamName }} · {{ fmtSize(f.size) }}</div>
            <div class="lr-sub">{{ f.modifiedAt ? fmtTime(f.modifiedAt) : '—' }}</div>
          </div>
          <div class="lr-actions" @click.stop>
            <el-button size="small" text type="primary" @click="play(f)">播放</el-button>
            <el-button size="small" text @click="store.downloadItem(f)">下载</el-button>
            <el-button size="small" text type="danger" @click="store.removeFiles([{ streamId: f.streamId, path: f.path }])">删除</el-button>
          </div>
        </div>
      </div>
    </template>

    <!-- 列表 -->
    <template v-else>
      <el-table :data="store.items.value" class="lr-table" @row-click="onRowClick">
        <el-table-column width="60">
          <template #header>
            <el-checkbox
              :model-value="allPageSelected"
              :indeterminate="someSelected"
              @change="onToggleAll"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="store.selected.value.has(store.keyOf(row))"
              @click.stop
              @update:model-value="store.toggleSelect(row)"
            />
          </template>
        </el-table-column>
        <el-table-column label="预览" width="96">
          <template #default="{ row }">
            <el-tooltip v-if="thumbOf(row)" placement="right" :hide-after="0">
              <template #content>
                <img :src="thumbOf(row)" class="lr-tooltip-img" alt="" />
              </template>
              <img :src="thumbOf(row)" class="lr-tb-thumb" loading="lazy" decoding="async" alt="" />
            </el-tooltip>
            <div v-else class="lr-tb-thumb lr-tb-fallback">🎞</div>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="文件名" min-width="220" show-overflow-tooltip />
        <el-table-column label="流" width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.streamName }}</template>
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
            <el-button size="small" text @click.stop="store.downloadItem(row)">下载</el-button>
            <el-button size="small" text type="danger" @click.stop="store.removeFiles([{ streamId: row.streamId, path: row.path }])">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <!-- 分页 -->
    <div v-if="store.total.value > 0" class="lr-pagination">
      <el-pagination
        :current-page="store.page.value"
        :page-size="store.pageSize.value"
        :total="store.total.value"
        :page-sizes="[12, 24, 48, 96]"
        layout="total, sizes, prev, pager, next, jumper"
        background
        @current-change="store.page.value = $event"
        @size-change="store.pageSize.value = $event"
      />
    </div>

    <!-- 批量操作条 -->
    <BatchActionBar
      v-if="batchBarVisible"
      :count="store.selectedCount.value"
      :all-page-selected="allPageSelected"
      :show-tag="false"
      @export="store.exportSelected()"
      @delete="store.removeSelected()"
      @cancel="onCancelSelection"
      @toggle-all="onToggleAll"
    />

    <!-- 播放预览 -->
    <el-dialog v-model="playVisible" :title="playing?.name || '播放录制文件'" width="720px" destroy-on-close append-to-body>
      <video v-if="playingUrl" :key="playingUrl" :src="playingUrl" class="lr-video" controls autoplay playsinline />
    </el-dialog>

    <!-- 导出进度 -->
    <ExportProgressDialog :model-value="store.exporting.value" :info="store.exportInfo.value" @cancel="store.cancelExport()" />
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { Search, Refresh, Top, Bottom } from '@element-plus/icons-vue';
import { useLiveRecordings } from './useLiveRecordings';
import { scheduleVideoThumbs, cancelVideoThumbs, thumbs } from './videoThumbs';
import BatchActionBar from './BatchActionBar.vue';
import EmptyState from './EmptyState.vue';
import SkeletonCard from './SkeletonCard.vue';
import ExportProgressDialog from './ExportProgressDialog.vue';
import { formatTime, formatSize } from './format';

const props = defineProps({
  streams: { type: Array, default: () => [] },
});

const store = useLiveRecordings();

const viewOptions = [
  { label: '网格', value: 'grid' },
  { label: '列表', value: 'list' },
];

const playVisible = ref(false);
const playing = ref(null);
const playingUrl = computed(() => (playing.value ? store.playUrl(playing.value) : ''));

const isGrid = computed(() => store.viewMode.value === 'grid');
const isList = computed(() => store.viewMode.value === 'list');
const allPageSelected = computed(() =>
  store.items.value.length > 0 && store.items.value.every((i) => store.selected.value.has(store.keyOf(i))));
const someSelected = computed(() => store.selected.value.size > 0 && !allPageSelected.value);
const batchBarVisible = computed(() => (isGrid.value ? store.selectMode.value : store.selectedCount.value > 0));

function onViewModeChange(v) {
  store.viewMode.value = v;
  store.toggleSelectMode(false); // 切换视图时退出选择并清空
}

function onCancelSelection() {
  if (isGrid.value) store.toggleSelectMode(false);
  else store.clearSelection();
}

function clearFilters() {
  store.streamId.value = '';
  store.keyword.value = '';
  store.dateRange.value = null;
}

function play(item) {
  playing.value = item;
  playVisible.value = true;
}

function onCardClick(item) {
  if (store.selectMode.value) store.toggleSelect(item);
  else play(item);
}

function onRowClick(row) {
  play(row);
}

function onToggleAll(v) {
  if (v) store.selectAllPage();
  else {
    const s = new Set(store.selected.value);
    store.items.value.forEach((i) => s.delete(store.keyOf(i)));
    store.selected.value = s;
  }
}

// ---------- 视频缩略图（客户端首帧抽帧，复用 videoThumbs 串行队列） ----------
function thumbKey(f) { return `lr:${f.streamId}::${f.path}`; }
function thumbOf(f) { return thumbs[thumbKey(f)] || ''; }
function scheduleThumbs() {
  scheduleVideoThumbs(store.items.value.map((f) => ({ id: thumbKey(f), url: store.playUrl(f) })));
}
watch(() => store.items.value, scheduleThumbs);

onMounted(() => store.load());
onUnmounted(() => cancelVideoThumbs());

const fmtTime = (ms) => formatTime(ms);
const fmtSize = (b) => formatSize(b);
</script>

<style scoped lang="scss">
.lr-view { display: flex; flex-direction: column; gap: 14px; }

.lr-toolbar {
  display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; overflow-x: auto;
  .lr-stream { width: 130px; flex-shrink: 0; }
  .lr-search { width: 140px; flex-shrink: 0; }
  // EP 日期编辑器默认 flex:1 0 auto 会吸收整行剩余宽度，且 scoped 属性落不到组件根节点，
  // 用 :deep 固定 flex 与宽度（否则实际渲染远宽于声明的 210px）
  :deep(.lr-date) { width: 210px; flex: 0 0 210px; }
  .lr-sort { width: 90px; flex-shrink: 0; }
}

.sec-error {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  background: rgba(255, 82, 82, 0.08); border: 1px solid rgba(255, 82, 82, 0.4);
  color: #ff8a8a; font-size: 13px; padding: 10px 14px; border-radius: 8px;
}

.lr-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px;
}

.lr-card {
  position: relative; background: var(--fc-card); border: 1px solid var(--fc-border);
  border-radius: 8px; padding: 10px; cursor: pointer; display: flex; flex-direction: column; gap: 6px;

  .lr-check { position: absolute; top: 8px; left: 8px; z-index: 2; }
  .lr-thumb {
    height: 130px; display: flex; align-items: center; justify-content: center; overflow: hidden;
    font-size: 34px; background: linear-gradient(135deg, #10152f, #0a0e27); border-radius: 6px;

    .lr-thumb-img { width: 100%; height: 100%; object-fit: contain; display: block; background: #000; }
  }
  .lr-name { font-size: 13px; color: var(--fc-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lr-sub { font-size: 12px; color: var(--fc-muted); }
  .lr-actions { display: flex; gap: 2px; justify-content: flex-end; }
}

.lr-pagination { display: flex; justify-content: flex-end; }

.lr-tb-thumb {
  width: 74px; height: 44px; object-fit: contain; border-radius: 4px; background: #000; display: block;
}
.lr-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}
.lr-tb-fallback {
  display: flex; align-items: center; justify-content: center;
  color: #3c4484; font-size: 18px; background: linear-gradient(135deg, #1a1f4e, #0a0e27);
}

.lr-video { width: 100%; max-height: 60vh; background: #000; display: block; }
</style>
