<template>
  <div class="media-section">
    <MediaToolbar
      :store="store"
      :devices="store.devices.value"
      :tags="tagState.tags"
      :sort-options="sortOptions"
      keyword-placeholder="搜索文件名 / 备注"
      @tags-changed="loadTags(true)"
    />

    <transition name="fc-pill">
      <div v-if="store.pendingNew.value > 0" class="new-pill" @click="store.applyPending()">
        <el-icon><Bell /></el-icon>
        有 {{ store.pendingNew.value }} 条新素材，点击刷新
      </div>
    </transition>

    <div v-if="store.error.value" class="sec-error">
      <span>加载失败：{{ store.error.value }}</span>
      <el-button size="small" type="primary" plain @click="store.reload()">重试</el-button>
    </div>

    <!-- 网格视图 -->
    <template v-if="store.viewMode.value === 'grid'">
      <SkeletonCard v-if="store.loading.value && !store.items.value.length" :count="12" />
      <template v-else-if="store.items.value.length">
        <div class="media-grid">
          <template v-for="g in groupedItems" :key="g.kind === 'group' ? `g-${g.key}` : `i-${g.item.id}`">
            <div v-if="g.kind === 'group'" class="group-header">
              <span class="gh-line"></span>
              <span class="gh-label">{{ g.label }}</span>
              <span class="gh-line"></span>
            </div>
            <VideoCard
              v-else
              :item="g.item"
              :store="store"
              :thumb="videoThumbs[g.item.id]"
              @preview="openPreview"
              @download="store.downloadItem($event)"
              @delete="store.removeItems([$event.id])"
            />
          </template>
        </div>
      </template>
      <EmptyState
        v-else-if="!store.loading.value"
        :icon="'🎬'"
        :title="store.hasFilters.value ? '没有匹配的录像' : '暂无录像'"
        :desc="store.hasFilters.value
          ? '试试调整搜索关键词、设备或标签筛选条件'
          : '等待 dualcom 设备上传，新录像会自动出现在这里'"
      >
        <el-button v-if="store.hasFilters.value" @click="store.clearFilters()">清除筛选</el-button>
      </EmptyState>
    </template>

    <!-- 列表视图 -->
    <template v-else>
      <SkeletonCard v-if="store.loading.value && !store.items.value.length" :count="6" />
      <el-table
        v-else-if="store.items.value.length"
        :data="store.items.value"
        class="media-table"
        @row-click="onRowClick"
      >
        <el-table-column width="46">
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
        <el-table-column label="预览" width="96">
          <template #default="{ row }">
            <el-tooltip v-if="videoThumbs[row.id]" placement="right" :hide-after="0">
              <template #content>
                <img :src="videoThumbs[row.id]" class="tb-tooltip-img" alt="" />
              </template>
              <img
                :src="videoThumbs[row.id]"
                class="tb-thumb"
                loading="lazy"
                decoding="async"
                alt=""
              />
            </el-tooltip>
            <div v-else class="tb-thumb tb-thumb-fallback">
              <el-icon><VideoCamera /></el-icon>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="originalFilename" label="文件名" min-width="180" show-overflow-tooltip />
        <el-table-column label="备注" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.remark || '—' }}</template>
        </el-table-column>
        <el-table-column label="设备" width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ formatDevice(row.deviceName, row.deviceId) }}</template>
        </el-table-column>
        <el-table-column label="标签" min-width="130">
          <template #default="{ row }">
            <span v-if="row.tags?.length" class="tb-tags">
              <span
                v-for="t in row.tags"
                :key="t.id"
                class="tb-tag"
                :style="{ borderColor: t.color || '#7b61ff', color: t.color || '#7b61ff' }"
              >{{ t.name }}</span>
            </span>
            <span v-else class="tb-none">—</span>
          </template>
        </el-table-column>
        <el-table-column label="时长" width="110">
          <template #default="{ row }">{{ fmtDuration(row.durationMs) }}</template>
        </el-table-column>
        <el-table-column label="大小" width="90">
          <template #default="{ row }">{{ fmtSize(row.size) }}</template>
        </el-table-column>
        <el-table-column label="上传时间" width="160">
          <template #default="{ row }">{{ fmtTime(row.uploadedAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="200" fixed="right" class-name="op-col">
          <template #default="{ row }">
            <el-button size="small" text type="primary" @click.stop="openPreview(row)">播放</el-button>
            <el-button size="small" text @click.stop="store.downloadItem(row)">下载</el-button>
            <el-button size="small" text type="danger" @click.stop="store.removeItems([row.id])">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <EmptyState
        v-else-if="!store.loading.value"
        :icon="'🎬'"
        :title="store.hasFilters.value ? '没有匹配的录像' : '暂无录像'"
        :desc="store.hasFilters.value ? '试试调整筛选条件' : '等待 dualcom 设备上传，新录像会自动出现在这里'"
      >
        <el-button v-if="store.hasFilters.value" @click="store.clearFilters()">清除筛选</el-button>
      </EmptyState>
    </template>

    <!-- 分页 -->
    <div v-if="store.total.value > 0" class="sec-pagination">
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

    <!-- 批量操作条（列表模式有勾选即显示；网格模式需进入选择态，参考 现场直播-录制文件） -->
    <BatchActionBar
      v-if="batchBarVisible"
      :count="store.selectedCount.value"
      :all-page-selected="allPageSelected"
      @tag="batchTagVisible = true"
      @export="store.exportSelected()"
      @delete="store.removeItems(store.selectedIds.value)"
      @cancel="onCancelSelection"
      @toggle-all="onToggleAll"
    />

    <!-- 批量打标签 -->
    <el-dialog v-model="batchTagVisible" title="批量打标签" width="460px" destroy-on-close append-to-body>
      <div class="bt-body">
        <p class="bt-hint">为已选的 {{ store.selectedCount.value }} 条录像打标签</p>
        <el-select
          v-model="batchTagIds"
          multiple
          filterable
          placeholder="选择标签（可多选）"
          class="bt-select"
        >
          <el-option v-for="t in tagState.tags" :key="t.id" :value="t.id" :label="t.name" />
        </el-select>
        <el-radio-group v-model="batchTagMode">
          <el-radio value="add">追加到现有标签</el-radio>
          <el-radio value="set">覆盖现有标签</el-radio>
        </el-radio-group>
      </div>
      <template #footer>
        <el-button @click="batchTagVisible = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!batchTagIds.length"
          :loading="batchTagging"
          @click="doBatchTag"
        >
          确定
        </el-button>
      </template>
    </el-dialog>

    <!-- 播放预览 -->
    <VideoPreviewDialog v-model="previewVisible" :store="store" :item-id="previewItemId" />

    <!-- 导出进度 -->
    <ExportProgressDialog
      :model-value="store.exporting.value"
      :info="store.exportInfo.value"
      @cancel="store.cancelExport()"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { Bell, VideoCamera } from '@element-plus/icons-vue';
import { useMediaList } from './useMediaList';
import { useTags } from './useTags';
import MediaToolbar from './MediaToolbar.vue';
import VideoCard from './VideoCard.vue';
import VideoPreviewDialog from './VideoPreviewDialog.vue';
import BatchActionBar from './BatchActionBar.vue';
import EmptyState from './EmptyState.vue';
import SkeletonCard from './SkeletonCard.vue';
import ExportProgressDialog from './ExportProgressDialog.vue';
import { groupItemsByDay, formatTime, formatSize, formatDuration, formatDevice } from './format';
import { scheduleVideoThumbs, cancelVideoThumbs, thumbs as videoThumbs } from './videoThumbs';

const props = defineProps({
  preset: { type: Object, default: () => ({ nonce: 0, patch: null }) },
});

const store = useMediaList('videos', {
  onPageLoaded: (list) => scheduleVideoThumbs(list),
});
const { state: tagState, load: loadTags } = useTags();

const sortOptions = [
  { value: 'time', label: '时间' },
  { value: 'duration', label: '时长' },
  { value: 'size', label: '大小' },
  { value: 'name', label: '文件名' },
];

const groupedItems = computed(() => groupItemsByDay(store.items.value));

// ---------- 外部预设筛选（统计卡跳转） ----------
watch(() => props.preset.nonce, (n) => {
  if (n > 0 && props.preset.patch) {
    store.setFilters(props.preset.patch);
  }
});

// ---------- 预览导航 ----------
const previewVisible = ref(false);
const previewIndex = ref(-1);
const previewItemId = computed(() =>
  previewIndex.value >= 0 ? store.items.value[previewIndex.value]?.id ?? null : null);

function openPreview(item) {
  previewIndex.value = store.items.value.findIndex((i) => i.id === item.id);
  previewVisible.value = true;
}

// ---------- 批量打标签 ----------
const batchTagVisible = ref(false);
const batchTagIds = ref([]);
const batchTagMode = ref('add');
const batchTagging = ref(false);

const allPageSelected = computed(() =>
  store.items.value.length > 0 && store.items.value.every((i) => store.selected.value.has(i.id)));
const someSelected = computed(() => store.selected.value.size > 0 && !allPageSelected.value);
const batchBarVisible = computed(() =>
  store.viewMode.value === 'grid' ? store.selectMode.value : store.selectedCount.value > 0);

function onToggleAll(v) {
  if (v) store.selectAllPage();
  else {
    const s = new Set(store.selected.value);
    store.items.value.forEach((i) => s.delete(i.id));
    store.selected.value = s;
  }
}

// 取消选择：网格模式退出选择态，列表模式直接清空勾选（参考 现场直播-录制文件）
function onCancelSelection() {
  if (store.viewMode.value === 'grid') store.toggleSelectMode(false);
  else store.clearSelection();
}

async function doBatchTag() {
  batchTagging.value = true;
  try {
    await store.batchTag(store.selectedIds.value, batchTagIds.value, batchTagMode.value);
    batchTagVisible.value = false;
    batchTagIds.value = [];
    loadTags(true);
  } catch (_) {
    /* 错误已在 store 内提示 */
  } finally {
    batchTagging.value = false;
  }
}

function onRowClick(row) {
  if (store.selectMode.value) store.toggleSelect(row.id);
  else openPreview(row);
}

onMounted(() => {
  store.load();
  store.loadDevices();
  loadTags();
});

onUnmounted(() => {
  // 组件卸载时取消未完成的抽帧任务
  cancelVideoThumbs();
});

defineExpose({
  reload: store.reload,
  onNewUploads: store.onNewUploads,
});

const fmtTime = (ms) => formatTime(ms);
const fmtSize = (b) => formatSize(b);
const fmtDuration = (ms) => formatDuration(ms);
</script>

<style scoped lang="scss">
.media-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.new-pill {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(0, 212, 255, 0.12);
  border: 1px solid rgba(0, 212, 255, 0.5);
  color: var(--fc-accent, #00d4ff);
  font-size: 13px;
  padding: 7px 16px;
  border-radius: 18px;
  cursor: pointer;
  transition: background 0.15s ease;

  &:hover { background: rgba(0, 212, 255, 0.22); }
}

.fc-pill-enter-active,
.fc-pill-leave-active { transition: opacity 0.2s ease, transform 0.2s ease; }
.fc-pill-enter-from,
.fc-pill-leave-to { opacity: 0; transform: translateY(-6px); }

.sec-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: rgba(255, 82, 82, 0.08);
  border: 1px solid rgba(255, 82, 82, 0.4);
  color: #ff8a8a;
  font-size: 13px;
  padding: 10px 14px;
  border-radius: 8px;
}

.media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
  align-items: start; // 竖屏卡片变高时行内顶部对齐，不拉伸裁切

  .group-header {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 6px 0 0;

    .gh-line {
      flex: 1;
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fc-border));
    }

    .gh-line:last-child {
      background: linear-gradient(90deg, var(--fc-border), transparent);
    }

    .gh-label {
      font-size: 12px;
      color: var(--fc-muted);
      letter-spacing: 1px;
      padding: 2px 12px;
      background: rgba(26, 31, 78, 0.8);
      border-radius: 10px;
    }
  }
}

.sec-pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}

.tb-thumb {
  width: 74px;
  height: 44px;
  object-fit: contain; // 竖屏素材完整显示，不裁剪
  border-radius: 4px;
  background: #000;
  display: block;

  &-fallback {
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(135deg, #1a1f4e, #0a0e27);
    color: #3c4484;
    font-size: 18px;
  }
}

// 缩略图 tooltip 大图（尺寸与「现场直播-录制文件」保持一致）
.tb-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}

.tb-tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}

.tb-tag {
  font-size: 11px;
  line-height: 1.5;
  padding: 0 7px;
  border: 1px solid;
  border-radius: 9px;
  white-space: nowrap;
}

.tb-none {
  color: var(--fc-muted);
  font-size: 12px;
}

// 操作列按钮不换行
:deep(.el-table .op-col) {
  white-space: nowrap;
}

.bt-body {
  display: flex;
  flex-direction: column;
  gap: 14px;

  .bt-hint {
    color: var(--fc-muted);
    font-size: 13px;
    margin: 0;
  }

  .bt-select {
    width: 100%;
  }
}
</style>
