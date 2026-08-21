import type { FastifyInstance, FastifyRequest } from "fastify";
import type { BackendStats } from "../types.js";
import type { NormalizedEvent } from "../types.js";
import { EventStore } from "../services/stateStore.js";
import type { NarrowbandCacheStore } from "../services/cacheStore.js";
import type { MqttBridge } from "../services/mqttBridge.js";
import { config } from "../config.js";

export interface HttpDeps {
  store: EventStore;
  cacheStore: NarrowbandCacheStore;
  mqttBridge: MqttBridge;
  stats: BackendStats;
  startedAt: number;
}

//20260401新增：根据现场平均21秒收包周期设置告警阈值，避免固定15秒误报
const EXPECTED_STREAM_INTERVAL_SEC = 21;
const INACTIVE_WARN_FACTOR = 2;
const INACTIVE_ERROR_FACTOR = 5;
const NO_PACKET_WARN_FACTOR = 3;
const CAMERA_ID_PATTERN = /^\d{5}$/;
let cameraReqSeq = (Date.now() % 0xffff) || 1;

function nextCameraReqId(): string {
  cameraReqSeq = (cameraReqSeq % 0xffff) + 1;
  return String(cameraReqSeq);
}

function normalizeCameraReqId(input: unknown): string {
  const text = String(input ?? "").trim();
  if (/^\d+$/.test(text)) {
    const value = Number(text);
    if (Number.isInteger(value) && value >= 1 && value <= 0xffff) {
      return String(value);
    }
  }

  //20260410新增：camera协议不强制req_id，后端自动补齐内部流水以兼容命令状态展示
  return nextCameraReqId();
}

function isRootSelfEvent(event: NormalizedEvent): boolean {
  if (event.telemetryType === "camera") {
    return false;
  }

  const node = String(event.node ?? "").trim();
  const root = String(event.root ?? "").trim();
  return node.length > 0 && root.length > 0 && node === root;
}

function hasTelemetryMetrics(event: NormalizedEvent): boolean {
  return Number.isFinite(event.metrics?.temp)
    || Number.isFinite(event.metrics?.humi)
    || Number.isFinite(event.metrics?.light);
}

function isSensorTelemetryEvent(event: NormalizedEvent): boolean {
  if (event.telemetryType === "camera") {
    const region = String(event.region ?? "").trim();
    const cameraId = String(event.cameraId ?? "").trim();
    return event.source === "json" && hasTelemetryMetrics(event) && /^\d+$/.test(region) && CAMERA_ID_PATTERN.test(cameraId);
  }

  return event.source === "json" && hasTelemetryMetrics(event) && !isRootSelfEvent(event);
}

function isCameraTelemetryEvent(event: NormalizedEvent): boolean {
  return isSensorTelemetryEvent(event) && event.telemetryType === "camera";
}

function normalizeRegionQuery(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!text || text.toLowerCase() === "all") {
    return "";
  }
  if (!/^\d+$/.test(text)) {
    return null;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value <= 0) {
    return null;
  }
  return String(value);
}

function normalizeNodeQuery(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!text || text.toLowerCase() === "all") {
    return "";
  }

  const match = text.match(/^(\d{1,3})[._-](\d{1,3})$/);
  if (!match) {
    return null;
  }

  const left = Number(match[1]);
  const right = Number(match[2]);
  if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 || left > 255 || right < 0 || right > 255) {
    return null;
  }

  return `${left}.${right}`;
}

function normalizeCameraIdQuery(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!text || text.toLowerCase() === "all") {
    return "";
  }

  if (!CAMERA_ID_PATTERN.test(text)) {
    return null;
  }
  return text;
}

function applyHistoryFilter(events: NormalizedEvent[], regionFilter?: string, nodeFilter?: string): NormalizedEvent[] {
  return events.filter((event) => {
    if (regionFilter) {
      const eventRegion = String(event.region ?? "").trim();
      if (eventRegion !== regionFilter) {
        return false;
      }
    }

    if (nodeFilter && String(event.node ?? "").trim() !== nodeFilter) {
      return false;
    }

    return true;
  });
}

function resolveHistoryEvents(
  deps: HttpDeps,
  limit: number,
  regionFilter?: string,
  nodeFilter?: string
): NormalizedEvent[] {
  const sourceLimit = Math.max(limit, 5000);
  const liveEvents = deps.store.snapshot(sourceLimit).filter((event) => isSensorTelemetryEvent(event));
  const cachedEvents = deps.cacheStore.listTelemetry(sourceLimit).filter((event) => isSensorTelemetryEvent(event));
  const sourceEvents = liveEvents.length > 0 ? liveEvents : cachedEvents;
  const filteredEvents = applyHistoryFilter(sourceEvents, regionFilter, nodeFilter);

  if (filteredEvents.length <= limit) {
    return filteredEvents;
  }
  return filteredEvents.slice(filteredEvents.length - limit);
}

function csvEscape(value: unknown): string {
  const text = String(value ?? "")
    //20260403新增：CSV字段中的换行和回车统一转义，避免破坏记录边界
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${text.replace(/"/g, '""')}"`;
}

function formatUtc8DateTime(value: unknown): string {
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) {
    return "";
  }

  //20260403新增：CSV导出时间统一按UTC+8展示
  const utc8Ms = ts + 8 * 60 * 60 * 1000;
  return new Date(utc8Ms).toISOString().replace("T", " ").slice(0, 19);
}

function buildHistoryCsv(events: NormalizedEvent[]): string {
  const header = [
    "时间",
    "遥测类型",
    "格式类型",
    "区域",
    "CameraID",
    "功能码",
    "节点地址",
    "传感器序号",
    "温度/℃",
    "湿度/%RH",
    "光强/%"
  ];

  const lines = [header.join(",")];
  for (const event of events) {
    const metrics = event.metrics ?? {};
    const row = [
      csvEscape(formatUtc8DateTime(event.recvTs)),
      csvEscape(event.telemetryType ?? "narrowband"),
      csvEscape(event.source),
      csvEscape(event.region),
      csvEscape(event.cameraId),
      csvEscape(event.functionCode),
      csvEscape(event.node),
      csvEscape(event.sensorIdChar),
      csvEscape(metrics.temp),
      csvEscape(metrics.humi),
      csvEscape(metrics.light)
    ];
    lines.push(row.join(","));
  }

  return `${lines.join("\n")}\n`;
}

export async function registerHttpRoutes(app: FastifyInstance, deps: HttpDeps): Promise<void> {

  //20260409调整：清空缓存API覆盖遥测与命令状态，并同步重置统计KPI
  app.post("/clear-history", async (request, reply) => {
    const expectedToken = config.clearHistoryToken.trim();
    if (expectedToken.length > 0) {
      const providedToken = String(request.headers["x-admin-token"] ?? "").trim();
      if (providedToken !== expectedToken) {
        return reply.code(401).send({ ok: false, error: "unauthorized" });
      }
    }

    deps.store.clear();
    deps.cacheStore.clearAll();
    //20260401新增：清空缓存后同步重置累计统计，避免前端KPI残留旧值
    deps.stats.udpPackets = 0;
    deps.stats.frameParseErrors = 0;
    deps.stats.jsonParseFailures = 0;
    deps.stats.jsonPayloads = 0;
    deps.stats.unknownPayloads = 0;
    deps.stats.droppedPackets = 0;
    deps.stats.oversizedPackets = 0;
    deps.stats.rateLimitedPackets = 0;
    deps.stats.udpRestartCount = 0;
    deps.stats.counterSaturated = false;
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

  app.get("/mqtt/status", async () => {
    return {
      ok: true,
      bridge: deps.mqttBridge.getStatus()
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/command/history", async (request: FastifyRequest<{ Querystring: { limit?: string } }>) => {
    const limitRaw = Number(request.query.limit ?? 60);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(config.commandHistoryLimit, limitRaw)) : 60;
    return {
      commands: deps.cacheStore.listCommands(limit)
    };
  });

  app.post<{ Body: Record<string, unknown> }>("/command/send", async (request: FastifyRequest<{ Body: Record<string, unknown> }>, reply) => {
    const payload = request.body ?? {};

    if (!payload.node_addr || !payload.sensor_id || !payload.cmd || !payload.req_id) {
      return reply.code(400).send({
        ok: false,
        error: "node_addr, sensor_id, cmd and req_id are required"
      });
    }

    const command = await deps.mqttBridge.dispatchCommand({
      reqId: String(payload.req_id),
      region: payload.region ? String(payload.region) : undefined,
      nodeAddr: String(payload.node_addr),
      sensorId: String(payload.sensor_id),
      cmd: String(payload.cmd) as "set_rate" | "set_mode",
      rateSec: payload.rate_sec ? Number(payload.rate_sec) : undefined,
      mode: payload.mode ? String(payload.mode) as "normal" | "emg" : undefined,
      source: "ui"
    });

    return {
      ok: command.status !== "failed",
      command
    };
  });

  app.post<{ Body: Record<string, unknown> }>("/camera/command/send", async (request: FastifyRequest<{ Body: Record<string, unknown> }>, reply) => {
    const payload = request.body ?? {};
    if (!payload.cmd) {
      return reply.code(400).send({
        ok: false,
        error: "cmd is required"
      });
    }

    const cmd = String(payload.cmd);
    if (cmd !== "set_rate" && cmd !== "status") {
      return reply.code(400).send({
        ok: false,
        error: "cmd must be set_rate or status"
      });
    }

    const cameraIdRaw = payload.id ?? payload.device_id;
    const cameraId = cameraIdRaw === undefined || cameraIdRaw === null || cameraIdRaw === ""
      ? undefined
      : String(cameraIdRaw).trim();
    if (cameraId && !CAMERA_ID_PATTERN.test(cameraId)) {
      return reply.code(400).send({ ok: false, error: "id must be 5 digits" });
    }

    const command = await deps.mqttBridge.dispatchCameraCommand({
      reqId: normalizeCameraReqId(payload.req_id),
      region: payload.region ? String(payload.region) : undefined,
      cameraId,
      cmd,
      rateSec: payload.rate_sec ? Number(payload.rate_sec) : undefined,
      source: "ui"
    });

    return {
      ok: command.status !== "failed",
      command
    };
  });

  app.post<{ Body: Record<string, unknown> }>("/camera/status/query", async (request: FastifyRequest<{ Body: Record<string, unknown> }>, reply) => {
    const payload = request.body ?? {};
    const cameraIdRaw = payload.id ?? payload.device_id;
    const cameraId = cameraIdRaw === undefined || cameraIdRaw === null || cameraIdRaw === ""
      ? undefined
      : String(cameraIdRaw).trim();
    if (cameraId && !CAMERA_ID_PATTERN.test(cameraId)) {
      return reply.code(400).send({ ok: false, error: "id must be 5 digits" });
    }

    const command = await deps.mqttBridge.dispatchCameraCommand({
      reqId: normalizeCameraReqId(payload.req_id),
      region: payload.region ? String(payload.region) : undefined,
      cameraId,
      cmd: "status",
      source: "ui"
    });

    return {
      ok: command.status !== "failed",
      command
    };
  });

  app.get<{ Querystring: { limit?: string; region?: string; id?: string } }>("/camera/status", async (request: FastifyRequest<{ Querystring: { limit?: string; region?: string; id?: string } }>, reply) => {
    const limitRaw = Number(request.query.limit ?? 200);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 200;

    const regionParsed = normalizeRegionQuery(request.query.region);
    if (regionParsed === null) {
      return reply.code(400).send({ ok: false, error: "region must be positive integer or all" });
    }

    const cameraIdParsed = normalizeCameraIdQuery(request.query.id);
    if (cameraIdParsed === null) {
      return reply.code(400).send({ ok: false, error: "id must be 5 digits or all" });
    }

    return {
      statuses: deps.cacheStore.listCameraStatus(limit, regionParsed || undefined, cameraIdParsed || undefined)
    };
  });

  app.get<{ Querystring: { limit?: string; region?: string; id?: string } }>("/camera/history", async (request: FastifyRequest<{ Querystring: { limit?: string; region?: string; id?: string } }>, reply) => {
    const limitRaw = Number(request.query.limit ?? 500);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 500;

    const regionParsed = normalizeRegionQuery(request.query.region);
    if (regionParsed === null) {
      return reply.code(400).send({ ok: false, error: "region must be positive integer or all" });
    }

    const cameraIdParsed = normalizeCameraIdQuery(request.query.id);
    if (cameraIdParsed === null) {
      return reply.code(400).send({ ok: false, error: "id must be 5 digits or all" });
    }

    const sourceLimit = Math.max(limit, 5000);
    const liveEvents = deps.store.snapshot(sourceLimit).filter((event) => isCameraTelemetryEvent(event));
    const cachedEvents = deps.cacheStore.listTelemetry(sourceLimit).filter((event) => isCameraTelemetryEvent(event));
    const sourceEvents = liveEvents.length > 0 ? liveEvents : cachedEvents;

    const filtered = sourceEvents.filter((event) => {
      if (regionParsed && String(event.region ?? "").trim() !== regionParsed) {
        return false;
      }
      if (cameraIdParsed && String(event.cameraId ?? "").trim() !== cameraIdParsed) {
        return false;
      }
      return true;
    });

    return {
      events: filtered.slice(Math.max(0, filtered.length - limit))
    };
  });

  app.get("/health/detail", async () => {
    const now = Date.now();
    const uptimeSec = Math.floor((now - deps.startedAt) / 1000);
    const packetAgeSec = deps.stats.lastPacketAt > 0 ? Math.floor((now - deps.stats.lastPacketAt) / 1000) : -1;
    const parseErrorsTotal = deps.stats.frameParseErrors + deps.stats.jsonParseFailures;
    const errorRate = deps.stats.udpPackets > 0 ? parseErrorsTotal / deps.stats.udpPackets : 0;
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

    if (deps.store.size() === 0 && uptimeSec > noPacketWarnSec) {
      if (level === "ok") {
        level = "warn";
      }
      alerts.push("no events received yet");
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

  //20260618新增：拓扑快照REST端点，供前端刷新后恢复网络拓扑图
  app.get("/topology", async () => {
    const snapshot = deps.cacheStore.getLatestTopologySnapshot();
    const version = deps.cacheStore.getTopologyVersion();
    if (!snapshot || !snapshot.nodes || snapshot.nodes.length === 0) {
      return { type: "snapshot", ts: Date.now(), version, nodes: [], links: [] };
    }
    return { ...snapshot, version };
  });

  app.get("/snapshot", async () => {
    const liveEvents = deps.store.snapshot(100).filter((event) => isSensorTelemetryEvent(event));
    const cachedEvents = deps.cacheStore.getNodeSnapshot(100).filter((event) => isSensorTelemetryEvent(event));
    return {
      events: liveEvents.length > 0 ? liveEvents : cachedEvents
    };
  });

  app.get<{ Querystring: { limit?: string; region?: string; node?: string } }>("/history", async (request: FastifyRequest<{ Querystring: { limit?: string; region?: string; node?: string } }>, reply) => {
    const limitRaw = Number(request.query.limit ?? 500);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 500;

    const regionParsed = normalizeRegionQuery(request.query.region);
    if (regionParsed === null) {
      return reply.code(400).send({ ok: false, error: "region must be positive integer or all" });
    }

    const nodeParsed = normalizeNodeQuery(request.query.node);
    if (nodeParsed === null) {
      return reply.code(400).send({ ok: false, error: "node must be A.B address (0-255.0-255) or all" });
    }

    const liveEvents = resolveHistoryEvents(
      deps,
      limit,
      regionParsed || undefined,
      nodeParsed || undefined
    );
    return {
      events: liveEvents
    };
  });

  app.get<{ Querystring: { limit?: string; region?: string; node?: string } }>("/history.csv", async (request: FastifyRequest<{ Querystring: { limit?: string; region?: string; node?: string } }>, reply) => {
    const limitRaw = Number(request.query.limit ?? 2000);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 2000;

    const regionParsed = normalizeRegionQuery(request.query.region);
    if (regionParsed === null) {
      return reply.code(400).send({ ok: false, error: "region must be positive integer or all" });
    }

    const nodeParsed = normalizeNodeQuery(request.query.node);
    if (nodeParsed === null) {
      return reply.code(400).send({ ok: false, error: "node must be A.B address (0-255.0-255) or all" });
    }

    const events = resolveHistoryEvents(
      deps,
      limit,
      regionParsed || undefined,
      nodeParsed || undefined
    );
    const csv = buildHistoryCsv(events);

    const filenameParts = ["history"];
    if (regionParsed) {
      filenameParts.push(`region-${regionParsed}`);
    }
    if (nodeParsed) {
      filenameParts.push(`node-${nodeParsed.replace(/\./g, "-")}`);
    }
    filenameParts.push(String(Date.now()));

    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename=${filenameParts.join("-")}.csv`);
    return reply.send(csv);
  });

  // 20260706: narrowband chat reply — frontend → MQTT → root → mesh → handheld
  app.post<{ Body: { targetAddr?: string; text?: string } }>("/chat/send", {
    schema: {
      body: {
        type: "object",
        required: ["targetAddr", "text"],
        properties: {
          targetAddr: { type: "string", minLength: 1, maxLength: 4 },
          text: { type: "string", minLength: 1, maxLength: 500 }
        }
      }
    }
  }, async (request, reply) => {
    const body = request.body as { targetAddr?: string; text?: string } | undefined;
    if (!body || !body.targetAddr || !body.text) {
      return reply.code(400).send({ ok: false, error: "targetAddr and text are required" });
    }

    const addr = body.targetAddr.trim();
    if (!/^[0-9a-fA-F]{1,4}$/.test(addr)) {
      return reply.code(400).send({ ok: false, error: "targetAddr must be 1-4 hex chars (e.g. '60')" });
    }

    const text = body.text.trim();
    if (text.length === 0 || text.length > 500) {
      return reply.code(400).send({ ok: false, error: "text must be 1-500 chars" });
    }

    try {
      await deps.mqttBridge.publishChatReply(addr.toUpperCase(), text);
      return { ok: true, targetAddr: addr.toUpperCase() };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "mqtt publish failed";
      return reply.code(502).send({ ok: false, error: reason });
    }
  });

  // Handheld terminal list for page-restore (reads from persistent cache)
  // Note: renamed from /api/handhelds to /handhelds so it works under
  // the /api/narrowband prefix without double /api/ in the path.
  app.get("/handhelds", async (_request, reply) => {
    const handhelds = deps.cacheStore.listHandhelds();
    return { ok: true, handhelds };
  });
}
