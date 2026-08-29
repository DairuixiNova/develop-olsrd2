<template>
  <div>
    <header class="app-header">
      <h1 class="app-title">数据可视化监控平台</h1>
      <nav class="mode-switch" aria-label="监测模式切换">
        <RouterLink
          to="/broadband"
          class="mode-switch-item"
          :class="{ active: isBroadband }"
        >
          视频监测
        </RouterLink>
        <RouterLink
          to="/narrowband"
          class="mode-switch-item"
          :class="{ active: isNarrowband }"
        >
          传感器监测
        </RouterLink>
        <RouterLink
          to="/mqtt"
          class="mode-switch-item"
          :class="{ active: isMqtt }"
        >
          MQTT监控
        </RouterLink>
        <RouterLink
          to="/dualcom"
          class="mode-switch-item"
          :class="{ active: isDualcom }"
        >
          现场采集
        </RouterLink>
        <RouterLink
          to="/mesh"
          class="mode-switch-item"
          :class="{ active: isMesh }"
        >
          宽带链路监测
        </RouterLink>
      </nav>
    </header>

    <RouterView v-slot="{ Component }">
      <Transition name="mode-fade">
        <KeepAlive :include="['BroadbandDashboard', 'NarrowbandDashboard', 'MqttDashboard', 'FieldCollect', 'MeshTopology']">
          <component :is="Component" />
        </KeepAlive>
      </Transition>
    </RouterView>
    <ErrorDisplay :error="globalError" @close="clearError" />
  </div>
</template>

<script setup>
import { RouterLink, RouterView, useRoute } from "vue-router";
import { computed, provide, ref } from "vue";
import { ErrorDisplay } from "./modules/broadband";

const globalError = ref(null);
const route = useRoute();

//20260402新增：统一入口提供宽带/窄带快速切换，不改动各页面内部原始样式
const isBroadband = computed(() => route.path.startsWith("/broadband") || route.path === "/");
const isNarrowband = computed(() => route.path.startsWith("/narrowband"));
const isMqtt = computed(() => route.path.startsWith("/mqtt"));
const isDualcom = computed(() => route.path.startsWith("/dualcom"));
const isMesh = computed(() => route.path.startsWith("/mesh"));

//20260402新增：统一壳提供宽带页面所需的全局错误注入，避免迁移后 inject 失效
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

// 20260402新增：提供API基础路径，宽带用 /api/broadband，窄带用 /api/narrowband
provide("apiBase", {
  broadband: "/api/broadband",
  narrowband: "/api/narrowband"
});
</script>
