<template>
  <div class="fc-empty">
    <div class="fc-empty-icon">{{ icon }}</div>
    <p class="fc-empty-title">{{ title }}</p>
    <p v-if="desc" class="fc-empty-desc">{{ desc }}</p>
    <div v-if="$slots.default" class="fc-empty-actions">
      <slot />
    </div>
  </div>
</template>

<script setup>
defineProps({
  icon: { type: String, default: '🗂' },
  title: { type: String, default: '暂无内容' },
  desc: { type: String, default: '' },
});
</script>

<style scoped lang="scss">
.fc-empty {
  text-align: center;
  padding: 48px 20px;
  border: 1px dashed var(--fc-border);
  border-radius: 10px;

  &-icon {
    font-size: 40px;
    line-height: 1;
    margin-bottom: 12px;
    opacity: 0.9;
  }

  &-title {
    font-size: 15px;
    color: var(--fc-text);
    margin-bottom: 6px;
  }

  &-desc {
    font-size: 13px;
    color: var(--fc-muted);
    line-height: 1.7;
    max-width: 420px;
    margin: 0 auto;
  }

  &-actions {
    margin-top: 16px;
    display: flex;
    justify-content: center;
    gap: 10px;
    flex-wrap: wrap;
  }
}
</style>
