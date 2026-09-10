/**
 * 现场直播共用逻辑
 *  - 5s 轮询拉流列表；页面隐藏 / 标签页切走 / KeepAlive 失活即停（R7）
 *  - 快照：串行单飞队列 + 每路缓存最近 1 张（60s 过期）；自动预览限 30s/张（R5）
 *  - 录制：用户触发 startRecord/stopRecord；仅对录制中的路 5s 轮询状态（R6）
 */
import { ref, computed, watch, onMounted, onUnmounted, onActivated, onDeactivated } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from './api';
import { formatBandwidth } from './format';
import { captureLiveFrame, cancelAllLiveCaptures } from './liveFrameCapture';

const POLL_MS = 5000;
const SNAP_AUTO_MS = 30000;   // 自动预览间隔（R5）
const SNAP_STALE_MS = 60000;  // 快照缓存过期
const REC_POLL_MS = 5000;     // 录制状态轮询（R6）
const PLAYER_AUTO_REFRESH_SEC = 600; // 播放中每 10 分钟自动重建会话（消除长时观看累积的延迟）
const BANDWIDTH_WINDOW = 12;  // 平均码率滚动窗口（5s 轮询 × 12 ≈ 60s）

export function useLiveStreams() {
  const streams = ref([]);
  const deviceNames = ref({});   // deviceId -> deviceName（来自 /devices 注册表）
  const error = ref('');
  const loading = ref(false);
  const playingId = ref(null);
  const fullscreenId = ref(null); // 全屏放大中的流：其卡片播放器让位，由全屏对话框独占（避免同一流双连接导致带宽×2）

  const search = ref('');
  const sortBy = ref('name');      // name | viewers | bandwidth
  const VIEW_MODE_KEY = 'dualcom-live-streams-view';
  const viewMode = ref((typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_MODE_KEY)) || 'grid'); // grid | list
  watch(viewMode, (v) => { try { localStorage.setItem(VIEW_MODE_KEY, v); } catch (_) { /* ignore */ } });
  const autoPreview = ref(false);  // 周期自动刷新画面（默认首帧仍会抓一次）
  const autoPlay = ref(false);     // 获取到流即自动播放（默认关：多路解码占用客户端资源）
  // 自动录制开关：以后端为唯一真源（服务器持久化到 live_config.json），
  // 所有前端页面每 5s 同步一次，任何页面改开关其它页面同步一致
  const autoRecord = ref(false);
  let autoRecordServer = false;   // 最近一次从服务器读到的值（区分"用户改动"与"服务器同步"）
  let autoRecordSyncing = false;  // 服务器同步进行中（防止 watch 回环）
  const autoRecordedIds = new Set(); // 由"自动录制"启动的流（非响应式，仅内部记账）

  const snapshotMap = ref({});   // streamId -> { dataUrl, ts, loading, failed }
  const recordingMap = ref({});  // streamId -> boolean
  const rotations = ref({});     // streamId -> 0|90|180|270（FLV/WebRTC 无旋转元数据时的手动兜底）
  const stale = ref(false);      // 服务不可达标记（列表数据可能过期）
  const playerKeys = ref({});    // streamId -> 递增计数（变化即重建该路播放器会话，清除累积延迟）
  const bandwidthSmooth = ref({}); // streamId -> 最近若干瞬时采样数组（滚动均值显示用，原始瞬时值保留在流对象 bandwidth 上）

  let pollTimer = null;
  let snapInterval = null;
  let snapChain = Promise.resolve();
  const visibleIds = new Set();
  const recordingTimers = new Map();
  const statusCheckedIds = new Set(); // 已完成初始录制状态同步的流（避免每轮重复查）
  let tabActive = false; // 直播页签可见（仅门控快照自动预览）
  let firstFetchDone = false;        // 是否已完成首次拉取（首次的流不算"新流"）
  const knownStreamIds = new Set();  // 上轮已知流集合（检测新出现的流 → 自动录制）

  const filteredStreams = computed(() => {
    let list = streams.value;
    const kw = search.value.trim().toLowerCase();
    if (kw) list = list.filter((s) => String(s.name || '').toLowerCase().includes(kw));
    list = [...list];
    if (sortBy.value === 'viewers') list.sort((a, b) => (b.readerCount || 0) - (a.readerCount || 0));
    // 带宽排序用平滑后的平均码率（瞬时值抖动大，排序结果会来回跳）
    else if (sortBy.value === 'bandwidth') {
      list.sort((a, b) => (b.avgBandwidth || b.bandwidth || 0) - (a.avgBandwidth || a.bandwidth || 0));
    } else list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return list;
  });

  const liveCount = computed(() => streams.value.length);

  // ---------- 流列表轮询 ----------
  /** 服务器错误 → 中文友好提示 */
  function friendlyLiveError(e) {
    const serverMsg = e.response?.data?.error;
    if (serverMsg) return serverMsg;
    if (e.code === 'ECONNABORTED' || /timeout/i.test(e.message || '')) {
      return '直播服务器连接超时，请检查服务器状态';
    }
    return '无法连接直播服务器，请检查服务器是否已启动';
  }

  async function fetchLive() {
    loading.value = true;
    try {
      const res = await api.liveStreams();
      error.value = '';
      stale.value = false;
      const list = res || [];
      // 平均码率：ZLM bytesSpeed 是秒级瞬时值（I 帧秒可达均值 2~3 倍，5s 轮询采样还会混叠），
      // 取最近 12 个采样（≈60s）的算术平均作为显示值，瞬时值保留在流对象 bandwidth 上供诊断。
      const smooth = { ...bandwidthSmooth.value };
      const enriched = list.map((s) => {
        const raw = s.bandwidth || 0;
        const arr = smooth[s.streamId] ? [...smooth[s.streamId], raw] : [raw];
        if (arr.length > BANDWIDTH_WINDOW) arr.shift();
        smooth[s.streamId] = arr;
        const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
        return { ...s, bandwidth: raw, avgBandwidth: avg };
      });
      bandwidthSmooth.value = smooth;
      streams.value = enriched;
      // 自动录制开关：与服务器同步（多页面状态一致；服务器值为唯一真源）
      syncAutoRecordFromServer().catch(() => {});
      // 自动录制：开启后新出现的流自动开始录制（首次拉取的存量流不算"新流"）
      if (autoRecord.value && firstFetchDone) {
        for (const s of list) {
          if (!knownStreamIds.has(s.streamId) && !recordingMap.value[s.streamId]) {
            startAutoRecord(s);
          }
        }
      }
      firstFetchDone = true;
      knownStreamIds.clear();
      for (const s of list) knownStreamIds.add(s.streamId);
      // 正在播放的流下线 → 停止播放
      if (playingId.value && !list.some((s) => s.streamId === playingId.value)) {
        playingId.value = null;
      }
      // 下线的流清理录制状态与轮询
      const online = new Set(list.map((s) => s.streamId));
      for (const [id, timer] of recordingTimers) {
        if (!online.has(id)) {
          clearInterval(timer);
          recordingTimers.delete(id);
          recordingMap.value = { ...recordingMap.value, [id]: false };
          autoRecordedIds.delete(id);
        }
      }
      // 清理已下线流的快照缓存
      const liveIds = new Set(list.map((s) => s.streamId));
      const snap = { ...snapshotMap.value };
      let changed = false;
      for (const id of Object.keys(snap)) {
        if (!liveIds.has(id)) {
          if (snap[id]?.dataUrl) URL.revokeObjectURL(snap[id].dataUrl);
          delete snap[id];
          changed = true;
        }
      }
      if (changed) snapshotMap.value = snap;
      // 清理已下线流的播放器 key（防止对象无限增长）
      const keys = { ...playerKeys.value };
      let keysChanged = false;
      for (const id of Object.keys(keys)) {
        if (!liveIds.has(id)) {
          delete keys[id];
          keysChanged = true;
        }
      }
      if (keysChanged) playerKeys.value = keys;
      // 清理已下线流的平均码率缓存
      const bw = { ...bandwidthSmooth.value };
      let bwChanged = false;
      for (const id of Object.keys(bw)) {
        if (!liveIds.has(id)) {
          delete bw[id];
          bwChanged = true;
        }
      }
      if (bwChanged) bandwidthSmooth.value = bw;
      // 清理已下线流的初始状态同步标记
      for (const id of [...statusCheckedIds]) {
        if (!online.has(id)) statusCheckedIds.delete(id);
      }
      // 页面打开 / 流上线时，对未同步过的在线流查一次真实录制状态（外部起的录制也能显示 REC）
      syncRecordingStatuses(list);
    } catch (e) {
      console.error('[useLiveStreams] 获取直播流失败:', e);
      error.value = friendlyLiveError(e);
      stale.value = true;
      // 服务不可达时保持旧列表展示，仅提示错误
    } finally {
      loading.value = false;
    }
  }

  async function loadDevices() {
    // bb 无 dualcom 8091 /devices 注册表：从流列表的 deviceId/name 推导设备名映射
    try {
      const m = {};
      for (const s of streams.value || []) {
        if (s.deviceId) m[s.deviceId] = s.name || null;
      }
      deviceNames.value = m;
    } catch (_) {
      // 设备名映射失败则回退显示流名
    }
  }

  function startPoll() {
    if (pollTimer) return;
    fetchLive();
    loadDevices();
    pollTimer = setInterval(() => { fetchLive(); loadDevices(); }, POLL_MS);
  }

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  // ---------- 快照（客户端抽帧：串行单飞 + 缓存） ----------
  function snapShot(stream) {
    if (!stream) return Promise.resolve(null);
    const streamId = stream.streamId;
    const cur = snapshotMap.value[streamId];
    if (cur?.loading) return Promise.resolve(null);
    // loading 必须在「入队前」就置位：此前它是在 run() 里才置位，而 run 要等队列
    // 轮到自己才执行，于是这段去重判断形同虚设——连续触发（IntersectionObserver
    // 回调、点击、可见性变化）会把任务无上限地堆进 snapChain，每一项都会新建一个
    // 播放器并向后端拉起一条直播连接。这里提前置位，队列天然被去重。
    snapshotMap.value = {
      ...snapshotMap.value,
      [streamId]: { ...(cur || {}), loading: true, failed: false },
    };
    const run = async () => {
      try {
        const dataUrl = await captureLiveFrame(stream);
        if (!dataUrl) throw new Error('播放链路未能在超时时间内解码出画面（WebRTC/FLV/HLS 均失败）');
        const old = snapshotMap.value[streamId];
        if (old?.dataUrl) URL.revokeObjectURL(old.dataUrl);
        snapshotMap.value = {
          ...snapshotMap.value,
          [streamId]: { dataUrl, ts: Date.now(), loading: false, failed: false },
        };
        return dataUrl;
      } catch (e) {
        console.warn('[useLiveStreams] 截图失败:', streamId, e.message);
        snapshotMap.value = {
          ...snapshotMap.value,
          [streamId]: { ...(snapshotMap.value[streamId] || {}), loading: false, failed: true, error: e.message },
        };
        return null;
      }
    };
    const p = snapChain.then(run);
    snapChain = p.catch(() => {}); // 队列永不断链
    return p;
  }

  function isSnapStale(streamId) {
    const s = snapshotMap.value[streamId];
    return !s || (!s.dataUrl && !s.loading) || (s.ts && Date.now() - s.ts > SNAP_STALE_MS && !s.loading);
  }

  /** LiveSection 通过 IntersectionObserver 上报可见卡片 */
  function setVisibleIds(ids) {
    visibleIds.clear();
    ids.forEach((id) => visibleIds.add(id));
    // 卡片一进入可视区即抓首帧（60s 缓存防止重刷；周期刷新仍由自动预览开关控制）
    if (tabActive && !document.hidden) {
      for (const id of visibleIds) {
        if (isSnapStale(id)) {
          const s = streams.value.find((x) => x.streamId === id);
          if (s) snapShot(s);
        }
      }
    }
  }

  function autoSnapTick() {
    if (!tabActive || document.hidden || !autoPreview.value) return;
    for (const id of visibleIds) {
      if (isSnapStale(id)) {
        const s = streams.value.find((x) => x.streamId === id);
        if (s) snapShot(s);
      }
    }
  }

  function startSnapInterval() {
    if (snapInterval) return;
    autoSnapTick();
    snapInterval = setInterval(autoSnapTick, SNAP_AUTO_MS);
  }

  function stopSnapInterval() {
    if (snapInterval) {
      clearInterval(snapInterval);
      snapInterval = null;
    }
  }

  watch(autoPreview, () => {
    if (autoPreview.value && tabActive && !document.hidden) startSnapInterval();
    else stopSnapInterval();
  });

  // ---------- 录制 ----------
  async function checkRecording(streamId) {
    try {
      const r = await api.liveRecordStatus(streamId);
      const rec = !!r.recording;
      recordingMap.value = { ...recordingMap.value, [streamId]: rec };
      return rec;
    } catch (e) {
      console.warn('[useLiveStreams] 查询录制状态失败:', e.message);
      return !!recordingMap.value[streamId];
    }
  }

  function startRecPoll(streamId) {
    stopRecPoll(streamId);
    recordingTimers.set(streamId, setInterval(() => {
      checkRecording(streamId).catch(() => {});
    }, REC_POLL_MS));
  }

  function stopRecPoll(streamId) {
    const t = recordingTimers.get(streamId);
    if (t) {
      clearInterval(t);
      recordingTimers.delete(streamId);
    }
  }

  function stopAllRecPolls() {
    for (const t of recordingTimers.values()) clearInterval(t);
    recordingTimers.clear();
    statusCheckedIds.clear(); // 重新激活时重新同步真实录制状态
  }

  /**
   * 页面打开/流上线时，对尚未同步过的在线流查一次真实录制状态；
   * 另外 recordingMap 为 true 的流**每轮轮询都复核**一次服务器真实状态——
   * 防止页签切走（stopAllRecPolls）后 REC 徽标停留在过期状态（此前 ZLM 已停止录制但前端仍显示"正在录制"）。
   * 状态为 true 才启动 5s 轮询；复核到 false 立即清除。
   */
  function syncRecordingStatuses(list) {
    const toSync = (list || []).filter((s) =>
      !statusCheckedIds.has(s.streamId) || !!recordingMap.value[s.streamId]);
    for (const s of toSync) {
      const id = s.streamId;
      api.liveRecordStatus(id)
        .then((r) => {
          const rec = !!r.recording;
          recordingMap.value = { ...recordingMap.value, [id]: rec };
          statusCheckedIds.add(id);
          if (rec) {
            if (!recordingTimers.has(id)) startRecPoll(id);
            // 自动录制开关开启期间出现的录制，视为自动录制启动（关闭开关时自动停止）；
            // 开关关闭时出现的录制视为外部/手动录制，不纳入自动停止范围
            if (autoRecord.value) autoRecordedIds.add(id);
          } else {
            stopRecPoll(id);
          }
        })
        .catch((e) => {
          // 查询失败不标记已查（首查），下一轮 fetchLive 重试
          console.warn('[useLiveStreams] 同步录制状态失败:', id, e.message);
        });
    }
  }

  async function toggleRecord(stream) {
    const id = stream.streamId;
    const name = stream.name || id;
    const rec = await checkRecording(id);
    if (!rec) {
      const r = await api.liveRecordStart(id);
      recordingMap.value = { ...recordingMap.value, [id]: true };
      startRecPoll(id);
      ElMessage.success(r.already ? `「${name}」已在录制中` : `已开始录制「${name}」`);
      return;
    }
    await api.liveRecordStop(id);
    recordingMap.value = { ...recordingMap.value, [id]: false };
    stopRecPoll(id);
    autoRecordedIds.delete(id);
    ElMessage.success(`已停止录制「${name}」，点击「录制文件」查看或下载`);
  }

  /** 新流自动录制（"自动录制"开关开启时由 fetchLive 调用；失败仅提示，不影响列表刷新） */
  async function startAutoRecord(stream) {
    const id = stream.streamId;
    const name = stream.name || id;
    try {
      const r = await api.liveRecordStart(id);
      // 竞态保护：启动期间用户关闭了自动录制 → 立即停掉这次录制，避免"关了还在录"
      if (!autoRecord.value) {
        try { await api.liveRecordStop(id); } catch (_) { /* ignore */ }
        recordingMap.value = { ...recordingMap.value, [id]: false };
        return;
      }
      autoRecordedIds.add(id);
      recordingMap.value = { ...recordingMap.value, [id]: true };
      startRecPoll(id);
      ElMessage.success(r.already ? `「${name}」已在录制中` : `「${name}」已自动开始录制`);
    } catch (e) {
      console.warn('[useLiveStreams] 自动录制失败:', id, e.message);
      ElMessage.warning(`「${name}」自动录制失败：${e.response?.data?.error || e.message}`);
    }
  }

  /** 关闭"自动录制"开关时，停止所有由自动录制启动的录制（手动开始的录制不受影响） */
  async function stopAutoRecords() {
    const ids = [...autoRecordedIds];
    autoRecordedIds.clear();
    for (const id of ids) {
      try {
        await api.liveRecordStop(id);
        recordingMap.value = { ...recordingMap.value, [id]: false };
        stopRecPoll(id);
      } catch (e) {
        console.warn('[useLiveStreams] 停止自动录制失败:', id, e.message);
      }
    }
    if (ids.length) ElMessage.info(`已停止 ${ids.length} 路由「自动录制」启动的录制`);
  }

  /** 从服务器拉取自动录制开关（随 fetchLive 每轮顺带同步；服务器不可达时沿用当前值） */
  async function syncAutoRecordFromServer() {
    try {
      const r = await api.liveAutoRecordConfig();
      autoRecordSyncing = true;
      autoRecord.value = !!r.enabled;
      autoRecordServer = !!r.enabled;
    } catch (e) {
      // 静默：下轮 fetchLive 重试
    } finally {
      autoRecordSyncing = false;
    }
  }

  /** 用户切换开关 → 写入服务器（保存失败回滚开关并提示） */
  watch(autoRecord, async (v) => {
    if (autoRecordSyncing || v === autoRecordServer) return;
    try {
      await api.liveAutoRecordSet(v);
      autoRecordServer = v;
      if (!v) stopAutoRecords();
    } catch (e) {
      autoRecordSyncing = true;
      autoRecord.value = autoRecordServer; // 回滚到服务器实际值
      autoRecordSyncing = false;
      ElMessage.error(`保存自动录制设置失败：${e.response?.data?.error || e.message}`);
    }
  });

  // ---------- 一键操作（全部录制/全部停止，顺序执行防 ZLM 突发） ----------
  const recordingCount = computed(() =>
    Object.values(recordingMap.value).filter(Boolean).length);

  /** 对当前筛选出的在线流顺序执行录制，返回 {done, failed} */
  async function recordAll() {
    const targets = filteredStreams.value;
    let done = 0;
    let failed = 0;
    for (const s of targets) {
      try {
        const rec = await checkRecording(s.streamId);
        if (!rec) {
          const r = await api.liveRecordStart(s.streamId);
          recordingMap.value = { ...recordingMap.value, [s.streamId]: true };
          startRecPoll(s.streamId);
          done += r.already ? 0 : 1;
        }
      } catch (e) {
        console.warn('[useLiveStreams] 批量录制失败:', s.streamId, e.message);
        failed++;
      }
      await new Promise((r) => setTimeout(r, 300)); // 嵌入式保护：避免打爆 ZLM
    }
    const msg = failed
      ? `已开始 ${done} 路录制，${failed} 路失败`
      : `已开始 ${done} 路录制`;
    (failed ? ElMessage.warning : ElMessage.success)(msg);
    return { done, failed };
  }

  async function stopAllRecords() {
    const targets = filteredStreams.value.filter((s) => recordingMap.value[s.streamId]);
    let done = 0;
    let failed = 0;
    for (const s of targets) {
      try {
        await api.liveRecordStop(s.streamId);
        recordingMap.value = { ...recordingMap.value, [s.streamId]: false };
        stopRecPoll(s.streamId);
        autoRecordedIds.delete(s.streamId);
        done++;
      } catch (e) {
        console.warn('[useLiveStreams] 批量停止失败:', s.streamId, e.message);
        failed++;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!done && !failed) {
      ElMessage.info('当前没有正在录制的直播流');
      return { done, failed };
    }
    const msg = failed ? `已停止 ${done} 路录制，${failed} 路失败` : `已停止 ${done} 路录制`;
    (failed ? ElMessage.warning : ElMessage.success)(msg);
    return { done, failed };
  }

  function downloadSnap(streamId) {
    const s = snapshotMap.value[streamId];
    if (!s?.dataUrl) {
      ElMessage.warning('暂无快照，请先抓取画面');
      return;
    }
    const a = document.createElement('a');
    a.href = s.dataUrl;
    a.download = `live-${streamId}-${Date.now()}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /** 抽帧 + 上传持久化（不弹提示，返回是否成功） */
  async function captureAndUpload(stream) {
    const dataUrl = await snapShot(stream);
    if (!dataUrl) return false;
    await api.liveSnapshotUpload(stream.streamId, dataUrl);
    return true;
  }

  /** 单流手动抓图并持久化（抽帧 → 上传 → 缓存到 snapshotMap） */
  async function saveSnap(stream) {
    if (!stream) return null;
    try {
      const ok = await captureAndUpload(stream);
      if (!ok) {
        ElMessage.warning('抓图失败，请确认该流可播放');
        return null;
      }
      ElMessage.success(`已保存「${stream.name || stream.streamId}」快照`);
      return snapshotMap.value[stream.streamId]?.dataUrl || null;
    } catch (e) {
      ElMessage.error(e.response?.data?.error || e.message || '快照保存失败');
      return null;
    }
  }

  /** 批量抓图并持久化（顺序执行，避免并发抽帧/上传），返回 {done, failed} */
  async function saveSnaps(streams) {
    const targets = streams || [];
    let done = 0;
    let failed = 0;
    for (const s of targets) {
      try {
        if (await captureAndUpload(s)) done++;
        else failed++;
      } catch (e) {
        failed++;
      }
      await new Promise((r) => setTimeout(r, 200)); // 节流，避免抽帧/上传突发
    }
    if (!done && !failed) {
      ElMessage.info('没有可抓取的画面');
      return { done, failed };
    }
    const msg = failed ? `已保存 ${done} 张快照，${failed} 路失败` : `已保存 ${done} 张快照`;
    (failed ? ElMessage.warning : ElMessage.success)(msg);
    return { done, failed };
  }

  // ---------- 播放 ----------
  function togglePlay(stream) {
    playingId.value = playingId.value === stream.streamId ? null : stream.streamId;
  }

  /**
   * 设置全屏放大的流（null 清除）。
   * 全屏期间该流由 LiveFullscreenDialog 独占播放，卡片侧 isPlaying 返回 false
   * 不再挂载播放器——任何时刻同一路流只有一条播放连接，避免带宽翻倍。
   * 不修改 playingId：关闭全屏后卡片按原播放状态自动恢复。
   */
  function setFullscreenStream(id) {
    fullscreenId.value = id;
  }

  /** 卡片是否处于播放态：全屏独占优先，其次自动播放（页签可见前提），否则按手动选择 */
  function isPlaying(streamId) {
    if (fullscreenId.value === streamId) return false;
    if (autoPlay.value && tabActive && !document.hidden) return true;
    return playingId.value === streamId;
  }

  /** 当前处于播放态的流数量（工具栏"刷新全部画面"按钮可用性） */
  const playingCount = computed(() => streams.value.filter((s) => isPlaying(s.streamId)).length);

  // ---------- 画面刷新（重建播放会话：清缓冲、对齐直播边缘，消除累积延迟） ----------

  /**
   * 刷新一路直播画面：递增该流的 playerKey → LiveCard/全屏对话框内的
   * VideoPlayer 因 :key 变化整体重挂，建立全新播放会话（WebRTC 重握手 / FLV 重新拉流）。
   * 不影响播放/停止状态、录制状态、旋转与快照缓存。
   */
  function refreshPlayback(stream) {
    if (!stream) return;
    const id = stream.streamId;
    playerKeys.value = { ...playerKeys.value, [id]: (playerKeys.value[id] || 0) + 1 };
  }

  /** 刷新全部正在播放的画面（顺序 + 间隔，避免多路同时重连打爆板载 CPU） */
  async function refreshAllPlayback() {
    const targets = streams.value.filter((s) => isPlaying(s.streamId));
    if (!targets.length) {
      ElMessage.info('当前没有正在播放的直播流');
      return { done: 0 };
    }
    for (const s of targets) {
      refreshPlayback(s);
      await new Promise((r) => setTimeout(r, 300)); // 嵌入式保护：顺序重连
    }
    ElMessage.success(`已刷新 ${targets.length} 路直播画面`);
    return { done: targets.length };
  }

  // ---------- 手动旋转兜底 ----------
  function cycleRotation(streamId) {
    const cur = rotations.value[streamId] || 0;
    rotations.value = { ...rotations.value, [streamId]: (cur + 90) % 360 };
  }

  // ---------- 录制文件弹窗 ----------
  const recordFilesStreamId = ref(null);
  const recordFilesVisible = ref(false);

  function openRecordFiles(stream) {
    recordFilesStreamId.value = stream.streamId;
    recordFilesVisible.value = true;
  }

  function closeRecordFiles() {
    recordFilesVisible.value = false;
    recordFilesStreamId.value = null;
  }

  // ---------- 可见性控制 ----------
  /** 由 LiveSection 在 props.active 变化时调用（仅门控快照自动预览；列表轮询随页面可见性走） */
  function setActiveState(v) {
    tabActive = !!v;
    updateRuntime();
  }

  function updateRuntime() {
    // 列表轮询：页面可见即轮询（与原版 5s 轮询开销持平）
    if (!document.hidden) startPoll();
    else stopPoll();
    // 快照自动预览：需 页签可见 + 页面可见 + 开关开启
    if (tabActive && !document.hidden && autoPreview.value) startSnapInterval();
    else stopSnapInterval();
  }

  function onVisibility() {
    updateRuntime();
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibility);
    updateRuntime();
  });

  onActivated(() => {
    updateRuntime();
  });

  onDeactivated(() => {
    stopPoll();
    stopSnapInterval();
    stopAllRecPolls();
  });

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onVisibility);
    stopPoll();
    stopSnapInterval();
    stopAllRecPolls();
    cancelAllLiveCaptures();
    Object.values(snapshotMap.value).forEach((s) => {
      if (s?.dataUrl) URL.revokeObjectURL(s.dataUrl);
    });
    snapshotMap.value = {};
  });

  return {
    streams, deviceNames, filteredStreams, error, loading, playingId, stale,
    search, sortBy, viewMode, autoPreview, autoPlay, autoRecord,
    snapshotMap, recordingMap, liveCount, rotations, recordingCount, playingCount,
    playerKeys, autoRefreshSec: PLAYER_AUTO_REFRESH_SEC,
    recordFilesStreamId, recordFilesVisible,
    fetchLive, startPoll, stopPoll,
    snapShot, setVisibleIds, downloadSnap, saveSnap, saveSnaps,
    toggleRecord, checkRecording, recordAll, stopAllRecords,
    togglePlay, isPlaying, setFullscreenStream, fullscreenId, cycleRotation, openRecordFiles, closeRecordFiles,
    refreshPlayback, refreshAllPlayback,
    setActiveState,
    fmtBandwidth: formatBandwidth,
  };
}
