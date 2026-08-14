<template>
  <el-dialog
    :model-value="modelValue"
    :title="item ? item.originalFilename : '录像播放'"
    width="78%"
    destroy-on-close
    append-to-body
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div v-if="item" class="video-preview">
      <video
        class="vp-video"
        :src="item.url"
        controls
        autoplay
        playsinline
      ></video>

      <div class="vp-info">
        <div class="vp-field">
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

        <div class="vp-field">
          <label>标签</label>
          <TagEditor
            :all-tags="tagState.tags"
            :assigned="item.tags || []"
            @add="addTag"
            @remove="removeTag"
            @manage="tagManagerVisible = true"
          />
        </div>

        <div class="vp-meta">
          <p><b>设备号：</b>{{ formatDevice(item.deviceName, item.deviceId) }}</p>
          <p><b>时长：</b>{{ fmtDuration(item.durationMs) }}</p>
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
import { formatTime, formatSize, formatDuration, formatDevice } from './format';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  store: { type: Object, required: true },
  itemId: { type: Number, default: null },
});
const emit = defineEmits(['update:modelValue']);

const { state: tagState, load: loadTags } = useTags();
const tagManagerVisible = ref(false);

const item = computed(() => props.store.items.value.find((i) => i.id === props.itemId) || null);

const remarkText = ref('');
const savingRemark = ref(false);
const deleting = ref(false);
const tagBusy = ref(false);

watch(item, (v) => {
  if (v) remarkText.value = v.remark || '';
});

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
const fmtDuration = (ms) => formatDuration(ms);
</script>

<style scoped lang="scss">
.video-preview {
  display: flex;
  gap: 20px;
  align-items: flex-start;

  @media (max-width: 900px) {
    flex-direction: column;
  }

  .vp-video {
    flex: 1;
    min-width: 0;
    width: 100%;
    max-height: 58vh;
    border-radius: 8px;
    background: #000;
  }
}

.vp-info {
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;

  @media (max-width: 900px) {
    width: 100%;
  }

  .vp-field {
    display: flex;
    flex-direction: column;
    gap: 8px;

    label {
      font-size: 13px;
      color: var(--fc-muted);
    }
  }

  .vp-meta {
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
