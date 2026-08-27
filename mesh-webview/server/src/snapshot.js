// snapshot.js — 将 olsrd2 各 JSON 查询结果组装为统一快照（纯函数，便于测试）
//
// 快照结构:
// {
//   generated_at, olsrd2Alive,
//   local: { originator, name },
//   nodes: [{ originator, name, is_local, direct }],
//   links: [{ iface, bindto, status, missedHello, originator, mac }],   // 本机直连物理链路
//   tunnels: [{ name, status, bindto, originator, missedHello }],       // tgre 隧道
//   edges: [{ from, to }],                                              // 全网 TC 边
//   routes: [{ dst, gw, iface, lasthop, hops, metric, proto }],         // OLSR 路由
//   paths: [{ dst, lasthop, hops: [originator...], iface }],            // 到远端节点的路径
//   source: { available, via: "http"|"cache" }
// }
import { nameFor } from "./nodeNames.js";

// ---------- 过滤规则（与 gre-meshd filterNeighbors 一致） ----------

function isUsableLink(e) {
  const iface = e.if ?? "";
  const bindto = e.link_bindto ?? "";
  if (!iface || iface === "lo") return false;
  if (bindto.includes(":")) return false; // 排除 IPv6
  if (bindto.startsWith("192.168.71.")) return false; // WAPI 管理网段
  return true;
}

function isTunnelIface(iface) {
  return iface.startsWith("tgre") || iface.startsWith("tipip") || iface.startsWith("t_");
}

function parseMissedHello(internal) {
  if (typeof internal !== "string") return 0;
  const m = internal.match(/missed_hello=(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

// ---------- 各 JSON 解析 ----------

export function parseLinks(nhdpData) {
  const links = [];
  const tunnels = [];
  const entries = nhdpData?.link;
  if (!Array.isArray(entries)) return { links, tunnels };
  for (const e of entries) {
    if (typeof e !== "object" || e === null) continue;
    if (!isUsableLink(e)) continue;
    const originator = e.neighbor_originator ?? "";
    if (!originator || originator === "-") continue;
    const item = {
      iface: e.if,
      bindto: e.link_bindto ?? "",
      status: e.link_status ?? "unknown",
      missedHello: parseMissedHello(e.domain_metric_internal),
      originator,
      mac: e.link_mac ?? "",
    };
    if (isTunnelIface(item.iface)) {
      tunnels.push({ name: item.iface, status: item.status, bindto: item.bindto, originator: item.originator, missedHello: item.missedHello });
    } else {
      links.push(item);
    }
  }
  return { links, tunnels };
}

export function parseRoutes(routeData) {
  const out = [];
  const entries = routeData?.route;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    if (typeof e !== "object" || e === null) continue;
    const dst = e.route_dst ?? "";
    const iface = e.route_if ?? "";
    if (!dst || dst === "-") continue;
    if (dst === "0.0.0.0/0") continue; // WAN 默认路由（lan_import）
    if (dst.startsWith("10.254.")) continue; // GRE 隧道 IP 池
    if (dst.startsWith("127.")) continue;
    out.push({
      dst,
      gw: e.route_gw ?? "",
      iface,
      lasthop: e.route_lasthop ?? "",
      hops: parseInt(e.domain_path_hops ?? "", 10) || 0,
      metric: e.route_metric ?? "",
      proto: e.route_proto ?? "",
    });
  }
  return out;
}

export function parseNodes(nodeData) {
  const out = [];
  const entries = nodeData?.node;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    if (typeof e !== "object" || e === null) continue;
    const originator = e.node ?? "";
    if (!originator || originator.includes(":")) continue;
    out.push({
      originator,
      virtual: e.node_virtual === "true",
      neighbor: e.node_neighbor === "true",
    });
  }
  return out;
}

export function parseEdges(edgeData) {
  const out = [];
  const entries = edgeData?.edge;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    if (typeof e !== "object" || e === null) continue;
    const from = e.node ?? "";
    const to = e.edge ?? "";
    if (!from || !to || from === to) continue;
    if (from.includes(":") || to.includes(":")) continue;
    out.push({ from, to });
  }
  return out;
}

// ---------- 本机 originator 识别 ----------

export function pickLocalOriginator(originatorData) {
  const entries = originatorData?.originator;
  if (Array.isArray(entries)) {
    for (const e of entries) {
      const o = e?.originator;
      if (o && o !== "-" && !o.includes(":")) return o;
    }
  }
  const locals = originatorData?.local;
  if (Array.isArray(locals)) {
    for (const e of locals) {
      const o = e?.local_orig4;
      if (o && o !== "-" && !o.includes(":")) return o;
    }
  }
  return "";
}

// ---------- 路径推导 ----------

// 每条 OLSR 路由 → 跳序列 [本机, lasthop, (dst节点)]
// 只保留多跳（hops.length >= 3）路径供前端高亮"当前传输路径"
export function buildPaths(localOriginator, routes) {
  const out = [];
  for (const r of routes) {
    const dstNode = r.dst.endsWith("/32") ? r.dst.slice(0, -3) : null;
    let lasthop = r.lasthop && r.lasthop !== "-" ? r.lasthop : dstNode;
    if (!lasthop || lasthop === localOriginator) continue;
    const hops = [localOriginator, lasthop];
    if (dstNode && dstNode !== lasthop) hops.push(dstNode);
    out.push({ dst: r.dst, lasthop, hops, iface: r.iface, hopsCount: r.hops });
  }
  return out;
}

// ---------- 节点记忆（后端维护，所有前端共享） ----------

// mergeKnownNodes — 将快照节点合并进"已知节点"记忆（known: Map<originator, meta>）：
//   - 出现过的节点永久保留（即使 TC/链路数据完全消失，节点也不消失，仅标记断开）
//   - 计算断开状态与断开时间：
//       broken = 节点不在当前数据中(present=false) 或 直连节点当前无 symmetric 链路
//       brokenSince = 进入断开状态的时刻（秒级时间戳，恢复后置 null）
// 返回更新后的 known Map
export function mergeKnownNodes(snap, known) {
  const present = new Set(snap.nodes.map((n) => n.originator));
  const now = snap.generated_at;

  for (const n of snap.nodes) {
    const prev = known.get(n.originator);
    known.set(n.originator, {
      originator: n.originator,
      direct: n.direct || prev?.direct || false,
      is_local: n.is_local || prev?.is_local || false,
      firstSeenAt: prev?.firstSeenAt ?? now,
      brokenSince: prev?.brokenSince ?? null, // 保留既有断开时间，避免每轮重置
    });
  }

  const merged = [];
  for (const k of known.values()) {
    const isPresent = present.has(k.originator);
    const hasSymmetric = (snap.links ?? []).some(
      (l) => l.originator === k.originator && l.status === "symmetric"
    );
    // 断开判定：仅直连节点（direct）——链路非 symmetric 或从数据中消失（TC 过期）视为断开；
    // 远端节点从数据中消失仅保留显示，不标记断开（避免拓扑变化时的误报）
    const broken = k.direct && (!isPresent || !hasSymmetric);
    let brokenSince = k.brokenSince ?? null;
    if (broken && brokenSince === null) brokenSince = now; // 刚断开，记录时间
    if (!broken) brokenSince = null; // 已恢复
    k.brokenSince = brokenSince;

    merged.push({
      originator: k.originator,
      direct: k.direct,
      is_local: k.is_local,
      present: isPresent,
      brokenSince, // 秒级时间戳；null = 正常
      name: snap.nodes.find((n) => n.originator === k.originator)?.name ?? k.originator,
    });
  }
  snap.nodes = merged;
  return known;
}

// ---------- 快照组装 ----------

export async function buildSnapshot({ nhdp, route, originator, node, edge, via }) {
  const { links, tunnels } = parseLinks(nhdp);
  const routes = parseRoutes(route);
  const nodeList = parseNodes(node);
  const edges = parseEdges(edge);
  const localOriginator = pickLocalOriginator(originator);

  // 节点集合：本机 + 直连邻居 + node 列表 + TC 边端点（合并去重）
  const nodeMap = new Map();
  const addNode = (originator, flags) => {
    if (!originator) return;
    const existing = nodeMap.get(originator);
    if (existing) {
      existing.is_local = existing.is_local || !!flags.is_local;
      existing.direct = existing.direct || !!flags.direct;
    } else {
      nodeMap.set(originator, {
        originator,
        is_local: !!flags.is_local,
        direct: !!flags.direct,
      });
    }
  };
  addNode(localOriginator, { is_local: true });
  for (const l of links) addNode(l.originator, { direct: true });
  for (const t of tunnels) addNode(t.originator, { direct: true });
  for (const n of nodeList) addNode(n.originator, { direct: n.neighbor });
  for (const e of edges) {
    addNode(e.from, {});
    addNode(e.to, {});
  }

  const paths = buildPaths(localOriginator, routes);
  // 只保留多跳路径（"到远端节点/子网"），单跳直连不参与路径高亮
  const multiHopPaths = paths.filter((p) => p.hops.length >= 3);

  const nodes = [...nodeMap.values()].map((n) => ({
    ...n,
    name: nameFor(n.originator) ?? n.originator,
  }));

  return {
    generated_at: Math.floor(Date.now() / 1000),
    local: { originator: localOriginator, name: nameFor(localOriginator) ?? localOriginator },
    nodes,
    links,
    tunnels,
    edges,
    routes,
    paths: multiHopPaths,
    source: { available: true, via },
  };
}
