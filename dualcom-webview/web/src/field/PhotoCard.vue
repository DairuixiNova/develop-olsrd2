<template>
  <div
    class="photo-card"
    :class="{ selected: isSelected, 'select-mode': selectMode }"
    @click="onClick"
  >
    <div class="pc-check">
      <el-checkbox
        :model-value="isSelected"
        :disabled="!selectMode"
        @click.stop
        @update:model-value="store.toggleSelect(item.id)"
      />
    </div>
    <div
      class="pc-img-wrap"
      :style="{ aspectRatio: item.width && item.height ? `${item.width} / ${item.height}` : '4 / 3' }"
    >
      <el-tooltip placement="right" :hide-after="0">
        <template #content>
          <img :src="item.thumbnailUrl" class="pc-tooltip-img" alt="" />
        </template>
        <img
          :src="item.thumbnailUrl"
          :alt="item.originalFilename"
          :style="{ objectFit: item.width && item.height ? 'cover' : 'contain' }"
          loading="lazy"
          decoding="async"
        />
      </el-tooltip>
      <div class="pc-hover">
        <button class="pc-hover-btn" title="预览" @click.stop="$emit('preview', item)">
          <el-icon><View /></el-icon>
        </button>
        <button class="pc-hover-btn" title="下载" @click.stop="$emit('download', item)">
          <el-icon><Download /></el-icon>
        </button>
        <button class="pc-hover-btn danger" title="删除" @click.stop="$emit('delete', item)">
          <el-icon><Delete /></el-icon>
        </button>
      </div>
    </div>
    <div class="pc-meta">
      <span class="pc-name" :title="item.originalFilename">{{ item.originalFilename }}</span>
      <span class="pc-sub">
        <i v-if="item.deviceId" class="pc-device" :title="`设备：${formatDevice(item.deviceName, item.deviceId)}`">{{ formatDevice(item.deviceName, item.deviceId) }}</i>
        <span>{{ fmtTime(item.uploadedAt) }}</span>
      </span>
      <div v-if="item.tags?.length" class="pc-tags">
        <span
          v-for="t in item.tags"
          :key="t.id"
          class="pc-tag"
          :style="{ borderColor: t.color || '#00d4ff', color: t.color || '#00d4ff' }"
        >
          {{ t.name }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { View, Download, Delete } from '@element-plus/icons-vue';
import { formatTime, formatDevice } from './format';

const props = defineProps({
  item: { type: Object, required: true },
  store: { type: Object, required: true }, // useMediaList 返回值
});
const emit = defineEmits(['preview', 'download', 'delete']);

const selectMode = computed(() => props.store.selectMode.value);
const isSelected = computed(() => props.store.selected.value.has(props.item.id));
const fmtTime = (ms) => formatTime(ms);

function onClick() {
  if (selectMode.value) props.store.toggleSelect(props.item.id);
  else emit('preview', props.item);
}
</script>

<style scoped lang="scss">
.photo-card {
  position: relative;
  background: var(--fc-card);
  border: 1px solid var(--fc-border);
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    transform: translateY(-3px);
    border-color: var(--fc-accent, #00d4ff);
  }

  &.selected {
    border-color: var(--fc-accent, #00d4ff);
    box-shadow: 0 0 0 2px rgba(0, 212, 255, 0.45);
  }

  .pc-check {
    position: absolute;
    top: 6px;
    left: 6px;
    z-index: 3;
    display: none;
  }

  &.select-mode .pc-check {
    display: block;
  }

  .pc-img-wrap {
    position: relative;
    width: 100%;
    background: #000;

    img {
      width: 100%;
      height: 100%;
      display: block;
      background: #000;
    }
  }

  .pc-hover {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: rgba(6, 9, 24, 0.55);
    opacity: 0;
    transition: opacity 0.15s ease;
    // 不拦截指针事件，否则透明遮罩会挡住缩略图 tooltip 的触发
    pointer-events: none;
  }

  &:hover .pc-hover { opacity: 1; }

  .pc-hover-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: rgba(0, 212, 255, 0.85);
    color: #fff;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    transition: background 0.12s ease, transform 0.12s ease;
    pointer-events: auto;

    &:hover {
      background: #00d4ff;
      transform: scale(1.1);
    }

    &.danger { background: rgba(255, 82, 82, 0.85); }
    &.danger:hover { background: #ff5252; }
  }
}

// 网格大图 tooltip（tooltip 内容传送到 body，必须用顶层 scoped 类；尺寸与「录制文件/快照」一致）
.pc-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}

.photo-card {
  .pc-meta {
    padding: 8px 10px 10px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .pc-name {
    font-size: 12px;
    color: var(--fc-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pc-sub {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--fc-muted);

    .pc-device {
      font-style: normal;
      max-width: 60%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #9fb4ff;
    }
  }

  .pc-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
  }

  .pc-tag {
    font-size: 10px;
    line-height: 1.5;
    padding: 0 6px;
    border: 1px solid;
    border-radius: 8px;
    white-space: nowrap;
    max-width: 90px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
