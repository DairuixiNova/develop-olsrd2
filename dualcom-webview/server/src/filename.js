/**
 * 上传文件名字段处理工具（images / videos 路由共用）
 *
 * 两个背景问题：
 *  - busboy（multer 底层）按 latin1 解码 multipart 文件名，UTF-8 名字会变乱码（如 "测试" → "æµè¯"）；
 *  - dualcom 安卓端固定生成 .jpg/.mp4 文件名，即使内容为其他格式。
 */

/** 把 busboy 按 latin1 误解码的文件名还原为 UTF-8（纯 ASCII 名为幂等 no-op） */
function decodeUploadName(name) {
  try {
    return Buffer.from(String(name || ''), 'latin1').toString('utf8');
  } catch (_) {
    return String(name || '');
  }
}

/**
 * 按真实格式修正文件名的扩展名。
 * 保留客户端基础名（设备号+时间戳等），仅替换/补齐扩展名；已正确的名字为幂等 no-op。
 * ext 来自各路由的格式白名单（jpg/png/mp4/...），非用户输入。
 */
function normalizeOriginalName(name, ext) {
  const raw = String(name || '').trim();
  const dot = raw.lastIndexOf('.');
  const base = (dot > 0 ? raw.slice(0, dot) : (raw || 'photo')) || 'photo';
  return `${base}.${ext}`;
}

module.exports = { decodeUploadName, normalizeOriginalName };
