<template>
  <div class="trend-panel">
    <button class="tp-toggle" @click="$emit('update:modelValue', !modelValue)">
      <span class="tp-toggle-label">
        近 7 日上传趋势
        <i v-if="!modelValue" class="tp-arrow">▸</i>
        <i v-else class="tp-arrow">▾</i>
      </span>
      <span v-if="!modelValue" class="tp-hint">点击展开</span>
    </button>

    <div v-show="modelValue" class="tp-body">
      <div v-if="error" class="tp-error">
        加载失败：{{ error }}
        <el-button size="small" text type="primary" @click="loadData">重试</el-button>
      </div>
      <div v-else ref="chartRef" class="tp-chart" :class="{ hidden: !chartReady }"></div>
      <div v-if="loading" class="tp-loading">加载中…</div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, nextTick, onUnmounted } from 'vue';
import * as echarts from 'echarts';
import { api } from './api';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
});
defineEmits(['update:modelValue']);

const chartRef = ref(null);
const loading = ref(false);
const error = ref('');
const chartReady = ref(false);
let chart = null;
let loaded = false;

async function loadData() {
  if (loaded) return;
  loading.value = true;
  error.value = '';
  try {
    const data = await api.dailyStats(7);
    loaded = true;
    await nextTick();
    renderChart(data);
  } catch (e) {
    error.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

function renderChart(data) {
  if (!chartRef.value || chart) return;
  chart = echarts.init(chartRef.value);
  const dates = data.map((d) => d.date.slice(5)); // MM-DD
  chart.setOption({
    backgroundColor: 'transparent',
    animation: false, // 嵌入式/低端设备：轻渲染
    grid: { left: 34, right: 14, top: 26, bottom: 24 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#1a1f4e',
      borderColor: '#2a2f5a',
      textStyle: { color: '#e6e6e6', fontSize: 12 },
    },
    legend: {
      data: ['照片', '录像'],
      textStyle: { color: '#8b8fa3', fontSize: 11 },
      top: 0,
      right: 0,
      itemWidth: 12,
      itemHeight: 8,
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisLine: { lineStyle: { color: '#2a2f5a' } },
      axisLabel: { color: '#8b8fa3', fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      splitLine: { lineStyle: { color: 'rgba(42,47,90,0.5)' } },
      axisLabel: { color: '#8b8fa3', fontSize: 11 },
    },
    series: [
      {
        name: '照片',
        type: 'bar',
        barWidth: 10,
        data: data.map((d) => d.images),
        itemStyle: { color: '#00d4ff', borderRadius: [3, 3, 0, 0] },
      },
      {
        name: '录像',
        type: 'bar',
        barWidth: 10,
        data: data.map((d) => d.videos),
        itemStyle: { color: '#7b61ff', borderRadius: [3, 3, 0, 0] },
      },
    ],
  });
  chartReady.value = true;
}

function destroyChart() {
  if (chart) {
    chart.dispose();
    chart = null;
    chartReady.value = false;
  }
}

watch(() => props.modelValue, (v) => {
  if (v) {
    loadData();
    // 展开后布局可能变化，稍后 resize
    setTimeout(() => chart?.resize(), 60);
  } else {
    destroyChart();
  }
});

onUnmounted(() => {
  destroyChart();
});
</script>

<style scoped lang="scss">
.trend-panel {
  background: var(--fc-panel, #14183e);
  border: 1px solid var(--fc-border, #2a2f5a);
  border-radius: 12px;
  margin-bottom: 20px;
  overflow: hidden;
}

.tp-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: transparent;
  border: none;
  color: var(--fc-text, #e6e6e6);
  font-size: 14px;
  padding: 12px 18px;
  cursor: pointer;

  &:hover { background: rgba(0, 212, 255, 0.04); }

  .tp-toggle-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;

    .tp-arrow {
      font-style: normal;
      color: var(--fc-accent, #00d4ff);
    }
  }

  .tp-hint {
    font-size: 12px;
    color: var(--fc-muted, #8b8fa3);
  }
}

.tp-body {
  position: relative;
  padding: 0 14px 12px;
}

.tp-chart {
  height: 200px;
  width: 100%;

  &.hidden { visibility: hidden; }
}

.tp-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--fc-muted, #8b8fa3);
  font-size: 13px;
}

.tp-error {
  padding: 26px 0;
  text-align: center;
  color: #ff8a8a;
  font-size: 13px;
}
</style>
