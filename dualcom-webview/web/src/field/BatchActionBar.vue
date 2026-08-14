<template>
  <div class="batch-bar">
    <span class="batch-count">
      <el-checkbox
        :model-value="allPageSelected"
        @update:model-value="toggleAllPage"
      >
        全选本页
      </el-checkbox>
      已选 <b>{{ count }}</b> 项
    </span>
    <div class="batch-actions">
      <el-button v-if="showTag" size="small" @click="$emit('tag')">
        <el-icon><PriceTag /></el-icon>打标签
      </el-button>
      <el-button size="small" type="primary" plain @click="$emit('export')">
        <el-icon><Download /></el-icon>导出
      </el-button>
      <el-button size="small" type="danger" plain @click="$emit('delete')">
        <el-icon><Delete /></el-icon>删除
      </el-button>
      <el-button size="small" text @click="$emit('cancel')">取消选择</el-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { PriceTag, Download, Delete } from '@element-plus/icons-vue';

const props = defineProps({
  count: { type: Number, default: 0 },
  allPageSelected: { type: Boolean, default: false },
  showTag: { type: Boolean, default: true },
});
const emit = defineEmits(['tag', 'export', 'delete', 'cancel', 'toggle-all']);

function toggleAllPage(v) {
  emit('toggle-all', v);
}
</script>

<style scoped lang="scss">
.batch-bar {
  position: sticky;
  bottom: 12px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 16px;
  background: linear-gradient(160deg, rgba(26, 31, 78, 0.96), rgba(16, 20, 47, 0.96));
  border: 1px solid rgba(0, 212, 255, 0.35);
  border-radius: 10px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);

  .batch-count {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--fc-muted);
    font-size: 13px;

    b {
      color: var(--fc-accent, #00d4ff);
      font-size: 15px;
    }
  }

  .batch-actions {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
}
</style>
