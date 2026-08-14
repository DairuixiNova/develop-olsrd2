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
      <div
        ref="stageEl"
        class="ip-stage"
        :style="{ cursor: scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'default' }"
        @wheel.prevent="onWheel"
        @mousedown="onMouseDown"
      >
        <img
          ref="imgEl"
          :src="item.url"
          :alt="item.originalFilename"
          class="ip-img"
          :style="imgStyle"
          @dragstart.prevent
        />
        <div class="ip-hint">滚轮缩放，放大后拖动查看，← → 切换上/下一张</div>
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
          <p><b>设备号：</b>{{ formatDevice(item.deviceName, item.deviceId) }}</p>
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
import { formatTime, formatSize, formatDevice } from './format';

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

const stageEl = ref(null);
const imgEl = ref(null);
const scale = ref(1);
const tx = ref(0);
const ty = ref(0);
const dragging = ref(false);
let dragStart = { x: 0, y: 0, tx: 0, ty: 0 };
const remarkText = ref('');
const savingRemark = ref(false);
const deleting = ref(false);
const tagBusy = ref(false);

watch(item, (v) => {
  if (v) {
    remarkText.value = v.remark || '';
    resetZoom();
  }
});

function resetZoom() {
  scale.value = 1;
  tx.value = 0;
  ty.value = 0;
}

function onClosed() {
  resetZoom();
}

function onKey(e) {
  if (e.key === 'ArrowLeft' && hasPrev.value) emit('step', -1);
  if (e.key === 'ArrowRight' && hasNext.value) emit('step', 1);
}

const imgStyle = computed(() => ({
  transform: `translate(${tx.value}px, ${ty.value}px) scale(${scale.value})`,
  transition: dragging.value ? 'none' : 'transform 0.08s ease-out',
}));

function onWheel(e) {
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  const next = Math.min(Math.max(scale.value * factor, 1), 8);
  if (next === scale.value) return;
  // 沿图片中心缩放：只改 scale，不改 translate（transform-origin 默认居中）
  scale.value = next;
  if (next === 1) {
    tx.value = 0;
    ty.value = 0;
  } else {
    clampTranslate();
  }
}

function clampTranslate() {
  const stage = stageEl.value;
  const img = imgEl.value;
  if (!stage || !img) return;
  const sw = stage.clientWidth;
  const sh = stage.clientHeight;
  const iw = img.offsetWidth * scale.value;
  const ih = img.offsetHeight * scale.value;
  const maxTx = Math.max(0, (iw - sw) / 2);
  const maxTy = Math.max(0, (ih - sh) / 2);
  tx.value = Math.min(Math.max(tx.value, -maxTx), maxTx);
  ty.value = Math.min(Math.max(ty.value, -maxTy), maxTy);
}

function onMouseDown(e) {
  if (scale.value <= 1) return;
  if (e.target.closest?.('button')) return;  // 不拦截上一张/下一张按钮
  e.preventDefault();
  dragging.value = true;
  dragStart = { x: e.clientX, y: e.clientY, tx: tx.value, ty: ty.value };
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onDragEnd);
}

function onDragMove(e) {
  if (!dragging.value) return;
  tx.value = dragStart.tx + (e.clientX - dragStart.x);
  ty.value = dragStart.ty + (e.clientY - dragStart.y);
  clampTranslate();
}

function onDragEnd() {
  dragging.value = false;
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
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
    user-select: none;
    will-change: transform;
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
