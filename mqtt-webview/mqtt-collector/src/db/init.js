import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DB_DIR = join(__dirname, '../../data');
const MSG_STATS_FILE = join(DB_DIR, 'msg_stats.json');
const CONN_STATS_FILE = join(DB_DIR, 'conn_stats.json');

function ensureDir() {
  try {
    mkdirSync(DB_DIR, { recursive: true });
  } catch (e) {
    // ignore
  }
}

function loadData(filePath, defaultData = []) {
  ensureDir();
  if (existsSync(filePath)) {
    try {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (e) {
      console.error('[DB] Failed to load', filePath, e.message);
    }
  }
  return defaultData;
}

function saveData(filePath, data) {
  ensureDir();
  try {
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('[DB] Failed to save', filePath, e.message);
  }
}

export function getMsgStats() {
  return loadData(MSG_STATS_FILE, []);
}

export function saveMsgStats(points) {
  saveData(MSG_STATS_FILE, points);
}

export function getConnStats() {
  return loadData(CONN_STATS_FILE, []);
}

export function saveConnStats(points) {
  saveData(CONN_STATS_FILE, points);
}

export function closeDb() {
  // nothing to close for file storage
}
