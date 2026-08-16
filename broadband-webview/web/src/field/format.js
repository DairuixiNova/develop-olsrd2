/** 通用格式化工具（现场采集页） */

export function pad(n) {
  return String(n).padStart(2, '0');
}

export function formatTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatSize(bytes) {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatDuration(ms) {
  if (!ms) return '—';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}时${m % 60}分${s}秒`;
  }
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

export function formatBandwidth(bytesPerSec) {
  if (!bytesPerSec) return '0.0';
  return ((bytesPerSec / 1024 / 1024) * 8).toFixed(1);
}

/** 设备显示：有名字 → `名字（ID）`；无名字 → 仅 ID */
export function formatDevice(name, id) {
  if (!name) return id || '（无）';
  return `${name}（${id || '—'}）`;
}

/** 网格分组头标签：今天 / 昨天 / YYYY-MM-DD */
export function dateGroupLabel(ms) {
  if (!ms) return '时间未知';
  const d = new Date(ms);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const diffDays = Math.round((todayStart - dayStart) / 86400000);
  if (diffDays <= 0) return '今天';
  if (diffDays === 1) return '昨天';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 按上传日期把列表拆成带分组头的有序结构：
 * [{ kind:'group', key, label }, { kind:'item', item }, ...]
 * 仅对当前页生效（分页场景下每组独立渲染，无跨页状态）
 */
export function groupItemsByDay(items) {
  const out = [];
  let lastKey = null;
  for (const item of items) {
    const key = dateGroupLabel(item.uploadedAt);
    if (key !== lastKey) {
      out.push({ kind: 'group', key, label: key });
      lastKey = key;
    }
    out.push({ kind: 'item', item });
  }
  return out;
}

/** 本地自然日边界（返回 Date 对象，供 el-date-picker 快捷项使用） */
export function todayRange() {
  const s = new Date();
  s.setHours(0, 0, 0, 0);
  const e = new Date(s.getTime() + 86400000 - 1);
  return [s, e];
}

export function yesterdayRange() {
  const s = new Date();
  s.setHours(0, 0, 0, 0);
  const start = new Date(s.getTime() - 86400000);
  return [start, new Date(s.getTime() - 1)];
}

export function thisWeekRange() {
  const s = new Date();
  s.setHours(0, 0, 0, 0);
  const day = s.getDay() || 7; // 周一为一周开始
  const start = new Date(s.getTime() - (day - 1) * 86400000);
  return [start, new Date()];
}

export function thisMonthRange() {
  const s = new Date();
  const start = new Date(s.getFullYear(), s.getMonth(), 1);
  return [start, new Date()];
}
