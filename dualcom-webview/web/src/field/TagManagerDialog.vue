<template>
  <el-dialog
    :model-value="modelValue"
    title="标签管理"
    width="520px"
    destroy-on-close
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <!-- 新建 -->
    <div class="tag-create">
      <el-input
        v-model="newName"
        placeholder="新标签名称（≤30 字）"
        maxlength="30"
        class="tag-create-input"
        @keyup.enter="doCreate"
      />
      <div class="color-swatches">
        <span
          v-for="c in TAG_COLORS"
          :key="c"
          class="swatch"
          :class="{ active: newColor === c }"
          :style="{ background: c }"
          @click="newColor = c"
        ></span>
      </div>
      <el-button type="primary" :loading="creating" :disabled="!newName.trim()" @click="doCreate">
        添加
      </el-button>
    </div>

    <!-- 列表 -->
    <div class="tag-list">
      <div v-if="state.tags.length === 0" class="tag-none">还没有标签，先在上方创建一个吧</div>
      <div v-for="t in state.tags" :key="t.id" class="tag-row">
        <span class="tag-dot" :style="{ background: t.color || '#00d4ff' }"></span>
        <span class="tag-name" :title="t.name">{{ t.name }}</span>
        <span class="tag-count">照片 {{ t.photoCount }} · 录像 {{ t.videoCount }}</span>
        <el-button
          size="small"
          text
          type="danger"
          :loading="deletingId === t.id"
          @click="doRemove(t)"
        >
          删除
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<script setup>
import { ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useTags, TAG_COLORS } from './useTags';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'changed']);

const { state, load, create, remove } = useTags();

const newName = ref('');
const newColor = ref(TAG_COLORS[0]);
const creating = ref(false);
const deletingId = ref(null);

watch(() => props.modelValue, (v) => {
  if (v) load();
});

async function doCreate() {
  const name = newName.value.trim();
  if (!name) return;
  creating.value = true;
  try {
    await create(name, newColor.value);
    newName.value = '';
    ElMessage.success(`标签「${name}」已创建`);
    emit('changed');
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '创建失败');
  } finally {
    creating.value = false;
  }
}

async function doRemove(t) {
  try {
    await ElMessageBox.confirm(
      `删除标签「${t.name}」？素材上的该标签会被一并移除，素材本身不受影响。`,
      '删除标签',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch (_) {
    return;
  }
  deletingId.value = t.id;
  try {
    await remove(t.id);
    ElMessage.success('已删除');
    emit('changed');
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '删除失败');
  } finally {
    deletingId.value = null;
  }
}
</script>

<style scoped lang="scss">
.tag-create {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--fc-card);
  border: 1px solid var(--fc-border);
  border-radius: 8px;
  margin-bottom: 16px;
}

.tag-create-input {
  width: 100%;
}

.color-swatches {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;

  .swatch {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    cursor: pointer;
    border: 2px solid transparent;
    transition: transform 0.12s ease;

    &:hover { transform: scale(1.15); }

    &.active {
      border-color: #fff;
      box-shadow: 0 0 6px rgba(255, 255, 255, 0.6);
    }
  }
}

.tag-list {
  max-height: 300px;
  overflow-y: auto;
}

.tag-none {
  text-align: center;
  color: var(--fc-muted);
  font-size: 13px;
  padding: 24px 0;
}

.tag-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 6px;

  &:hover { background: rgba(0, 212, 255, 0.05); }

  .tag-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .tag-name {
    color: var(--fc-text);
    font-size: 14px;
    flex-shrink: 0;
  }

  .tag-count {
    flex: 1;
    color: var(--fc-muted);
    font-size: 12px;
  }
}
</style>
