import test from "node:test";
import assert from "node:assert/strict";

import { mergeKnownNodes } from "../src/snapshot.js";
import { sortDirectNodes, stableRemoteEdges } from "../../web/src/topologyRules.js";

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
    edges: [], // 故意不提供 TC 边，验证稳定路径本身足以同步绘制连线
    routes: routePresent
      ? [{ dst: L3, lasthop: routeVia, iface: routeVia === L2A ? "tgre-a" : "tgre-b", hops: 2 }]
      : [],
    paths: [],
    source: { available: true, via: "http" },
  };
}

function view(snapshot) {
  const l3 = snapshot.nodes.find((node) => node.originator === L3);
  const routeEdges = stableRemoteEdges(snapshot).map((edge) => edge.key);
  return {
    l3Color: l3?.brokenSince == null ? "green" : "red",
    routeEdges,
    pathVia: snapshot.paths[0]?.lasthop ?? null,
  };
}

test("模拟 L3 断开与恢复：图标和远端连线始终在同一采样帧变化", () => {
  const known = new Map();
  const frames = [];
  const push = (snapshot) => {
    mergeKnownNodes(snapshot, known);
    frames.push(view(snapshot));
  };

  push(rawSnapshot(100));
  push(rawSnapshot(102, { routePresent: false }));
  push(rawSnapshot(104, { routePresent: false }));
  push(rawSnapshot(106, { routePresent: false }));
  push(rawSnapshot(108, { routePresent: false }));
  push(rawSnapshot(110));
  push(rawSnapshot(112));
  push(rawSnapshot(114));
  push(rawSnapshot(116));

  assert.deepEqual(frames, [
    { l3Color: "green", routeEdges: [`${L2A}|${L3}`], pathVia: L2A },
    { l3Color: "green", routeEdges: [`${L2A}|${L3}`], pathVia: L2A },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "red", routeEdges: [], pathVia: null },
    { l3Color: "green", routeEdges: [`${L2A}|${L3}`], pathVia: L2A },
    { l3Color: "green", routeEdges: [`${L2A}|${L3}`], pathVia: L2A },
    { l3Color: "green", routeEdges: [`${L2A}|${L3}`], pathVia: L2A },
  ]);
});

test("模拟仅断开 L2A：L3 不变红，稳定路径确认后切到 L2B", () => {
  const known = new Map();
  const frames = [];
  const push = (snapshot) => {
    mergeKnownNodes(snapshot, known);
    frames.push(view(snapshot));
  };

  push(rawSnapshot(200));
  push(rawSnapshot(202, { l2aUp: false, routePresent: false }));
  push(rawSnapshot(204, { l2aUp: false, routePresent: false }));
  push(rawSnapshot(206, { l2aUp: false, routePresent: false }));
  push(rawSnapshot(208, { l2aUp: false, routeVia: L2B }));
  push(rawSnapshot(210, { l2aUp: false, routeVia: L2B }));

  assert.deepEqual(frames.map((frame) => frame.l3Color), ["green", "green", "green", "green", "green", "green"]);
  assert.deepEqual(frames.map((frame) => frame.pathVia), [L2A, L2A, L2A, L2A, L2A, L2B]);
  // L2A 已红时旧路径不会继续画绿线；L2B 连续两轮确认后再显示新线。
  assert.deepEqual(frames.map((frame) => frame.routeEdges), [
    [`${L2A}|${L3}`],
    [],
    [],
    [],
    [],
    [`${L2B}|${L3}`],
  ]);
});

test("模拟节点输入顺序反复变化：L2A 始终在左，L2B 始终在右", () => {
  const l2a = { originator: L2A, mac: "12:00:66:7c:09:a3" };
  const l2b = { originator: L2B, mac: "12:00:2d:33:9f:2f" };

  assert.deepEqual(sortDirectNodes([l2b, l2a]).map((node) => node.originator), [L2A, L2B]);
  assert.deepEqual(sortDirectNodes([l2a, l2b]).map((node) => node.originator), [L2A, L2B]);
});

test("模拟 L3 恢复时先出现 L2B、再回到 L2A：两轮恢复且切换过程不再闪红", () => {
  const known = new Map();
  const frames = [];
  const push = (snapshot) => {
    mergeKnownNodes(snapshot, known);
    frames.push(view(snapshot));
  };

  push(rawSnapshot(300));
  push(rawSnapshot(302, { routePresent: false }));
  push(rawSnapshot(304, { routePresent: false }));
  push(rawSnapshot(306, { routePresent: false }));
  push(rawSnapshot(308, { routePresent: false }));

  // L2B 连续两轮后快速恢复；随后一次路由空窗由普通防抖吸收。
  push(rawSnapshot(310, { routeVia: L2B }));
  push(rawSnapshot(312, { routeVia: L2B }));
  push(rawSnapshot(314, { routePresent: false }));

  // 最终首选 L2A 连续两轮稳定后一次性恢复图标和连线。
  push(rawSnapshot(316, { routeVia: L2A }));
  push(rawSnapshot(318, { routeVia: L2A }));

  const recoveryFrames = frames.slice(5);
  assert.deepEqual(recoveryFrames.map((frame) => frame.l3Color), [
    "red", "green", "green", "green", "green",
  ]);
  assert.deepEqual(recoveryFrames.map((frame) => frame.pathVia), [
    null, L2B, L2B, L2B, L2A,
  ]);
  assert.deepEqual(recoveryFrames.at(-1), {
    l3Color: "green",
    routeEdges: [`${L2A}|${L3}`],
    pathVia: L2A,
  });
});

test("模拟恢复后 L2A 路径短暂摆到 L2B：两轮临时备路径不会显示", () => {
  const known = new Map();
  const frames = [];
  const push = (snapshot) => {
    mergeKnownNodes(snapshot, known);
    frames.push(view(snapshot));
  };

  push(rawSnapshot(400));
  push(rawSnapshot(402, { routeVia: L2B }));
  push(rawSnapshot(404, { routeVia: L2B }));
  push(rawSnapshot(406, { routeVia: L2A }));

  assert.deepEqual(frames.map((frame) => frame.l3Color), ["green", "green", "green", "green"]);
  assert.deepEqual(frames.map((frame) => frame.pathVia), [L2A, L2A, L2A, L2A]);
  assert.deepEqual(frames.map((frame) => frame.routeEdges), [
    [`${L2A}|${L3}`],
    [`${L2A}|${L3}`],
    [`${L2A}|${L3}`],
    [`${L2A}|${L3}`],
  ]);
});
