// collector.js — 2s 轮询主循环：拉取 olsrd2 各查询 → 组装快照 → 缓存最近一次
import { config } from "./config.js";
import { queryJson, queryWithCache, queryOriginator } from "./olsrd2Client.js";
import { buildSnapshot, mergeKnownNodes, DETECTOR_VERSION } from "./snapshot.js";

const isNonEmptyLink = (d) => Array.isArray(d?.link) && d.link.length > 0;
const isRouteList = (d) => Array.isArray(d?.route);

export class MeshCollector {
  constructor(log = console) {
    this.log = log;
    this.latest = null; // 最近一次成功快照（数据源故障时保留，标记 available=false）
    this.lastError = null;
    this.olsrd2Alive = false;
    this.startedAt = Date.now();
    this.timer = null;
    this.pollCount = 0;
    // 节点记忆：出现过的节点永久保留（即使 TC 完全消失），所有前端共享
    this.knownNodes = new Map();
  }

  async pollOnce() {
    this.pollCount += 1;
    try {
      const [nhdpR, routeR] = await Promise.all([
        queryWithCache("nhdpinfo json link", config.nhdpCacheFile, isNonEmptyLink),
        queryWithCache("olsrv2info json route", config.routeCacheFile, isRouteList),
      ]);

      // originator / node / edge 查询失败不影响主体（置空即可）
      let originator = { data: {} };
      let node = { data: {} };
      let edge = { data: {} };
      try {
        originator = await queryOriginator();
      } catch (e) {
        this.log.warn?.(`[mesh] originator query failed: ${e.message}`);
      }
      try {
        [node, edge] = await Promise.all([
          queryJson("olsrv2info json node"),
          queryJson("olsrv2info json edge"),
        ]);
      } catch {
        /* node/edge 可选 */
      }

      const snap = await buildSnapshot({
        nhdp: nhdpR.data,
        route: routeR.data,
        originator: originator.data,
        node: node.data,
        edge: edge.data,
        via: nhdpR.via === "cache" ? "cache" : "http",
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
      const snap = await this.pollOnce();
      if (snap && onSnapshot) onSnapshot(snap);
    };
    void tick();
    this.timer = setInterval(tick, config.pollIntervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
