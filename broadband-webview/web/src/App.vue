<template>
  <div class="app-container dark">
    <router-view />
    <ErrorDisplay :error="globalError" @close="clearError" />
  </div>
</template>

<script setup>
import { ref, provide } from 'vue';
import ErrorDisplay from './components/ErrorDisplay.vue';

const globalError = ref(null);

function setError(error) {
  globalError.value = {
    title: error.title || '请求错误',
    message: error.message || JSON.stringify(error, null, 2)
  };
}

function clearError() {
  globalError.value = null;
}

// 提供给子组件使用的全局错误处理
provide('setError', setError);
</script>

<style scoped>
.app-container {
  min-height: 100vh;
  background-color: #0a0e27;
}
</style>
