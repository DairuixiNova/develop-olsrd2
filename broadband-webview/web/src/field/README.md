# field 直播模块（双副本同步说明）

本目录从 `visualization-project/dualcom-webview/web/src/field/` **复制**而来（2026-08-16，
RTMP 改版阶段 4），服务 bb 视频监测页（Dashboard.vue 内的 LiveSection）。

**改动需同步**：dualcom 现场采集页（FieldCollect）与本目录各自持有副本，
任何直播 UI/逻辑改动应评估是否需要在两处同步（或推动抽取公共组件包，
见 tmp/docs/rtmp-migration-plan.md 阶段 6 可选增强）。

与 dualcom 原版的差异：
- `api.js`：改为 `setApiBase()` 可注入前缀（standalone=/api，unified 壳=/api/broadband）；
  快照持久化改为宽带后端自建（/api/stream/live-snapshots，磁盘存储 server/data/live-snapshots/，与 dualcom 8091 快照体系物理分离）。
- `useLiveStreams.js`：客户端抽帧预览 + 快照上传持久化（saveSnap/saveSnaps，走 bb 快照后端）。
- `LiveSection.vue`：快照子页签完整保留（LiveSnapshotsView + 批量抓图选择模式）。
- VideoPlayer 导入路径改为 `../components/VideoPlayer.vue`。
- `api.js`：`liveStreams()` 固定携带 `?source=bb`（仅 RV1106 登记流）。
- **bb 独有（dualcom 副本无）**：LiveCard 增加"设备控制"按钮（`stream.deviceId` 存在时显示，
  emit `device-control`）；LiveSection 挂 `../components/DeviceControlDialog.vue`，经
  `api.cameraSensors()` 取 MQTT 设备记录（zone/online）后打开——每张卡片直达该设备的
  启停/重启/参数配置（MQTT 下发）。
