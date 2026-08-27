// index.js — mesh-collector 入口
// 从本机 olsrd2 (默认 http://127.0.0.1:1980) 采集链路/路由/拓扑，经 REST + WS 提供给前端。
import { createServer } from "node:http";
import express from "express";
import { config } from "./config.js";
import { loadNodeNames } from "./nodeNames.js";
import { MeshCollector } from "./collector.js";
import { WsHub } from "./wsHub.js";
import { createApiRouter, attachWs } from "./routes.js";

function log(...args) {
  console.log(`[${new Date().toISOString()}] [mesh-collector]`, ...args);
}

await loadNodeNames();

const app = express();
const server = createServer(app);
const hub = new WsHub();
const collector = new MeshCollector({ log });

app.use(createApiRouter({ collector }));
const wss = attachWs(server, { collector, hub });

// 端口占用等启动错误：给出明确提示而非裸堆栈（EADDRINUSE 最常见于
// 上一次的 mesh-collector 未退出 / 重复启动了平台）
let listenFailed = false;
const onListenError = (err) => {
  if (listenFailed) return;
  listenFailed = true;
  if (err.code === "EADDRINUSE") {
    console.error(`[mesh-collector] 启动失败：端口 ${config.port} 已被占用！`);
    console.error("[mesh-collector] 原因：上一次的 mesh-collector 未退出，或已有一套平台在运行（重复启动）。");
    console.error("[mesh-collector] 解决办法：先停止旧环境再启动——");
    console.error(`[mesh-collector]   Windows: netstat -ano | findstr :${config.port}   →  taskkill /F /PID <pid>`);
    console.error(`[mesh-collector]   Linux:   fuser -k ${config.port}/tcp`);
    console.error("[mesh-collector]   或直接停止已运行的那一套平台（Ctrl+C 停掉它的启动终端）。");
  } else {
    console.error(`[mesh-collector] 启动失败：${err.message}`);
  }
  process.exit(1);
};
server.on("error", onListenError);
// ws 库会把 http server 的 error 转发到 WebSocketServer 实例，需一并兜住
wss.on("error", onListenError);

collector.start((snap) => hub.broadcast({ type: "snapshot", data: snap }));

server.listen(config.port, config.host, () => {
  log(`listening on ${config.host}:${config.port}`);
  log(`olsrd2 source: ${config.olsrd2Base} (poll ${config.pollIntervalMs}ms)`);
  log(`WS: ${config.wsPath} | REST: ${config.apiPath}/status`);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("shutting down...");
  collector.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
