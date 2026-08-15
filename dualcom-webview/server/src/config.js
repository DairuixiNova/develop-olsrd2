/**
 * dualcom-webview 服务器配置
 *
 * 单进程双端口：
 *  - imagePort 8091：接收 dualcom 图片上传（app 内硬编码，现场只能改 IP）
 *  - videoPort 8092：接收 dualcom 视频上传（app 内硬编码）
 * 环境变量可覆盖（DUALCOM_*），未设置时用 dualcom 约定默认值。
 */

const path = require('path');

// dualcom-webview/ 目录根
const ROOT = path.join(__dirname, '../..');

module.exports = {
  // 端口（与 dualcom ServerConfig 的默认值严格一致，现场 app 只能改 IP 不能改端口）
  imagePort: parseInt(process.env.IMAGE_PORT || '8091', 10),
  videoPort: parseInt(process.env.VIDEO_PORT || '8092', 10),

  // 上传限制
  imageMaxBytes: 10 * 1024 * 1024,    // 图片 10MB
  videoMaxBytes: 200 * 1024 * 1024,   // 视频 200MB（FHD/2Mbps/3min≈45MB，余量充裕）

  // 缩略图
  thumbnailWidth: 400,
  thumbnailQuality: 80,

  // 鉴权预留：DUALCOM_UPLOAD_TOKEN 为空时不校验（dualcom 暂不带 token）
  uploadToken: (process.env.DUALCOM_UPLOAD_TOKEN || '').trim(),

  // 数据目录（SQLite）与文件存储目录
  dataDir: process.env.DUALCOM_DATA_DIR || path.join(ROOT, 'data'),
  storageDir: process.env.DUALCOM_STORAGE_DIR || path.join(ROOT, 'storage'),
};
