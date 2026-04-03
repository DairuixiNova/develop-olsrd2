require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const streamRoutes = require('./routes/stream');
const serverRoutes = require('./routes/server');

const LOG_DIR = path.join(__dirname, '../../log');
const LOG_FILE = path.join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.log`);

// 确保日志目录存在
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// 日志写入
function log(msg, type = 'INFO') {
  const time = new Date().toISOString();
  const line = `[${time}] [${type}] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

const app = express();
const PORT = process.env.PORT || 8080;

// 中间件
app.use(cors());
app.use(express.json());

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
  log(`服务器错误: ${err.message}\n${err.stack}`, 'ERROR');
  res.status(500).json({
    success: false,
    error: err.message,
    stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
  });
});

// Routes
app.use('/api/stream', streamRoutes);
app.use('/api/server', serverRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 启动服务器
app.listen(PORT, async () => {
  log(`DataVision Server running on port ${PORT}`);
  console.log(`DataVision Server running on port ${PORT}`);

  // 恢复所有已启用的摄像头拉流
  const { restoreStreams } = streamRoutes;
  if (restoreStreams) {
    // 等待 ZLMediaKit 就绪
    await new Promise(resolve => setTimeout(resolve, 2000));
    await restoreStreams();
  }
});
