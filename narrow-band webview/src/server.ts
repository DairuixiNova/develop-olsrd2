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
import { parseLegacyPayload } from "./protocol/payloadLegacy.js";
import { EventStore } from "./services/stateStore.js";
import { WsHub } from "./services/wsHub.js";
import { normalizeFromJson, normalizeFromLegacy, normalizeUnknown } from "./services/normalizer.js";
import { registerHttpRoutes } from "./routes/httpRoutes.js";
import type { BackendStats } from "./types.js";

const startedAt = Date.now();
const store = new EventStore(config.historyLimit);
const hub = new WsHub();

const stats: BackendStats = {
  udpPackets: 0,
  frameParseErrors: 0,
  jsonPayloads: 0,
  legacyPayloads: 0,
  unknownPayloads: 0,
  lastPacketAt: 0
};

type WsClient = {
  socket: {
    OPEN: number;
    readyState: number;
    send: (data: string) => void;
    on: (event: "close", cb: () => void) => void;
  };
};

const app = Fastify({ logger: true });
const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const frontendDir = path.resolve(currentDir, "../frontend");

await app.register(cors, { origin: true });
await app.register(websocket);

(app as typeof app & { wsClientCount?: () => number }).wsClientCount = () => hub.count();

app.get("/", async (_request, reply) => {
  try {
    const html = await readFile(path.join(frontendDir, "index.html"), "utf8");
    //20260401新增：开发期禁用页面缓存，避免前端脚本更新后仍命中旧缓存
    reply.header("Cache-Control", "no-store");
    return reply.type("text/html; charset=utf-8").send(html);
  } catch {
    return reply.code(404).send("frontend index not found");
  }
});

app.get("/assets/styles.css", async (_request, reply) => {
  try {
    const css = await readFile(path.join(frontendDir, "assets", "styles.css"), "utf8");
    //20260401新增：开发期禁用样式缓存
    reply.header("Cache-Control", "no-store");
    return reply.type("text/css; charset=utf-8").send(css);
  } catch {
    return reply.code(404).send("styles not found");
  }
});

app.get("/assets/app.js", async (_request, reply) => {
  try {
    const js = await readFile(path.join(frontendDir, "assets", "app.js"), "utf8");
    //20260401新增：开发期禁用脚本缓存，避免旧版app.js导致页面逻辑停在booting
    reply.header("Cache-Control", "no-store");
    return reply.type("application/javascript; charset=utf-8").send(js);
  } catch {
    return reply.code(404).send("app script not found");
  }
});

app.get(config.wsPath, { websocket: true }, (connection: WsClient) => {
  hub.addClient(connection);
  connection.socket.send(
    JSON.stringify({
      type: "snapshot",
      data: store.snapshot(100)
    })
  );
});

await registerHttpRoutes(app, { store, stats, startedAt });

const udp = dgram.createSocket("udp4");

udp.on("message", (msg: Buffer, rinfo: dgram.RemoteInfo) => {
  stats.udpPackets += 1;
  stats.lastPacketAt = Date.now();

  //20260402新增：优先支持Root纯JSON整包上传（无二进制帧头尾）
  const directJson = tryParseJsonPayload(msg);
  if (directJson) {
    stats.jsonPayloads += 1;
    const jsonFrame = {
      functionCode: 0,
      rootAddr: [0, 0] as [number, number],
      nodeAddr: [0, 0] as [number, number],
      declaredPayloadLen: msg.length,
      payload: msg,
      tailValid: true,
      packetLength: msg.length
    };
    const event = normalizeFromJson(jsonFrame, directJson);
    store.push(event);
    hub.broadcast({ type: "event", data: event });
    return;
  }

  const parsedFrame = parseRootUdpFrame(msg);
  if (!parsedFrame.ok) {
    stats.frameParseErrors += 1;
    app.log.warn({ reason: parsedFrame.reason, from: `${rinfo.address}:${rinfo.port}` }, "drop invalid udp frame");
    return;
  }

  const frame = parsedFrame.frame;
  const parsedJson = tryParseJsonPayload(frame.payload);

  let event;
  if (parsedJson) {
    stats.jsonPayloads += 1;
    event = normalizeFromJson(frame, parsedJson);
  } else {
    const legacy = parseLegacyPayload(frame.payload);
    if (legacy) {
      stats.legacyPayloads += 1;
      event = normalizeFromLegacy(frame, legacy);
    } else {
      stats.unknownPayloads += 1;
      event = normalizeUnknown(frame);
    }
  }

  store.push(event);
  hub.broadcast({ type: "event", data: event });
});

udp.on("error", (error: Error) => {
  app.log.error({ error }, "udp server error");
});

udp.bind(config.udpPort, config.udpHost, () => {
  app.log.info({ udpHost: config.udpHost, udpPort: config.udpPort }, "udp listener started");
});

await app.listen({ host: config.httpHost, port: config.httpPort });
app.log.info({ httpHost: config.httpHost, httpPort: config.httpPort, wsPath: config.wsPath }, "http/ws server started");
