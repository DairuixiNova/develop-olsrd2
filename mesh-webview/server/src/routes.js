// routes.js — REST 路由 + WebSocket
import { Router } from "express";
import { WebSocketServer } from "ws";
import { config } from "./config.js";

export function createApiRouter({ collector }) {
  const router = Router();

  // 健康检查（壳 vite waitForBackends 使用）
  router.get("/health", (req, res) => {
    res.json({
      ok: true,
      detectorVersion: collector.latest?.detectorVersion ?? null,
      olsrd2Alive: collector.olsrd2Alive,
      generatedAt: collector.latest?.generated_at ?? 0,
      lastError: collector.lastError ?? null,
      uptimeSec: Math.floor((Date.now() - collector.startedAt) / 1000),
    });
  });

  // 最新快照（前端 REST 降级轮询 / 首屏快速加载）
  router.get("/status", (req, res) => {
    if (!collector.latest) {
      return res.status(503).json({ ok: false, error: "no snapshot yet" });
    }
    res.json({ ok: true, data: collector.latest });
  });

  return router;
}

// attachWs — 挂载 /ws/mesh：连接即发最新快照，之后由 collector 广播
export function attachWs(server, { collector, hub }) {
  const wss = new WebSocketServer({ server, path: config.wsPath });
  wss.on("connection", (socket) => {
    hub.addClient(socket);
    if (collector.latest) {
      socket.send(JSON.stringify({ type: "snapshot", data: collector.latest }));
    }
  });
  return wss;
}
