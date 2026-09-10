import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import fs from "fs";
import path from "path";
import http from "node:http";

// 注意：本文件为 ESM（package.json type: module），不能用 __dirname，
// 使用 import.meta.dirname（Node >= 20.11）以兼容 Vite 8 原生配置加载器
const sslCert = path.resolve(import.meta.dirname, "../ssl/cert.pem");
const sslKey = path.resolve(import.meta.dirname, "../ssl/key.pem");

const httpsOptions = fs.existsSync(sslCert)
  ? { cert: fs.readFileSync(sslCert), key: fs.readFileSync(sslKey) }
  : false;

// ---- 播放类转发（/live、/hls、/index/api → ZLMediaKit）统一处理 ----
// 1) 客户端中断时必须主动销毁上游请求。http-proxy 在浏览器中断「长连接流式响应」
//    （HTTP-FLV / HLS / WebRTC 信令）时不会自动释放上游 socket：实测每一次中断都
//    会留下一条到 ZLM 的 ESTABLISHED 连接且永不回收，每秒几十条时迅速吃满
//    Windows 仅 16384 个动态端口，全平台代理开始报 connect ENOBUFS。
// 2) 给上游配一个有上限的 keep-alive 连接池作为兜底硬约束：即使再出现异常重连，
//    占用的上游连接数也不会超过 maxSockets，不可能再拖垮整个系统。
const zlmAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 64,
  maxFreeSockets: 16,
  timeout: 60000
});

const PLAY_RE = /\.flv|\.m3u8|\.ts(\?|$)|webrtc/;
// 诊断日志默认关闭（生产/板载环境不需要每次播放都打日志）。
// 排查播放链路时用 PROXY_DEBUG=1 npm start 打开，可看到每次 /live、/hls、
// /index/api 转发与客户端中断，是定位「重连风暴 / 连接泄漏」最快的入口。
const PROXY_DEBUG = process.env.PROXY_DEBUG === "1";

function playbackProxy(name) {
  return {
    agent: zlmAgent,
    configure(proxyServer) {
      proxyServer.on("proxyReq", (proxyReq, req, res) => {
        const u = req.url || "";
        const isPlayback = PLAY_RE.test(u);
        if (PROXY_DEBUG && isPlayback) console.log(`[proxy:${name}] → ${req.method} ${u}`);
        req.on("close", () => {
          if (res.writableEnded) return; // 正常结束（流下线/响应完成），无需处理
          if (PROXY_DEBUG && isPlayback) console.log(`[proxy:${name}] ✗ 客户端中断 ${u}`);
          try { proxyReq.destroy(); } catch (_) { /* ignore */ }
        });
      });
    }
  };
}

// 代理表：dev server 与 preview（嵌入式/生产模式）共用同一份配置，行为保持一致
const proxy = {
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
    changeOrigin: true,
    ...playbackProxy("live")
  },
  "/hls": {
    target: "http://127.0.0.1:8082",
    changeOrigin: true,
    ...playbackProxy("hls")
  },
  "/index/api": {
    target: "http://127.0.0.1:8082",
    changeOrigin: true,
    ...playbackProxy("api")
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
};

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
  // /js/ZLMRTCClient.js 由 broadband 统一存放（index.html 直接引用该脚本），
  // 此处把 broadband 的 public 目录并入构建产物（dist/js/ZLMRTCClient.js），
  // 使 preview/任意静态托管下该脚本可用；dev 模式下自定义中间件照常提供
  publicDir: path.resolve(import.meta.dirname, "../broadband-webview/web/public"),
  plugins: [
    vue(),
    {
      name: "wait-for-backends",
      configureServer(server) {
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
        // 后端就绪探测移出启动关键路径：以 post hook 形式返回，Vite 不会 await 它，
        // 前端端口立即监听，不再被最慢后端（最长 30s）阻塞启动。
        // 各页面本身已有"后端不可达"横幅/自动重试兜底，后端迟到不影响页面壳加载。
        return () => {
          waitForBackends().then(() => console.log("[vite] 所有后端已就绪"));
        };
      }
    }
  ],
  optimizeDeps: {
    // 显式声明需预构建的依赖：冷启动时确定性、可预期地完成预构建，
    // 避免"启动后首次访问触发扫描/重建"造成的时长波动（尤其嵌入式设备）
    include: [
      "vue",
      "vue-router",
      "element-plus",
      "element-plus/dist/locale/zh-cn.mjs",
      "@element-plus/icons-vue",
      "axios",
      "echarts",
      "flv.js",
      "hls.js",
      "mqtt"
    ]
  },
  server: {
    host: "0.0.0.0",
    port: 5174,
    // 端口被占用时直接报错退出，避免 Vite 静默换端口（5174→5175）造成"服务找不到"
    strictPort: true,
    https: httpsOptions,
    proxy,
    warmup: {
      // 监听后后台预热入口模块图，缩短首屏请求瀑布（不阻塞启动本身）
      clientFiles: [
        "./src/main.js",
        "./src/router/index.js",
        "./src/App.vue",
        "./src/services/gateway.js",
        "./src/modules/broadband/index.js",
        "./src/modules/narrowband/index.js",
        "./src/modules/mqtt/index.js",
        "./src/modules/dualcom/index.js",
        "./src/modules/mesh/index.js"
      ]
    }
  },
  preview: {
    // 嵌入式/生产模式：`vite build` 产物 + `vite preview`（无源码转换/文件监听/依赖预构建），
    // 复用同一份代理表与 HTTPS 配置，行为与 dev 一致，启动仅需秒级。
    // 启动方式：UNIFIED_SERVE=preview npm start（或 scripts/start-prod.sh）
    host: "0.0.0.0",
    port: 5174,
    strictPort: true,
    https: httpsOptions,
    proxy
  }
});
