/**
 * 素材列表共用逻辑（kind: 'images' | 'videos'）
 *  - 筛选：keyword(文件名/备注) / deviceId / tagIds / dateRange / sort×order
 *  - 分页：page + pageSize（嵌入式红线 R1：分页替代无限滚动，DOM 有界）
 *  - 选择：selectMode + selected(Set)，选择期间抑制自动刷新（R7）
 *  - 操作：删除(单/批)、打标签(单/批)、导出(选中/当前筛选)、下载
 */
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, saveBlob } from './api';

const LABELS = { images: '照片', videos: '录像' };
const PLURALS = { images: '张', videos: '条' };

export function useMediaList(kind, { onPageLoaded } = {}) {
  const label = LABELS[kind];
  const unit = PLURALS[kind];
  const apiList = kind === 'images' ? api.listImages : api.listVideos;
  const apiUpdate = kind === 'images' ? api.updateImage : api.updateVideo;
  const apiBatchDelete = kind === 'images' ? api.batchDeleteImages : api.batchDeleteVideos;
  const apiBatchTag = kind === 'images' ? api.batchTagImages : api.batchTagVideos;
  const apiExport = kind === 'images' ? api.exportImages : api.exportVideos;

  // ---------- 列表状态 ----------
  const items = ref([]);
  const total = ref(0);
  const page = ref(1);
  const pageSize = ref(12); // 默认每页 12 条（与「现场直播-录制文件」一致）
  const loading = ref(false);
  const error = ref('');

  // ---------- 筛选状态 ----------
  const keyword = ref('');
  const deviceId = ref('');
  const tagIds = ref([]);        // number[]
  const dateRange = ref(null);   // [ms, ms]
  const sort = ref('time');
  const order = ref('desc');
  const viewMode = ref('grid');  // grid | list

  // ---------- 选择状态 ----------
  const selectMode = ref(false);
  const selected = ref(new Set());
  const pendingNew = ref(0);     // 选择/编辑期间被抑制的新增数

  // ---------- 导出状态 ----------
  const exporting = ref(false);
  const exportInfo = ref(null);  // { title, startedAt }
  let exportAbort = null;

  // ---------- 设备下拉数据 ----------
  const devices = ref([]);
  const devicesLoading = ref(false);

  let reloadTimer = null;
  let requestSeq = 0;

  const hasFilters = computed(() =>
    !!(keyword.value || deviceId.value || tagIds.value.length || dateRange.value));

  const selectedCount = computed(() => selected.value.size);
  const selectedIds = computed(() => [...selected.value]);
  const canAutoReload = computed(() => !selectMode.value && selected.value.size === 0);

  function buildParams() {
    const toMs = (v) => (v ? new Date(v).getTime() : undefined);
    return {
      page: page.value,
      pageSize: pageSize.value,
      sort: sort.value,
      order: order.value,
      keyword: keyword.value.trim() || undefined,
      deviceId: deviceId.value || undefined,
      tagIds: tagIds.value.length ? tagIds.value.join(',') : undefined,
      dateFrom: toMs(dateRange.value?.[0]),
      dateTo: toMs(dateRange.value?.[1]),
    };
  }

  async function load() {
    const seq = ++requestSeq;
    loading.value = true;
    error.value = '';
    try {
      const d = await apiList(buildParams());
      if (seq !== requestSeq) return; // 竞态保护：过期响应丢弃
      items.value = d.list;
      total.value = d.total;
      page.value = d.page;
      if (typeof onPageLoaded === 'function') onPageLoaded(d.list);
    } catch (e) {
      if (seq !== requestSeq) return;
      error.value = e.response?.data?.error || e.message || '加载失败';
      console.error(`[useMediaList:${kind}] 加载失败:`, e);
    } finally {
      if (seq === requestSeq) loading.value = false;
    }
  }

  function reload() {
    clearTimeout(reloadTimer);
    return load();
  }

  // 筛选变化 → 防抖 300ms → 回第 1 页加载
  watch([keyword, deviceId, tagIds, dateRange, sort, order, pageSize], () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (page.value !== 1) page.value = 1; // 触发 page watcher 加载
      else load();
    }, 300);
  });

  watch(page, () => {
    if (!loading.value) load();
  });

  function setFilters(patch) {
    // 应用外部预设（统计卡跳转等），整体覆盖并回第 1 页
    if ('keyword' in patch) keyword.value = patch.keyword || '';
    if ('deviceId' in patch) deviceId.value = patch.deviceId || '';
    if ('tagIds' in patch) tagIds.value = Array.isArray(patch.tagIds) ? [...patch.tagIds] : [];
    if ('dateRange' in patch) dateRange.value = patch.dateRange || null;
    if ('sort' in patch) sort.value = patch.sort;
    if ('order' in patch) order.value = patch.order;
  }

  function clearFilters() {
    keyword.value = '';
    deviceId.value = '';
    tagIds.value = [];
    dateRange.value = null;
    sort.value = 'time';
    order.value = 'desc';
  }

  async function loadDevices(force = false) {
    if (devicesLoading.value || (devices.value.length && !force)) return;
    devicesLoading.value = true;
    try {
      devices.value = await api.devices();
    } catch (e) {
      console.error('[useMediaList] 加载设备失败:', e);
    } finally {
      devicesLoading.value = false;
    }
  }

  // ---------- 选择 ----------
  function toggleSelectMode(v) {
    selectMode.value = v ?? !selectMode.value;
    if (!selectMode.value) clearSelection();
  }

  function toggleSelect(id) {
    const s = new Set(selected.value);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    selected.value = s;
  }

  function selectAllPage() {
    const s = new Set(selected.value);
    items.value.forEach((i) => s.add(i.id));
    selected.value = s;
  }

  function clearSelection() {
    selected.value = new Set();
  }

  // ---------- 增量自动刷新（R7） ----------
  /** 外部（统计轮询）发现有新上传：可安全刷新则直接刷新，否则累计为浮标 */
  function onNewUploads(diff) {
    if (diff <= 0) return;
    if (canAutoReload.value) load();
    else pendingNew.value += diff;
  }

  function applyPending() {
    pendingNew.value = 0;
    load();
  }

  // ---------- 删除 ----------
  async function removeItems(ids) {
    const n = ids.length;
    const text = n === 1
      ? `确定删除该${label}吗？删除后不可恢复。`
      : `确定删除选中的 ${n} ${unit}${label}吗？删除后不可恢复。`;
    try {
      await ElMessageBox.confirm(text, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' });
    } catch (_) {
      return false; // 取消
    }
    try {
      if (n === 1) await (kind === 'images' ? api.deleteImage(ids[0]) : api.deleteVideo(ids[0]));
      else await apiBatchDelete(ids);
      ElMessage.success(`已删除 ${n} ${unit}${label}`);
      // 同步移除已选
      const s = new Set(selected.value);
      ids.forEach((id) => s.delete(id));
      selected.value = s;
      // 当前页被删空且非首页 → 回退一页
      if (items.value.length <= n && page.value > 1) page.value -= 1;
      else load();
      return true;
    } catch (e) {
      ElMessage.error(e.response?.data?.error || `删除失败：${e.message}`);
      return false;
    }
  }

  // ---------- 编辑（备注/标签） ----------
  async function editItem(id, patch) {
    const dto = await apiUpdate(id, patch);
    const idx = items.value.findIndex((i) => i.id === id);
    if (idx >= 0) items.value[idx] = { ...items.value[idx], ...dto };
    return dto;
  }

  // ---------- 批量打标签 ----------
  async function batchTag(ids, tags, mode = 'add') {
    try {
      await apiBatchTag(ids, tags, mode);
      ElMessage.success(`已为 ${ids.length} ${unit}${label}${mode === 'set' ? '设置' : '追加'}标签`);
      load();
    } catch (e) {
      ElMessage.error(e.response?.data?.error || `打标签失败：${e.message}`);
      throw e;
    }
  }

  // ---------- 导出 ----------
  function zipFallbackName() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `field-${kind}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`;
  }

  /** payloadFn 返回 {ids} 或 {filters} */
  async function runExport(payloadFn, title) {
    if (exporting.value) return;
    exporting.value = true;
    exportInfo.value = { title, startedAt: Date.now() };
    const controller = new AbortController();
    exportAbort = controller;
    try {
      const res = await apiExport(payloadFn(), { signal: controller.signal });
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

  async function exportSelected() {
    if (!selectedCount.value) {
      ElMessage.warning('请先勾选要导出的内容');
      return;
    }
    await runExport(() => ({ ids: selectedIds.value }), `导出 ${selectedCount.value} ${unit}${label}`);
  }

  async function exportFiltered() {
    if (!total.value) {
      ElMessage.warning('当前筛选条件下没有可导出的内容');
      return;
    }
    try {
      await ElMessageBox.confirm(
        `将导出当前筛选条件下的全部 ${total.value} ${unit}${label}，继续？`,
        '批量导出',
        { type: 'info', confirmButtonText: '开始导出', cancelButtonText: '取消' },
      );
    } catch (_) {
      return;
    }
    await runExport(() => ({ filters: buildParams() }), `导出 ${total.value} ${unit}${label}`);
  }

  function cancelExport() {
    if (exportAbort) exportAbort.abort();
  }

  // ---------- 下载 ----------
  function downloadItem(item) {
    const url = `/api/v1/${kind}/${item.id}/download`;
    const a = document.createElement('a');
    a.href = url;
    a.download = item.originalFilename || `${kind}-${item.id}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return {
    // 状态
    items, total, page, pageSize, loading, error,
    keyword, deviceId, tagIds, dateRange, sort, order, viewMode,
    selectMode, selected, selectedCount, selectedIds, pendingNew,
    exporting, exportInfo, devices, devicesLoading,
    // 计算
    hasFilters, canAutoReload,
    // 动作
    load, reload, setFilters, clearFilters,
    loadDevices, toggleSelectMode, toggleSelect, selectAllPage, clearSelection,
    onNewUploads, applyPending,
    removeItems, editItem, batchTag,
    exportSelected, exportFiltered, cancelExport, downloadItem,
  };
}
