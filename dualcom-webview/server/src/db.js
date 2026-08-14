/**
 * SQLite 数据层（better-sqlite3，WAL）
 *
 * 单文件 data/media.db，两张表：images / videos（snake_case），
 * 对外 JSON 输出 camelCase（与 dualcom 安卓端 DTO 一致）。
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
  `);
  return db;
}

function closeDb() {
  if (db) {
    try { db.close(); } catch (_) { /* ignore */ }
    db = null;
  }
}

// ---------- images ----------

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
  return getDb().prepare('SELECT * FROM images WHERE id = ?').get(id) || null;
}

function listImages({ page, pageSize, order, keyword }) {
  const where = keyword ? 'WHERE remark LIKE ?' : '';
  const params = keyword ? [`%${keyword}%`, pageSize, (page - 1) * pageSize] : [pageSize, (page - 1) * pageSize];
  const orderSql = order === 'asc' ? 'ASC' : 'DESC';

  const total = getDb().prepare(`SELECT COUNT(*) AS c FROM images ${where}`)
    .get(...(keyword ? [params[0]] : [])).c;
  const rows = getDb().prepare(`
    SELECT * FROM images ${where}
    ORDER BY uploaded_at ${orderSql}, id ${orderSql}
    LIMIT ? OFFSET ?
  `).all(...params);

  return { list: rows, total, page, pageSize };
}

function deleteImage(id) {
  const row = getImageById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM images WHERE id = ?').run(id);
  return row;
}

// ---------- videos ----------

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
  return getDb().prepare('SELECT * FROM videos WHERE id = ?').get(id) || null;
}

function listVideos({ page, pageSize, order, keyword }) {
  const where = keyword ? 'WHERE remark LIKE ?' : '';
  const params = keyword ? [`%${keyword}%`, pageSize, (page - 1) * pageSize] : [pageSize, (page - 1) * pageSize];
  const orderSql = order === 'asc' ? 'ASC' : 'DESC';

  const total = getDb().prepare(`SELECT COUNT(*) AS c FROM videos ${where}`)
    .get(...(keyword ? [params[0]] : [])).c;
  const rows = getDb().prepare(`
    SELECT * FROM videos ${where}
    ORDER BY uploaded_at ${orderSql}, id ${orderSql}
    LIMIT ? OFFSET ?
  `).all(...params);

  return { list: rows, total, page, pageSize };
}

function deleteVideo(id) {
  const row = getVideoById(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM videos WHERE id = ?').run(id);
  return row;
}

// ---------- 统计（SQL 聚合，数据持久于 media.db） ----------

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

module.exports = {
  getDb,
  closeDb,
  insertImage,
  getImageById,
  listImages,
  deleteImage,
  insertVideo,
  getVideoById,
  listVideos,
  deleteVideo,
  getStats,
};
