<template>
  <div class="fc-skeleton-grid">
    <div v-for="i in count" :key="i" class="fc-skeleton-card">
      <div class="sk-thumb"></div>
      <div class="sk-line w80"></div>
      <div class="sk-line w50"></div>
    </div>
  </div>
</template>

<script setup>
defineProps({
  count: { type: Number, default: 12 },
});
</script>

<style scoped lang="scss">
.fc-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
}

.fc-skeleton-card {
  background: var(--fc-card);
  border: 1px solid var(--fc-border);
  border-radius: 8px;
  overflow: hidden;
  padding-bottom: 10px;

  .sk-thumb {
    height: 120px;
    background: linear-gradient(100deg, #14183e 30%, #1d2354 50%, #14183e 70%);
    background-size: 200% 100%;
    animation: fc-shimmer 1.4s infinite linear;
  }

  .sk-line {
    height: 10px;
    border-radius: 4px;
    margin: 8px 10px 0;
    background: linear-gradient(100deg, #1a1f4e 30%, #232a5e 50%, #1a1f4e 70%);
    background-size: 200% 100%;
    animation: fc-shimmer 1.4s infinite linear;

    &.w80 { width: 80%; }
    &.w50 { width: 50%; }
  }
}

@keyframes fc-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
</style>
