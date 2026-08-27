import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import fs from "fs";
import path from "path";

// 注意：本文件为 ESM（package.json type: module），不能用 __dirname，
// 使用 import.meta.dirname（Node >= 20.11）以兼容 Vite 8 原生配置加载器
const sslCert = path.resolve(import.meta.dirname, "../ssl/cert.pem");
const sslKey = path.resolve(import.meta.dirname, "../ssl/key.pem");

const BACKEND_PORTS = [8080, 8081, 8082, 8091, 8092, 8093];

async function waitForBackends(maxWaitMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const results = await Promise.all(
      BACKEND_PORTS.map(async (port) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 1000);
          await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
          clearTimeout(timeout);
          return true;
        } catch {
          return false;
        }
      })
    );
    if (results.every(Boolean)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.warn("[vite] backends not ready, starting anyway");
}

export default defineConfig({
  plugins: [
    vue(),
    {
      name: "wait-for-backends",
      async configureServer(server) {
        // ZLMRTCClient.js 统一从 broadband 加载，不重复存放
        const zlmjs = path.resolve(import.meta.dirname, "../broadband-webview/web/public/js/ZLMRTCClient.js");
        server.middlewares.use("/js/ZLMRTCClient.js", (_, res) => {
          res.setHeader("Content-Type", "application/javascript");
          res.end(fs.readFileSync(zlmjs));
        });
        // /index/api 仅放行 webrtc 播放端点；ZLM 管理端点（getSnap/startRecord/...）
        // 一律经 broadband 后端中转（secret 不进入浏览器、不经过本代理）
        server.middlewares.use("/index/api", (req, res, next) => {
          if (req.url.startsWith("/webrtc")) return next();
          res.statusCode = 403;
          res.end("forbidden");
        });
        await waitForBackends();
      }
    }
  ],
  server: {
    host: "0.0.0.0",
    port: 5174,
    https: fs.existsSync(sslCert)
      ? { cert: fs.readFileSync(sslCert), key: fs.readFileSync(sslKey) }
      : false,
    proxy: {
      "/api/broadband": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/broadband/, "/api")
      },
      "/api/narrowband": {
        target: "http://127.0.0.1:8081",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/narrowband/, "")
      },
      "/ws/broadband": {
        target: "ws://127.0.0.1:8082",
        changeOrigin: true,
        ws: true,
        rewrite: (path) => path.replace(/^\/ws\/broadband/, "/live")
      },
      "/ws/narrowband": {
        target: "ws://127.0.0.1:8081",
        changeOrigin: true,
        ws: true,
        rewrite: (path) => path.replace(/^\/ws\/narrowband/, "/ws/live")
      },
      "/live": {
        target: "http://127.0.0.1:8082",
        changeOrigin: true
      },
      "/hls": {
        target: "http://127.0.0.1:8082",
        changeOrigin: true
      },
      "/index/api": {
        target: "http://127.0.0.1:8082",
        changeOrigin: true
      },
      "/api/v4": {
        target: "http://127.0.0.1:8085",
        changeOrigin: true
      },
      "/api/stats": {
        target: "http://127.0.0.1:8090",
        changeOrigin: true
      },
      "/api/clients": {
        target: "http://127.0.0.1:8090",
        changeOrigin: true
      },
      // dualcom 现场采集：图片/视频服务分端口，必须按子路径分别代理
      "/api/v1/images": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true
      },
      "/api/v1/videos": {
        target: "http://127.0.0.1:8092",
        changeOrigin: true
      },
      "/api/v1/live-snapshots": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true
      },
      "/api/v1/stats": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true
      },
      // 现场采集元数据：标签/设备列表（8091/8092 同一 app 实例，统一走 8091）
      "/api/v1/tags": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true
      },
      "/api/v1/devices": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true
      },
      // 宽带链路监测（mesh-collector :8093，临时功能模块）
      "/api/mesh": {
        target: "http://127.0.0.1:8093",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/mesh/, "")
      },
      "/ws/mesh": {
        target: "ws://127.0.0.1:8093",
        changeOrigin: true,
        ws: true
      }
    }
  }
});
