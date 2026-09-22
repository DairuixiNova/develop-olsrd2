import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MeshCollector, shouldRefreshTopology } from "../src/collector.js";
import { config } from "../src/config.js";
import { queryLiveWithCacheFallback } from "../src/olsrd2Client.js";

const isRouteList = (data) => Array.isArray(data?.route);

test("关键状态优先使用 OLSRd2 HTTP 实时响应而不是现有缓存", async (t) => {
  const originalFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(tmpdir(), "mesh-live-priority-"));
  const cacheFile = path.join(dir, "route.json");
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(cacheFile, JSON.stringify({ route: [{ route_lasthop: "10.0.1.1" }] }));
  globalThis.fetch = async () => new Response(JSON.stringify({
    route: [{ route_lasthop: "10.0.0.1" }],
  }), { status: 200 });

  const result = await queryLiveWithCacheFallback("olsrv2info json route", cacheFile, isRouteList);
  assert.equal(result.via, "http");
  assert.equal(result.data.route[0].route_lasthop, "10.0.0.1");
});

test("OLSRd2 HTTP 查询失败时回退到新鲜缓存", async (t) => {
  const originalFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(tmpdir(), "mesh-cache-fallback-"));
  const cacheFile = path.join(dir, "route.json");
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(cacheFile, JSON.stringify({ route: [{ route_lasthop: "10.0.1.1" }] }));
  globalThis.fetch = async () => { throw new Error("simulated HTTP failure"); };

  const result = await queryLiveWithCacheFallback("olsrv2info json route", cacheFile, isRouteList);
  assert.equal(result.via, "cache");
  assert.equal(result.data.route[0].route_lasthop, "10.0.1.1");
});

test("辅助拓扑数据按每四轮一次刷新", () => {
  const refreshed = [];
  for (let poll = 1; poll <= 12; poll += 1) {
    if (shouldRefreshTopology(poll, 4)) refreshed.push(poll);
  }
  assert.deepEqual(refreshed, [1, 5, 9]);
});

test("慢查询期间不会启动重叠采样", async (t) => {
  const oldInterval = config.pollIntervalMs;
  config.pollIntervalMs = 10;
  t.after(() => { config.pollIntervalMs = oldInterval; });

  const collector = new MeshCollector({ warn() {} });
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  collector.pollOnce = async () => {
    calls += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 35));
    active -= 1;
    return { generated_at: calls };
  };

  collector.start(() => {});
  await new Promise((resolve) => setTimeout(resolve, 85));
  collector.stop();
  await new Promise((resolve) => setTimeout(resolve, 45));

  assert.equal(maxActive, 1);
  assert.ok(calls >= 2);
});
