<template>
  <el-dialog
    :model-value="modelValue"
    :title="info?.title || '导出中'"
    width="420px"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :show-close="false"
    align-center
  >
    <div class="exp-body">
      <el-progress type="circle" :percentage="50" :indeterminate="true" :duration="2" :width="86" color="#00d4ff" />
      <div class="exp-text">
        <p class="exp-main">正在打包下载，请稍候…</p>
        <p class="exp-sub">已用时 {{ elapsed }} 秒</p>
        <p class="exp-sub">素材较多时打包耗时较长，请勿关闭页面</p>
      </div>
    </div>
    <template #footer>
      <el-button @click="$emit('cancel')">取消导出</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, watch, onUnmounted } from 'vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  info: { type: Object, default: null },
});
defineEmits(['cancel']);

const elapsed = ref(0);
let timer = null;

watch(() => props.modelValue, (v) => {
  if (v) {
    elapsed.value = 0;
    timer = setInterval(() => { elapsed.value += 1; }, 1000);
  } else if (timer) {
    clearInterval(timer);
    timer = null;
  }
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped lang="scss">
.exp-body {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 4px 0;
}

.exp-text {
  flex: 1;

  .exp-main {
    color: var(--fc-text, #e6e6e6);
    font-size: 14px;
    margin-bottom: 6px;
  }

  .exp-sub {
    color: var(--fc-muted, #8b8fa3);
    font-size: 12px;
    line-height: 1.8;
  }
}
</style>
