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
    edges: [],
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.2", iface: "tgre0", hops: 2 }],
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

test("远端路由消失与恢复均在当轮采样立即发布", () => {
  const known = new Map();
  const healthy = snapshotAt(100);
  mergeKnownNodes(healthy, known);
  assert.equal(nodeBy(healthy, "10.0.0.4").reachable, true);
  assert.deepEqual(healthy.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);

  const missing = snapshotAt(102, { routes: [] });
  mergeKnownNodes(missing, known);
  assert.equal(nodeBy(missing, "10.0.0.4").reachable, false);
  assert.equal(nodeBy(missing, "10.0.0.4").brokenSince, 102);
  assert.deepEqual(missing.paths, []);

  const recovered = snapshotAt(104);
  mergeKnownNodes(recovered, known);
  assert.equal(nodeBy(recovered, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(recovered, "10.0.0.4").brokenSince, null);
  assert.deepEqual(recovered.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);
});

test("远端下一跳变化在当轮采样立即切换", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const viaL2B = snapshotAt(102, {
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(viaL2B, known);
  assert.equal(nodeBy(viaL2B, "10.0.0.4").reachable, true);
  assert.deepEqual(viaL2B.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("L2A 直连状态与 L3 当前路由彼此独立且立即反映", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const failover = snapshotAt(102, {
    links: [{ originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" }],
    routes: [{ dst: "10.0.0.4", lasthop: "10.0.0.3", iface: "tgre1", hops: 2 }],
  });
  mergeKnownNodes(failover, known);

  assert.equal(nodeBy(failover, "10.0.0.2").reachable, false);
  assert.equal(nodeBy(failover, "10.0.0.2").brokenSince, 102);
  assert.equal(nodeBy(failover, "10.0.0.3").reachable, true);
  assert.equal(nodeBy(failover, "10.0.0.4").reachable, true);
  assert.deepEqual(failover.paths[0].hops, ["10.0.0.1", "10.0.0.3", "10.0.0.4"]);
});

test("远端节点从当前拓扑消失后保留名称并在当轮标记断开", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const lost = snapshotAt(200, {
    nodes: [
      { originator: "10.0.0.1", name: "GW", is_local: true, direct: false },
      { originator: "10.0.0.2", name: "L2A", is_local: false, direct: true },
      { originator: "10.0.0.3", name: "L2B", is_local: false, direct: true },
    ],
    routes: [],
  });
  mergeKnownNodes(lost, known);

  assert.deepEqual(
    {
      name: nodeBy(lost, "10.0.0.4").name,
      present: nodeBy(lost, "10.0.0.4").present,
      reachable: nodeBy(lost, "10.0.0.4").reachable,
      brokenSince: nodeBy(lost, "10.0.0.4").brokenSince,
    },
    { name: "L3", present: false, reachable: false, brokenSince: 200 },
  );
});

test("node/edge 查询缺失时，当前主机路由仍可维持已知 L3 可达", async () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);

  const snap = await buildSnapshot({
    nhdp: { link: [] },
    route: { route: [{
      route_dst: "10.0.0.4",
      route_if: "tgre0",
      route_lasthop: "10.0.0.2",
      domain_path_hops: "2",
    }] },
    originator: { originator: [{ originator: "10.0.0.1" }] },
    node: {},
    edge: {},
    via: "http",
  });

  assert.equal(snap.detectorVersion, "route-aware-v4.1-live-1s");
  mergeKnownNodes(snap, known);
  assert.equal(nodeBy(snap, "10.0.0.4").reachable, true);
  assert.equal(nodeBy(snap, "10.0.0.4").present, false);
  assert.deepEqual(snap.paths[0].hops, ["10.0.0.1", "10.0.0.2", "10.0.0.4"]);
});

test("symmetric 隧道可维持已知直连节点健康", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);
  const snap = snapshotAt(102, {
    links: [{ originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" }],
    tunnels: [{ originator: "10.0.0.2", status: "symmetric", name: "tgre0" }],
  });
  mergeKnownNodes(snap, known);
  assert.equal(nodeBy(snap, "10.0.0.2").reachable, true);
});

test("直连节点物理 MAC 在链路消失后继续保留", () => {
  const known = new Map();
  mergeKnownNodes(snapshotAt(100), known);
  const missingL2A = snapshotAt(102, {
    links: [{ originator: "10.0.0.3", status: "symmetric", iface: "eth1", mac: "12:00:2d:33:9f:2f" }],
  });
  mergeKnownNodes(missingL2A, known);
  assert.equal(nodeBy(missingL2A, "10.0.0.2").mac, "12:00:66:7c:09:a3");
});
