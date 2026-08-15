<template>
  <div class="tag-editor">
    <div class="te-chips">
      <span
        v-for="t in assigned"
        :key="t.id"
        class="te-chip"
        :style="{ borderColor: t.color || '#00d4ff', color: t.color || '#00d4ff' }"
      >
        {{ t.name }}
        <i class="te-x" @click="$emit('remove', t.id)">×</i>
      </span>
      <span v-if="!assigned.length" class="te-none">暂无标签</span>
    </div>
    <div class="te-add">
      <el-select
        :model-value="null"
        placeholder="添加标签…"
        filterable
        size="small"
        class="te-select"
        @update:model-value="onPick"
      >
        <el-option
          v-for="t in available"
          :key="t.id"
          :value="t.id"
          :label="t.name"
        >
          <span class="te-option">
            <span class="te-dot" :style="{ background: t.color || '#00d4ff' }"></span>
            {{ t.name }}
          </span>
        </el-option>
      </el-select>
      <el-button size="small" text @click="$emit('manage')">
        <el-icon><Setting /></el-icon>
      </el-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { Setting } from '@element-plus/icons-vue';

const props = defineProps({
  allTags: { type: Array, default: () => [] },
  assigned: { type: Array, default: () => [] }, // [{id,name,color}]
});
const emit = defineEmits(['add', 'remove', 'manage']);

const available = computed(() =>
  props.allTags.filter((t) => !props.assigned.some((a) => a.id === t.id)));

function onPick(tagId) {
  if (tagId) emit('add', tagId);
}
</script>

<style scoped lang="scss">
.tag-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.te-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 24px;
  align-items: center;
}

.te-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  line-height: 1.6;
  padding: 0 8px;
  border: 1px solid;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);

  .te-x {
    cursor: pointer;
    font-style: normal;
    font-weight: bold;
    opacity: 0.65;

    &:hover { opacity: 1; }
  }
}

.te-none {
  font-size: 12px;
  color: var(--fc-muted);
}

.te-add {
  display: flex;
  align-items: center;
  gap: 6px;
}

.te-select { width: 180px; }

.te-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;

  .te-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
}
</style>
