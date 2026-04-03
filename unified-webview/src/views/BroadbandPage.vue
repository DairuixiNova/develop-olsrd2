<template>
  <section class="panel">
    <div class="panel-head">
      <h2>宽带页面（阶段1占位）</h2>
      <button class="btn" :disabled="loading" @click="runHealthCheck">
        {{ loading ? "检查中..." : "检查宽带后端健康" }}
      </button>
    </div>

    <p class="desc">阶段1已建立统一壳路由。阶段2将把宽带现有 Vue 页面接入这里。</p>

    <ul class="kv-list">
      <li><span>API 前缀</span><strong>{{ cfg.apiPrefix }}</strong></li>
      <li><span>WS 前缀</span><strong>{{ cfg.wsPrefix }}</strong></li>
      <li><span>建议健康接口</span><strong>{{ healthPath }}</strong></li>
      <li><span>WS 示例地址</span><strong>{{ wsSample }}</strong></li>
    </ul>

    <pre class="result-box">{{ resultText }}</pre>
  </section>
</template>

<script setup>
import { computed, ref } from "vue";
import { buildApiUrl, buildWsUrl, checkHealth, gatewayConfig } from "../services/gateway.js";

const loading = ref(false);
const resultText = ref("尚未检查");
const cfg = gatewayConfig.broadband;

const healthPath = computed(() => buildApiUrl("broadband", "/health"));
const wsSample = computed(() => buildWsUrl("broadband", "/live"));

async function runHealthCheck() {
  loading.value = true;
  try {
    const result = await checkHealth("broadband");
    resultText.value = JSON.stringify(result, null, 2);
  } catch (error) {
    resultText.value = `health check failed: ${error.message}`;
  } finally {
    loading.value = false;
  }
}
</script>
