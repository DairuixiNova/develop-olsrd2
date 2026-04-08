<template>
  <div class="app-container dark">
    <Dashboard />
    <ErrorDisplay :error="globalError" @close="clearError" />
  </div>
</template>

<script setup>
import { ref, provide } from 'vue';
import ErrorDisplay from './components/ErrorDisplay.vue';
import Dashboard from './Dashboard.vue';

const globalError = ref(null);

function setError(error) {
  globalError.value = {
    title: error?.title || "请求错误",
    message: error?.message || JSON.stringify(error, null, 2)
  };
}

function clearError() {
  globalError.value = null;
}

provide("setError", setError);
provide("apiBase", { narrowband: "/api/narrowband" });
</script>

<style scoped>
.app-container {
  min-height: 100vh;
  background-color: #0a0e27;
}
</style>
