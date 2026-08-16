/**
 * dualcom-webview 服务器入口
 *
 * 单个 Express 应用同时监听两个端口：
 *  - :8091（dualcom 图片上传，app 内硬编码）
 *  - :8092（dualcom 视频上传，app 内硬编码）
 * 两端口提供同一套路由；dualcom 只按固定端口访问，前端代理按路径各指其端口。
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const db = require('./db');
const imagesRoutes = require('./routes/images');
const videosRoutes = require('./routes/videos');
const liveSnapshotsRoutes = require('./routes/liveSnapshots');
const metaRoutes = require('./routes/meta');
const storageCleaner = require('./services/cleaner');

const LOG_DIR = path.join(__dirname, '../../log');

function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}

function log(msg, type = 'INFO') {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const line = `[${time}] [${type}] ${msg}`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, getLogFileName()), line + '\n');
  } catch (_) { /* 日志写盘失败不影响服务 */ }
  console.log(line);
}

const app = express();

// 中间件
app.use(cors());
app.use(express.json({ limit: '3mb' })); // 3mb：容纳 base64 快照（2MB JPEG 约 2.7MB）

// 请求日志
app.use((req, res, next) => {
  const start = Date.now();
  const { method, url } = req;
  res.on('finish', () => {
    const { statusCode } = res;
    const duration = Date.now() - start;
    log(`${method} ${url} ${statusCode} (${duration}ms)`, statusCode >= 400 ? 'WARN' : 'INFO');
  });
  next();
});

// 路由
app.use('/api/v1/images', imagesRoutes);
app.use('/api/v1/videos', videosRoutes);
app.use('/api/v1/live-snapshots', liveSnapshotsRoutes); // 现场直播快照（持久化 JPEG）
app.use('/api/v1', metaRoutes); // /api/v1/devices、/api/v1/tags、/api/v1/stats/daily

// 统计接口（SQL 聚合，数据持久于 media.db，刷新/重启不丢失）
app.get('/api/v1/stats', (req, res) => {
  try {
    res.json({ success: true, data: db.getStats() });
  } catch (e) {
    log(`统计查询失败: ${e.message}`, 'ERROR');
    res.status(500).json({ success: false, error: e.message });
  }
});

// 健康检查（/health 供 startAll/Vite 探测，/api/v1/health 业务一致性）
const health = (req, res) => res.json({
  status: 'ok',
  timestamp: new Date().toISOString(),
  localPort: req.socket.localPort,
});
app.get('/health', health);
app.get('/api/v1/health', health);

// 全局错误处理（保留 body-parser 的 413 等真实状态码）
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
    return res.status(413).json({ success: false, error: '请求体过大' });
  }
  const status = err.status || err.statusCode || 500;
  log(`服务器错误: ${err.message}\n${err.stack}`, 'ERROR');
  res.status(status).json({ success: false, error: err.message });
});

// 双端口监听（同一 app 实例）
app.listen(config.imagePort, '0.0.0.0', () => {
  log(`dualcom 图片服务已启动: http://0.0.0.0:${config.imagePort} (POST /api/v1/images)`);
});
app.listen(config.videoPort, '0.0.0.0', () => {
  log(`dualcom 视频服务已启动: http://0.0.0.0:${config.videoPort} (POST /api/v1/videos)`);
});

// 上传存储清理器（按保留期回收 images/videos/snapshots 过期月份目录，嵌入式磁盘治理）
storageCleaner.start();

// 优雅关闭
function shutdown() {
  log('正在关闭...');
  storageCleaner.stop();
  db.closeDb();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
