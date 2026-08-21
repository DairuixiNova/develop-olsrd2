/**
 * 直播快照聚合列表共用逻辑（跨流，持久化 JPEG）
 *  - 筛选：streamId / dateRange / sort×order
 *  - 分页 + 选择 + 删除(单/批) + 导出(选中/当前筛选) + 预览/下载
 */
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, saveBlob } from './api';

export function useLiveSnapshots() {
  const items = ref([]);
  const total = ref(0);
  const page = ref(1);
  const pageSize = ref(12);
  const loading = ref(false);
  const error = ref('');

  const streamId = ref('');
  const dateRange = ref(null); // [ms, ms]
  const sort = ref('time');
  const order = ref('desc');
  const VIEW_MODE_KEY = 'dualcom-live-snapshots-view';
  const viewMode = ref((typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_MODE_KEY)) || 'grid'); // grid | list
  watch(viewMode, (v) => { try { localStorage.setItem(VIEW_MODE_KEY, v); } catch (_) { /* ignore */ } });

  const selectMode = ref(false);
  const selected = ref(new Set()); // number ids

  const exporting = ref(false);
  const exportInfo = ref(null);
  let exportAbort = null;

  let reloadTimer = null;
  let requestSeq = 0;

  const hasFilters = computed(() => !!(streamId.value || dateRange.value));
  const selectedCount = computed(() => selected.value.size);
  const selectedIds = computed(() => [...selected.value]);

  function buildParams() {
    const toMs = (v) => (v ? new Date(v).getTime() : undefined);
    return {
      page: page.value,
      pageSize: pageSize.value,
      sort: sort.value,
      order: order.value,
      streamId: streamId.value || undefined,
      dateFrom: toMs(dateRange.value?.[0]),
      dateTo: toMs(dateRange.value?.[1]),
    };
  }

  async function load() {
    const seq = ++requestSeq;
    loading.value = true;
    error.value = '';
    try {
      const d = await api.liveSnapshotsList(buildParams());
      if (seq !== requestSeq) return;
      items.value = d.list;
      total.value = d.total;
      page.value = d.page;
    } catch (e) {
      if (seq !== requestSeq) return;
      error.value = e.response?.data?.error || e.message || '加载失败';
      console.error('[useLiveSnapshots] 加载失败:', e);
    } finally {
      if (seq === requestSeq) loading.value = false;
    }
  }

  function reload() { clearTimeout(reloadTimer); return load(); }

  watch([streamId, dateRange, sort, order, pageSize], () => {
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

  function toggleSelect(id) {
    const s = new Set(selected.value);
    if (s.has(id)) s.delete(id); else s.add(id);
    selected.value = s;
  }

  function selectAllPage() {
    const s = new Set(selected.value);
    items.value.forEach((i) => s.add(i.id));
    selected.value = s;
  }

  function clearSelection() { selected.value = new Set(); }

  // ---------- 删除 ----------
  async function removeIds(ids) {
    const n = ids.length;
    if (!n) return false;
    try {
      await ElMessageBox.confirm(
        n === 1 ? '确定删除该快照吗？删除后不可恢复。' : `确定删除选中的 ${n} 张快照吗？删除后不可恢复。`,
        '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
      );
    } catch (_) { return false; }

    try {
      const d = await api.liveSnapshotsDelete(ids);
      ElMessage.success(`已删除 ${d.deleted} 张快照`);
      const s = new Set(selected.value);
      ids.forEach((id) => s.delete(id));
      selected.value = s;
      if (items.value.length <= n && page.value > 1) page.value -= 1;
      else load();
      return true;
    } catch (e) {
      ElMessage.error(e.response?.data?.error || `删除失败：${e.message}`);
      return false;
    }
  }

  function removeSelected() { return removeIds(selectedIds.value); }

  // ---------- 导出 ----------
  function zipFallbackName() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `live-snapshots-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`;
  }

  async function runExport(payloadFn, title) {
    if (exporting.value) return;
    exporting.value = true;
    exportInfo.value = { title, startedAt: Date.now() };
    const controller = new AbortController();
    exportAbort = controller;
    try {
      const res = await api.liveSnapshotsExport(payloadFn(), { signal: controller.signal });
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
    runExport(() => ({ ids: selectedIds.value }), `导出 ${selectedCount.value} 张快照`);
  }

  async function exportFiltered() {
    if (!total.value) { ElMessage.warning('当前筛选条件下没有可导出的内容'); return; }
    try {
      await ElMessageBox.confirm(`将导出当前筛选条件下的全部 ${total.value} 张快照，继续？`, '批量导出',
        { type: 'info', confirmButtonText: '开始导出', cancelButtonText: '取消' });
    } catch (_) { return; }
    runExport(() => ({ filters: buildParams() }), `导出 ${total.value} 张快照`);
  }

  function cancelExport() { if (exportAbort) exportAbort.abort(); }

  // ---------- 预览 / 下载 ----------
  function fileUrl(item) { return api.liveSnapshotFileUrl(item.id); }

  function downloadItem(item) {
    const a = document.createElement('a');
    a.href = fileUrl(item);
    a.download = `${item.streamId}-${item.capturedAt}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return {
    items, total, page, pageSize, loading, error,
    streamId, dateRange, sort, order, viewMode,
    selectMode, selected, selectedCount, selectedIds,
    exporting, exportInfo, hasFilters,
    load, reload, toggleSelectMode, toggleSelect, selectAllPage, clearSelection,
    removeIds, removeSelected, exportSelected, exportFiltered, cancelExport,
    fileUrl, downloadItem,
  };
}
