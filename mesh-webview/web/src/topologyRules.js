// 拓扑展示的纯规则。与 Vue/ECharts 解耦，便于用快照序列做回归模拟。

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// 固定四节点部署中的左右位置。USB 总线路径会重新枚举，物理 MAC 尾数才是
// 持久身份：09:a3=L2A（左），9f:2f=L2B（右）。其他节点按 originator 兜底。
export function directNodeRank(node) {
  const mac = String(node?.mac ?? "").toLowerCase();
  if (mac.endsWith("09:a3")) return 0;
  if (mac.endsWith("9f:2f")) return 1;
  return 100;
}

export function sortDirectNodes(nodes) {
  return [...nodes].sort((a, b) => {
    const rankDiff = directNodeRank(a) - directNodeRank(b);
    return rankDiff || String(a.originator).localeCompare(String(b.originator));
  });
}

function topologyRoles(snapshot) {
  const local = snapshot.local?.originator ?? "";
  const l2Nodes = new Set(
    (snapshot.nodes ?? [])
      .filter((node) => {
        if (node.is_local) return false;
        const mac = String(node.mac ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
        return mac.endsWith("09a3")
          || mac.endsWith("9f2f")
          || node.name === "L2A"
          || node.name === "L2B";
      })
      .map((node) => node.originator),
  );
  const remote = new Set(
    (snapshot.nodes ?? [])
      .filter((node) => !node.is_local && !l2Nodes.has(node.originator))
      .map((node) => node.originator),
  );
  const broken = new Set(
    (snapshot.nodes ?? [])
      .filter((node) => node.brokenSince != null)
      .map((node) => node.originator),
  );
  return { local, l2Nodes, remote, broken };
}

// 严格只允许 GW—直连 L2 链路，并按无向节点对去重。同一 L2 即使在原始
// NHDP 数据中出现多条接口记录，图上也只画一条链路。
export function currentPhysicalEdges(snapshot) {
  const { local, l2Nodes, broken } = topologyRoles(snapshot);
  const seen = new Set();
  const edges = [];

  for (const link of snapshot.links ?? []) {
    if (link.status !== "symmetric" || !l2Nodes.has(link.originator)) continue;
    if (broken.has(link.originator)) continue;
    const key = pairKey(local, link.originator);
    if (!local || seen.has(key)) continue;
    seen.add(key);
    edges.push({
      from: local,
      to: link.originator,
      key,
      kind: "link",
      iface: link.iface,
      bindto: link.bindto,
      status: link.status,
    });
  }
  return edges;
}

// 严格只允许“直连 L2—远端 L3”链路。由此从结构上禁止 L2A—L2B 和
// GW—L3；所有路径按无向节点对去重，任意两个节点之间最多返回一条链路。
export function currentRemoteEdges(snapshot) {
  const { l2Nodes, remote, broken } = topologyRoles(snapshot);
  const seen = new Set();
  const edges = [];

  for (const path of snapshot.paths ?? []) {
    for (let i = 0; i + 1 < path.hops.length; i++) {
      const from = path.hops[i];
      const to = path.hops[i + 1];
      const key = pairKey(from, to);
      const allowed = (l2Nodes.has(from) && remote.has(to))
        || (l2Nodes.has(to) && remote.has(from));
      if (!allowed || seen.has(key)) continue;
      if (broken.has(from) || broken.has(to)) continue;
      seen.add(key);
      edges.push({
        from,
        to,
        key,
        kind: "route",
        iface: path.iface ?? null,
        bindto: null,
        hopsCount: path.hopsCount ?? null,
        status: "symmetric",
      });
    }
  }
  return edges;
}

// 图上默认以绿色绘制的实时链路：当前对称的 GW—L2 物理链路，加上
// 当前路由推导出的 L2—远端节点链路。按无向节点对去重，保证统计值与
// 拓扑图实际绘制的绿色线条一一对应。
export function currentGreenEdges(snapshot) {
  const seen = new Set();
  const edges = [];
  for (const edge of [...currentPhysicalEdges(snapshot), ...currentRemoteEdges(snapshot)]) {
    if (seen.has(edge.key)) continue;
    seen.add(edge.key);
    edges.push(edge);
  }
  return edges;
}
