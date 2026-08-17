import dgram from "node:dgram";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { config } from "./config.js";
import { parseRootUdpFrame } from "./protocol/rootFrame.js";
import { tryParseJsonPayload } from "./protocol/payloadJson.js";
import { EventStore } from "./services/stateStore.js";
import { WsHub } from "./services/wsHub.js";
import { NarrowbandCacheStore } from "./services/cacheStore.js";
import { MqttBridge } from "./services/mqttBridge.js";
import { normalizeFromJson, normalizeUnknown } from "./services/normalizer.js";
import { registerHttpRoutes } from "./routes/httpRoutes.js";
import type { BackendStats } from "./types.js";
import type { NormalizedEvent } from "./types.js";
import type { JsonParseErrorContext } from "./protocol/payloadJson.js";

const startedAt = Date.now();
const store = new EventStore(config.historyLimit);
const hub = new WsHub();
const cacheStore = new NarrowbandCacheStore();

const stats: BackendStats = {
  udpPackets: 0,
  frameParseErrors: 0,
  jsonParseFailures: 0,
  jsonPayloads: 0,
  unknownPayloads: 0,
  droppedPackets: 0,
  oversizedPackets: 0,
  rateLimitedPackets: 0,
  udpRestartCount: 0,
  counterSaturated: false,
  lastPacketAt: 0
};

type CounterKey = Exclude<keyof BackendStats, "lastPacketAt" | "counterSaturated">;

type RateWindow = {
  windowStart: number;
  count: number;
};

const sourceRateWindows = new Map<string, RateWindow>();
let globalRateWindowStart = Date.now();
let globalRateCount = 0;
let lastRateLimitLogAt = 0;
let lastOversizeLogAt = 0;
let lastJsonParseWarnAt = 0;
let jsonParseWarnSuppressed = 0;
const invalidFrameWarnState = new Map<string, { lastAt: number; suppressed: number }>();
let udp: dgram.Socket | null = null;
let udpRestartTimer: NodeJS.Timeout | null = null;
let restartingUdp = false;
let shuttingDown = false;
let mqttBridge: MqttBridge;

type WsSocket = {
  OPEN?: number;
  readyState: number;
  send: (data: string) => void;
  on: (event: "close" | "error", cb: () => void) => void;
};

const app = Fastify({ logger: true });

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
    return event.source === "json" && hasTelemetryMetrics(event) && /^\d+$/.test(region) && /^\d{5}$/.test(cameraId);
  }

  return event.source === "json" && hasTelemetryMetrics(event);
}

function ingestEvent(event: ReturnType<typeof normalizeUnknown>): boolean {
  if (isRootSelfEvent(event)) {
    //20260409新增：根节点自环/控制类事件不进入传感器快照，避免1.48误显示为监测节点
    return false;
  }

  if (!isSensorTelemetryEvent(event)) {
    //20260409新增：非传感器遥测（如控制帧/未知帧）不进入节点快照与趋势图
    return false;
  }

  stats.lastPacketAt = Date.now();
  store.push(event);
  hub.broadcast({ type: "event", data: event });
  cacheStore.recordTelemetry(event);
  return true;
}

mqttBridge = new MqttBridge(app.log, hub, cacheStore, (event) => {
  ingestEvent(event);
});
const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const frontendDir = path.resolve(currentDir, "../frontend");
const corsAllowedOriginSet = new Set(config.corsAllowedOrigins);

await app.register(cors, {
  origin: (origin, callback) => {
    if (config.corsAllowAll || !origin || corsAllowedOriginSet.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  }
});
await app.register(websocket);

(app as typeof app & { wsClientCount?: () => number }).wsClientCount = () => hub.count();

app.get("/", async (_request, reply) => {
  try {
    const html = await readFile(path.join(frontendDir, "index.html"), "utf8");
    //20260401新增：按环境策略控制静态资源缓存
    if (config.staticNoStore) {
      reply.header("Cache-Control", "no-store");
    }
    return reply.type("text/html; charset=utf-8").send(html);
  } catch {
    return reply.code(404).send("frontend index not found");
  }
});

app.get("/assets/styles.css", async (_request, reply) => {
  try {
    const css = await readFile(path.join(frontendDir, "assets", "styles.css"), "utf8");
    //20260401新增：按环境策略控制静态资源缓存
    if (config.staticNoStore) {
      reply.header("Cache-Control", "no-store");
    }
    return reply.type("text/css; charset=utf-8").send(css);
  } catch {
    return reply.code(404).send("styles not found");
  }
});

app.get("/assets/app.js", async (_request, reply) => {
  try {
    const js = await readFile(path.join(frontendDir, "assets", "app.js"), "utf8");
    //20260401新增：按环境策略控制静态资源缓存
    if (config.staticNoStore) {
      reply.header("Cache-Control", "no-store");
    }
    return reply.type("application/javascript; charset=utf-8").send(js);
  } catch {
    return reply.code(404).send("app script not found");
  }
});

// 20260731: Generic handler for Vite hashed assets (e.g. index-Ba14bVk2.js)
// The Vite production build uses ES modules with hashed filenames that
// the old explicit routes cannot match.
app.get("/assets/:file", async (request, reply) => {
  try {
    const { file } = request.params as { file: string };
    // Sanitize: only allow word chars, dots, hyphens (prevent path traversal)
    if (!/^[\w.-]+$/.test(file)) {
      return reply.code(404).send("asset not found");
    }
    const filePath = path.join(frontendDir, "assets", file);
    const data = await readFile(filePath);
    if (config.staticNoStore) {
      reply.header("Cache-Control", "no-store");
    }
    if (file.endsWith(".js")) {
      return reply.type("application/javascript; charset=utf-8").send(data);
    } else if (file.endsWith(".css")) {
      return reply.type("text/css; charset=utf-8").send(data);
    }
    return reply.type("application/octet-stream").send(data);
  } catch {
    return reply.code(404).send("asset not found");
  }
});

app.get(config.wsPath, { websocket: true }, (socket: WsSocket) => {
  hub.addClient(socket);
  const snapshotEvents = store.snapshot(100).filter((event) => !isRootSelfEvent(event) && isSensorTelemetryEvent(event));
  const cacheSnapshotEvents = cacheStore.getNodeSnapshot(100).filter((event) => !isRootSelfEvent(event) && isSensorTelemetryEvent(event));
  socket.send(
    JSON.stringify({
      type: "snapshot",
      data: snapshotEvents.length > 0 ? snapshotEvents : cacheSnapshotEvents
    })
  );

  //20260618新增：WS握手时发送缓存拓扑快照，解决页面刷新后拓扑图清空问题
  const topologySnapshot = cacheStore.getLatestTopologySnapshot();
  if (topologySnapshot && topologySnapshot.nodes && topologySnapshot.nodes.length > 0) {
    socket.send(JSON.stringify({
      ...topologySnapshot,
      version: cacheStore.getTopologyVersion()
    }));
  }

  //20260731新增：WS握手时发送手持终端列表，解决页面刷新后聊天设备列表清空
  const handhelds = cacheStore.listHandhelds();
  if (handhelds.length > 0) {
    socket.send(JSON.stringify({
      type: "handheld_snapshot",
      handhelds: handhelds.map(h => ({
        addr: h.addr,
        mod: h.mod,
        nodeType: h.nodeType,
        online: h.online,
        lastSeen: h.lastSeen
      }))
    }));
  }
});

async function handleAcceptedEvent(event: ReturnType<typeof normalizeUnknown>): Promise<void> {
  const accepted = ingestEvent(event);
  if (!accepted) {
    return;
  }

  try {
    await mqttBridge.publishTelemetry(event);
  } catch (error) {
    app.log.warn({ error }, "publish telemetry to mqtt failed");
  }
}

await registerHttpRoutes(app, { store, cacheStore, mqttBridge, stats, startedAt });

// 20260731: Register under /api/narrowband prefix for production
// same-origin frontend (vite proxy strips prefix in dev mode).
await app.register(async (scopedApp) => {
  await registerHttpRoutes(scopedApp, { store, cacheStore, mqttBridge, stats, startedAt });
}, { prefix: '/api/narrowband' });

// Backward compat: redirect old /api/handhelds → /handhelds
app.get("/api/handhelds", async (_request, reply) => {
  return reply.code(301).redirect("/handhelds");
});

function incrementCounter(name: CounterKey, delta = 1): void {
  const current = stats[name];
  if (current >= Number.MAX_SAFE_INTEGER) {
    stats.counterSaturated = true;
    return;
  }

  const next = current + delta;
  if (next >= Number.MAX_SAFE_INTEGER) {
    stats[name] = Number.MAX_SAFE_INTEGER;
    stats.counterSaturated = true;
    return;
  }

  stats[name] = next;
}

function warnJsonParseFailure(
  from: string,
  payloadBytes: number,
  path: "direct" | "wrapped",
  context: JsonParseErrorContext
): void {
  const now = Date.now();
  if (now - lastJsonParseWarnAt < config.jsonParseWarnIntervalMs) {
    jsonParseWarnSuppressed += 1;
    return;
  }

  const suppressed = jsonParseWarnSuppressed;
  jsonParseWarnSuppressed = 0;
  lastJsonParseWarnAt = now;

  const payloadLog: {
    from: string;
    payloadBytes: number;
    path: "direct" | "wrapped";
    reason: JsonParseErrorContext["reason"];
    suppressed: number;
    textPreview?: string;
  } = {
    from,
    payloadBytes,
    path,
    reason: context.reason,
    suppressed
  };

  if (config.jsonParseLogPreview && context.textPreview) {
    payloadLog.textPreview = context.textPreview;
  }

  app.log.warn(
    payloadLog,
    "drop invalid json payload"
  );
}

function warnInvalidFrame(from: string, reason: string): void {
  const now = Date.now();
  const state = invalidFrameWarnState.get(from) ?? { lastAt: 0, suppressed: 0 };

  if (now - state.lastAt < config.invalidFrameWarnIntervalMs) {
    state.suppressed += 1;
    invalidFrameWarnState.set(from, state);
    return;
  }

  app.log.warn({ from, reason, suppressed: state.suppressed }, "drop invalid udp frame");
  invalidFrameWarnState.set(from, { lastAt: now, suppressed: 0 });

  if (invalidFrameWarnState.size > config.udpRateMaxTrackedSources) {
    const oldest = invalidFrameWarnState.keys().next();
    if (!oldest.done) {
      invalidFrameWarnState.delete(oldest.value);
    }
  }
}

function isLikelyJsonPayload(payload: Buffer): boolean {
  for (let i = 0; i < payload.length; i += 1) {
    const byte = payload[i];
    // space, tab, LF, CR
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      continue;
    }
    return byte === 0x7b;
  }
  return false;
}

function pruneRateWindowState(now: number): void {
  if (sourceRateWindows.size <= config.udpRateMaxTrackedSources) {
    return;
  }

  //20260403新增：优先清理过期来源，避免恶意伪造来源地址导致Map无界增长
  const expireBefore = now - config.udpRateWindowMs * 2;
  for (const [key, value] of sourceRateWindows) {
    if (value.windowStart < expireBefore) {
      sourceRateWindows.delete(key);
    }
  }

  while (sourceRateWindows.size > config.udpRateMaxTrackedSources) {
    const oldestKey = sourceRateWindows.keys().next();
    if (oldestKey.done) {
      break;
    }
    sourceRateWindows.delete(oldestKey.value);
  }
}

function isRateLimited(sourceKey: string, now: number): boolean {
  if (now - globalRateWindowStart >= config.udpRateWindowMs) {
    globalRateWindowStart = now;
    globalRateCount = 0;
  }
  globalRateCount += 1;
  if (globalRateCount > config.udpRateGlobalPerWindow) {
    return true;
  }

  const sourceWindow = sourceRateWindows.get(sourceKey);
  if (!sourceWindow || now - sourceWindow.windowStart >= config.udpRateWindowMs) {
    sourceRateWindows.set(sourceKey, { windowStart: now, count: 1 });
    pruneRateWindowState(now);
    return false;
  }

  sourceWindow.count += 1;
  return sourceWindow.count > config.udpRatePerSourcePerWindow;
}

function handleUdpMessage(msg: Buffer, rinfo: dgram.RemoteInfo): void {
  const now = Date.now();
  incrementCounter("udpPackets");
  stats.lastPacketAt = now;

  if (msg.length > config.udpMaxPacketBytes) {
    incrementCounter("oversizedPackets");
    incrementCounter("droppedPackets");
    //20260403新增：高频异常包做采样日志，避免日志风暴拖垮主线程
    if (now - lastOversizeLogAt >= config.udpRateWindowMs) {
      lastOversizeLogAt = now;
      app.log.warn(
        {
          from: `${rinfo.address}:${rinfo.port}`,
          size: msg.length,
          maxSize: config.udpMaxPacketBytes
        },
        "drop oversized udp packet"
      );
    }
    return;
  }

  const sourceAddr = `${rinfo.address}:${rinfo.port}`;
  const sourceKey = config.udpRateByIpOnly ? rinfo.address : sourceAddr;
  if (isRateLimited(sourceKey, now)) {
    incrementCounter("rateLimitedPackets");
    incrementCounter("droppedPackets");
    if (now - lastRateLimitLogAt >= config.udpRateWindowMs) {
      lastRateLimitLogAt = now;
      app.log.warn(
        {
          from: sourceKey,
          globalPerWindow: config.udpRateGlobalPerWindow,
          perSourcePerWindow: config.udpRatePerSourcePerWindow,
          windowMs: config.udpRateWindowMs
        },
        "drop udp packet by rate limit"
      );
    }
    return;
  }

  //20260402新增：优先支持Root纯JSON整包上传（无二进制帧头尾）
  const directJson = tryParseJsonPayload(msg, (context) => {
    warnJsonParseFailure(sourceAddr, msg.length, "direct", context);
  });
  if (directJson) {
    incrementCounter("jsonPayloads");
    //20260403新增：JSON直传不存在二进制尾标记，tailValid显式置空避免与帧校验语义混淆
    const jsonFrame = {
      functionCode: 0,
      rootAddr: [0, 0] as [number, number],
      nodeAddr: [0, 0] as [number, number],
      declaredPayloadLen: msg.length,
      payload: msg,
      tailValid: null,
      packetLength: msg.length
    };
    const event = normalizeFromJson(jsonFrame, directJson);
    void handleAcceptedEvent(event);
    return;
  }

  if (isLikelyJsonPayload(msg)) {
    incrementCounter("jsonParseFailures");
    incrementCounter("droppedPackets");
    return;
  }

  const parsedFrame = parseRootUdpFrame(msg);
  if (!parsedFrame.ok) {
    incrementCounter("frameParseErrors");
    incrementCounter("droppedPackets");
    warnInvalidFrame(sourceAddr, parsedFrame.reason);
    return;
  }

  const frame = parsedFrame.frame;
  if (config.strictTailValidation && frame.tailValid !== true) {
    incrementCounter("frameParseErrors");
    incrementCounter("droppedPackets");
    warnInvalidFrame(sourceAddr, "tail marker invalid");
    return;
  }

  const wrappedLooksJson = isLikelyJsonPayload(frame.payload);
  const parsedJson = tryParseJsonPayload(frame.payload, (context) => {
    warnJsonParseFailure(sourceAddr, frame.payload.length, "wrapped", context);
  });

  if (parsedJson) {
    incrementCounter("jsonPayloads");
    const event = normalizeFromJson(frame, parsedJson);
    void handleAcceptedEvent(event);
    return;
  } else {
    if (wrappedLooksJson) {
      incrementCounter("jsonParseFailures");
      incrementCounter("droppedPackets");
      return;
    }

    //20260403新增：旧二进制解析链路下线后，非JSON负载统一按unknown处理并保留payloadHex
    incrementCounter("unknownPayloads");
    const event = normalizeUnknown(frame);
    void handleAcceptedEvent(event);
    return;
  }
}

function closeUdpSocket(reason: string): Promise<void> {
  const socket = udp;
  udp = null;
  if (!socket) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };

    socket.removeAllListeners("message");
    socket.removeAllListeners("error");
    socket.removeAllListeners("listening");

    socket.once("close", () => {
      app.log.info({ reason }, "udp listener closed");
      finish();
    });

    try {
      socket.close(finish);
    } catch (error) {
      app.log.warn({ error, reason }, "udp close failed");
      finish();
    }
  });
}

function startUdpSocket(): void {
  if (shuttingDown || udp) {
    return;
  }

  const socket = dgram.createSocket("udp4");
  udp = socket;

  socket.on("message", handleUdpMessage);
  socket.on("error", (error: Error) => {
    void scheduleUdpRestart("socket-error", error);
  });

  socket.on("listening", () => {
    try {
      socket.setRecvBufferSize(config.udpRecvBufferBytes);
    } catch (error) {
      app.log.warn({ error, recvBuffer: config.udpRecvBufferBytes }, "set udp recv buffer failed");
    }
    app.log.info({ udpHost: config.udpHost, udpPort: config.udpPort }, "udp listener started");
  });

  socket.bind(config.udpPort, config.udpHost);
}

async function scheduleUdpRestart(reason: string, error?: Error): Promise<void> {
  if (shuttingDown || restartingUdp) {
    return;
  }

  restartingUdp = true;
  incrementCounter("udpRestartCount");
  app.log.error({ error, reason, delayMs: config.udpRestartDelayMs }, "udp server error, scheduling restart");

  await closeUdpSocket("restart");

  if (shuttingDown) {
    restartingUdp = false;
    return;
  }

  udpRestartTimer = setTimeout(() => {
    udpRestartTimer = null;
    restartingUdp = false;
    if (!shuttingDown) {
      startUdpSocket();
    }
  }, config.udpRestartDelayMs);
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  if (udpRestartTimer) {
    clearTimeout(udpRestartTimer);
    udpRestartTimer = null;
  }

  app.log.info({ signal }, "shutdown requested");
  await closeUdpSocket("shutdown");
  await mqttBridge.stop();
  cacheStore.close();
  await app.close();
}

app.addHook("onClose", async () => {
  if (udpRestartTimer) {
    clearTimeout(udpRestartTimer);
    udpRestartTimer = null;
  }
  await mqttBridge.stop();
  cacheStore.close();
  await closeUdpSocket("app-close");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal)
      .then(() => {
        process.exit(0);
      })
      .catch((error) => {
        app.log.error({ error, signal }, "graceful shutdown failed");
        process.exit(1);
      });
  });
}

await app.listen({ host: config.httpHost, port: config.httpPort });
app.log.info({ httpHost: config.httpHost, httpPort: config.httpPort, wsPath: config.wsPath }, "http/ws server started");
cacheStore.startCleaner();
mqttBridge.start();
startUdpSocket();
