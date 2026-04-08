<template>
  <transition name="fade">
    <div v-if="visible" class="error-display">
      <div class="error-content">
        <div class="error-header">
          <span class="error-icon">⚠</span>
          <span class="error-title">{{ title }}</span>
          <button class="close-btn" @click="close">×</button>
        </div>
        <div class="error-body">
          <pre>{{ message }}</pre>
        </div>
        <div class="error-footer">
          <span class="error-time">{{ time }}</span>
          <el-button size="small" @click="copyError">复制错误</el-button>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup>
import { ref, watch } from 'vue';
import { ElMessage } from 'element-plus';

const props = defineProps({
  error: { type: Object, default: null }
});

const emit = defineEmits(['close']);

const visible = ref(false);
const title = ref('');
const message = ref('');
const time = ref('');

watch(() => props.error, (newError) => {
  if (newError) {
    title.value = newError.title || '错误';
    message.value = newError.message || String(newError);
    time.value = new Date().toLocaleTimeString();
    visible.value = true;
  }
}, { immediate: true });

function close() {
  visible.value = false;
  emit('close');
}

function copyError() {
  navigator.clipboard.writeText(message.value);
  ElMessage.success('错误信息已复制');
}
</script>

<style scoped lang="scss">
.error-display {
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 9999;
  max-width: 400px;
}

.error-content {
  background: #2a1a1a;
  border: 1px solid #ff5252;
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 4px 20px rgba(255, 82, 82, 0.3);
}

.error-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  background: rgba(255, 82, 82, 0.2);
  border-bottom: 1px solid rgba(255, 82, 82, 0.3);
}

.error-icon {
  font-size: 18px;
}

.error-title {
  flex: 1;
  font-weight: 600;
  color: #ff5252;
}

.close-btn {
  background: none;
  border: none;
  color: #8b8fa3;
  font-size: 20px;
  cursor: pointer;
  padding: 0 4px;

  &:hover {
    color: #fff;
  }
}

.error-body {
  padding: 12px 16px;
  max-height: 200px;
  overflow-y: auto;

  pre {
    margin: 0;
    font-family: 'Consolas', monospace;
    font-size: 12px;
    color: #ff8a80;
    white-space: pre-wrap;
    word-break: break-all;
  }
}

.error-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 16px;
  background: rgba(0, 0, 0, 0.2);
}

.error-time {
  font-size: 11px;
  color: #8b8fa3;
}

.fade-enter-active,
.fade-leave-active {
  transition: all 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateX(100px);
}
</style>
