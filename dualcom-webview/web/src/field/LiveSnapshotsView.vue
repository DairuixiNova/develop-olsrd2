<template>
  <div class="ls-view">
    <!-- 工具栏 -->
    <div class="ls-toolbar">
      <el-select v-model="store.streamId.value" placeholder="全部流" clearable filterable class="ls-stream">
        <el-option v-for="s in streams" :key="s.streamId" :value="s.streamId" :label="s.name || s.streamId" />
      </el-select>

      <el-date-picker
        v-model="store.dateRange.value"
        type="datetimerange"
        range-separator="~"
        start-placeholder="开始"
        end-placeholder="结束"
        class="ls-date"
      />

      <el-select v-model="store.sort.value" class="ls-sort">
        <el-option value="time" label="时间" />
        <el-option value="size" label="大小" />
      </el-select>
      <el-button class="ls-order" @click="store.order.value = store.order.value === 'desc' ? 'asc' : 'desc'">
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
      icon="📸"
      :title="store.hasFilters.value ? '没有匹配的快照' : '暂无快照'"
      :desc="store.hasFilters.value ? '试试调整流或时间筛选' : '回到「直播画面」，点卡片「抓取快照」或批量选中画面抓取'"
    >
      <el-button v-if="store.hasFilters.value" @click="clearFilters">清除筛选</el-button>
    </EmptyState>

    <!-- 网格 -->
    <template v-else-if="store.viewMode.value === 'grid'">
      <div class="ls-grid">
        <div v-for="s in store.items.value" :key="s.id" class="ls-card">
          <el-checkbox
            v-if="store.selectMode.value"
            :model-value="store.selected.value.has(s.id)"
            class="ls-check"
            @click.stop
            @update:model-value="store.toggleSelect(s.id)"
          />
          <el-tooltip placement="right" :hide-after="0">
            <template #content>
              <img :src="store.fileUrl(s)" class="ls-tooltip-img" alt="" />
            </template>
            <img :src="store.fileUrl(s)" class="ls-img" alt="快照" @click="openPreview(s)" />
          </el-tooltip>
          <div class="ls-meta">
            <div class="ls-sub" :title="s.streamId">{{ s.streamId }}</div>
            <div class="ls-sub">{{ fmtTime(s.capturedAt) }}</div>
          </div>
          <div class="ls-actions" @click.stop>
            <el-button size="small" text @click="store.downloadItem(s)">下载</el-button>
            <el-button size="small" text type="danger" @click="store.removeIds([s.id])">删除</el-button>
          </div>
        </div>
      </div>
    </template>

    <!-- 列表 -->
    <template v-else>
      <el-table :data="store.items.value" class="ls-table" @row-click="onRowClick">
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
              :model-value="store.selected.value.has(row.id)"
              @click.stop
              @update:model-value="store.toggleSelect(row.id)"
            />
          </template>
        </el-table-column>
        <el-table-column label="预览" width="90">
          <template #default="{ row }">
            <el-tooltip placement="right" :hide-after="0">
              <template #content>
                <img :src="store.fileUrl(row)" class="ls-tooltip-img" alt="" />
              </template>
              <img :src="store.fileUrl(row)" class="ls-tb-thumb" alt="" @click="openPreview(row)" />
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="流" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ row.streamId }}</template>
        </el-table-column>
        <el-table-column label="尺寸" width="110">
          <template #default="{ row }">{{ row.width && row.height ? `${row.width}×${row.height}` : '—' }}</template>
        </el-table-column>
        <el-table-column label="大小" width="100">
          <template #default="{ row }">{{ fmtSize(row.size) }}</template>
        </el-table-column>
        <el-table-column label="抓取时间" width="170">
          <template #default="{ row }">{{ fmtTime(row.capturedAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row }">
            <el-button size="small" text @click.stop="store.downloadItem(row)">下载</el-button>
            <el-button size="small" text type="danger" @click.stop="store.removeIds([row.id])">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <!-- 分页 -->
    <div v-if="store.total.value > 0" class="ls-pagination">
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

    <!-- 导出进度 -->
    <ExportProgressDialog :model-value="store.exporting.value" :info="store.exportInfo.value" @cancel="store.cancelExport()" />

    <!-- 快照预览（含下载/删除/翻页） -->
    <el-dialog
      :model-value="previewVisible"
      width="520px"
      destroy-on-close
      append-to-body
      class="ls-preview-dialog"
      @update:model-value="previewVisible = $event"
      @closed="previewIndex = -1"
    >
      <template #header>
        <div class="ls-preview-title">{{ current ? (current.streamId + ' · ' + fmtTime(current.capturedAt)) : '快照预览' }}</div>
      </template>
      <div v-if="current" class="ls-preview-body">
        <img :src="store.fileUrl(current)" class="ls-preview-img" alt="快照" />
      </div>
      <template #footer>
        <div class="ls-preview-footer">
          <el-button size="small" @click="prevPreview" :disabled="!hasPrev">
            <el-icon><ArrowLeft /></el-icon>上一张
          </el-button>
          <el-button size="small" @click="nextPreview" :disabled="!hasNext">
            下一张<el-icon><ArrowRight /></el-icon>
          </el-button>
          <el-button size="small" type="primary" plain @click="current && store.downloadItem(current)">
            <el-icon><Download /></el-icon>下载
          </el-button>
          <el-button size="small" type="danger" plain @click="current && store.removeIds([current.id])">
            <el-icon><Delete /></el-icon>删除
          </el-button>
          <el-button size="small" @click="previewVisible = false">关闭</el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { Refresh, Top, Bottom, ArrowLeft, ArrowRight, Download, Delete } from '@element-plus/icons-vue';
import { useLiveSnapshots } from './useLiveSnapshots';
import BatchActionBar from './BatchActionBar.vue';
import EmptyState from './EmptyState.vue';
import SkeletonCard from './SkeletonCard.vue';
import ExportProgressDialog from './ExportProgressDialog.vue';
import { formatTime, formatSize } from './format';

const props = defineProps({
  streams: { type: Array, default: () => [] },
});

const store = useLiveSnapshots();

const viewOptions = [
  { label: '网格', value: 'grid' },
  { label: '列表', value: 'list' },
];

const isGrid = computed(() => store.viewMode.value === 'grid');
const isList = computed(() => store.viewMode.value === 'list');
const allPageSelected = computed(() =>
  store.items.value.length > 0 && store.items.value.every((i) => store.selected.value.has(i.id)));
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
  store.dateRange.value = null;
}

function onRowClick(row) {
  openPreview(row);
}

// ---------- 快照预览 ----------
const previewIndex = ref(-1);
const previewVisible = ref(false);
const current = computed(() => (previewIndex.value >= 0 ? store.items.value[previewIndex.value] : null));
const hasPrev = computed(() => previewIndex.value > 0);
const hasNext = computed(() => previewIndex.value >= 0 && previewIndex.value < store.items.value.length - 1);

function openPreview(item) {
  const idx = store.items.value.findIndex((i) => i.id === item.id);
  if (idx >= 0) previewIndex.value = idx;
  previewVisible.value = true;
}

function prevPreview() {
  if (hasPrev.value) previewIndex.value -= 1;
}

function nextPreview() {
  if (hasNext.value) previewIndex.value += 1;
}

function onToggleAll(v) {
  if (v) store.selectAllPage();
  else {
    const s = new Set(store.selected.value);
    store.items.value.forEach((i) => s.delete(i.id));
    store.selected.value = s;
  }
}

onMounted(() => store.load());

const fmtTime = (ms) => formatTime(ms);
const fmtSize = (b) => formatSize(b);
</script>

<style scoped lang="scss">
.ls-view { display: flex; flex-direction: column; gap: 14px; }

.ls-toolbar {
  display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; overflow-x: auto;
  .ls-stream { width: 140px; flex-shrink: 0; }
  // EP 日期编辑器默认 flex:1 0 auto 会吸收整行剩余宽度，且 scoped 属性落不到组件根节点，
  // 用 :deep 固定 flex 与宽度（否则实际渲染远宽于声明的 210px）
  :deep(.ls-date) { width: 210px; flex: 0 0 210px; }
  .ls-sort { width: 90px; flex-shrink: 0; }
}

.sec-error {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  background: rgba(255, 82, 82, 0.08); border: 1px solid rgba(255, 82, 82, 0.4);
  color: #ff8a8a; font-size: 13px; padding: 10px 14px; border-radius: 8px;
}

.ls-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px;
}

.ls-card {
  position: relative; background: var(--fc-card); border: 1px solid var(--fc-border);
  border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 6px;

  .ls-check { position: absolute; top: 8px; left: 8px; z-index: 2; }
  .ls-img {
    width: 100%; height: 130px; border-radius: 6px; background: #000;
    object-fit: contain; display: block; cursor: pointer;
  }
  .ls-sub { font-size: 12px; color: var(--fc-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ls-actions { display: flex; gap: 2px; justify-content: flex-end; }
}

.ls-tb-thumb {
  width: 74px; height: 44px; border-radius: 4px; background: #000;
  object-fit: contain; display: block; cursor: pointer;
}
.ls-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}

.ls-pagination { display: flex; justify-content: flex-end; }

.ls-preview-title {
  font-size: 14px; color: var(--fc-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ls-preview-body {
  display: flex; align-items: center; justify-content: center;
  min-height: 260px; background: #000; border-radius: 8px; overflow: hidden;
}
.ls-preview-img {
  max-width: 100%; max-height: 62vh; object-fit: contain; display: block;
}
.ls-preview-footer {
  display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap;
}
</style>
