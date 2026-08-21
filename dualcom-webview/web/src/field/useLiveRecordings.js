/**
 * 直播录制文件聚合列表共用逻辑（跨流）
 *  - 筛选：streamId / keyword / dateRange / sort×order
 *  - 分页：page + pageSize
 *  - 选择：selectMode + selected(Set，键 `${streamId}::${path}`)
 *  - 操作：删除(单/批)、导出(选中/当前筛选)、下载/播放
 */
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, saveBlob } from './api';

export function useLiveRecordings() {
  const items = ref([]);
  const total = ref(0);
  const page = ref(1);
  const pageSize = ref(12);
  const loading = ref(false);
  const error = ref('');

  const streamId = ref('');
  const keyword = ref('');
  const dateRange = ref(null); // [ms, ms]
  const sort = ref('time');
  const order = ref('desc');
  const VIEW_MODE_KEY = 'dualcom-live-recordings-view';
  const viewMode = ref((typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_MODE_KEY)) || 'grid'); // grid | list
  watch(viewMode, (v) => { try { localStorage.setItem(VIEW_MODE_KEY, v); } catch (_) { /* ignore */ } });

  const selectMode = ref(false);
  const selected = ref(new Set()); // keys: `${streamId}::${path}`

  const exporting = ref(false);
  const exportInfo = ref(null);
  let exportAbort = null;

  let reloadTimer = null;
  let requestSeq = 0;

  const hasFilters = computed(() => !!(streamId.value || keyword.value || dateRange.value));
  const selectedCount = computed(() => selected.value.size);
  const selectedFiles = computed(() =>
    [...selected.value]
      .map((k) => {
        const idx = k.indexOf('::');
        return idx > 0 ? { streamId: k.slice(0, idx), path: k.slice(idx + 2) } : null;
      })
      .filter(Boolean));

  function keyOf(item) { return `${item.streamId}::${item.path}`; }

  function buildParams() {
    const toMs = (v) => (v ? new Date(v).getTime() : undefined);
    return {
      page: page.value,
      pageSize: pageSize.value,
      sort: sort.value,
      order: order.value,
      streamId: streamId.value || undefined,
      keyword: keyword.value.trim() || undefined,
      dateFrom: toMs(dateRange.value?.[0]),
      dateTo: toMs(dateRange.value?.[1]),
    };
  }

  async function load() {
    const seq = ++requestSeq;
    loading.value = true;
    error.value = '';
    try {
      const d = await api.liveRecordingsList(buildParams());
      if (seq !== requestSeq) return;
      items.value = d.list;
      total.value = d.total;
      page.value = d.page;
    } catch (e) {
      if (seq !== requestSeq) return;
      error.value = e.response?.data?.error || e.message || '加载失败';
      console.error('[useLiveRecordings] 加载失败:', e);
    } finally {
      if (seq === requestSeq) loading.value = false;
    }
  }

  function reload() { clearTimeout(reloadTimer); return load(); }

  watch([streamId, keyword, dateRange, sort, order, pageSize], () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (page.value !== 1) page.value = 1; else load();
    }, 300);
  });

  watch(page, () => { if (!loading.value) load(); });

  // ---------- 选择 ----------
  function toggleSelectMode(v) {
    selectMode.value = v ?? !selectMode.value;
    if (!selectMode.value) clearSelection();
  }

  function toggleSelect(item) {
    const k = keyOf(item);
    const s = new Set(selected.value);
    if (s.has(k)) s.delete(k); else s.add(k);
    selected.value = s;
  }

  function selectAllPage() {
    const s = new Set(selected.value);
    items.value.forEach((i) => s.add(keyOf(i)));
    selected.value = s;
  }

  function clearSelection() { selected.value = new Set(); }

  // ---------- 删除 ----------
  async function removeFiles(files) {
    const n = files.length;
    if (!n) return false;
    try {
      await ElMessageBox.confirm(
        n === 1 ? '确定删除该录制文件吗？删除后不可恢复。' : `确定删除选中的 ${n} 个录制文件吗？删除后不可恢复。`,
        '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
      );
    } catch (_) { return false; }

    try {
      const d = await api.liveRecordingsDelete(files);
      const failed = d.failed || [];
      ElMessage.success(failed.length
        ? `已删除 ${d.deleted} 个，${failed.length} 个失败`
        : `已删除 ${d.deleted} 个录制文件`);
      // 移除已选
      const keys = new Set(files.map((f) => `${f.streamId}::${f.path}`));
      const s = new Set([...selected.value].filter((k) => !keys.has(k)));
      selected.value = s;
      if (items.value.length <= n && page.value > 1) page.value -= 1;
      else load();
      return failed.length === 0;
    } catch (e) {
      ElMessage.error(e.response?.data?.error || `删除失败：${e.message}`);
      return false;
    }
  }

  function removeSelected() { return removeFiles(selectedFiles.value); }

  // ---------- 导出 ----------
  function zipFallbackName() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `live-recordings-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`;
  }

  async function runExport(payloadFn, title) {
    if (exporting.value) return;
    exporting.value = true;
    exportInfo.value = { title, startedAt: Date.now() };
    const controller = new AbortController();
    exportAbort = controller;
    try {
      const res = await api.liveRecordingsExport(payloadFn(), { signal: controller.signal });
      await saveBlob(res, zipFallbackName());
      ElMessage.success(`${title}完成`);
    } catch (e) {
      if (axios.isCancel(e)) ElMessage.info('已取消导出');
      else ElMessage.error(e.message || '导出失败，请重试');
    } finally {
      exporting.value = false;
      exportInfo.value = null;
      exportAbort = null;
    }
  }

  function exportSelected() {
    if (!selectedCount.value) { ElMessage.warning('请先勾选要导出的内容'); return; }
    runExport(() => ({ ids: selectedFiles.value }), `导出 ${selectedCount.value} 个录制文件`);
  }

  async function exportFiltered() {
    if (!total.value) { ElMessage.warning('当前筛选条件下没有可导出的内容'); return; }
    try {
      await ElMessageBox.confirm(`将导出当前筛选条件下的全部 ${total.value} 个录制文件，继续？`, '批量导出',
        { type: 'info', confirmButtonText: '开始导出', cancelButtonText: '取消' });
    } catch (_) { return; }
    runExport(() => ({ filters: buildParams() }), `导出 ${total.value} 个录制文件`);
  }

  function cancelExport() { if (exportAbort) exportAbort.abort(); }

  // ---------- 下载 ----------
  function downloadItem(item) {
    const a = document.createElement('a');
    a.href = api.liveRecordFileUrl(item.streamId, item.path);
    a.download = item.name || `${item.streamId}-${item.path.split('/').pop()}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function playUrl(item) { return api.liveRecordFileUrl(item.streamId, item.path); }

  return {
    items, total, page, pageSize, loading, error,
    streamId, keyword, dateRange, sort, order, viewMode,
    selectMode, selected, selectedCount, selectedFiles,
    exporting, exportInfo, hasFilters,
    load, reload, toggleSelectMode, toggleSelect, selectAllPage, clearSelection,
    removeFiles, removeSelected, exportSelected, exportFiltered, cancelExport,
    downloadItem, playUrl, keyOf,
  };
}
