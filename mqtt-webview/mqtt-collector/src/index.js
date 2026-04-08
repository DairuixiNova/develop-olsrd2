import express from 'express';
import { config } from './config.js';
import { closeDb } from './db/init.js';
import { closeClientsDb } from './db/clients.js';
import { startCollector, stopCollector } from './services/collector.js';
import { startCleaner, stopCleaner } from './services/cleaner.js';
import { startMqttClient, stopMqttClient } from './services/mqttClient.js';
import statsRoutes from './routes/stats.js';
import clientsRoutes from './routes/clients.js';

const app = express();

app.use(express.json());

app.use((req, res, next) => {
  // 静默处理请求，不打印日志
  next();
});

app.use('/api', statsRoutes);
app.use('/api/clients', clientsRoutes);

app.use((err, req, res, next) => {
  console.error('[Error]', err);
  res.status(500).json({
    code: 1,
    error: err.message
  });
});

function gracefulShutdown() {
  console.log('\n[Server] Shutting down...');
  stopMqttClient();
  stopCollector();
  stopCleaner();
  closeDb();
  closeClientsDb();
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

async function main() {
  try {
    console.log('[Server] Starting services...');

    // 启动 MQTT 客户端 (订阅 $SYS 主题，收集客户端状态)
    startMqttClient();

    // 启动统计数据收集器
    startCollector();

    // 启动清理服务
    startCleaner();

    app.listen(config.HTTP_PORT, config.HTTP_HOST, () => {
      console.log(`[Server] Stats Collector running on http://${config.HTTP_HOST}:${config.HTTP_PORT}`);
      console.log(`[Server] API endpoints:`);
      console.log(`  - GET /api/health`);
      console.log(`  - GET /api/stats/history?type=msg|connection&start=&end=&limit=`);
      console.log(`  - GET /api/stats/latest?type=msg|connection`);
      console.log(`  - GET /api/clients`);
      console.log(`  - GET /api/clients/history`);
      console.log(`  - GET /api/clients/:clientId`);
      console.log(`  - GET /api/clients/:clientId/history`);
    });
  } catch (error) {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  }
}

main();
