<template>
  <div class="stats-panel dashboard-card">
    <div class="stats-icon" :style="{ background: `linear-gradient(135deg, ${color}, ${color}44)` }">
      <svg v-if="icon === 'video'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"/>
      </svg>
      <svg v-else-if="icon === 'bandwidth'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M2 20h20v-4H2v4zm2-3h2v2H4v-2zM2 4v4h20V4H2zm4 3H4V5h2v2zm-4 7h20v-4H2v4zm2-3h2v2H4v-2z"/>
      </svg>
      <svg v-else-if="icon === 'eye'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z"/>
      </svg>
      <svg v-else-if="icon === 'server'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M2 20h20v-4H2v4zm2-3h2v2H4v-2zM2 4v4h20V4H2zm4 3H4V5h2v2zm-4 7h20v-4H2v4zm2-3h2v2H4v-2z"/>
      </svg>
    </div>
    <div class="stats-content">
      <div class="stats-value">{{ value }}</div>
      <div class="stats-title">{{ title }}</div>
    </div>
    <div v-if="unit" class="stats-unit">{{ unit }}</div>
  </div>
</template>

<script setup>
defineProps({
  title: { type: String, required: true },
  value: { type: [String, Number], required: true },
  unit: { type: String, default: '' },
  icon: { type: String, default: 'video' },
  color: { type: String, default: '#00d4ff' }
});
</script>

<style scoped lang="scss">
.stats-panel {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 24px;
}

.stats-icon {
  width: 56px;
  height: 56px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  svg {
    width: 28px;
    height: 28px;
    color: #fff;
  }
}

.stats-content {
  flex: 1;
  min-width: 0;
}

.stats-value {
  font-size: 28px;
  font-weight: 700;
  color: #fff;
  line-height: 1.2;
}

.stats-title {
  font-size: 14px;
  color: #8b8fa3;
  margin-top: 4px;
}

.stats-unit {
  font-size: 14px;
  color: #8b8fa3;
}
</style>
