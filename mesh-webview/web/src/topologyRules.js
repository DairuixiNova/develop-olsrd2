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

// 只返回后端已确认稳定的远端路径边。本机到直连节点的物理边由 links 单独绘制。
// 任一端已断开时不绘制，避免红色节点仍带绿色正常连线。
export function stableRemoteEdges(snapshot) {
  const local = snapshot.local?.originator ?? "";
  const nodeIds = new Set((snapshot.nodes ?? []).map((node) => node.originator));
  const broken = new Set(
    (snapshot.nodes ?? [])
      .filter((node) => node.brokenSince != null)
      .map((node) => node.originator),
  );
  const seen = new Set();
  const edges = [];

  for (const path of snapshot.paths ?? []) {
    for (let i = 0; i + 1 < path.hops.length; i++) {
      const from = path.hops[i];
      const to = path.hops[i + 1];
      const key = pairKey(from, to);
      if (from === local || to === local || seen.has(key)) continue;
      if (!nodeIds.has(from) || !nodeIds.has(to)) continue;
      if (broken.has(from) || broken.has(to)) continue;
      seen.add(key);
      edges.push({ from, to, key });
    }
  }
  return edges;
}
