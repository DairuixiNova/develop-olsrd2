<template>
  <div class="media-toolbar">
    <div class="tb-row">
      <el-input
        v-model="store.keyword.value"
        :placeholder="keywordPlaceholder"
        clearable
        class="tb-search"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>

      <el-select
        v-model="store.deviceId.value"
        placeholder="全部设备"
        clearable
        filterable
        class="tb-device"
      >
        <el-option
          v-for="d in devices"
          :key="d.deviceId"
          :value="d.deviceId"
          :label="deviceLabel(d)"
        />
      </el-select>

      <el-select
        :model-value="store.tagIds.value"
        placeholder="全部标签"
        clearable
        multiple
        collapse-tags
        class="tb-tags"
        @update:model-value="store.tagIds.value = $event"
      >
        <el-option v-for="t in tags" :key="t.id" :value="t.id" :label="t.name">
          <span class="tag-option">
            <span class="tag-option-dot" :style="{ background: t.color || '#00d4ff' }"></span>
            {{ t.name }}
          </span>
        </el-option>
      </el-select>

      <el-button text @click="tagManagerVisible = true" class="tb-tag-manage">
        <el-icon><Setting /></el-icon>
      </el-button>

      <el-date-picker
        v-model="store.dateRange.value"
        type="datetimerange"
        range-separator="~"
        start-placeholder="开始时间"
        end-placeholder="结束时间"
        :shortcuts="dateShortcuts"
        class="tb-date"
      />

      <el-select v-model="store.sort.value" class="tb-sort">
        <el-option v-for="o in sortOptions" :key="o.value" :value="o.value" :label="o.label" />
      </el-select>

      <el-button
        class="tb-order"
        @click="store.order.value = store.order.value === 'desc' ? 'asc' : 'desc'"
      >
        <el-icon>
          <Top v-if="store.order.value === 'desc'" />
          <Bottom v-else />
        </el-icon>
      </el-button>

      <el-segmented
        :model-value="store.viewMode.value"
        :options="viewOptions"
        class="tb-view"
        @update:model-value="onViewModeChange"
      />

      <el-button :loading="store.loading.value" @click="store.reload()">
        <el-icon><Refresh /></el-icon>
      </el-button>

      <!-- 网格模式才需要「选择」开关；列表模式复选框常显（参考 现场直播-录制文件） -->
      <el-button
        v-if="store.viewMode.value === 'grid'"
        :type="store.selectMode.value ? 'warning' : 'default'"
        plain
        @click="store.toggleSelectMode()"
      >
        {{ store.selectMode.value ? '退出选择' : '选择' }}
      </el-button>
      <el-button
        v-if="store.viewMode.value === 'list' || store.selectMode.value"
        size="small"
        @click="store.selectAllPage()"
      >
        选择全部
      </el-button>
      <el-button
        v-if="store.viewMode.value === 'list' || store.selectMode.value"
        size="small"
        @click="store.clearSelection()"
      >
        全部取消选择
      </el-button>
    </div>

    <div v-if="store.hasFilters.value" class="tb-row tb-chips">
      <span v-if="store.keyword.value" class="chip">
        搜索：{{ store.keyword.value }}
        <i class="chip-x" @click="store.keyword.value = ''">×</i>
      </span>
      <span v-if="store.deviceId.value" class="chip">
        设备：{{ store.deviceId.value }}
        <i class="chip-x" @click="store.deviceId.value = ''">×</i>
      </span>
      <span v-for="t in activeTagObjs" :key="t.id" class="chip">
        <span class="chip-dot" :style="{ background: t.color || '#00d4ff' }"></span>
        {{ t.name }}
        <i class="chip-x" @click="removeTag(t.id)">×</i>
      </span>
      <span v-if="store.dateRange.value" class="chip">
        {{ dateChipLabel }}
        <i class="chip-x" @click="store.dateRange.value = null">×</i>
      </span>
      <el-button text type="primary" size="small" @click="store.clearFilters()">清除全部</el-button>
    </div>
  </div>

  <TagManagerDialog v-model="tagManagerVisible" @changed="$emit('tags-changed')" />
</template>

<script setup>
import { computed, ref } from 'vue';
import { Search, Refresh, Top, Bottom, Setting } from '@element-plus/icons-vue';
import TagManagerDialog from './TagManagerDialog.vue';
import { todayRange, yesterdayRange, thisWeekRange, thisMonthRange, formatTime, formatDevice } from './format';

const props = defineProps({
  store: { type: Object, required: true },   // useMediaList 返回值
  devices: { type: Array, default: () => [] },
  tags: { type: Array, default: () => [] },
  sortOptions: {
    type: Array,
    default: () => [
      { value: 'time', label: '时间' },
      { value: 'size', label: '大小' },
      { value: 'name', label: '文件名' },
    ],
  },
  keywordPlaceholder: { type: String, default: '搜索文件名/备注/设备' },
});
defineEmits(['tags-changed']);

const tagManagerVisible = ref(false);

const dateShortcuts = [
  { text: '今天', value: todayRange },
  { text: '昨天', value: yesterdayRange },
  { text: '本周', value: thisWeekRange },
  { text: '本月', value: thisMonthRange },
];

const viewOptions = [
  { label: '网格', value: 'grid', icon: 'Grid' },
  { label: '列表', value: 'list', icon: 'List' },
];

const activeTagObjs = computed(() => props.tags.filter((t) => props.store.tagIds.value.includes(t.id)));

const dateChipLabel = computed(() => {
  const r = props.store.dateRange.value;
  if (!r) return '';
  return `${formatTime(r[0])} ~ ${formatTime(r[1])}`;
});

function deviceLabel(d) {
  const name = formatDevice(d.deviceName, d.deviceId);
  return `${name}（照片${d.photoCount}/录像${d.videoCount}）`;
}

function removeTag(id) {
  props.store.tagIds.value = props.store.tagIds.value.filter((t) => t !== id);
}

// 切换视图时退出选择态并清空（参考 现场直播-录制文件）
function onViewModeChange(v) {
  props.store.viewMode.value = v;
  props.store.toggleSelectMode(false);
}
</script>

<style scoped lang="scss">
.media-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tb-row {
  display: flex;
  align-items: center;
  gap: 6px;
  // 与「现场直播」工具栏一致：所有控件保持在同一行（宽度已压缩，正常窗口无需滚动）
  flex-wrap: nowrap;

  > * {
    flex-shrink: 0;
  }
}

.tb-search { width: 150px; }
.tb-device { width: 160px; }
.tb-tags { width: 130px; }
// EP 的日期编辑器默认 flex:1 0 auto 会吸收整行剩余宽度，且 scoped 属性落不到组件根节点，
// 必须用 :deep 同时固定 flex 与宽度（与「录制文件」的 210px 观感一致）
.tb-date,
:deep(.tb-date) {
  width: 220px;
  flex: 0 0 220px;
}
.tb-sort { width: 90px; }

.tb-tag-manage {
  margin-left: -12px;
  padding: 6px;
}

.tag-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;

  .tag-option-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
}

.tb-chips {
  padding: 6px 10px;
  background: var(--fc-card);
  border-radius: 6px;

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: rgba(0, 212, 255, 0.12);
    border: 1px solid rgba(0, 212, 255, 0.35);
    color: var(--fc-accent, #00d4ff);
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 10px;

    .chip-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      display: inline-block;
    }

    .chip-x {
      cursor: pointer;
      font-style: normal;
      font-weight: bold;
      opacity: 0.7;

      &:hover { opacity: 1; }
    }
  }
}
</style>
