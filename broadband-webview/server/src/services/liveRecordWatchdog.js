/**
 * 现场直播录制看门狗（服务端唯一真源）
 *
 * 背景（本部署 ZLM 构建 2026-04-01 的实测行为）：
 *  - on_publish hook 不会触发（无法按 hook 控制缓存录制）
 *  - protocol.enable_mp4=0 也不能停止"所有推流自动 MP4 缓存录制"
 * 缓存录制导致：isRecording 恒为 true（前端 REC 徽标永远亮）、
 * www/record/live 无限堆积（2.5Mbps ≈ 1.1GB/小时/路流）。
 *
 * 因此由宽带后端每 3 秒主动对齐录制状态：
 *  - 自动录制开关【关】：停掉 ZLM 的自动缓存录制，并删除看门狗刚停掉的那个
 *    缓存分片（按文件名时间戳精确匹配，绝不误删用户显式录制的文件）
 *  - 自动录制开关【开】：对新出现的流自动 startRecord（服务端触发，不依赖页面在线）；
 *    开关关掉时停止由自动录制启动的流（已产生的录制文件保留，属用户可见录制）
 *  - 用户显式录制（经 /record/start 路由标记）不受干预；流下线时不做任何删除
 */
const fs = require('fs');
const path = require('path');
const zlmediakit = require('./zlmediakit');
const { appForStream } = require('./streamRegistry');
const { recordCustomizedBase } = require('./recordFiles');

const CONFIG_FILE = path.join(__dirname, '../data/live_config.json');
const POLL_MS = 3000;
const CACHE_FILE_MATCH_MS = 15 * 1000; // 缓存分片文件名时间戳与停止时刻的容差
const AUTO_START_RETRY_MS = 30 * 1000; // 自动录制启动失败后的重试节流

const explicitSet = new Set();    // 用户显式录制中的流（看门狗不干预）
const autoStartedMap = new Map(); // streamId -> label：看门狗按"自动录制"启动/接管的流（开关关闭时自动停止）
const seenOffIds = new Set();     // 自动录制关期间出现过的流（开关重新打开后不补录）
const autoRetryAt = new Map();    // streamId -> 最早可重试时间戳（startRecord 失败节流，防日志刷屏）

let timer = null;

function readAutoRecordFlag() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    return !!cfg.autoRecord;
  } catch (_) {
    return false; // 配置缺失默认关
  }
}

/** 用户经页面显式开始录制 → 标记，看门狗不再干预 */
function markExplicit(streamId) {
  explicitSet.add(streamId);
}

/** 用户显式停止录制 → 解除标记 */
function unmarkExplicit(streamId) {
  explicitSet.delete(streamId);
}

/**
 * 删除"看门狗刚停掉的缓存分片"：文件名（YYYY-MM-DD-HH-MM-SS-*.mp4）时间戳
 * 与当前时刻相差 CACHE_FILE_MATCH_MS 内的文件，即为推流瞬间自动缓存录制的分片。
 * 只删这一个，用户显式/自动录制的文件（时间戳更早）绝不受影响。
 */
async function deleteJustStoppedCacheFile(streamId) {
  try {
    const today = (() => {
      const pad = (n) => String(n).padStart(2, '0');
      const d = new Date();
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    })();
    const r = await zlmediakit.getMp4RecordFiles(streamId, today);
    if (!r || r.code !== 0) return;
    const rootPath = r.data?.rootPath || r.data?.root_path;
    if (!rootPath) return;
    const paths = Array.isArray(r.data?.paths) ? r.data.paths : [];
    const now = Date.now();
    for (const p of paths) {
      const name = String(typeof p === 'string' ? p : p?.file_path || p?.path || '');
      const m = /(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-\d+\.mp4$/.exec(name.replace(/\\/g, '/'));
      if (!m) continue;
      const ts = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
      if (!Number.isFinite(ts)) continue;
      if (Math.abs(now - ts) < CACHE_FILE_MATCH_MS) {
        const abs = path.resolve(rootPath, name);
        try {
          fs.unlinkSync(abs);
          console.log(`[liveWatchdog] 已删除缓存分片: ${abs}`);
        } catch (e) {
          console.warn(`[liveWatchdog] 删除缓存分片失败 ${abs}:`, e.message);
        }
      }
    }
  } catch (e) {
    console.warn(`[liveWatchdog] 清理缓存分片失败:`, e.message);
  }
}

/**
 * 停止流的 ZLM 缓存录制（enable_mp4，app='live'）并删除刚停掉的缓存分片。
 * 显式/自动录制均带 customized_path 落 bb_record/dc_record，live/ 只会有缓存分片，
 * 因此此操作绝不触碰用户可见录制文件。
 * 调用方需自行判断当前录制是否为缓存（如 /record/start 先查分离目录今日文件）。
 */
async function stopCacheRecording(streamId) {
  try {
    const r = await zlmediakit.stopRecordStream(streamId, 'live');
    if (!r || r.code !== 0) {
      console.log(`[liveWatchdog] 停止缓存录制（无活动录制或已停）: ${streamId}${r && r.msg ? ` (${r.msg})` : ''}`);
    }
  } catch (e) {
    console.warn(`[liveWatchdog] 停止缓存录制失败 ${streamId}:`, e.message);
  }
  await deleteJustStoppedCacheFile(streamId);
}

async function tick() {
  let list;
  try {
    list = await zlmediakit.getPushedStreams();
  } catch (e) {
    return; // ZLM 不可达，下一轮重试
  }
  const online = new Set(list.map((s) => s.streamId));
  const autoRecord = readAutoRecordFlag();

  // 清理离线流的标记（只清标记，不删文件——显式录制文件在流结束时落盘，绝不能动）
  for (const id of [...explicitSet]) if (!online.has(id)) explicitSet.delete(id);
  for (const id of [...autoStartedMap.keys()]) if (!online.has(id)) autoStartedMap.delete(id);
  for (const id of [...seenOffIds]) if (!online.has(id)) seenOffIds.delete(id);
  for (const id of [...autoRetryAt.keys()]) if (!online.has(id)) autoRetryAt.delete(id);

  // 自动录制开关从开→关：停止由自动录制启动的流（已产生的文件保留）
  if (!autoRecord) {
    for (const [id, label] of [...autoStartedMap.entries()]) {
      try {
        const r = await zlmediakit.stopRecordStream(id, 'live');
        if (r && r.code === 0) console.log(`[liveWatchdog] 自动录制已关闭，停止自动录制流: ${id} (label=${label})`);
      } catch (e) {
        console.warn(`[liveWatchdog] 停止自动录制流失败 ${id}:`, e.message);
      }
      autoStartedMap.delete(id);
    }
  }

  for (const { streamId } of list) {
    try {
      // 录制落盘按来源分离：RV1106 → bb_record，dualcom → dc_record（customized_path）
      const label = await appForStream(streamId);
      // 源流 app 固定 live；缓存录制（enable_mp4）也在 live，与显式录制同 app 查询
      const rr = await zlmediakit.isRecordStream(streamId, 'live');
      const recording = !!(rr && rr.code === 0 && rr.status);

      if (autoRecord) {
        // 自动录制开：新出现的流一律「停缓存 → 删分片 → 起分离目录显式录制」。
        // 根因（R3）：enable_mp4=1 时推流即缓存录制，isRecording 对稳定流恒为 true，
        // 若以 !recording 判断则永不触发 startRecord → 文件只落 live/（不可见、不分离）。
        // 不依赖 isRecording 后，全新流也可稳定获得 bb_record/dc_record 显式录制。
        if (!explicitSet.has(streamId) && !seenOffIds.has(streamId) && !autoStartedMap.has(streamId)) {
          const now = Date.now();
          if ((autoRetryAt.get(streamId) || 0) > now) continue; // 失败重试节流
          autoRetryAt.set(streamId, now + AUTO_START_RETRY_MS);

          const cp = recordCustomizedBase(label);
          if (!cp) {
            console.error(`[liveWatchdog] 无法定位录制目录（label=${label}），跳过自动录制: ${streamId}`);
            continue;
          }
          // 停掉 enable_mp4 缓存录制（占用 app='live' 录制 key，不停止则 startRecord 冲突），
          // 并删除刚停掉的缓存分片（live/ 只会有缓存，显式文件落分离目录不受影响）
          await stopCacheRecording(streamId);
          const s = await zlmediakit.startRecordStream(streamId, 'live', cp);
          if (s && s.code === 0) {
            autoStartedMap.set(streamId, label);
            autoRetryAt.delete(streamId);
            console.log(`[liveWatchdog] 自动录制：已开始录制新流 ${streamId} (label=${label})`);
          } else {
            console.warn(`[liveWatchdog] 自动录制启动失败 ${streamId}: ${(s && s.msg) || '未知错误'}，${AUTO_START_RETRY_MS / 1000}s 后重试`);
          }
        }
      } else {
        // 自动录制关：记录见过的流；停掉非显式、非自动的缓存录制并删除刚停的分片
        seenOffIds.add(streamId);
        if (recording && !explicitSet.has(streamId) && !autoStartedMap.has(streamId)) {
          await zlmediakit.stopRecordStream(streamId, 'live');
          console.log(`[liveWatchdog] 自动录制关闭，已停止缓存录制: ${streamId}`);
          await deleteJustStoppedCacheFile(streamId);
        }
      }
    } catch (e) {
      console.warn(`[liveWatchdog] 处理流失败 ${streamId}:`, e.message);
    }
  }
}

function start() {
  if (timer) return;
  tick().catch((e) => console.warn('[liveWatchdog] 首轮检测失败:', e.message));
  timer = setInterval(() => tick().catch((e) => console.warn('[liveWatchdog] 检测失败:', e.message)), POLL_MS);
  console.log('[liveWatchdog] 录制看门狗已启动（每 3s 对齐录制状态）');
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { start, stop, markExplicit, unmarkExplicit, stopCacheRecording };
