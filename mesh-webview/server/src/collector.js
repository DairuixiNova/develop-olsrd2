// collector.js — 1s 关键状态轮询：拉取 olsrd2 各查询 → 组装快照 → 缓存最近一次
import { config } from "./config.js";
import { queryJson, queryLiveWithCacheFallback, queryOriginator } from "./olsrd2Client.js";
import { buildSnapshot, mergeKnownNodes, DETECTOR_VERSION } from "./snapshot.js";

const isLinkList = (d) => Array.isArray(d?.link);
const isRouteList = (d) => Array.isArray(d?.route);

export function shouldRefreshTopology(pollCount, every = config.topologyPollEvery) {
  return pollCount === 1 || (pollCount - 1) % every === 0;
}

export class MeshCollector {
  constructor(log = console) {
    this.log = log;
    this.latest = null; // 最近一次成功快照（数据源故障时保留，标记 available=false）
    this.lastError = null;
    this.olsrd2Alive = false;
    this.startedAt = Date.now();
    this.timer = null;
    this.pollInFlight = false;
    this.pollCount = 0;
    this.auxiliary = {
      originator: { data: {} },
      node: { data: {} },
      edge: { data: {} },
    };
    // 节点记忆：出现过的节点永久保留（即使 TC 完全消失），所有前端共享
    this.knownNodes = new Map();
  }

  async pollOnce() {
    this.pollCount += 1;
    try {
      const [nhdpR, routeR] = await Promise.all([
        queryLiveWithCacheFallback("nhdpinfo json link", config.nhdpCacheFile, isLinkList),
        queryLiveWithCacheFallback("olsrv2info json route", config.routeCacheFile, isRouteList),
      ]);

      // originator / node / edge 是辅助信息，降低刷新频率并在失败时沿用最近成功值。
      if (shouldRefreshTopology(this.pollCount)) {
        const [originator, node, edge] = await Promise.allSettled([
          queryOriginator(),
          queryJson("olsrv2info json node"),
          queryJson("olsrv2info json edge"),
        ]);
        if (originator.status === "fulfilled") this.auxiliary.originator = originator.value;
        else this.log.warn?.(`[mesh] originator query failed: ${originator.reason?.message ?? originator.reason}`);
        if (node.status === "fulfilled") this.auxiliary.node = node.value;
        if (edge.status === "fulfilled") this.auxiliary.edge = edge.value;
      }

      const snap = await buildSnapshot({
        nhdp: nhdpR.data,
        route: routeR.data,
        originator: this.auxiliary.originator.data,
        node: this.auxiliary.node.data,
        edge: this.auxiliary.edge.data,
        via: nhdpR.via === "http" && routeR.via === "http" ? "http" : "cache",
      });
      snap.olsrd2Alive = true;
      // 合并节点记忆（含断开状态/断开时间），已消失的节点保留显示
      mergeKnownNodes(snap, this.knownNodes);

      this.latest = snap;
      this.olsrd2Alive = true;
      this.lastError = null;
      return snap;
    } catch (err) {
      this.olsrd2Alive = false;
      this.lastError = err.message;
      this.log.warn?.(`[mesh] poll failed: ${err.message}`);
      if (this.latest) {
        // 保留最后已知数据，仅标记数据源不可用
        this.latest = {
          ...this.latest,
          olsrd2Alive: false,
          source: { ...this.latest.source, available: false },
        };
        return this.latest;
      }
      // 尚无成功快照：推送空状态快照（标记不可用），
      // 让前端显示"数据源不可用"而非一直停留在"连接中"
      const emptySnap = {
        detectorVersion: DETECTOR_VERSION,
        generated_at: Math.floor(Date.now() / 1000),
        local: { originator: "", name: "" },
        nodes: [],
        links: [],
        tunnels: [],
        edges: [],
        routes: [],
        paths: [],
        source: { available: false, via: "http" },
        olsrd2Alive: false,
      };
      this.latest = emptySnap;
      return emptySnap;
    }
  }

  start(onSnapshot) {
    const tick = async () => {
      if (this.pollInFlight) return;
      this.pollInFlight = true;
      try {
        const snap = await this.pollOnce();
        if (snap && onSnapshot) onSnapshot(snap);
      } finally {
        this.pollInFlight = false;
      }
    };
    void tick();
    this.timer = setInterval(tick, config.pollIntervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
