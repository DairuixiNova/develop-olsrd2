import test from "node:test";
import assert from "node:assert/strict";

import { buildSnapshot, hostRouteOriginator, mergeKnownNodes } from "../src/snapshot.js";

function nodeBy(snapshot, originator) {
  return snapshot.nodes.find((node) => node.originator === originator);
}

function snapshotAt(generatedAt, overrides = {}) {
  return {
    generated_at: generatedAt,
    local: { originator: "10.0.0.1", name: "GW" },
    nodes: [
      { originator: "10.0.0.1", name: "GW", is_local: true, direct: false },
      { originator: "10.0.0.2", name: "L2A", is_local: false, direct: true },
      { originator: "10.0.0.3", name: "L2B", is_local: false, direct: true },
      { originator: "10.0.0.4", name: "L3", is_local: false, direct: false },
    ],
    links: [
      { originator: "10.0.0.2", status: "symmetric", iface: "eth0", mac: "12:00:66:7c:09:a3" },
      { originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" },
    ],
    tunnels: [],
    edges: [
      { from: "10.0.0.2", to: "10.0.0.4" },
      { from: "10.0.0.3", to: "10.0.0.4" },
    ],
    routes: [
      { dst: "10.0.0.4", lasthop: "10.0.0.2", iface: "tgre0" },
    ],
    paths: [],
    source: { available: true, via: "http" },
    ...overrides,
  };
}

test("真机裸 IPv4 主机路由与 /32 路由均能识别，网段路由不会误当节点", () => {
  assert.equal(hostRouteOriginator("10.0.2.1"), "10.0.2.1");
  assert.equal(hostRouteOriginator("10.0.2.1/32"), "10.0.2.1");
  assert.equal(hostRouteOriginator("10.0.2.0/24"), "");
  assert.equal(hostRouteOriginator("not-an-ip"), "");
});

test("稳定上联仍健康时，远端路由连续两轮撤销即标记断开", () => {
  const known = new Map();
  const healthy = snapshotAt(100);
  mergeKnownNodes(healthy, known);
  assert.equal(nodeBy(healthy, "10.0.0.4").brokenSince, null);
  assert.equal(nodeBy(healthy, "10.0.0.4").reachable, true);

  const firstMissing = snapshotAt(200, { routes: [] });
  mergeKnownNodes(firstMissing, known);
  assert.equal(nodeBy(firstMissing, "10.0.0.4").brokenSince, null);
  assert.equal(nodeBy(firstMissing, "10.0.0.4").reachable, true);
  assert.deepEqual(firstMissing.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const secondMissing = snapshotAt(210, { routes: [] });
  mergeKnownNodes(secondMissing, known);
  assert.equal(nodeBy(secondMissing, "10.0.0.4").brokenSince, 210);
  assert.equal(nodeBy(secondMissing, "10.0.0.4").reachable, false);
  assert.deepEqual(secondMissing.paths, []);

  const recovering = snapshotAt(300);
  mergeKnownNodes(recovering, known);
  assert.equal(nodeBy(recovering, "10.0.0.4").brokenSince, 210);
  assert.equal(nodeBy(recovering, "10.0.0.4").reachable, false);

  const secondRecovery = snapshotAt(310);
  mergeKnownNodes(secondRecovery, known);
  assert.equal(nodeBy(secondRecovery, "10.0.0.4").brokenSince, null);
  assert.equal(nodeBy(secondRecovery, "10.0.0.4").reachable, true);
});

test("L2A 直连断开但 L3 已经由 L2B 绕行时只告警 L2A", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const failover = snapshotAt(200, {
    links: [
      { originator: "10.0.0.2", status: "lost", iface: "eth0" },
      { originator: "10.0.0.3", status: "symmetric", iface: "eth1" },
    ],
    routes: [
      { dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1" },
    ],
  });
  mergeKnownNodes(failover, known);

  assert.equal(nodeBy(failover, "10.0.0.2").brokenSince, 200);
  assert.equal(nodeBy(failover, "10.0.0.3").brokenSince, null);
  assert.equal(nodeBy(failover, "10.0.0.4").brokenSince, null);
  assert.equal(nodeBy(failover, "10.0.0.4").reachable, true);
});

test("远端节点从当前拓扑消失后仍保留名称和首次断开时间", () => {
  const known = new Map();
  const healthy = snapshotAt(100);
  mergeKnownNodes(healthy, known);

  const lost = snapshotAt(200, {
    nodes: [
      { originator: "10.0.0.1", name: "GW", is_local: true, direct: false },
      { originator: "10.0.0.2", name: "L2A", is_local: false, direct: true },
      { originator: "10.0.0.3", name: "L2B", is_local: false, direct: true },
    ],
    edges: [],
    routes: [],
  });
  mergeKnownNodes(lost, known);
  assert.deepEqual(
    {
      name: nodeBy(lost, "10.0.0.4").name,
      present: nodeBy(lost, "10.0.0.4").present,
      brokenSince: nodeBy(lost, "10.0.0.4").brokenSince,
    },
    { name: "L3", present: false, brokenSince: null },
  );

  const missingAgain = (generatedAt) => snapshotAt(generatedAt, {
    nodes: lost.nodes.filter((node) => node.originator !== "10.0.0.4"),
    edges: [],
    routes: [],
  });
  mergeKnownNodes(missingAgain(220), known);
  mergeKnownNodes(missingAgain(230), known);
  const stillLost = missingAgain(250);
  mergeKnownNodes(stillLost, known);
  assert.equal(nodeBy(stillLost, "10.0.0.4").brokenSince, 220);
});

test("node/edge 查询短暂失败时，已知 L3 依靠裸 IPv4 主机路由保持可达", async () => {
  const known = new Map();
  const initial = snapshotAt(100);
  mergeKnownNodes(initial, known);

  const snap = await buildSnapshot({
    nhdp: {
      link: [{
        if: "eth0",
        link_bindto: "172.16.0.2",
        link_status: "symmetric",
        neighbor_originator: "10.0.0.2",
      }],
    },
    route: {
      route: [{
        route_dst: "10.0.0.4",
        route_if: "tgre0",
        route_lasthop: "10.0.0.2",
        domain_path_hops: "2",
      }],
    },
    originator: { originator: [{ originator: "10.0.0.1" }] },
    node: {},
    edge: {},
    via: "http",
  });

  // 路由表包含的普通接口地址不能自动变成拓扑节点；L3 则由 knownNodes 记忆保留。
  assert.equal(nodeBy(snap, "10.0.0.4"), undefined);
  assert.equal(snap.detectorVersion, "route-aware-v3.8-preferred-path-hysteresis");

  mergeKnownNodes(snap, known);
  assert.equal(nodeBy(snap, "10.0.0.4").brokenSince, null);
  assert.equal(nodeBy(snap, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(snap, "10.0.0.4").present, false);
});

test("symmetric 隧道也可维持直连节点健康", () => {
  const known = new Map();
  const snap = snapshotAt(100, {
    links: [],
    tunnels: [{ originator: "10.0.0.2", status: "symmetric", name: "tgre0" }],
  });
  mergeKnownNodes(snap, known);
  assert.equal(nodeBy(snap, "10.0.0.2").brokenSince, null);
  assert.equal(nodeBy(snap, "10.0.0.2").reachable, true);
});

test("L3 经备用下一跳恢复时连续两轮即可恢复", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  mergeKnownNodes(snapshotAt(170, { routes: [] }), known);
  mergeKnownNodes(snapshotAt(180, { routes: [] }), known);
  mergeKnownNodes(snapshotAt(190, { routes: [] }), known);
  const lost = snapshotAt(200, { routes: [] });
  mergeKnownNodes(lost, known);
  assert.equal(nodeBy(lost, "10.0.0.4").reachable, false);
  assert.deepEqual(lost.paths, []);

  const firstRecovery = snapshotAt(210, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(firstRecovery, known);
  assert.equal(nodeBy(firstRecovery, "10.0.0.4").reachable, false);
  assert.equal(nodeBy(firstRecovery, "10.0.0.4").brokenSince, 180);
  assert.deepEqual(firstRecovery.paths, []);

  const secondRecovery = snapshotAt(220, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(secondRecovery, known);
  assert.equal(nodeBy(secondRecovery, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(secondRecovery, "10.0.0.4").brokenSince, null);
  assert.deepEqual(secondRecovery.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("恢复候选从 L2B 变为首选 L2A 时重新计数，并在两轮后快速恢复", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);
  mergeKnownNodes(snapshotAt(170, { routes: [] }), known);
  mergeKnownNodes(snapshotAt(180, { routes: [] }), known);
  mergeKnownNodes(snapshotAt(190, { routes: [] }), known);
  mergeKnownNodes(snapshotAt(200, { routes: [] }), known);

  const transientL2B = snapshotAt(210, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(transientL2B, known);
  assert.equal(nodeBy(transientL2B, "10.0.0.4").reachable, false);
  assert.deepEqual(transientL2B.paths, []);

  const firstL2A = snapshotAt(220, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.2", iface: "tgre0", hops: 2 }],
  });
  mergeKnownNodes(firstL2A, known);
  assert.equal(nodeBy(firstL2A, "10.0.0.4").reachable, false);
  assert.deepEqual(firstL2A.paths, []);

  const secondL2A = snapshotAt(230, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.2", iface: "tgre0", hops: 2 }],
  });
  mergeKnownNodes(secondL2A, known);
  assert.equal(nodeBy(secondL2A, "10.0.0.4").reachable, true);
  assert.deepEqual(secondL2A.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);
});

test("首选 L2A 健康时切向 L2B 需连续三轮，确认前沿用稳定路径", () => {
  const known = new Map();
  const initial = snapshotAt(100);
  mergeKnownNodes(initial, known);
  assert.deepEqual(initial.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const firstL2B = snapshotAt(110, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(firstL2B, known);
  assert.equal(nodeBy(firstL2B, "10.0.0.4").reachable, true);
  assert.deepEqual(firstL2B.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const secondL2B = snapshotAt(120, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(secondL2B, known);
  assert.deepEqual(secondL2B.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const thirdL2B = snapshotAt(130, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(thirdL2B, known);
  assert.deepEqual(thirdL2B.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("首选 L2A 恢复后只短暂出现两轮 L2B 时保持 L2A 路径", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  mergeKnownNodes(snapshotAt(110, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  }), known);
  const secondL2B = snapshotAt(120, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(secondL2B, known);
  assert.deepEqual(secondL2B.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const preferredAgain = snapshotAt(130);
  mergeKnownNodes(preferredAgain, known);
  assert.equal(nodeBy(preferredAgain, "10.0.0.4").reachable, true);
  assert.deepEqual(preferredAgain.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);
});

test("首选 L2A 已断开时仍在两轮后切换到 L2B", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const l2aDown = [{ originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" }];
  mergeKnownNodes(snapshotAt(110, {
    links: l2aDown,
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  }), known);
  const secondL2B = snapshotAt(120, {
    links: l2aDown,
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(secondL2B, known);
  assert.deepEqual(secondL2B.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("首选邻接仍健康时，路由空窗后切到备路径需三轮且 L3 不变红", () => {
  const known = new Map();
  const initial = snapshotAt(100);
  mergeKnownNodes(initial, known);

  const routeGap = snapshotAt(110, { routes: [] });
  mergeKnownNodes(routeGap, known);
  assert.equal(nodeBy(routeGap, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(routeGap, "10.0.0.4").brokenSince, null);
  assert.deepEqual(routeGap.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const firstBackup = snapshotAt(120, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(firstBackup, known);
  assert.equal(nodeBy(firstBackup, "10.0.0.4").reachable, true);
  assert.deepEqual(firstBackup.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const secondBackup = snapshotAt(130, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(secondBackup, known);
  assert.equal(nodeBy(secondBackup, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(secondBackup, "10.0.0.4").brokenSince, null);
  assert.deepEqual(secondBackup.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const thirdBackup = snapshotAt(140, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(thirdBackup, known);
  assert.equal(nodeBy(thirdBackup, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(thirdBackup, "10.0.0.4").brokenSince, null);
  assert.deepEqual(thirdBackup.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("直连节点的物理 MAC 会写入并在链路消失后保留", () => {
  const known = new Map();
  const initial = snapshotAt(100);
  mergeKnownNodes(initial, known);
  assert.equal(nodeBy(initial, "10.0.0.2").mac, "12:00:66:7c:09:a3");
  assert.equal(nodeBy(initial, "10.0.0.3").mac, "12:00:2d:33:9f:2f");

  const missingL2A = snapshotAt(110, {
    links: [{ originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" }],
  });
  mergeKnownNodes(missingL2A, known);
  assert.equal(nodeBy(missingL2A, "10.0.0.2").mac, "12:00:66:7c:09:a3");
});
