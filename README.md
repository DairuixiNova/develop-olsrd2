# 数据可视化监控平台

基于 Node.js + Vue 3 的统一可视化监控平台，整合**视频监控**（宽带）、**传感器数据采集**（窄带）和 **MQTT 状态监控**三大模块，通过单一 HTTPS 入口对外提供服务。

## 架构概览

```
┌─────────────────────────────────────────────────────────┐
│                  局域网设备 (HTTPS)                       │
│              https://<lan-ip>:5174                       │
└─────────────────────┬───────────────────────────────────┘
                      │
          ┌───────────▼────────────┐
          │   unified-webview      │  ← 统一前端壳 (port 5174)
          │   Vue 3 + Vite         │    仅做路由、代理、组件引用
          │   App.vue + router     │    不重新实现任何业务前端
          └───┬───────┬───────┬───┘
              │       │       │
    ┌─────────▼┐ ┌────▼──┐ ┌─▼──────────┐
    │ broadband│ │narrowb│ │ mqtt        │  ← 模块层：纯 re-export
    │ 模块     │ │模块   │ │ 模块        │    从各子项目导入组件
    └────┬─────┘ └───┬───┘ └─────┬───────┘
         │           │            │
┌────────▼────┐ ┌───▼────────┐ ┌─▼──────────────┐
│ broadband-  │ │ narrowband-│ │ mqtt-webview/  │  ← 子项目
│ webview/web │ │ webview/web│ │ frontend        │    各自独立开发维护
│ (Vue 组件)  │ │ (Vue 组件) │ │ (Vue 组件)      │
└─────────────┘ └────────────┘ └─────────────────┘

┌─────────────────────────────────────────────────────────┐
│                      后端服务层                           │
├──────────────┬──────────────┬──────────────┬─────────────┤
│ broadband    │ narrowband   │ ZLMediaKit   │ NanoMQ      │
│ API :8080    │ API :8081    │ :8082        │ :8083 :8085 │
│ (Express)    │ (Fastify)    │ (流媒体)      │ (MQTT代理)   │
├──────────────┴──────────────┴──────────────┴─────────────┤
│ mqtt-collector :8090          │ UDP 采集 :5000            │
│ (MQTT 统计收集)               │ (传感器遥测)               │
└─────────────────────────────────────────────────────────┘
```

### 统一前端的设计原则

`unified-webview` 是一个**纯壳工程**，不包含任何业务前端代码：

- **路由切换**：通过 Vue Router 在宽带/窄带/MQTT 三个页面间切换
- **组件引用**：通过 ES `export` 直接 re-export 各子项目的 Vue 组件（见 `src/modules/*/index.js`）
- **API 代理**：通过 Vite proxy 将所有后端请求代理到对应服务，统一在 `127.0.0.1` 上通信
- **样式/布局**：仅提供顶栏导航和全局错误注入，不修改各子页面的内部逻辑

```
unified-webview/src/
├── App.vue                    # 导航栏 + RouterView + 全局错误注入
├── main.js                    # 入口：挂载 ElementPlus、路由
├── router/index.js            # 三个路由：/broadband, /narrowband, /mqtt
├── modules/
│   ├── broadband/index.js     # export * from 'broadband-webview/web/src'
│   ├── narrowband/index.js    # export { Dashboard } from 'narrowband-webview/web/src'
│   └── mqtt/index.js          # export { MqttDashboard } from 'mqtt-webview/frontend/src'
└── services/gateway.js        # URL 构建和健康检查工具函数
```

## 快速开始

### 环境要求

- Node.js >= 18
- Windows 或 Linux（ARM64 / x64）

### 安装与启动

```bash
# 在根目录安装所有依赖（npm workspaces）
npm install

# 一键启动所有服务
npm start

# 仅查看特定模块日志
npm start bb      # 宽带 + 统一前端
npm start nb      # 窄带 + 统一前端
npm start mqtt   # NanoMQ + 统一前端
npm start dc     # dualcom 现场采集 + 统一前端
```

启动后访问：**`https://127.0.0.1:5174`**（本机）或 **`https://<局域网IP>:5174`**（局域网设备）

首次启动会自动生成 HTTPS 证书（基于 mkcert），证书存储在 `ssl/` 目录。

### 局域网设备访问 HTTPS

由于使用了自签名 CA，局域网设备需要先安装 CA 证书才能正常访问（避免浏览器安全警告）：

1. 确保本机已启动所有服务
2. 局域网设备访问 **`http://<本机IP>:5199`**
3. 按页面指引下载并安装 CA 证书
4. 然后访问 `https://<本机IP>:5174`

## 端口说明

### 对局域网暴露的前端端口

| 端口 | 协议 | 服务 | 说明 |
|------|------|------|------|
| **5174** | HTTPS | 统一前端 | **唯一对外的前端入口**，集成宽带/窄带/MQTT/现场采集 四个页面 |
| **5199** | HTTP | CA 证书分发 | 供局域网设备下载安装 CA 证书（纯 HTTP，无需证书即可访问） |

### 不对外暴露的前端端口

以下端口虽然配置了 `0.0.0.0` 绑定，但 `npm start` **不会启动**它们，仅在各自子项目手动独立开发时使用：

| 端口 | 服务 | 状态 |
|------|------|------|
| 5173 | 宽带独立前端 (broadband-webview/web) | `npm start` 不启动，仅 `cd broadband-webview && npm run dev` 时使用 |
| 5175 | 窄带独立前端 / MQTT 独立前端 | `npm start` 不启动，端口冲突（两个子项目共用），仅独立开发时使用 |

### 后端服务端口（数据通信，非前端页面）

| 端口 | 协议 | 服务 | 绑定地址 | 用途 |
|------|------|------|----------|------|
| 8080 | HTTP | 宽带 API (Express) | 0.0.0.0 | 视频流管理、录制控制、摄像头发现 |
| 8081 | HTTP/WS | 窄带 API (Fastify) | 0.0.0.0 | 传感器数据 REST/WebSocket |
| 8082 | HTTP/RTSP/RTMP | ZLMediaKit | :: | 流媒体服务器（WebRTC/HLS/FLV） |
| 8083 | WS | NanoMQ WebSocket | 0.0.0.0 | MQTT over WebSocket |
| 8085 | HTTP | NanoMQ HTTP API | 0.0.0.0 | NanoMQ 管理 API |
| 8090 | HTTP | MQTT 收集器 (Express) | 0.0.0.0 | MQTT 统计与客户端列表 |
| 8091 | HTTP | dualcom 图片服务 (Express) | 0.0.0.0 | dualcom 拍照上传 /api/v1/images（单进程双端口，与 8092 同应用） |
| 8092 | HTTP | dualcom 视频服务 (Express) | 0.0.0.0 | dualcom 录像上传 /api/v1/videos（支持 Range 播放） |
| 1935 | RTMP | ZLMediaKit | :: | dualcom 现场直播推流入口（rtmp://<IP>:1935/live/<streamKey>） |
| 1883 | TCP | NanoMQ MQTT | 0.0.0.0 | 原生 MQTT 协议 |
| 5000 | UDP | 窄带数据采集 | 0.0.0.0 | 传感器遥测数据接收 |

> **说明**：后端端口虽然绑定 `0.0.0.0`，但统一前端通过 Vite proxy 将所有请求代理到 `127.0.0.1` 的后端，局域网设备通过 **5174** 即可访问全部功能，无需直接暴露后端端口。如有安全需求，建议在防火墙上仅开放 5174 和 5199。

## 子项目说明

### broadband-webview（宽带——视频监控）

- **`server/`**：Express API 服务，负责与 ZLMediaKit 交互，管理 RTSP 拉流代理、录像、摄像头 MQTT 自动发现
- **`web/`**：Vue 3 前端，视频播放器、流管理、录像控制等界面
- **`zlmediakit/`**：ZLMediaKit 流媒体服务二进制文件（支持 RTSP/RTMP/HLS/WebRTC）

### narrowband-webview（窄带——传感器监测）

- **`src/`**：Fastify + TypeScript 后端，UDP 数据包接收、二进制协议解析、WebSocket 实时推送、MQTT 双向桥接
- **`web/`**：Vue 3 前端，传感器数据仪表盘（温度/湿度/光照图表）
- **`tools/`**：UDP 模拟发包、集成启动脚本

### mqtt-webview（MQTT 监控）

- **`mqtt-collector/`**：Express 服务，定期采集 NanoMQ 统计数据
- **`frontend/`**：Vue 3 前端，MQTT 客户端列表和代理状态展示
- **`nanomq/`**：NanoMQ MQTT 代理二进制文件及配置

### dualcom-webview（现场采集——dualcom 设备对接）

- **`server/`**：单个 Express 应用同时监听 **8091（图片）+ 8092（视频）** 双端口；multer 接收 multipart 上传、sharp 生成缩略图、better-sqlite3 持久化（`data/media.db`）、文件落盘 `storage/`；视频播放接口支持 HTTP Range（206）
- **`web/`**：Vue 3 单页三段式组件 `FieldCollect.vue`（照片区 / 录像区 / 现场直播区，上下滚动），由 unified-webview 的 `/dualcom` 路由挂载
- **对接的 dualcom 安卓端无需改动**：现场设备在 app"上传进度"页的齿轮里把服务器 IP 填为平台 IP 即可（图片 8091、视频 8092、直播 RTMP 1935 由 app 内部固定）

### unified-webview（统一前端壳）

- 路由分发 + API 代理 + 组件 re-export
- 不包含任何业务前端代码，所有页面组件来自上述三个子项目

## 项目命令参考

```bash
# === 根目录 ===
npm start            # 启动全部服务（ZLMediaKit → NanoMQ → 宽带API → 窄带API → MQTT收集器 → 统一前端 → CA服务）
npm run ssl          # 手动生成/续签 HTTPS 证书
npm run uninstall    # 清理所有 node_modules

# === 宽带子项目 ===
cd broadband-webview
npm run server       # 仅启动 Express API (8080)
npm run web          # 仅启动宽带前端 (5173，独立开发用)
npm run dev          # 同时启动 server + web

# === 窄带子项目 ===
cd narrowband-webview
npm run dev          # tsx watch 开发模式 (8081)
npm run check        # TypeScript 类型检查
npm run sim:json     # 模拟发送 JSON 格式 UDP 数据包
npm run sim:legacy   # 模拟发送二进制帧格式 UDP 数据包

# === MQTT 子项目 ===
cd mqtt-webview/mqtt-collector && npm run dev   # 收集器 (8090)
cd mqtt-webview/frontend && npm run dev         # 独立前端 (5175，独立开发用)

# === 统一前端 ===
cd unified-webview
npm run dev          # Vite 开发服务器 (5174)
npm run build        # 生产构建
```

## 关键技术栈

| 层级 | 技术 |
|------|------|
| 前端框架 | Vue 3 (Composition API) + Vite |
| UI 组件库 | Element Plus |
| 图表 | ECharts |
| 视频播放 | flv.js / hls.js / WebRTC (ZLMRTCClient) |
| 后端框架 | Express (宽带/MQTT) + Fastify (窄带) |
| 流媒体 | ZLMediaKit |
| 消息队列 | NanoMQ (MQTT) |
| 包管理 | npm workspaces (monorepo) |

## 开发注意事项

- **必须在根目录执行 `npm install`**，不要在各子目录单独安装。项目使用 npm workspaces，依赖统一安装在根目录 `node_modules`。
- 统一前端 (`unified-webview`) **只做引用和代理**，开发新功能请在对应子项目中修改，统一前端会自动引用。
- ZLMediaKit 的 `externIP` 配置由 `startAll.mjs` 在启动时动态注入所有局域网 IP，确保各子网设备 WebRTC 连通性。
- HTTPS 证书有效期为一年，`startAll.mjs` 会在到期前 7 天自动续签。也可手动运行 `npm run ssl` 强制续签。
- 窄带项目使用 TypeScript，开发时自动通过 `tsx watch` 热重载；宽带项目使用 nodemon 监听文件变化。
- `Ctrl+C` 会触发优雅关闭，自动停止 ZLMediaKit、NanoMQ 及所有 Node.js 子进程。
