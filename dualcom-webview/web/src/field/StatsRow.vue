<template>
  <div class="stats-row">
    <div
      v-for="card in cards"
      :key="card.key"
      class="stat-card"
      :class="[card.cls, { 'fc-live-error': card.error }]"
      :style="{ '--accent': card.accent }"
      :title="card.tip"
      @click="$emit('jump', card.key)"
    >
      <span class="stat-label">{{ card.label }}</span>
      <span class="stat-value" :class="{ dim: card.error }">
        <i v-if="card.key === 'live' && !card.error" class="pulse-dot"></i>
        <i v-if="card.key === 'live' && card.error" class="err-dot"></i>
        {{ card.value }}
      </span>
      <span class="stat-sub">
        <template v-if="card.error">直播服务器异常，数据可能过期</template>
        <template v-else>{{ card.sub }}<i v-if="card.jumpable" class="stat-jump">↗</i></template>
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  stats: {
    type: Object,
    default: () => ({
      imagesTotal: 0, imagesToday: 0, videosTotal: 0, videosToday: 0, devicesTotal: 0,
    }),
  },
  liveCount: { type: Number, default: 0 },
  liveError: { type: String, default: '' }, // 直播服务异常（空串为正常）
});
defineEmits(['jump']);

const cards = computed(() => [
  { key: 'imagesTotal', label: '照片总数', value: props.stats.imagesTotal, sub: '累计上传', accent: '#00d4ff', jumpable: true, tip: '点击查看全部照片', error: false },
  { key: 'imagesToday', label: '今日照片', value: props.stats.imagesToday, sub: '今日 00:00 起', accent: '#7b61ff', jumpable: true, tip: '点击查看今日照片', error: false },
  { key: 'videosTotal', label: '录像总数', value: props.stats.videosTotal, sub: '累计上传', accent: '#00c853', jumpable: true, tip: '点击查看全部录像', error: false },
  { key: 'videosToday', label: '今日录像', value: props.stats.videosToday, sub: '今日 00:00 起', accent: '#f7ba2a', jumpable: true, tip: '点击查看今日录像', error: false },
  { key: 'devicesTotal', label: '上传设备数', value: props.stats.devicesTotal, sub: '去重设备', accent: '#ff6ec7', jumpable: false, tip: '', error: false },
  { key: 'live', label: '当前直播路数', value: props.liveCount, sub: '实时', accent: '#ff5252', cls: 'live', jumpable: true, tip: '点击查看现场直播', error: !!props.liveError },
]);
</script>

<style scoped lang="scss">
.stats-row {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 16px;
  margin-bottom: 20px;

  @media (max-width: 1200px) {
    grid-template-columns: repeat(3, 1fr);
  }

  @media (max-width: 640px) {
    grid-template-columns: repeat(2, 1fr);
  }
}

.stat-card {
  --accent: #00d4ff;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px 12px;
  background: linear-gradient(160deg, rgba(26, 31, 78, 0.9), rgba(10, 14, 39, 0.9));
  border: 1px solid #2a2f5a;
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.15s ease, border-color 0.15s ease;

  &:hover {
    transform: translateY(-2px);
    border-color: var(--accent);
  }

  &::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    background: linear-gradient(90deg, transparent, var(--accent), transparent);
    opacity: 0.8;
  }

  .stat-label {
    font-size: 12px;
    letter-spacing: 1px;
    color: #8b8fa3;
  }

  .stat-value {
    font-size: 30px;
    font-weight: 600;
    line-height: 1.15;
    color: #fff;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: center;
    gap: 8px;

    &.dim {
      color: #6b6f85;
    }
  }

  .stat-sub {
    font-size: 11px;
    color: var(--accent);
    opacity: 0.75;
    display: inline-flex;
    align-items: center;
    gap: 5px;

    .stat-jump {
      opacity: 0;
      transition: opacity 0.15s ease;
    }
  }

  &:hover .stat-sub .stat-jump {
    opacity: 1;
  }

  &.live {
    border-color: rgba(255, 82, 82, 0.45);

    .pulse-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
      box-shadow: 0 0 8px var(--accent);
      animation: stat-pulse 1.6s ease-in-out infinite;
    }

    .err-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
      opacity: 0.5;
    }
  }

  &.fc-live-error {
    border-color: rgba(255, 82, 82, 0.8);
    background: linear-gradient(160deg, rgba(60, 18, 24, 0.9), rgba(10, 14, 39, 0.9));

    .stat-sub {
      color: #ff8a8a;
      opacity: 1;
    }
  }
}

@keyframes stat-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.8); }
}
</style>
