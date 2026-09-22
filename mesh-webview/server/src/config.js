// config.js — mesh-collector 配置（全部支持环境变量覆盖）
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const pkgRoot = path.resolve(currentDir, "../.."); // mesh-webview/

function toInt(v, fb) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fb;
}

export const config = {
  // 本服务监听
  host: process.env.MESH_HOST ?? "0.0.0.0",
  port: toInt(process.env.MESH_PORT, 8093),
  wsPath: "/ws/mesh",
  apiPath: "/api/mesh",

  // olsrd2 数据源
  olsrd2Base: process.env.MESH_OLSRD2_BASE ?? "http://127.0.0.1:1980",
  httpTimeoutMs: toInt(process.env.MESH_HTTP_TIMEOUT_MS, 3000),
  // 关键链路/路由每秒直查一次；node/edge/originator 属于辅助拓扑数据，
  // 默认每 4 轮刷新，避免提高采样频率后给 OLSRd2 带来不必要的查询压力。
  pollIntervalMs: toInt(process.env.MESH_POLL_INTERVAL_MS, 1000),
  topologyPollEvery: toInt(process.env.MESH_TOPOLOGY_POLL_EVERY, 4),

  // gre-meshd 共享缓存（Linux 真机存在；Windows/无缓存时自动回退 HTTP）
  nhdpCacheFile: process.env.MESH_NHDP_CACHE ?? "/tmp/nhdp.json",
  routeCacheFile: process.env.MESH_ROUTE_CACHE ?? "/tmp/nhdp_route.json",
  originatorCacheFile: process.env.MESH_ORIGINATOR_CACHE ?? "/etc/gre-meshd-originator",
  cacheFreshMs: toInt(process.env.MESH_CACHE_FRESH_MS, 5000),

  // 节点中文名映射
  nodeNamesFile: process.env.MESH_NODE_NAMES ?? path.join(pkgRoot, "server", "nodeNames.json"),

  // 数据超时判定（前端显示"数据可能已过期"）
  staleAfterMs: toInt(process.env.MESH_STALE_AFTER_MS, 10000),
};
