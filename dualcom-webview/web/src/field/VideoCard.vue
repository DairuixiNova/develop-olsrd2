<template>
  <div
    class="video-card"
    :class="{ selected: isSelected, 'select-mode': selectMode }"
    @click="onClick"
  >
    <div class="vc-check">
      <el-checkbox
        :model-value="isSelected"
        :disabled="!selectMode"
        @click.stop
        @update:model-value="store.toggleSelect(item.id)"
      />
    </div>
    <div
      class="vc-thumb-wrap"
      :style="{ aspectRatio: item.width && item.height ? `${item.width} / ${item.height}` : '4 / 3' }"
    >
      <el-tooltip v-if="thumb" placement="right" :hide-after="0">
        <template #content>
          <img :src="thumb" class="vc-tooltip-img" alt="" />
        </template>
        <img
          :src="thumb"
          alt="视频预览"
          :style="{ objectFit: item.width && item.height ? 'cover' : 'contain' }"
          loading="lazy"
          decoding="async"
        />
      </el-tooltip>
      <div v-else class="vc-thumb-fallback">
        <el-icon><VideoCamera /></el-icon>
      </div>
      <span v-if="item.durationMs" class="vc-duration">{{ fmtDuration(item.durationMs) }}</span>
      <div class="vc-hover">
        <button class="vc-hover-btn" title="播放" @click.stop="$emit('preview', item)">
          <el-icon><VideoPlay /></el-icon>
        </button>
        <button class="vc-hover-btn" title="下载" @click.stop="$emit('download', item)">
          <el-icon><Download /></el-icon>
        </button>
        <button class="vc-hover-btn danger" title="删除" @click.stop="$emit('delete', item)">
          <el-icon><Delete /></el-icon>
        </button>
      </div>
    </div>
    <div class="vc-meta">
      <span class="vc-name" :title="item.originalFilename">{{ item.originalFilename }}</span>
      <span class="vc-sub">
        <i v-if="item.deviceId" class="vc-device" :title="`设备：${formatDevice(item.deviceName, item.deviceId)}`">{{ formatDevice(item.deviceName, item.deviceId) }}</i>
        <span>{{ fmtTime(item.uploadedAt) }} · {{ fmtSize(item.size) }}</span>
      </span>
      <div v-if="item.tags?.length" class="vc-tags">
        <span
          v-for="t in item.tags"
          :key="t.id"
          class="vc-tag"
          :style="{ borderColor: t.color || '#7b61ff', color: t.color || '#7b61ff' }"
        >
          {{ t.name }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { VideoPlay, Download, Delete, VideoCamera } from '@element-plus/icons-vue';
import { formatTime, formatSize, formatDuration, formatDevice } from './format';

const props = defineProps({
  item: { type: Object, required: true },
  store: { type: Object, required: true },
  thumb: { type: String, default: '' },
});
const emit = defineEmits(['preview', 'download', 'delete']);

const selectMode = computed(() => props.store.selectMode.value);
const isSelected = computed(() => props.store.selected.value.has(props.item.id));
const fmtTime = (ms) => formatTime(ms);
const fmtSize = (b) => formatSize(b);
const fmtDuration = (ms) => formatDuration(ms);

function onClick() {
  if (selectMode.value) props.store.toggleSelect(props.item.id);
  else emit('preview', props.item);
}
</script>

<style scoped lang="scss">
.video-card {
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

  .vc-check {
    position: absolute;
    top: 6px;
    left: 6px;
    z-index: 3;
    display: none;
  }

  &.select-mode .vc-check {
    display: block;
  }

  .vc-thumb-wrap {
    position: relative;
    width: 100%;
    background: linear-gradient(135deg, #1a1f4e, #0a0e27);

    img {
      width: 100%;
      height: 100%;
      display: block;
      background: #000;
    }
  }

  .vc-thumb-fallback {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 34px;
    color: #3c4484;
  }

  .vc-duration {
    position: absolute;
    right: 6px;
    bottom: 6px;
    background: rgba(0, 0, 0, 0.65);
    color: #fff;
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 4px;
    pointer-events: none;
  }

  .vc-hover {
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

  &:hover .vc-hover { opacity: 1; }

  .vc-hover-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: rgba(123, 97, 255, 0.85);
    color: #fff;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    transition: background 0.12s ease, transform 0.12s ease;
    pointer-events: auto;

    &:hover {
      background: #7b61ff;
      transform: scale(1.1);
    }

    &.danger { background: rgba(255, 82, 82, 0.85); }
    &.danger:hover { background: #ff5252; }
  }
}

// 网格大图 tooltip（tooltip 内容传送到 body，必须用顶层 scoped 类；尺寸与「录制文件/快照」一致）
.vc-tooltip-img {
  display: block;
  max-width: min(320px, 62vw);
  max-height: min(320px, 55vh);
  border-radius: 4px;
  background: #000;
}

.video-card {
  .vc-meta {
    padding: 8px 10px 10px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .vc-name {
    font-size: 12px;
    color: var(--fc-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .vc-sub {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--fc-muted);

    .vc-device {
      font-style: normal;
      max-width: 50%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #9fb4ff;
    }
  }

  .vc-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
  }

  .vc-tag {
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
