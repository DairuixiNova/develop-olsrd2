<template>
  <div class="rot-media" :style="{ aspectRatio: boxAspect, maxHeight }">
    <div class="rot-media-inner" :style="{ transform: rotTransform }">
      <slot />
    </div>
  </div>
</template>

<script setup>
/**
 * 自适应宽高比媒体容器：
 *  - boxAspect 按真实宽高比（横屏 16:9 / 竖屏 9:16）定容器，内容 object-fit: contain 完整显示不裁剪
 *  - rotation 90/270 时容器宽高比互换 + 内容旋转（FLV/WebRTC 无旋转元数据时的手动兜底）
 *  - contain 保证媒体在自身方向内不越界，旋转后足迹仍落在（互换后的）容器内 → 永不裁剪
 */
import { computed } from 'vue';

const props = defineProps({
  width: { type: Number, default: null },
  height: { type: Number, default: null },
  rotation: { type: Number, default: 0 },
  maxHeight: { type: String, default: 'none' },
});

const hasDims = computed(() => props.width > 0 && props.height > 0);
const swapped = computed(() => props.rotation === 90 || props.rotation === 270);

const boxAspect = computed(() => {
  if (hasDims.value) {
    const [w, h] = [props.width, props.height];
    return swapped.value ? `${h} / ${w}` : `${w} / ${h}`;
  }
  return swapped.value ? '9 / 16' : '16 / 9';
});

const rotTransform = computed(() => {
  const map = { 0: 'none', 90: 'rotate(90deg)', 180: 'rotate(180deg)', 270: 'rotate(270deg)' };
  return map[props.rotation] || 'none';
});
</script>

<style scoped>
.rot-media {
  position: relative;
  width: 100%;
  background: #000;
  overflow: hidden;
}

.rot-media-inner {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
