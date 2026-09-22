// snapshot.js — 将 olsrd2 各 JSON 查询结果组装为统一快照（纯函数，便于测试）
//
// 快照结构:
// {
//   generated_at, olsrd2Alive,
//   local: { originator, name },
//   nodes: [{ originator, name, mac, is_local, direct, present, reachable, brokenSince }],
//   links: [{ iface, bindto, status, missedHello, originator, mac }],   // 本机直连物理链路
//   tunnels: [{ name, status, bindto, originator, missedHello }],       // tgre 隧道
//   edges: [{ from, to }],                                              // 全网 TC 边
//   routes: [{ dst, gw, iface, lasthop, hops, metric, proto }],         // OLSR 路由
//   paths: [{ dst, lasthop, hops: [originator...], iface }],            // 到远端节点的路径
//   source: { available, via: "http"|"cache" }
// }
import { nameFor } from "./nodeNames.js";
import { isIP } from "node:net";

// 暴露到快照/健康接口，便于确认运行中的 collector 是否已加载远端路由感知修复。
export const DETECTOR_VERSION = "route-aware-v3.8-preferred-path-hysteresis";

// collector 默认每 2 秒采样一次。远端节点断开、恢复或更换下一跳时，只有连续
// 两轮观察到相同状态才对外发布，屏蔽 OLSRv2 收敛过程中的一次性路由空窗/临时路由。
export const REMOTE_ROUTE_CONFIRM_SAMPLES = 2;

// 节点已确认断开后，无论经首选 L2A 还是备用 L2B 恢复都只需两轮确认，
// 将平台额外恢复延迟统一缩短到约 4 秒。后续路径切换仍按两轮原子更新。
export const PREFERRED_RECOVERY_CONFIRM_SAMPLES = 2;
export const FALLBACK_RECOVERY_CONFIRM_SAMPLES = 2;
export const PREFERRED_UPLINK_MAC_SUFFIX = "09:a3";

// 已稳定使用首选 L2A 且其物理邻接仍健康时，切向 L2B 需要多观察一轮。
// 这会过滤恢复期间常见的两轮临时 L2B 路由；若 L2A 确实断开，则仍按普通
// 两轮切换，避免影响真正的主备接管速度。
export const HEALTHY_PREFERRED_TO_FALLBACK_CONFIRM_SAMPLES = 3;

// 只有当前稳定下一跳自身已经断开、且另一个健康直连邻居可接管时，才给 OLSRv2
// 四轮主备收敛窗口。稳定下一跳仍健康而远端路由消失时按普通两轮确认处理，
// 从而将真实 L3 断开的平台确认延迟由约 8 秒缩短至约 4 秒。
export const REMOTE_FAILOVER_GRACE_SAMPLES = 4;

function normalizedMacSuffix(mac) {
  return String(mac ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
}

function isPreferredUplink(nextHop, known) {
  const node = known.get(nextHop);
  return !!node?.direct
    && normalizedMacSuffix(node.mac).endsWith(normalizedMacSuffix(PREFERRED_UPLINK_MAC_SUFFIX));
}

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

// OLSRv2 为每个可达节点发布 originator 主机路由。不同版本的 JSON 输出可能是
// 裸 IPv4（真机当前格式，如 10.0.2.1），也可能显式带 /32；两种都需识别。
// 相比可选且可能短暂查询失败的 node/edge 数据，本机路由表是判断远端节点
// 当前是否可达的依据。
export function hostRouteOriginator(dst) {
  if (typeof dst !== "string") return "";
  const originator = dst.endsWith("/32") ? dst.slice(0, -3) : dst;
  if (dst.includes("/") && !dst.endsWith("/32")) return "";
  return isIP(originator) === 4 ? originator : "";
}

function routeNextHop(route, originator) {
  const lasthop = route?.lasthop;
  return lasthop && lasthop !== "-" ? lasthop : originator;
}

function stablePath(localOriginator, originator, route) {
  const lasthop = routeNextHop(route, originator);
  if (!localOriginator || !lasthop || lasthop === localOriginator || lasthop === originator) {
    return null;
  }
  return {
    dst: route.dst,
    lasthop,
    hops: [localOriginator, lasthop, originator],
    iface: route.iface,
    hopsCount: route.hops,
  };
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
    const dstNode = hostRouteOriginator(r.dst) || null;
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
//       直连节点：当前无 symmetric 物理链路/隧道时断开
//       远端节点：本机 OLSR 路由表中无该节点的 originator 主机路由时断开
//       远端断开/恢复/换路：连续两轮确认后才发布，过滤收敛瞬态
//       brokenSince = 进入断开状态的时刻（秒级时间戳，恢复后置 null）
// 返回更新后的 known Map
export function mergeKnownNodes(snap, known) {
  const present = new Set(snap.nodes.map((n) => n.originator));
  const currentNodes = new Map(snap.nodes.map((n) => [n.originator, n]));
  const now = snap.generated_at;

  const symmetricNeighbors = new Set();
  for (const link of [...(snap.links ?? []), ...(snap.tunnels ?? [])]) {
    if (link?.originator && link.status === "symmetric") {
      symmetricNeighbors.add(link.originator);
    }
  }

  // 物理链路携带稳定的设备 MAC。将其记入节点记忆后，即使节点断开、当前 links
  // 中已没有该项，前端仍可用 MAC 尾数固定 L2A/L2B 的左右位置。
  const physicalMacByOriginator = new Map();
  for (const link of snap.links ?? []) {
    if (link?.originator && link.mac) {
      physicalMacByOriginator.set(link.originator, String(link.mac).toLowerCase());
    }
  }

  const routesByOriginator = new Map();
  for (const route of snap.routes ?? []) {
    const originator = hostRouteOriginator(route?.dst);
    if (originator && !routesByOriginator.has(originator)) {
      routesByOriginator.set(originator, route);
    }
  }

  for (const n of snap.nodes) {
    const prev = known.get(n.originator);
    known.set(n.originator, {
      originator: n.originator,
      direct: n.direct || prev?.direct || false,
      is_local: n.is_local || prev?.is_local || false,
      name: n.name ?? prev?.name ?? n.originator,
      mac: physicalMacByOriginator.get(n.originator) ?? prev?.mac ?? "",
      firstSeenAt: prev?.firstSeenAt ?? now,
      brokenSince: prev?.brokenSince ?? null, // 保留既有断开时间，避免每轮重置
      routeInitialized: prev?.routeInitialized ?? false,
      routeReachable: prev?.routeReachable ?? false,
      stableRoute: prev?.stableRoute ?? null,
      routeCandidate: prev?.routeCandidate ?? null,
      routeCandidateCount: prev?.routeCandidateCount ?? 0,
      routeMissingCount: prev?.routeMissingCount ?? 0,
    });
  }

  const merged = [];
  for (const k of known.values()) {
    const isPresent = present.has(k.originator);
    const current = currentNodes.get(k.originator);
    const observedRoute = routesByOriginator.get(k.originator) ?? null;
    // 直连节点监测本机邻接本身，即使仍可经其他节点绕行，直连链路断开也应告警。
    // 远端节点则以本机是否仍有其 /32 OLSR 路由为准；这样既能在 L3 路由撤销时
    // 及时告警，也不会因一次可选的 node/edge 查询失败而误报。远端节点的断开、
    // 恢复和下一跳切换均需连续两轮一致，避免主备切换空窗把 L3 短暂标红。
    let reachable;
    if (k.is_local) {
      reachable = true;
    } else if (k.direct) {
      reachable = symmetricNeighbors.has(k.originator);
    } else if (!k.routeInitialized) {
      // collector 冷启动时接受第一份完整路由，避免平台每次启动都先误报一轮。
      k.routeInitialized = true;
      k.routeReachable = observedRoute !== null;
      k.stableRoute = observedRoute;
      k.routeCandidate = null;
      k.routeCandidateCount = 0;
      k.routeMissingCount = 0;
      reachable = k.routeReachable;
    } else if (!observedRoute) {
      k.routeCandidate = null;
      k.routeCandidateCount = 0;
      if (k.routeReachable) {
        k.routeMissingCount += 1;
        const stableNextHop = routeNextHop(k.stableRoute, k.originator);
        const stableNextHopHealthy = symmetricNeighbors.has(stableNextHop);
        const hasHealthyAlternate = [...known.values()].some(
          (node) => node.direct
            && node.originator !== stableNextHop
            && symmetricNeighbors.has(node.originator),
        );
        const lossConfirmSamples = !stableNextHopHealthy && hasHealthyAlternate
          ? REMOTE_FAILOVER_GRACE_SAMPLES
          : REMOTE_ROUTE_CONFIRM_SAMPLES;
        if (k.routeMissingCount >= lossConfirmSamples) {
          k.routeReachable = false;
          k.routeMissingCount = 0;
        }
      } else {
        k.routeMissingCount = 0;
      }
      reachable = k.routeReachable;
    } else {
      k.routeMissingCount = 0;
      const observedNextHop = routeNextHop(observedRoute, k.originator);
      const stableNextHop = routeNextHop(k.stableRoute, k.originator);
      if (k.routeReachable && observedNextHop === stableNextHop) {
        // 同一路径的接口、跳数等字段可直接刷新，不属于拓扑切换。
        k.stableRoute = observedRoute;
        k.routeCandidate = null;
        k.routeCandidateCount = 0;
      } else {
        if (k.routeCandidate === observedNextHop) {
          k.routeCandidateCount += 1;
        } else {
          k.routeCandidate = observedNextHop;
          k.routeCandidateCount = 1;
        }
        const switchingAwayFromHealthyPreferred = k.routeReachable
          && isPreferredUplink(stableNextHop, known)
          && !isPreferredUplink(observedNextHop, known)
          && symmetricNeighbors.has(stableNextHop);
        const routeConfirmSamples = k.routeReachable
          ? switchingAwayFromHealthyPreferred
            ? HEALTHY_PREFERRED_TO_FALLBACK_CONFIRM_SAMPLES
            : REMOTE_ROUTE_CONFIRM_SAMPLES
          : isPreferredUplink(observedNextHop, known)
            ? PREFERRED_RECOVERY_CONFIRM_SAMPLES
            : FALLBACK_RECOVERY_CONFIRM_SAMPLES;
        if (k.routeCandidateCount >= routeConfirmSamples) {
          k.routeReachable = true;
          k.stableRoute = observedRoute;
          k.routeCandidate = null;
          k.routeCandidateCount = 0;
        }
      }
      reachable = k.routeReachable;
    }
    const broken = !k.is_local && !reachable;
    let brokenSince = k.brokenSince ?? null;
    if (broken && brokenSince === null) brokenSince = now; // 刚断开，记录时间
    if (!broken) brokenSince = null; // 已恢复
    k.brokenSince = brokenSince;

    merged.push({
      originator: k.originator,
      direct: k.direct,
      is_local: k.is_local,
      present: isPresent,
      reachable,
      mac: k.mac,
      brokenSince, // 秒级时间戳；null = 正常
      name: current?.name ?? k.name ?? k.originator,
    });
  }
  snap.nodes = merged;

  // 前端绘图使用稳定路径，而路由明细仍保留原始实时 routes，便于排障。
  // 路由空窗、一次性的临时下一跳都不会单独改变 L3 的颜色或连线。
  snap.paths = [];
  for (const k of known.values()) {
    if (k.is_local || k.direct || !k.routeReachable || !k.stableRoute) continue;
    const path = stablePath(snap.local?.originator, k.originator, k.stableRoute);
    if (path) snap.paths.push(path);
  }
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
    detectorVersion: DETECTOR_VERSION,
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
