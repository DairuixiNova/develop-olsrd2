/**
 * 文件存储层（Storage 抽象 + 本地磁盘实现）
 *
 * 业务代码不直接 fs 操作文件，只经由这里；将来换对象存储（OSS 等）时
 * 替换实现即可，业务零改动。
 *
 * 落盘结构：storage/images|videos/yyyy-mm/{timestamp}-{random}.{ext}
 * 绝不用用户原文件名落盘，杜绝路径穿越与冲突。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const ALLOWED_KINDS = new Set(['images', 'videos', 'snapshots']);

function randomHex(bytes = 3) {
  return crypto.randomBytes(bytes).toString('hex');
}

function yyyyMm(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 生成唯一文件名（不含目录） */
function uniqueName(ext) {
  const safeExt = String(ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  return `${Date.now()}-${randomHex()}.${safeExt}`;
}

class LocalStorage {
  constructor(rootDir) {
    this.root = rootDir;
    fs.mkdirSync(rootDir, { recursive: true });
  }

  /** 校验 kind 并返回相对路径（kind/yyyy-mm/name） */
  _resolveRel(relPath) {
    if (typeof relPath !== 'string' || !relPath) return null;
    const rel = path.normalize(relPath).replace(/\\/g, '/');
    if (rel.startsWith('/') || rel.startsWith('../') || rel.includes('..')) return null;
    const [kind] = rel.split('/');
    if (!ALLOWED_KINDS.has(kind)) return null;
    return rel;
  }

  /** 相对路径 → 绝对路径（非法路径返回 null） */
  absPath(relPath) {
    const rel = this._resolveRel(relPath);
    return rel ? path.join(this.root, rel) : null;
  }

  /** 写入 Buffer 并返回相对路径 */
  async saveBuffer(buffer, kind, ext) {
    if (!ALLOWED_KINDS.has(kind)) throw new Error(`unknown storage kind: ${kind}`);
    const rel = path.posix.join(kind, yyyyMm(), uniqueName(ext));
    const abs = path.join(this.root, rel);
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, buffer);
    return rel.replace(/\\/g, '/');
  }

  /** 把已有临时文件移动进存储区并返回相对路径（原子 rename，同盘零拷贝） */
  async moveFileFrom(tmpAbsPath, kind, ext) {
    if (!ALLOWED_KINDS.has(kind)) throw new Error(`unknown storage kind: ${kind}`);
    const rel = path.posix.join(kind, yyyyMm(), uniqueName(ext));
    const abs = path.join(this.root, rel);
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.rename(tmpAbsPath, abs);
    return rel.replace(/\\/g, '/');
  }

  /** 删除文件（不存在则忽略） */
  async remove(relPath) {
    const abs = this.absPath(relPath);
    if (!abs) return;
    try { await fs.promises.unlink(abs); } catch (_) { /* 已不存在，忽略 */ }
  }

  /** 确保临时上传目录存在并返回其绝对路径（multer 磁盘存储用） */
  ensureTempDir(kind) {
    if (!ALLOWED_KINDS.has(kind)) throw new Error(`unknown storage kind: ${kind}`);
    const dir = path.join(this.root, kind, 'tmp');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}

module.exports = new LocalStorage(config.storageDir);
