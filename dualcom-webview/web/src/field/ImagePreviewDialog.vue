<template>
  <el-dialog
    :model-value="modelValue"
    :title="item ? item.originalFilename : '照片预览'"
    width="78%"
    destroy-on-close
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
    @closed="onClosed"
  >
    <div v-if="item" class="img-preview" tabindex="0" @keydown="onKey">
      <div class="ip-stage">
        <img
          :src="item.url"
          :alt="item.originalFilename"
          class="ip-img"
          :class="{ zoomed }"
          @click="zoomed = !zoomed"
        />
        <div class="ip-hint">点击图片切换 适应 / 原始大小，← → 切换上/下一张</div>
        <button v-if="hasPrev" class="ip-nav prev" title="上一张" @click="$emit('step', -1)">‹</button>
        <button v-if="hasNext" class="ip-nav next" title="下一张" @click="$emit('step', 1)">›</button>
      </div>

      <div class="ip-info">
        <div class="ip-field">
          <label>备注</label>
          <el-input
            v-model="remarkText"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
            placeholder="添加备注，方便日后检索"
          />
          <el-button
            size="small"
            type="primary"
            plain
            :loading="savingRemark"
            :disabled="remarkText === (item.remark || '')"
            @click="saveRemark"
          >
            保存备注
          </el-button>
        </div>

        <div class="ip-field">
          <label>标签</label>
          <TagEditor
            :all-tags="tagState.tags"
            :assigned="item.tags || []"
            @add="addTag"
            @remove="removeTag"
            @manage="tagManagerVisible = true"
          />
        </div>

        <div class="ip-meta">
          <p><b>设备号：</b>{{ item.deviceId || '（无）' }}</p>
          <p><b>尺寸：</b>{{ item.width || '?' }} × {{ item.height || '?' }}</p>
          <p><b>大小：</b>{{ fmtSize(item.size) }}</p>
          <p><b>上传时间：</b>{{ fmtTime(item.uploadedAt) }}</p>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button
        v-if="item"
        type="danger"
        plain
        :loading="deleting"
        @click="doDelete"
      >
        删除
      </el-button>
      <el-button v-if="item" @click="store.downloadItem(item)">
        <el-icon><Download /></el-icon>下载
      </el-button>
      <el-button @click="$emit('update:modelValue', false)">关闭</el-button>
    </template>
  </el-dialog>

  <TagManagerDialog v-model="tagManagerVisible" @changed="loadTags(true)" />
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Download } from '@element-plus/icons-vue';
import TagEditor from './TagEditor.vue';
import TagManagerDialog from './TagManagerDialog.vue';
import { useTags } from './useTags';
import { formatTime, formatSize } from './format';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  store: { type: Object, required: true }, // useMediaList 返回值
  itemId: { type: Number, default: null },
});
const emit = defineEmits(['update:modelValue', 'step']);

const { state: tagState, load: loadTags } = useTags();
const tagManagerVisible = ref(false);

const item = computed(() => props.store.items.value.find((i) => i.id === props.itemId) || null);
const idx = computed(() => props.store.items.value.findIndex((i) => i.id === props.itemId));
const hasPrev = computed(() => idx.value > 0);
const hasNext = computed(() => idx.value >= 0 && idx.value < props.store.items.value.length - 1);

const zoomed = ref(false);
const remarkText = ref('');
const savingRemark = ref(false);
const deleting = ref(false);
const tagBusy = ref(false);

watch(item, (v) => {
  if (v) remarkText.value = v.remark || '';
});

function onClosed() {
  zoomed.value = false;
}

function onKey(e) {
  if (e.key === 'ArrowLeft' && hasPrev.value) emit('step', -1);
  if (e.key === 'ArrowRight' && hasNext.value) emit('step', 1);
}

async function saveRemark() {
  savingRemark.value = true;
  try {
    await props.store.editItem(props.itemId, { remark: remarkText.value.trim() });
    ElMessage.success('备注已保存');
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '保存失败');
  } finally {
    savingRemark.value = false;
  }
}

async function addTag(tagId) {
  if (tagBusy.value) return;
  tagBusy.value = true;
  try {
    const next = [...(item.value?.tags || []).map((t) => t.id), tagId];
    await props.store.editItem(props.itemId, { tagIds: next });
    loadTags(true);
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '添加标签失败');
  } finally {
    tagBusy.value = false;
  }
}

async function removeTag(tagId) {
  if (tagBusy.value) return;
  tagBusy.value = true;
  try {
    const next = (item.value?.tags || []).map((t) => t.id).filter((id) => id !== tagId);
    await props.store.editItem(props.itemId, { tagIds: next });
    loadTags(true);
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '移除标签失败');
  } finally {
    tagBusy.value = false;
  }
}

async function doDelete() {
  deleting.value = true;
  try {
    const ok = await props.store.removeItems([props.itemId]);
    if (ok) emit('update:modelValue', false);
  } finally {
    deleting.value = false;
  }
}

const fmtTime = (ms) => formatTime(ms);
const fmtSize = (b) => formatSize(b);
</script>

<style scoped lang="scss">
.img-preview {
  display: flex;
  gap: 20px;
  align-items: flex-start;
  outline: none;

  @media (max-width: 900px) {
    flex-direction: column;
  }
}

.ip-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  background: #000;
  border-radius: 8px;
  overflow: hidden;
  max-height: 62vh;
  display: flex;
  align-items: center;
  justify-content: center;

  .ip-img {
    max-width: 100%;
    max-height: 62vh;
    display: block;
    cursor: zoom-in;
    transition: max-width 0.2s ease, max-height 0.2s ease;

    &.zoomed {
      max-width: none;
      max-height: none;
      width: auto;
      height: auto;
      cursor: zoom-out;
    }
  }

  .ip-hint {
    position: absolute;
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(0, 0, 0, 0.6);
    color: #cfd4ec;
    font-size: 11px;
    padding: 3px 10px;
    border-radius: 10px;
    white-space: nowrap;
    pointer-events: none;
  }

  .ip-nav {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 40px;
    height: 56px;
    border: none;
    background: rgba(0, 0, 0, 0.5);
    color: #fff;
    font-size: 26px;
    cursor: pointer;
    transition: background 0.15s ease;

    &:hover { background: rgba(0, 212, 255, 0.55); }

    &.prev { left: 0; border-radius: 0 8px 8px 0; }
    &.next { right: 0; border-radius: 8px 0 0 8px; }
  }
}

.ip-info {
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;

  @media (max-width: 900px) {
    width: 100%;
  }

  .ip-field {
    display: flex;
    flex-direction: column;
    gap: 8px;

    label {
      font-size: 13px;
      color: var(--fc-muted);
    }
  }

  .ip-meta {
    color: var(--fc-muted);
    font-size: 13px;
    line-height: 2;

    b {
      color: var(--fc-text);
      font-weight: 500;
    }
  }
}
</style>
