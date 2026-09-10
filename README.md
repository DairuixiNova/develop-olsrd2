# 数据可视化监控平台

基于 Node.js + Vue 3 的统一可视化监控平台，整合**视频监控**（宽带）、**传感器数据采集**（窄带）、**MQTT 状态监控**、**dualcom 现场采集**（照片/录像/现场直播）和**宽带链路监测**（宽带拓扑，临时功能）五大模块，通过单一 HTTPS 入口对外提供服务。

## 架构概览

```
┌──────────────────────────────────────────────────────────┐
│                   局域网设备 (HTTPS)                       │
│               https://<lan-ip>:5174                       │
└──────────────────────┬───────────────────────────────────┘
                       │
           ┌───────────▼────────────┐
           │   unified-webview      │  ← 统一前端壳 (port 5174)
           │   Vue 3 + Vite         │    仅做路由、代理、组件引用
           │   App.vue + router     │    不重新实现任何业务前端
           └───┬───────┬───────┬───────┬───┬─────┘
               │       │       │       │   │
     ┌─────────▼┐ ┌────▼──┐ ┌─▼──────┐ ┌▼─────────┐ ┌▼──────────┐
     │ broadband│ │窄带模块│ │ mqtt   │ │ dualcom  │ │ mesh 链路 │  ← 模块层：纯 re-export
     │ 模块     │ │       │ │ 模块   │ │ 模块     │ │ 监测模块  │    从各子项目导入组件
     └────┬─────┘ └───┬───┘ └───┬────┘ └───┬──────┘ └─────┬─────┘
          │           │         │          │              │
┌─────────▼────┐ ┌───▼────────┐ ┌▼───────────┐ ┌▼─────────────┐ ┌▼──────────────┐
│ broadband-   │ │ narrowband-│ │ mqtt-      │ │ dualcom-     │ │ mesh-webview  │  ← 子项目
│ webview/web  │ │ webview/web│ │ webview/   │ │ webview/web  │ │ (临时功能)     │    各自独立开发维护
│ (Vue 组件)   │ │ (Vue 组件) │ │ frontend   │ │ (Vue 组件)   │ │ server+web    │
│              │ │            │ │ (Vue 组件) │ │              │ │ (Vue 组件)    │
└──────────────┘ └────────────┘ └────────────┘ └──────────────┘ └──────────────┘

┌──────────────────────────────────────────────────────────┐
│                       后端服务层                          │
├──────────────┬──────────────┬──────────────┬─────────────┤
│ broadband    │ narrowband   │ ZLMediaKit   │ NanoMQ      │
│ API :8080    │ API :8081    │ :8082        │ :8083 :8085 │
│ (Express 5)  │ (Fastify)    │ (流媒体)      │ (MQTT代理)   │
├──────────────┴──────────────┴──────────────┴─────────────┤
│ dualcom 图片/视频 :8091 :8092 │ mqtt-collector :8090      │
│ (Express 5, 现场采集)         │ (MQTT 统计收集)            │
├──────────────────────────────┴──────────────────────────┤
│ mesh-collector :8093 (宽带链路监测采集, 轮询本机 olsrd2:1980) │
├──────────────────────────────────────────────────────────┤
│ UDP 采集 :5000（传感器遥测）                              │
└──────────────────────────────────────────────────────────┘
```

### 统一前端的设计原则

`unified-webview` 是一个**纯壳工程**，不包含任何业务前端代码：

- **路由切换**：通过 Vue Router 在宽带/窄带/MQTT/现场采集四个页面间切换（另含 `/` 首页重定向）
- **组件引用**：通过 ES `export` 直接 re-export 各子项目的 Vue 组件（见 `src/modules/*/index.js`）
- **API 代理**：通过 Vite proxy 将所有后端请求代理到对应服务，统一在 `127.0.0.1` 上通信
- **样式/布局**：仅提供顶栏导航和全局错误注入，不修改各子页面的内部逻辑

```
unified-webview/src/
├── App.vue                    # 导航栏 + RouterView + 全局错误注入
├── main.js                    # 入口：挂载 ElementPlus、路由
├── router/index.js            # 路由：/, /broadband, /narrowband, /mqtt, /dualcom, /mesh
├── modules/
│   ├── broadband/index.js     # export * from 'broadband-webview/web/src'
│   ├── narrowband/index.js    # export { Dashboard } from 'narrowband-webview/web/src'
│   ├── mqtt/index.js          # export { MqttDashboard } from 'mqtt-webview/frontend/src'
│   ├── dualcom/index.js       # export { FieldCollect } from 'dualcom-webview/web/src'
│   └── mesh/index.js          # export { MeshTopology } from 'mesh-webview/web/src'
└── services/gateway.js        # URL 构建和健康检查工具函数
```

## 快速开始

### 环境要求

- **Node.js >= 24**（当前最新 LTS，如 v24.19.0）。项目根目录 `package.json` 已声明 `engines` 并启用 `engine-strict`（`.npmrc`），版本不满足时安装会直接报错
- **npm >= 12**，推荐与 `packageManager` 字段一致（当前 `npm@12.0.2`）。配合 corepack / volta 可自动切换固定版本
- Windows 或 Linux（ARM64 / x64）
- Linux 首次安装还需 `curl` 与 `dpkg-deb`（NanoMQ 安装脚本依赖，见下）

### 环境准备（自动安装 Node/npm）

脚本会自动检测当前 node/npm 版本：满足要求（node >= 24 且 npm >= 12）直接跳过，不满足则按系统自动安装，全程无需手工配置：

**Windows**（无需管理员权限：安装到当前用户目录，仅修改当前用户 PATH）：

```bat
scripts\setup\setup-node.cmd            :: 双击运行，或在命令行执行
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup\setup-node.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup\setup-node.ps1 -Check   :: 仅检查版本
```

**Linux**（默认安装到 `~/.local/nodejs`，**无需 sudo**；自动写入 `~/.bashrc` / `~/.profile` / `~/.zshrc` 的 PATH）：

```bash
bash scripts/setup/setup-node.sh            # 用户目录安装（推荐，无权限问题）
bash scripts/setup/setup-node.sh --system   # Debian/Ubuntu 系统级安装（NodeSource 源，会提示输入 sudo 密码）
bash scripts/setup/setup-node.sh --check    # 仅检查版本
```

> **Linux 权限说明**：默认用户目录安装不需要任何 root 权限；`--system` 模式会先执行 `sudo -v` 校验权限再开始安装，避免下载到一半才发现没权限；非 Debian/Ubuntu 发行版不支持 `--system`，请用默认模式。

> **镜像说明**：Node 安装包依次尝试腾讯云 → 华为云 → 官方 nodejs.org 兜底（项目要求 node >= 24.19.0，滞后镜像会被自动跳过换源）；npm 全局安装走腾讯云（与项目 `.npmrc` 一致，且腾讯云支持 `npm audit`）。可用环境变量 `NODE_INSTALL_DIR` / `NPM_REGISTRY` / `NODE_MIRROR` 自定义安装目录、npm 镜像与 Node 下载镜像。

> **32 位系统注意**：Node.js 24 官方二进制仅提供 64 位（x64 / arm64）；在 32 位系统（armv7l / x86）上脚本会明确拒绝并提示替代方案（发行版自带源或自行构建），不会误装旧版。

安装完成后**新开一个终端**确认版本，即可继续：

```bash
node -v && npm -v    # 应显示 v24.x.x / 12.x.x
npm ci
npm start
```

### 安装与启动

```bash
# 在根目录安装所有依赖（npm workspaces）
# 首次安装 / 换设备 / CI 一律使用 npm ci（严格按 package-lock.json 安装，不会改写锁文件）
# 版本不满足时 npm 会报英文 EBADENGINE，可按上文「环境准备」安装/升级 node/npm 后重试
npm ci

# 只有当主动升级依赖时才用 npm install，并连同 package-lock.json 一起提交：
#   npm install <包名>        # 升级某个包
#   npm install               # 全量重解析（会产生较大 lockfile diff，谨慎使用）

# Linux 首次使用还需安装 NanoMQ（仓库仅内置 Windows 版，Linux 版按架构自动下载）：
bash scripts/install_nanomq_linux.sh

# 一键启动所有服务
npm start

# 仅查看特定模块日志
npm start bb      # 宽带 + 统一前端
npm start nb      # 窄带 + 统一前端
npm start mqtt   # NanoMQ + 统一前端
npm start dc     # dualcom 现场采集 + 统一前端
npm start mesh   # 宽带链路监测 + 统一前端（只显示 mesh 相关日志）

> 宽带链路监测默认只检测本机真实 olsrd2（127.0.0.1:1980）；
> 本机无 olsrd2 时页面显示"数据源不可用"。
```

**生产/嵌入式模式（板上默认）**：`deploy_arm.sh` 部署时会在板上创建 `.prod-mode` 标记，此后板上 `npm start` 默认即以生产模式启动——统一前端跑 `vite preview` 静态产物（不启动 dev server），前端秒级启动：

```bash
npm start                                  # 板上默认生产模式（.prod-mode 标记自动生效）
UNIFIED_SERVE=dev npm start                # 临时切回开发模式（dev server，含 HMR）
```

- 生产模式需要 `unified-webview/dist`（`deploy_arm.sh` 部署时会自动构建并随包传输；本地手动构建：`cd unified-webview && npm run build`）
- 该模式下无 HMR/源码转换/文件监听，窄带与 dualcom 均以 `node` 直跑（无 nodemon/tsx watch），适合资源受限设备
- 开发机没有 `.prod-mode` 标记，`npm start` 行为不变（dev server，含 HMR）；开发机模拟生产模式可用 `UNIFIED_SERVE=preview npm start`

启动后访问：**`https://127.0.0.1:5174`**（本机）或 **`https://<局域网IP>:5174`**（局域网设备）

首次启动会自动生成 HTTPS 证书（基于 mkcert，二进制随仓库提供于 `scripts/tools/mkcert/`，缺失时可从 https://github.com/FiloSottile/mkcert 下载），证书存储在 `ssl/` 目录（`cert.pem` / `key.pem` / `ca.pem`）。

### 安装镜像源

**项目已默认使用国内镜像**：根目录 `.npmrc` 配置了 `registry=https://mirrors.cloud.tencent.com/npm/`（并配合 `replace-registry-host` 自动改写 lockfile 中的官方源地址），**本机与 ARM 板部署（deploy_arm.sh 会随包带上 .npmrc）均无需任何手动设置**。`npm ci` / `npm install` / `npm audit` 全部自动走镜像（腾讯云已实现安全审计接口，实测 `npm audit` 通过。

需要临时切回官方源时：

```bash
npm ci --registry=https://registry.npmjs.org
npm audit --registry=https://registry.npmjs.org   # 官方源兜底（腾讯云源 audit 亦可用）
```

### 局域网设备访问 HTTPS

平台使用自签名 CA（mkcert 生成），**本机**若已执行 `mkcert -install` 将 CA 装入系统信任库，浏览器直接访问无警告；否则与局域网设备一样，需要先安装 CA 证书：

1. 确保本机已启动所有服务
2. 局域网设备访问 **`http://<本机IP>:5199`**（本机访问 http://127.0.0.1:5199 亦可）
3. 按页面指引下载并安装 CA 证书（Windows/Ubuntu/macOS/iOS/Android 均有对应步骤）
4. 然后访问 `https://<本机IP>:5174`

> 提示：局域网设备也可直接下载 `ssl/ca.pem` 手动安装。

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
| 8093 | HTTP/WS | mesh-collector (Express + ws) | 0.0.0.0 | 宽带链路监测采集：轮询本机 olsrd2 (127.0.0.1:1980)，REST /api/mesh/* + WS /ws/mesh |
| 1935 | RTMP | ZLMediaKit | :: | 现场直播推流入口（rtmp://<IP>:1935/live/<streamKey>）；RV1106 推 `cam_<device_id>`，dualcom App 推自有 streamKey，两来源按登记表区分展示 |
| 1883 | TCP | NanoMQ MQTT | 0.0.0.0 | 原生 MQTT 协议 |
| 5000 | UDP | 窄带数据采集 | 0.0.0.0 | 传感器遥测数据接收 |

> **说明**：后端端口虽然绑定 `0.0.0.0`，但统一前端通过 Vite proxy 将所有请求代理到 `127.0.0.1` 的后端，局域网设备通过 **5174** 即可访问全部功能，无需直接暴露后端端口。如有安全需求，建议在防火墙上仅开放 5174 和 5199。

## 子项目说明

### broadband-webview（宽带——视频监控）

- **`server/`**：Express API 服务（RTMP 推流架构）：设备 MQTT 上线自动登记（streams.json），主接口 `/api/stream/live` 按来源过滤 ZLM `rtmp_push` 流（`?source=bb`=RV1106 登记流；默认=dualcom App 流）并叠加设备在线状态；录像统一 type=1（自动录制开关 + 录制看门狗 + www/record/live 按天清理）；另提供直播流辅助接口 `/api/stream/live/:id/{snap, record/start, record/stop, record/status, record-files, record-files/download}`（ZLM secret 仅服务端持有）
- **`web/`**：Vue 3 前端，视频监测页（复用 dualcom field 直播组件 LiveSection：网格/列表、WebRTC/FLV/HLS 播放、录制、录制文件、画面旋转）、设备登记等界面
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
- **`web/`**：Vue 3 现场采集页（`FieldCollect.vue` + `field/` 组件库），由 unified-webview 的 `/dualcom` 路由挂载。三标签页布局：**照片 / 录像 / 现场直播**
  - 照片/录像：文件名+备注搜索、设备/标签/日期筛选、排序、网格/列表视图、日期分组头、分页、批量选择（打标签/导出/删除）、备注与标签在线编辑、单文件下载、批量 ZIP 导出（当前筛选或勾选）
  - 现场直播：流名搜索与排序、卡片进入可视区自动抓取首帧画面（浏览器端经 WebRTC/FLV 链路解码抽帧，不依赖板载 ffmpeg；周期刷新由"自动画面预览"开关控制）、"自动播放"开关（获取到流即自动播放，新流出现也会自动播）、一键"全部录制/全部停止录制"（顺序执行 + 结果汇总）、一键录制单路（ZLM startRecord/stopRecord，停止后点击「录制文件」即可查看/下载/播放历史录制，文件存于 ZLM 录制目录）、单路放大与全屏、网格/列表视图、画面旋转兜底（FLV/WebRTC 无旋转元数据时手动 0°/90°/180°/270°）；后端不可达时显示中文异常提示（横幅 + 统计卡"直播服务异常" + "数据可能已过期"徽标）
  - 竖屏适配：照片/录像卡片按真实宽高比（EXIF/MP4 旋转矩阵已由缩略图管线与浏览器扶正）自适应容器 + 完整显示不裁剪；直播按推流宽高自适应，播放与快照均 contain 显示
  - 直播鉴权：所有 ZLM 管理调用（截图/录制/录制文件）经宽带后端 `/api/stream/live/:id/*` 中转，`secret` 只存在服务端；统一前端 `/index/api` 代理仅放行 WebRTC 播放端点
  - 播放协议降级链：`WebRTC → HTTP-FLV → HLS → 直连`，由 `broadband-webview/web/src/components/VideoPlayer.vue` 统一实现（宽带视频网格与现场直播页共用）。WebRTC 建连有 **5s 看门狗**（`webrtcTimeoutMs`），超时即判定失败并立即降级；判定失败后会记入会话级缓存（10 分钟），后续新建的播放器/抽帧实例直接从 FLV 起步。卡片首帧抽帧显式传 `preferProtocol: 'flv'`（FLV 走同源 Vite 代理，不依赖 UDP/ICE，确定性优先于低延迟）
  - 注意：录像已统一为 type=1 体系（www/record/live），宽带与直播页共用同一录制文件视图；`dc_record`（现场采集显式录制）与 `live`（自动/手动录制）互不干扰
  - 统计区：6 项统计卡（可点击跳转并套用快捷筛选）+ 近 7 日上传趋势图；5s 增量自动刷新，选择/编辑期间改为浮标提示
- **接口摘要**：`GET/POST/DELETE /api/v1/images|videos`、`PUT /:id`（备注/标签）、`GET /:id/download`、`POST /batch-delete|batch-tag|export`（ZIP 流式，限额+单并发）、`GET /api/v1/devices|tags`、`POST/DELETE /api/v1/tags`、`GET /api/v1/stats`、`GET /api/v1/stats/daily`
- **对接的 dualcom 安卓端无需改动**：现场设备在 app"上传进度"页的齿轮里把服务器 IP 填为平台 IP 即可（图片 8091、视频 8092、直播 RTMP 1935 由 app 内部固定）
- **嵌入式性能设计**（RK3568 级 ARM 板）：分页替代无限滚动、ZIP 流式零临时文件（`archiver` v8，类 API `ZipArchive`）、导出限额（照片 300/次、录像 20/次）与单并发、直播快照串行节流（自动预览 30s/张）、录制状态仅录制期间轮询、页面隐藏即停轮询、前端零新依赖

### mesh-webview（宽带链路监测——宽带拓扑，临时功能）

> **临时功能**：仅用于展示 mesh 链路状态，后续废弃。废弃时删除 `mesh-webview/` 目录，并移除统一前端壳中 3 处引用（`src/modules/mesh/`、`router/index.js` 的 `/mesh` 路由、`App.vue` 导航项与 KeepAlive 名单）+ `scripts/startAll.mjs` 的 mesh 服务条目 + 根 `package.json` workspaces 条目 + `vite.config.js` 的两条 proxy。

- **`server/`**：mesh-collector（Express + ws，:8093）。每 2s 从**本机 olsrd2**（`http://127.0.0.1:1980/telnet/...` JSON 桥接接口，与 gre-meshd/linkd 同源同法）轮询 `nhdpinfo json link` / `olsrv2info json route` / `originator` / `node` / `edge`，优先读取 gre-meshd 写入的 `/tmp/nhdp.json`、`/tmp/nhdp_route.json` 缓存（5s 新鲜度），组装统一快照后经 REST + WS 推送
  - 接口：`GET /api/mesh/status`（最新快照）、`GET /api/mesh/health`、`WS /ws/mesh`（连接即推快照，之后每 2s 广播）
  - 纯只读：不修改 olsrd2、不执行任何写命令
  - 数据源中断时保留最后已知快照并标记 `source.available=false`，前端显示"数据源不可用"横幅
  - `server/nodeNames.json`：可选节点别名映射（Mesh 网络无层级，节点默认直接显示 originator 编号；
    如需显示自定义名称（如"网关"），按 `{originator: "名称"}` 填写即可）
- **`web/`**：Vue 3 页面（`MeshTopology.vue`，由统一前端壳 vite 直接编译，零新增依赖）。ECharts 按跳数分层拓扑图：正常链路绿色实线、断开的直连节点标红并显示"已断开 + 断开时间"（不画线）、节点按"上一跳"对齐避免连线交叉；**悬停/点击节点**查看该节点到网关的通信路径（蓝色粗线，不常驻显示），路径外节点自动变暗；数据更新走 WS 推送 + REST 轮询双通道（页面不刷新也能自动更新）；顶部状态摘要（链路正常/断开警告）、图例、统计卡与技术明细表（默认折叠），面向非技术项目人员可直接看懂

> 真机部署：`npm start` 全量模式即包含 mesh-collector，直接检测本机 olsrd2:1980，
> 在 `mesh-webview/server/nodeNames.json` 中填入实际节点 originator 的中文名即可。

### unified-webview（统一前端壳）

- 路由分发（`/broadband` `/narrowband` `/mqtt` `/dualcom`）+ API 代理 + 组件 re-export
- 不包含任何业务前端代码，所有页面组件来自上述四个子项目

## 项目命令参考

```bash
# === 根目录 ===
npm start            # 启动全部服务（ZLMediaKit → NanoMQ → 宽带API → 窄带API → MQTT收集器 → 统一前端 → CA服务）
npm run ssl          # 手动生成/续签 HTTPS 证书
npm run uninstall    # 清理所有 node_modules 与 .npm-cache

# === 宽带子项目 ===
cd broadband-webview
npm run server       # 仅启动 Express API (8080)
npm run web          # 仅启动宽带前端 (5173，独立开发用)
npm run dev          # 同时启动 server + web

# === 窄带子项目 ===
cd narrowband-webview
npm run dev          # tsx watch 开发模式 (8081)
npm run check        # TypeScript 类型检查（tsc --noEmit）
npm run sim:json     # 模拟发送 JSON 格式 UDP 数据包
npm run sim:invalid  # 模拟发送非法格式 UDP 数据包（协议容错测试）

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
| 前端框架 | Vue 3.5 (Composition API) + Vite 8 |
| UI 组件库 | Element Plus |
| 图表 | ECharts 6 |
| 路由 | Vue Router 5 |
| 视频播放 | flv.js / hls.js / WebRTC (ZLMRTCClient) |
| 后端框架 | Express 5 (宽带/MQTT/dualcom) + Fastify (窄带) |
| TypeScript | TypeScript 7（narrowband 后端，tsx 热重载） |
| 图片/归档 | sharp 0.35（缩略图）+ archiver 8（流式 ZIP）+ better-sqlite3（持久化） |
| 流媒体 | ZLMediaKit |
| 消息队列 | NanoMQ 0.20.8 (MQTT) |
| 包管理 | npm workspaces (monorepo) + package-lock.json 锁定 |

> 依赖统一升级至当前最新稳定版本（`npm audit` 保持 0 漏洞，默认腾讯云源即可），升级流程见「开发注意事项」。

## 开发注意事项

### 依赖安装与版本管理

- **必须在根目录执行 `npm ci`（或 `npm install`）**，不要在各子目录单独安装。项目使用 npm workspaces，依赖统一安装在根目录 `node_modules`。换设备后若发现 `package-lock.json` 出现大量改动，说明用了 `npm install` 重新解析了版本，请改用 `npm ci` 并丢弃该改动。
- **Node/npm 版本固定**：`package.json` 声明了 `engines`（node >= 24、npm >= 12）与 `packageManager`（npm@12.0.2），`.npmrc` 开启 `engine-strict`；建议配合 corepack（`corepack enable`）或 volta 自动使用固定版本。版本不满足时 npm 会报错（EBADENGINE，含 Required/Actual 对照），按「环境准备」安装/升级即可。
- **依赖安全**：提交前运行 `npm audit`（当前为 0 漏洞；默认腾讯云源支持 audit，无需切官方源）。升级依赖用 `npm install <包名>` 后连同 lockfile 一起提交；禁止在换设备/CI 时用 `npm install` 全量重解析。
- **Linux 部署注意**：仓库内置 ZLMediaKit 与 mkcert 的 Linux/Windows 二进制，但 **NanoMQ 仅内置 Windows 版**——Linux 上首次运行前必须执行 `bash scripts/install_nanomq_linux.sh`（自动下载解包对应架构的 NanoMQ 0.20.8，依赖 `curl` 与 `dpkg-deb`）。新机器可先运行 `bash scripts/setup/setup-node.sh` 自动装好 node/npm 再继续。
- **ARM 板部署（`deploy_arm.sh`）**：会自动安装 **Node.js 最新 LTS（24.x）** 与 **npm 最新版（12.x）**（NodeSource 源安装 Node 后执行 `npm install -g npm@latest` 升级，与根 `engines` 要求一致）；若目标机已就绪（node >= 24 且 npm >= 12）则跳过安装。64 位 Debian/Ubuntu 类系统（x64/arm64）也可在板上直接执行 `bash scripts/setup/setup-node.sh --system` 完成同样的系统级安装。**注意 32 位 ARM 板（armv7l，如 RV1106）：Node.js 24 官方已不再发布 32 位二进制，且 buildroot 系统无 apt，无法用本脚本安装**——需在 SDK 中自行构建 Node 或预置到 `/opt/node`（`deploy_arm.sh` 会优先使用 `/opt/node/bin/node`）。部署时的 `npm ci` 同样受项目 `.npmrc` 默认镜像源加速。

### 启动性能与 Vite 优化

- **后端等待不再阻塞前端启动**：统一前端的 Vite 配置在 `configureServer` 中以 post-hook 形式探测后端就绪。现在 5174 在 Vite 自身就绪后立即开放，各页面已有的"后端不可达"横幅/自动重试会自动过渡到正常状态。
- **依赖预构建清单化**：`optimizeDeps.include` 显式声明 vue/element-plus/echarts 等常用依赖，冷启动（如 `npm ci` 后首次运行）的预构建时长确定、可预期，避免波动；缓存位于 `unified-webview/node_modules/.vite`。
- **strictPort**：5174 被占用时 Vite 直接报错退出，不再静默换端口。
- **嵌入式板默认生产模式**：`deploy_arm.sh` 部署后板上 `npm start` 即生产模式（`.prod-mode` 标记自动生效，见「快速开始」），板上不要跑 dev server——dev 模式的源码转换/依赖预构建/文件监听在 ARM 上开销极大；临时调试用 `UNIFIED_SERVE=dev npm start` 切回。

### 架构约定

- 统一前端 (`unified-webview`) **只做引用和代理**，开发新功能请在对应子项目中修改，统一前端会自动引用。
- ZLMediaKit 的 `externIP` 通过环境变量注入：`config.ini` 固定为 `externIP=$EXTERN_IP`（ZLMediaKit 原生支持 `$` 环境变量扩展），`startAll.mjs` 启动 MediaServer 时注入 `EXTERN_IP=127.0.0.1,<全部局域网 IP>`，确保各子网设备 WebRTC 连通性。运行时**不改写 `config.ini`**（任何时刻、含强杀退出，均不产生 git diff）；替换 MediaServer 二进制时请保持支持 `$` 环境变量扩展（>= 2023-04，PR #1786）。
  - 网卡筛选：注入用 `getRtcExternIps()`，会排除 VMware/VirtualBox/Hyper-V/WSL/Docker 等**虚拟与隧道网卡**（这些地址对 rtc 客户端不可达，出现在候选里只会浪费 ICE 时间）；过滤后为空则回退到全部局域网 IP，绝不把唯一网卡滤掉。SSL 证书 SAN 校验仍用 `getLanIps()`（不筛选）。
  - WebRTC SDP 兜底：2026-04 版 ZLM 会把多 IP 的 `externIP` **原样**写进 answer SDP（`c=IN IP4 a,b,c` / `a=candidate:... a,b,c 8000 typ host`），这是**非法 SDP**，浏览器无法使用导致 ICE 永不连通。统一前端在 `setRemoteDescription` 前用 `broadband-webview/web/src/components/webrtcSdp.js` 把地址列表展开成合法 SDP（单 IP 部署时原样返回，零影响）。
- **级联停机设计（有意为之）**：`startAll.mjs` 中任一受管 Node 服务（宽带/窄带/mqtt-collector/dualcom/统一前端）异常退出，会整体停止全平台，防止个别服务静默半挂。注意 ZLM/NanoMQ 为 detached 启动、不在该保护范围内。生产/嵌入式部署若需要单服务自愈，请改用进程守护（systemd `Restart=on-failure` / pm2），或改造为"每服务带退避自动拉起、连续 N 次失败才整体停机"。
- HTTPS 证书有效期为一年，`startAll.mjs` 会在到期前 7 天自动续签。也可手动运行 `npm run ssl` 强制续签（mkcert 的 CAROOT 默认为系统目录 `~/.local/share/mkcert`，可用环境变量 `CAROOT` 覆盖；Linux 下脚本会自动给随仓库的 mkcert 二进制补可执行权限）。
- 窄带项目使用 TypeScript，开发时自动通过 `tsx watch` 热重载；宽带/dualcom 后端使用 nodemon 监听文件变化。
- `Ctrl+C` 会触发优雅关闭，自动停止 ZLMediaKit、NanoMQ 及所有 Node.js 子进程。
