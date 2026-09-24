import test from "node:test";
import assert from "node:assert/strict";

import { mergeKnownNodes } from "../src/snapshot.js";
import {
  currentGreenEdges,
  currentPhysicalEdges,
  currentRemoteEdges,
  pairKey,
  sortDirectNodes,
} from "../../web/src/topologyRules.js";

const GW = "192.168.10.1";
const L2A = "10.0.0.1";
const L2B = "10.0.1.1";
const L3 = "10.0.2.1";

function rawSnapshot(generatedAt, { routeVia = L2A, routePresent = true, l2aUp = true, l2bUp = true } = {}) {
  const links = [];
  if (l2aUp) links.push({ originator: L2A, status: "symmetric", iface: "eth0", mac: "12:00:66:7c:09:a3" });
  if (l2bUp) links.push({ originator: L2B, status: "symmetric", iface: "eth0", mac: "12:00:2d:33:9f:2f" });
  return {
    generated_at: generatedAt,
    local: { originator: GW, name: "GW" },
    nodes: [
      { originator: GW, name: "GW", is_local: true, direct: false },
      { originator: L2A, name: "L2A", is_local: false, direct: true },
      { originator: L2B, name: "L2B", is_local: false, direct: true },
      { originator: L3, name: "L3", is_local: false, direct: false },
    ],
    links,
    tunnels: [],
    edges: [],
    routes: routePresent
      ? [{ dst: L3, lasthop: routeVia, iface: routeVia === L2A ? "tgre-a" : "tgre-b", hops: 2 }]
      : [],
    paths: [],
    source: { available: true, via: "http" },
  };
}

function view(snapshot) {
  const l3 = snapshot.nodes.find((node) => node.originator === L3);
  return {
    l3Color: l3?.brokenSince == null ? "green" : "red",
    routeEdges: currentRemoteEdges(snapshot).map((edge) => edge.key),
    pathVia: snapshot.paths[0]?.lasthop ?? null,
  };
}

test("每轮采样立即反映 L3 断开、恢复和下一跳变化", () => {
  const known = new Map();
  const frames = [];
  const push = (snapshot) => {
    mergeKnownNodes(snapshot, known);
    frames.push(view(snapshot));
  };

  push(rawSnapshot(100));
  push(rawSnapshot(102, { routePresent: false }));
  push(rawSnapshot(104, { routeVia: L2B }));
  push(rawSnapshot(106, { routePresent: false }));
  push(rawSnapshot(108, { routeVia: L2A }));

  assert.deepEqual(frames, [
    { l3Color: "green", routeEdges: [pairKey(L2A, L3)], pathVia: L2A },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "green", routeEdges: [pairKey(L2B, L3)], pathVia: L2B },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "green", routeEdges: [pairKey(L2A, L3)], pathVia: L2A },
  ]);
});

test("仅断开 L2A 时，L2A 与 L3 都按当轮真实状态变化", () => {
  const known = new Map();
  const noRoute = rawSnapshot(202, { l2aUp: false, routePresent: false });
  mergeKnownNodes(rawSnapshot(200), known);
  mergeKnownNodes(noRoute, known);
  assert.equal(noRoute.nodes.find((node) => node.originator === L2A).reachable, false);
  assert.equal(noRoute.nodes.find((node) => node.originator === L3).reachable, false);
  assert.deepEqual(currentRemoteEdges(noRoute), []);

  const viaL2B = rawSnapshot(204, { l2aUp: false, routeVia: L2B });
  mergeKnownNodes(viaL2B, known);
  assert.equal(viaL2B.nodes.find((node) => node.originator === L3).reachable, true);
  assert.deepEqual(currentRemoteEdges(viaL2B).map((edge) => edge.key), [pairKey(L2B, L3)]);
});

test("节点输入顺序变化时 L2A 始终在左、L2B 始终在右", () => {
  const l2a = { originator: L2A, mac: "12:00:66:7c:09:a3" };
  const l2b = { originator: L2B, mac: "12:00:2d:33:9f:2f" };
  assert.deepEqual(sortDirectNodes([l2b, l2a]).map((node) => node.originator), [L2A, L2B]);
  assert.deepEqual(sortDirectNodes([l2a, l2b]).map((node) => node.originator), [L2A, L2B]);
});

test("严格禁止 L2A—L2B 与 GW—L3，并对重复远端路径去重", () => {
  const snapshot = rawSnapshot(300);
  snapshot.paths = [
    { hops: [GW, L2A, L3] },
    { hops: [GW, L2A, L3] },
    { hops: [GW, L2A, L2B] },
    { hops: [GW, L3] },
  ];

  const edges = currentRemoteEdges(snapshot);
  assert.deepEqual(edges.map((edge) => edge.key), [pairKey(L2A, L3)]);
  assert.equal(edges.some((edge) => edge.key === pairKey(L2A, L2B)), false);
  assert.equal(edges.some((edge) => edge.key === pairKey(GW, L3)), false);
});

test("重复物理记录只生成一条 GW—L2 链路", () => {
  const snapshot = rawSnapshot(400);
  snapshot.links.push(
    { originator: L2A, status: "symmetric", iface: "eth9", mac: "12:00:66:7c:09:a3" },
    { originator: L2B, status: "symmetric", iface: "eth8", mac: "12:00:2d:33:9f:2f" },
    { originator: L3, status: "symmetric", iface: "eth7", mac: "12:00:ff:90:d1:8f" },
  );
  snapshot.nodes.find((node) => node.originator === L3).direct = true;
  const edges = currentPhysicalEdges(snapshot);
  assert.deepEqual(edges.map((edge) => edge.key).sort(), [pairKey(GW, L2A), pairKey(GW, L2B)].sort());
  assert.equal(new Set(edges.map((edge) => edge.key)).size, edges.length);
  assert.equal(edges.some((edge) => edge.key === pairKey(GW, L3)), false);
});

test("完整拓扑中任意两个节点之间最多一条链路", () => {
  const snapshot = rawSnapshot(500);
  mergeKnownNodes(snapshot, new Map());
  snapshot.links.push({ originator: L2A, status: "symmetric", iface: "eth9", mac: "12:00:66:7c:09:a3" });
  snapshot.paths.push({ ...snapshot.paths[0] });

  const keys = [
    ...currentPhysicalEdges(snapshot).map((edge) => edge.key),
    ...currentRemoteEdges(snapshot).map((edge) => edge.key),
  ];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.includes(pairKey(L2A, L2B)), false);
  assert.equal(keys.includes(pairKey(GW, L3)), false);
});

test("链路统计只计算拓扑图当前绘制的绿色链路", () => {
  const snapshot = rawSnapshot(600, { routeVia: L2A });
  mergeKnownNodes(snapshot, new Map());
  snapshot.links.push(
    { originator: L2A, status: "symmetric", iface: "tgre-a", mac: "12:00:66:7c:09:a3" },
    { originator: L2B, status: "heard", iface: "tgre-b", mac: "12:00:2d:33:9f:2f" },
    { originator: L3, status: "symmetric", iface: "tgre-l3", mac: "12:00:ff:90:d1:8f" },
  );

  const green = currentGreenEdges(snapshot);
  assert.deepEqual(green.map((edge) => edge.key), [
    pairKey(GW, L2A),
    pairKey(GW, L2B),
    pairKey(L2A, L3),
  ]);
  assert.equal(green.length, 3);
  assert.deepEqual(green.map(({ from, to, kind, status }) => ({ from, to, kind, status })), [
    { from: GW, to: L2A, kind: "link", status: "symmetric" },
    { from: GW, to: L2B, kind: "link", status: "symmetric" },
    { from: L2A, to: L3, kind: "route", status: "symmetric" },
  ]);
});
