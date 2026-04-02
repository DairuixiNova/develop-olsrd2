import type { FastifyInstance, FastifyRequest } from "fastify";
import type { BackendStats } from "../types.js";
import type { NormalizedEvent } from "../types.js";
import { EventStore } from "../services/stateStore.js";

export interface HttpDeps {
  store: EventStore;
  stats: BackendStats;
  startedAt: number;
}

//20260401新增：根据现场平均21秒收包周期设置告警阈值，避免固定15秒误报
const EXPECTED_STREAM_INTERVAL_SEC = 21;
const INACTIVE_WARN_FACTOR = 2;
const INACTIVE_ERROR_FACTOR = 5;
const NO_PACKET_WARN_FACTOR = 3;

function csvEscape(value: unknown): string {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

function buildHistoryCsv(events: NormalizedEvent[]): string {
  const header = [
    "recvTs",
    "source",
    "functionCode",
    "root",
    "node",
    "sensorId",
    "sensorIdChar",
    "temp",
    "humi",
    "light",
    "rawText",
    "payloadHex",
    "declaredPayloadLen",
    "payloadLen",
    "tailValid"
  ];

  const lines = [header.join(",")];
  for (const event of events) {
    const metrics = event.metrics ?? {};
    const row = [
      csvEscape(event.recvTs),
      csvEscape(event.source),
      csvEscape(event.functionCode),
      csvEscape(event.root),
      csvEscape(event.node),
      csvEscape(event.sensorId),
      csvEscape(event.sensorIdChar),
      csvEscape(metrics.temp),
      csvEscape(metrics.humi),
      csvEscape(metrics.light),
      csvEscape(event.rawText),
      csvEscape(event.payloadHex),
      csvEscape(event.declaredPayloadLen),
      csvEscape(event.payloadLen),
      csvEscape(event.tailValid)
    ];
    lines.push(row.join(","));
  }

  return `${lines.join("\n")}\n`;
}

export async function registerHttpRoutes(app: FastifyInstance, deps: HttpDeps): Promise<void> {

  //20260401新增：清空历史事件缓存API（同时重置统计KPI）
  app.post("/clear-history", async () => {
    deps.store.clear();
    //20260401新增：清空缓存后同步重置累计统计，避免前端KPI残留旧值
    deps.stats.udpPackets = 0;
    deps.stats.frameParseErrors = 0;
    deps.stats.jsonPayloads = 0;
    deps.stats.legacyPayloads = 0;
    deps.stats.unknownPayloads = 0;
    deps.stats.lastPacketAt = 0;

    return {
      ok: true,
      metrics: {
        ...deps.stats,
        wsClients: (app as FastifyInstance & { wsClientCount?: () => number }).wsClientCount?.() ?? 0,
        cachedEvents: deps.store.size()
      }
    };
  });
  app.get("/health", async () => {
    return {
      ok: true,
      uptimeSec: Math.floor((Date.now() - deps.startedAt) / 1000),
      now: Date.now()
    };
  });

  app.get("/metrics", async () => {
    return {
      ...deps.stats,
      wsClients: (app as FastifyInstance & { wsClientCount?: () => number }).wsClientCount?.() ?? 0,
      cachedEvents: deps.store.size()
    };
  });

  app.get("/health/detail", async () => {
    const now = Date.now();
    const uptimeSec = Math.floor((now - deps.startedAt) / 1000);
    const packetAgeSec = deps.stats.lastPacketAt > 0 ? Math.floor((now - deps.stats.lastPacketAt) / 1000) : -1;
    const errorRate = deps.stats.udpPackets > 0 ? deps.stats.frameParseErrors / deps.stats.udpPackets : 0;
    const inactiveWarnSec = EXPECTED_STREAM_INTERVAL_SEC * INACTIVE_WARN_FACTOR;
    const inactiveErrorSec = EXPECTED_STREAM_INTERVAL_SEC * INACTIVE_ERROR_FACTOR;
    const noPacketWarnSec = EXPECTED_STREAM_INTERVAL_SEC * NO_PACKET_WARN_FACTOR;

    const alerts: string[] = [];
    let level: "ok" | "warn" | "error" = "ok";

    if (packetAgeSec >= 0 && packetAgeSec > inactiveErrorSec) {
      level = "error";
      alerts.push(`udp stream inactive for ${packetAgeSec}s`);
    } else if (packetAgeSec >= 0 && packetAgeSec > inactiveWarnSec) {
      level = "warn";
      alerts.push(`udp stream inactive for ${packetAgeSec}s`);
    }

    if (errorRate > 0.15) {
      level = "error";
      alerts.push(`parse error rate high (${(errorRate * 100).toFixed(1)}%)`);
    }

    if (deps.stats.udpPackets === 0 && uptimeSec > noPacketWarnSec) {
      if (level === "ok") {
        level = "warn";
      }
      alerts.push("no udp packets received yet");
    }

    return {
      ok: level !== "error",
      level,
      uptimeSec,
      packetAgeSec,
      errorRate,
      alerts
    };
  });

  app.get("/snapshot", async () => {
    return {
      events: deps.store.snapshot(100)
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/history", async (request: FastifyRequest<{ Querystring: { limit?: string } }>) => {
    const limitRaw = Number(request.query.limit ?? 500);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 500;
    return {
      events: deps.store.snapshot(limit)
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/history.csv", async (request: FastifyRequest<{ Querystring: { limit?: string } }>, reply) => {
    const limitRaw = Number(request.query.limit ?? 2000);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 2000;
    const events = deps.store.snapshot(limit);
    const csv = buildHistoryCsv(events);

    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename=history-${Date.now()}.csv`);
    return reply.send(csv);
  });
}
