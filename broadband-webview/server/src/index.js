require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const streamRoutes = require('./routes/stream');
const liveStreamRoutes = require('./routes/liveStreams');
const liveSnapshotsRoutes = require('./routes/liveSnapshots');
const liveRecordingsRoutes = require('./routes/liveRecordings');
const liveRecordWatchdog = require('./services/liveRecordWatchdog');
const serverRoutes = require('./routes/server');
const recordingCleanup = require('./services/recordingCleanup');
const cameraSensorRoutes = require('./routes/cameraSensor');
const cameraSensorMqtt = require('./services/cameraSensorMqtt');
const cameraSensorCleaner = require('./services/cameraSensorCleaner');
const cameraSensorStore = require('./services/cameraSensorStore');
const cameraSensorStream = require('./services/cameraSensorStream');

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

// 确保日志目录存在
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// 日志写入
function formatLocalTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(msg, type = 'INFO') {
  const time = formatLocalTime();
  const line = `[${time}] [${type}] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

const app = express();
const PORT = process.env.PORT || 8080;

// 中间件
app.use(cors());
// 8mb：快照上传为 base64 JSON（单张上限 4MB → 体约 5.3MB），1mb 会提前 413
app.use(express.json({ limit: '8mb' }));

// 请求日志中间件
app.use((req, res, next) => {
  const start = Date.now();
  const { method, url } = req;

  log(`API请求: ${method} ${url}`);

  res.on('finish', () => {
    const duration = Date.now() - start;
    const { statusCode } = res;
    const status = statusCode >= 400 ? 'WARN' : 'INFO';
    log(`API响应: ${method} ${url} ${statusCode} (${duration}ms)`, status);
  });

  next();
});

// 全局错误处理中间件
app.use((err, req, res, next) => {
  // body-parser 类错误按 4xx 返回（修复 2026-08-16 复盘：此前一律 500，
  // 快照超过 json limit 时前端拿到误导性的 500）
  if (err.type === 'entity.too.large') {
    log(`请求体过大: ${err.message}`, 'WARN');
    return res.status(413).json({ success: false, error: '请求体超过大小限制' });
  }
  if (err.type === 'entity.parse.failed') {
    log(`JSON 解析失败: ${err.message}`, 'WARN');
    return res.status(400).json({ success: false, error: '请求体不是合法 JSON' });
  }
  log(`服务器错误: ${err.message}\n${err.stack}`, 'ERROR');
  res.status(500).json({
    success: false,
    error: err.message
  });
});

// Routes
// 注意：/live-snapshots 必须先于 /api/stream 挂载（避免被 stream 路由的 /:id 拦截）
app.use('/api/stream/live-snapshots', liveSnapshotsRoutes);
app.use('/api/stream', streamRoutes);
app.use('/api/stream/live', liveStreamRoutes); // 直播流截图/录制/录制文件（挂载在 /live 列表路由之后）
app.use('/api/stream/live-recordings', liveRecordingsRoutes); // 跨流录制文件聚合（列表/删除/导出）
app.use('/api/server', serverRoutes);
app.use('/api/camera-sensor', cameraSensorRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 服务器启动时，先将所有设备标记为离线，等待MQTT重新连接后更新
cameraSensorStore.clearOnlineStatus();

// 启动服务器
app.listen(PORT, async () => {
  log(`DataVision Server running on port ${PORT}`);
  console.log(`DataVision Server running on port ${PORT}`);

  // RTMP 架构：无需恢复拉流代理（设备主动推流，ZLM 自行收流）

  // 启动录像清理守护进程（www/record/live 按天清理）
  recordingCleanup.startDaemon();

  // 启动现场直播录制看门狗（对齐 ZLM 缓存录制与"自动录制"开关，防止缓存分片堆积）
  liveRecordWatchdog.start();

  // 设置摄像头传感器依赖
  cameraSensorCleaner.setStore(cameraSensorStore);
  cameraSensorStream.setDependencies(cameraSensorStore);
  cameraSensorMqtt.setDependencies(cameraSensorStore, cameraSensorCleaner, cameraSensorStream);

  // 启动摄像头传感器 MQTT 客户端
  cameraSensorMqtt.startMqttClient();

  // 启动摄像头传感器数据清理守护进程
  cameraSensorCleaner.startCleaner();
});

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\nShutting down...');
  cameraSensorMqtt.stopMqttClient();
  cameraSensorCleaner.stopCleaner();
  recordingCleanup.stopDaemon();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\nShutting down...');
  cameraSensorMqtt.stopMqttClient();
  cameraSensorCleaner.stopCleaner();
  recordingCleanup.stopDaemon();
  process.exit(0);
});
