/**
 * SQLite 数据层（better-sqlite3，WAL）
 *
 * 单文件 data/media.db，四张表：images / videos / tags / image_tags / video_tags（snake_case），
 * 对外 JSON 输出 camelCase（与 dualcom 安卓端 DTO 一致）。
 *
 * 嵌入式性能约束：
 *  - 列表查询全部 LIMIT/OFFSET + 索引（uploaded_at、device_id 复合索引）
 *  - 标签按"每页 ids 批量一次"查询，杜绝 N+1
 *  - 批量写操作在单事务内完成
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

let db = null;

function getDb() {
  if (db) return db;

  fs.mkdirSync(config.dataDir, { recursive: true });
  db = new Database(path.join(config.dataDir, 'media.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS images (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      original_filename  TEXT    NOT NULL,
      stored_filename    TEXT    NOT NULL UNIQUE,
      mime_type          TEXT    NOT NULL DEFAULT 'image/jpeg',
      size               INTEGER NOT NULL,
      width              INTEGER,
      height             INTEGER,
      thumbnail_filename TEXT,
      thumbnail_size     INTEGER,
      file_hash          TEXT,
      remark             TEXT,
      device_id          TEXT,
      uploaded_at        INTEGER NOT NULL,
      created_at         INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
    );
    CREATE INDEX IF NOT EXISTS idx_images_uploaded_at ON images(uploaded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_images_device_uploaded ON images(device_id, uploaded_at DESC);

    CREATE TABLE IF NOT EXISTS videos (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      original_filename TEXT    NOT NULL,
      stored_filename   TEXT    NOT NULL UNIQUE,
      mime_type         TEXT    NOT NULL DEFAULT 'video/mp4',
      size              INTEGER NOT NULL,
      duration_ms       INTEGER,
      width             INTEGER,
      height            INTEGER,
      remark            TEXT,
      device_id         TEXT,
      uploaded_at       INTEGER NOT NULL,
      created_at        INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
    );
    CREATE INDEX IF NOT EXISTS idx_videos_uploaded_at ON videos(uploaded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_videos_device_uploaded ON videos(device_id, uploaded_at DESC);

    CREATE TABLE IF NOT EXISTS tags (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT    NOT NULL UNIQUE,
      color      TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
    );

    CREATE TABLE IF NOT EXISTS image_tags (
      image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
      tag_id   INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
      PRIMARY KEY (image_id, tag_id)
    );
    CREATE INDEX IF NOT EXISTS idx_image_tags_tag ON image_tags(tag_id);

    CREATE TABLE IF NOT EXISTS video_tags (
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      tag_id   INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
      PRIMARY KEY (video_id, tag_id)
    );
    CREATE INDEX IF NOT EXISTS idx_video_tags_tag ON video_tags(tag_id);

    CREATE TABLE IF NOT EXISTS devices (
      device_id    TEXT PRIMARY KEY,
      device_name  TEXT,
      last_seen_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS live_snapshots (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      stream_id        TEXT    NOT NULL,
      stored_filename  TEXT    NOT NULL UNIQUE,
      mime_type        TEXT    NOT NULL DEFAULT 'image/jpeg',
      size             INTEGER NOT NULL,
      width            INTEGER,
      height           INTEGER,
      captured_at      INTEGER NOT NULL,
      created_at       INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
    );
    CREATE INDEX IF NOT EXISTS idx_live_snapshots_stream_cap ON live_snapshots(stream_id, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_live_snapshots_captured ON live_snapshots(captured_at DESC);
  `);

  // 文件名回填：修正 original_filename 扩展名与真实格式不一致的历史记录（幂等）。
  // 背景：dualcom 安卓端对所有上传固定生成 .jpg 文件名，即使内容是 PNG；服务端按 mime_type
  // 的真实格式替换/补齐扩展名，保留基础名。扩展名已一致则跳过。
  const MIME_EXT = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/tiff': 'tiff',
    'image/avif': 'avif',
    'image/heif': 'heif',
  };
  try {
    db.transaction(() => {
      const updateName = db.prepare('UPDATE images SET original_filename = ? WHERE id = ?');
      // 先整表取出（不能边 iterate 边在同一连接上执行 UPDATE）
      const rows = db.prepare('SELECT id, original_filename, mime_type FROM images').all();
      for (const row of rows) {
        const ext = MIME_EXT[row.mime_type];
        if (!ext) continue;
        const name = String(row.original_filename || '');
        const dot = name.lastIndexOf('.');
        const current = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
        if (current === ext) continue;
        const base = (dot > 0 ? name.slice(0, dot) : name) || 'photo';
        updateName.run(`${base}.${ext}`, row.id);
      }
    })();
  } catch (e) {
    // 回填失败不应阻断服务启动
    console.error('[db] 图片文件名回填失败:', e.message);
  }

  // 设备注册表 backfill：从历史上传提取 device_id（name 为 null，前端回退显示 deviceId）
  db.prepare(`
    INSERT OR IGNORE INTO devices (device_id)
    SELECT device_id FROM images WHERE device_id IS NOT NULL AND device_id != ''
    UNION
    SELECT device_id FROM videos WHERE device_id IS NOT NULL AND device_id != ''
  `).run();

  return db;
}

function closeDb() {
  if (db) {
    try { db.close(); } catch (_) { /* ignore */ }
    db = null;
  }
}

// ==================== 查询构造工具 ====================

/** 校验 sort 字段名，防止注入（sort 仅允许白名单列） */
function resolveOrder(sort, order) {
  const cols = {
    time: 'uploaded_at',
    size: 'size',
    name: 'original_filename',
    duration: 'duration_ms',
  };
  const col = cols[String(sort || 'time')] || 'uploaded_at';
  const dir = String(order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return { col, dir };
}

/**
 * 构造列表查询的 WHERE 子句与参数。
 * kind: 'images' | 'videos'（决定标签关联表名与主键列名）
 */
function buildWhere({ kind, keyword, deviceId, tagIds, dateFrom, dateTo }) {
  const where = [];
  const params = [];
  const tagTable = kind === 'images' ? 'image_tags' : 'video_tags';
  const pkCol = kind === 'images' ? 'image_id' : 'video_id';
  const alias = kind === 'images' ? 'images' : 'videos';

  if (keyword) {
    where.push(`(${alias}.original_filename LIKE ? OR ${alias}.remark LIKE ? OR ${alias}.device_id LIKE ? OR d.device_name LIKE ?)`);
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  if (deviceId) {
    where.push(`${alias}.device_id = ?`);
    params.push(deviceId);
  }
  if (Array.isArray(tagIds) && tagIds.length) {
    // AND 语义：每个标签一个 EXISTS
    for (const tid of tagIds) {
      where.push(`EXISTS (SELECT 1 FROM ${tagTable} t WHERE t.${pkCol} = ${alias}.id AND t.tag_id = ?)`);
      params.push(tid);
    }
  }
  if (Number.isFinite(dateFrom)) {
    where.push(`${alias}.uploaded_at >= ?`);
    params.push(dateFrom);
  }
  if (Number.isFinite(dateTo)) {
    where.push(`${alias}.uploaded_at <= ?`);
    params.push(dateTo);
  }
  return { whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

/** 解析逗号分隔的 tagIds 为去重整数数组（非法值丢弃） */
function parseTagIds(raw) {
  if (raw == null) return null;
  const arr = String(raw).split(',').map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return arr.length ? [...new Set(arr)] : null;
}

// ==================== images ====================

function insertImage({ originalFilename, storedFilename, mimeType, size, width, height,
  thumbnailFilename, thumbnailSize, remark, deviceId, uploadedAt }) {
  const info = getDb().prepare(`
    INSERT INTO images (original_filename, stored_filename, mime_type, size, width, height,
      thumbnail_filename, thumbnail_size, remark, device_id, uploaded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(originalFilename, storedFilename, mimeType, size, width ?? null, height ?? null,
    thumbnailFilename, thumbnailSize, remark ?? null, deviceId ?? null, uploadedAt);
  return getImageById(info.lastInsertRowid);
}

function getImageById(id) {
  return getDb().prepare(`
    SELECT images.*, d.device_name AS device_name
    FROM images LEFT JOIN devices d ON d.device_id = images.device_id
    WHERE images.id = ?
  `).get(id) || null;
}

/** 按 ids 批量取行（保持传入顺序无关，导出/批量操作用） */
function getImagesByIds(ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return getDb().prepare(`SELECT * FROM images WHERE id IN (${placeholders})`).all(...ids);
}

function listImages({ page, pageSize, sort, order, keyword, deviceId, tagIds, dateFrom, dateTo }) {
  const { whereSql, params } = buildWhere({
    kind: 'images', keyword, deviceId, tagIds: parseTagIds(tagIds), dateFrom, dateTo,
  });
  const { col, dir } = resolveOrder(sort, order);

  const total = getDb().prepare(`SELECT COUNT(*) AS c FROM images LEFT JOIN devices d ON d.device_id = images.device_id ${whereSql}`)
    .get(...params).c;
  const rows = getDb().prepare(`
    SELECT images.*, d.device_name AS device_name
    FROM images LEFT JOIN devices d ON d.device_id = images.device_id ${whereSql}
    ORDER BY ${col} ${dir}, id ${dir}
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize);

  return { list: rows, total, page, pageSize };
}

function deleteImage(id) {
  const row = getImageById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM images WHERE id = ?').run(id);
  return row;
}

/** 按 ids 批量取图片的标签：{ [imageId]: [{id,name,color}] } */
function getTagsForImages(ids) {
  if (!ids.length) return {};
  const placeholders = ids.map(() => '?').join(',');
  const rows = getDb().prepare(`
    SELECT it.image_id AS mediaId, t.id, t.name, t.color
    FROM image_tags it JOIN tags t ON t.id = it.tag_id
    WHERE it.image_id IN (${placeholders})
  `).all(...ids);
  const map = {};
  for (const r of rows) {
    (map[r.mediaId] = map[r.mediaId] || []).push({ id: r.id, name: r.name, color: r.color });
  }
  return map;
}

/** 更新备注/标签（tagIds 提供时整体替换） */
function updateImage(id, { remark, tagIds }) {
  const d = getDb();
  return d.transaction((imgId, opts) => {
    const row = d.prepare('SELECT * FROM images WHERE id = ?').get(imgId);
    if (!row) return null;
    if (opts.remark !== undefined) {
      d.prepare('UPDATE images SET remark = ? WHERE id = ?').run(opts.remark || null, imgId);
    }
    if (Array.isArray(opts.tagIds)) {
      d.prepare('DELETE FROM image_tags WHERE image_id = ?').run(imgId);
      const ins = d.prepare('INSERT OR IGNORE INTO image_tags (image_id, tag_id) VALUES (?, ?)');
      for (const tid of opts.tagIds) ins.run(imgId, tid);
    }
    return d.prepare('SELECT * FROM images WHERE id = ?').get(imgId);
  })(id, { remark, tagIds });
}

/** 批量删除：返回被删行（含文件路径），供调用方清理磁盘 */
function batchDeleteImages(ids) {
  const d = getDb();
  return d.transaction((list) => {
    if (!list.length) return [];
    const placeholders = list.map(() => '?').join(',');
    const rows = d.prepare(`SELECT * FROM images WHERE id IN (${placeholders})`).all(...list);
    const del = d.prepare('DELETE FROM images WHERE id = ?');
    for (const r of rows) del.run(r.id);
    return rows;
  })(ids);
};

/** 批量打标签：mode 'add' 追加 / 'set' 覆盖 */
function batchTagImages(ids, tagIds, mode = 'add') {
  const d = getDb();
  return d.transaction((list, tags, m) => {
    const placeholders = list.map(() => '?').join(',');
    if (m === 'set') {
      d.prepare(`DELETE FROM image_tags WHERE image_id IN (${placeholders})`).run(...list);
    }
    const ins = d.prepare('INSERT OR IGNORE INTO image_tags (image_id, tag_id) VALUES (?, ?)');
    let n = 0;
    for (const mid of list) {
      for (const tid of tags) {
        const r = ins.run(mid, tid);
        n += r.changes;
      }
    }
    return n;
  })(ids, tagIds, mode);
}

// ==================== videos ====================

function insertVideo({ originalFilename, storedFilename, mimeType, size, durationMs,
  width, height, remark, deviceId, uploadedAt }) {
  const info = getDb().prepare(`
    INSERT INTO videos (original_filename, stored_filename, mime_type, size, duration_ms,
      width, height, remark, device_id, uploaded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(originalFilename, storedFilename, mimeType, size, durationMs ?? null,
    width ?? null, height ?? null, remark ?? null, deviceId ?? null, uploadedAt);
  return getVideoById(info.lastInsertRowid);
}

function getVideoById(id) {
  return getDb().prepare(`
    SELECT videos.*, d.device_name AS device_name
    FROM videos LEFT JOIN devices d ON d.device_id = videos.device_id
    WHERE videos.id = ?
  `).get(id) || null;
}

function getVideosByIds(ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return getDb().prepare(`SELECT * FROM videos WHERE id IN (${placeholders})`).all(...ids);
}

function listVideos({ page, pageSize, sort, order, keyword, deviceId, tagIds, dateFrom, dateTo }) {
  const { whereSql, params } = buildWhere({
    kind: 'videos', keyword, deviceId, tagIds: parseTagIds(tagIds), dateFrom, dateTo,
  });
  const { col, dir } = resolveOrder(sort, order);

  const total = getDb().prepare(`SELECT COUNT(*) AS c FROM videos LEFT JOIN devices d ON d.device_id = videos.device_id ${whereSql}`)
    .get(...params).c;
  const rows = getDb().prepare(`
    SELECT videos.*, d.device_name AS device_name
    FROM videos LEFT JOIN devices d ON d.device_id = videos.device_id ${whereSql}
    ORDER BY ${col} ${dir}, id ${dir}
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize);

  return { list: rows, total, page, pageSize };
}

function deleteVideo(id) {
  const row = getVideoById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM videos WHERE id = ?').run(id);
  return row;
}

function getTagsForVideos(ids) {
  if (!ids.length) return {};
  const placeholders = ids.map(() => '?').join(',');
  const rows = getDb().prepare(`
    SELECT vt.video_id AS mediaId, t.id, t.name, t.color
    FROM video_tags vt JOIN tags t ON t.id = vt.tag_id
    WHERE vt.video_id IN (${placeholders})
  `).all(...ids);
  const map = {};
  for (const r of rows) {
    (map[r.mediaId] = map[r.mediaId] || []).push({ id: r.id, name: r.name, color: r.color });
  }
  return map;
}

function updateVideo(id, { remark, tagIds }) {
  const d = getDb();
  return d.transaction((vid, opts) => {
    const row = d.prepare('SELECT * FROM videos WHERE id = ?').get(vid);
    if (!row) return null;
    if (opts.remark !== undefined) {
      d.prepare('UPDATE videos SET remark = ? WHERE id = ?').run(opts.remark || null, vid);
    }
    if (Array.isArray(opts.tagIds)) {
      d.prepare('DELETE FROM video_tags WHERE video_id = ?').run(vid);
      const ins = d.prepare('INSERT OR IGNORE INTO video_tags (video_id, tag_id) VALUES (?, ?)');
      for (const tid of opts.tagIds) ins.run(vid, tid);
    }
    return d.prepare('SELECT * FROM videos WHERE id = ?').get(vid);
  })(id, { remark, tagIds });
}

function batchDeleteVideos(ids) {
  const d = getDb();
  return d.transaction((list) => {
    if (!list.length) return [];
    const placeholders = list.map(() => '?').join(',');
    const rows = d.prepare(`SELECT * FROM videos WHERE id IN (${placeholders})`).all(...list);
    const del = d.prepare('DELETE FROM videos WHERE id = ?');
    for (const r of rows) del.run(r.id);
    return rows;
  })(ids);
}

function batchTagVideos(ids, tagIds, mode = 'add') {
  const d = getDb();
  return d.transaction((list, tags, m) => {
    const placeholders = list.map(() => '?').join(',');
    if (m === 'set') {
      d.prepare(`DELETE FROM video_tags WHERE video_id IN (${placeholders})`).run(...list);
    }
    const ins = d.prepare('INSERT OR IGNORE INTO video_tags (video_id, tag_id) VALUES (?, ?)');
    let n = 0;
    for (const mid of list) {
      for (const tid of tags) {
        const r = ins.run(mid, tid);
        n += r.changes;
      }
    }
    return n;
  })(ids, tagIds, mode);
}

// ==================== tags ====================

function insertTag(name, color) {
  const n = String(name || '').trim().slice(0, 30);
  if (!n) throw new Error('标签名不能为空');
  const c = String(color || '').slice(0, 20) || null;
  try {
    const info = getDb().prepare('INSERT INTO tags (name, color) VALUES (?, ?)').run(n, c);
    return getTagById(info.lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new Error(`标签 "${n}" 已存在`);
    throw e;
  }
}

function getTagById(id) {
  return getDb().prepare('SELECT * FROM tags WHERE id = ?').get(id) || null;
}

/** 全部标签 + 引用计数（照片/录像分开） */
function listTags() {
  const d = getDb();
  const tags = d.prepare('SELECT * FROM tags ORDER BY id ASC').all();
  const imgCount = d.prepare('SELECT tag_id AS tid, COUNT(*) AS c FROM image_tags GROUP BY tag_id').all();
  const vidCount = d.prepare('SELECT tag_id AS tid, COUNT(*) AS c FROM video_tags GROUP BY tag_id').all();
  const imgMap = Object.fromEntries(imgCount.map((r) => [r.tid, r.c]));
  const vidMap = Object.fromEntries(vidCount.map((r) => [r.tid, r.c]));
  return tags.map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    photoCount: imgMap[t.id] || 0,
    videoCount: vidMap[t.id] || 0,
    createdAt: t.created_at,
  }));
}

function deleteTag(id) {
  const row = getTagById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM tags WHERE id = ?').run(id); // 关联表由 FK CASCADE 清理
  return row;
}

/** 校验 ids 数组，返回去重整数列表（上限由调用方控制） */
function sanitizeIdList(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((n) => parseInt(n, 10))
    .filter((n) => Number.isInteger(n) && n > 0))];
}

// ==================== devices / 统计 ====================

/** 登记/更新设备名（注册表）。deviceName 传 null 时不清空已有名（COALESCE 保留旧值） */
function upsertDevice(deviceId, deviceName, lastSeenAt) {
  if (!deviceId) return;
  getDb().prepare(`
    INSERT INTO devices (device_id, device_name, last_seen_at) VALUES (?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      device_name = COALESCE(excluded.device_name, devices.device_name),
      last_seen_at = excluded.last_seen_at
  `).run(deviceId, deviceName ?? null, lastSeenAt ?? Date.now());
}

/** 显式设置设备名（登记/改名/恢复默认）：deviceName 为 null/空 = 清除（回退显示 deviceId） */
function setDeviceName(deviceId, deviceName, lastSeenAt) {
  if (!deviceId) return;
  getDb().prepare(`
    INSERT INTO devices (device_id, device_name, last_seen_at) VALUES (?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      device_name = excluded.device_name,
      last_seen_at = excluded.last_seen_at
  `).run(deviceId, deviceName ?? null, lastSeenAt ?? Date.now());
}

/** 设备列表：注册表 ∪ 上传文件出现的 device_id，带名字与计数 */
function listDevices() {
  const rows = getDb().prepare(`
    SELECT d.device_id AS deviceId,
           d.device_name AS deviceName,
           COALESCE(f.photoCount, 0) AS photoCount,
           COALESCE(f.videoCount, 0) AS videoCount,
           f.lastUploadAt
    FROM devices d
    LEFT JOIN (
      SELECT device_id,
             SUM(is_image) AS photoCount,
             SUM(is_video) AS videoCount,
             MAX(uploaded_at) AS lastUploadAt
      FROM (
        SELECT device_id, 1 AS is_image, 0 AS is_video, uploaded_at
          FROM images WHERE device_id IS NOT NULL AND device_id != ''
        UNION ALL
        SELECT device_id, 0 AS is_image, 1 AS is_video, uploaded_at
          FROM videos WHERE device_id IS NOT NULL AND device_id != ''
      )
      GROUP BY device_id
    ) f ON f.device_id = d.device_id
    ORDER BY COALESCE(f.lastUploadAt, d.last_seen_at) DESC
  `).all();
  return rows.map((r) => ({
    deviceId: r.deviceId,
    deviceName: r.deviceName || null,
    photoCount: r.photoCount || 0,
    videoCount: r.videoCount || 0,
    lastUploadAt: r.lastUploadAt || null,
  }));
}

function getStats() {
  // "今日"边界按服务器本地时区 00:00 计算
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const db = getDb();

  const imagesTotal = db.prepare('SELECT COUNT(*) AS c FROM images').get().c;
  const imagesToday = db.prepare('SELECT COUNT(*) AS c FROM images WHERE uploaded_at >= ?').get(todayStart).c;
  const videosTotal = db.prepare('SELECT COUNT(*) AS c FROM videos').get().c;
  const videosToday = db.prepare('SELECT COUNT(*) AS c FROM videos WHERE uploaded_at >= ?').get(todayStart).c;
  // 设备数：图片/视频两表按 device_id 去重合并
  const devicesTotal = db.prepare(`
    SELECT COUNT(DISTINCT device_id) AS c FROM (
      SELECT device_id FROM images WHERE device_id IS NOT NULL AND device_id != ''
      UNION
      SELECT device_id FROM videos WHERE device_id IS NOT NULL AND device_id != ''
    )
  `).get().c;

  return { imagesTotal, imagesToday, videosTotal, videosToday, devicesTotal };
}

/**
 * 近 N 天每日上传量（按服务器本地时区自然日边界，逐日 COUNT 走 uploaded_at 索引）
 * 返回 [{date:'YYYY-MM-DD', images, videos}]，date 升序（最早在前）
 */
function getDailyStats(days = 7) {
  const n = Math.min(Math.max(parseInt(days, 10) || 7, 1), 31);
  const db = getDb();
  const img = db.prepare('SELECT COUNT(*) AS c FROM images WHERE uploaded_at >= ? AND uploaded_at < ?');
  const vid = db.prepare('SELECT COUNT(*) AS c FROM videos WHERE uploaded_at >= ? AND uploaded_at < ?');
  const pad = (x) => String(x).padStart(2, '0');
  const out = [];

  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i + 1);
    out.push({
      date: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
      images: img.get(day.getTime(), next.getTime()).c,
      videos: vid.get(day.getTime(), next.getTime()).c,
    });
  }
  return out;
}

// ==================== live snapshots ====================

function insertLiveSnapshot({ streamId, storedFilename, mimeType, size, width, height, capturedAt }) {
  const info = getDb().prepare(`
    INSERT INTO live_snapshots (stream_id, stored_filename, mime_type, size, width, height, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(streamId, storedFilename, mimeType, size, width ?? null, height ?? null, capturedAt);
  return getLiveSnapshotById(info.lastInsertRowid);
}

function getLiveSnapshotById(id) {
  return getDb().prepare('SELECT * FROM live_snapshots WHERE id = ?').get(id) || null;
}

function getLiveSnapshotsByIds(ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return getDb().prepare(`SELECT * FROM live_snapshots WHERE id IN (${placeholders})`).all(...ids);
}

function resolveSnapshotOrder(sort, order) {
  const col = String(sort || 'time').toLowerCase() === 'size' ? 'size' : 'captured_at';
  const dir = String(order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return { col, dir };
}

function listLiveSnapshots({ page, pageSize, sort, order, streamId, dateFrom, dateTo }) {
  const where = [];
  const params = [];
  if (streamId) { where.push('stream_id = ?'); params.push(streamId); }
  if (Number.isFinite(dateFrom)) { where.push('captured_at >= ?'); params.push(dateFrom); }
  if (Number.isFinite(dateTo)) { where.push('captured_at <= ?'); params.push(dateTo); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { col, dir } = resolveSnapshotOrder(sort, order);

  const total = getDb().prepare(`SELECT COUNT(*) AS c FROM live_snapshots ${whereSql}`).get(...params).c;
  const rows = getDb().prepare(`
    SELECT * FROM live_snapshots ${whereSql}
    ORDER BY ${col} ${dir}, id ${dir}
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize);
  return { list: rows, total, page, pageSize };
}

function deleteLiveSnapshot(id) {
  const row = getLiveSnapshotById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM live_snapshots WHERE id = ?').run(id);
  return row;
}

function batchDeleteLiveSnapshots(ids) {
  const d = getDb();
  return d.transaction((list) => {
    if (!list.length) return [];
    const placeholders = list.map(() => '?').join(',');
    const rows = d.prepare(`SELECT * FROM live_snapshots WHERE id IN (${placeholders})`).all(...list);
    const del = d.prepare('DELETE FROM live_snapshots WHERE id = ?');
    for (const r of rows) del.run(r.id);
    return rows;
  })(ids);
}

module.exports = {
  getDb,
  closeDb,
  // images
  insertImage,
  getImageById,
  getImagesByIds,
  listImages,
  deleteImage,
  updateImage,
  getTagsForImages,
  batchDeleteImages,
  batchTagImages,
  // videos
  insertVideo,
  getVideoById,
  getVideosByIds,
  listVideos,
  deleteVideo,
  updateVideo,
  getTagsForVideos,
  batchDeleteVideos,
  batchTagVideos,
  // tags
  insertTag,
  getTagById,
  listTags,
  deleteTag,
  // devices / stats
  upsertDevice,
  setDeviceName,
  listDevices,
  getStats,
  getDailyStats,
  // live snapshots
  insertLiveSnapshot,
  getLiveSnapshotById,
  getLiveSnapshotsByIds,
  listLiveSnapshots,
  deleteLiveSnapshot,
  batchDeleteLiveSnapshots,
  // utils
  parseTagIds,
  sanitizeIdList,
};
