import mqtt, { type IClientPublishOptions, type MqttClient } from "mqtt";
import { config } from "../config.js";
import type {
  CameraCommandDispatchInput,
  CameraStatusEntry,
  ChatDeliveredMessage,
  CommandDispatchInput,
  CommandKind,
  CommandRecord,
  CommandStatus,
  MqttBridgeStatus,
  MetricMap,
  NormalizedEvent,
  TopologyDelta,
  TopologyMessage,
  TopologySnapshot,
  ChatMessage
} from "../types.js";
import type { WsHub } from "./wsHub.js";
import type { NarrowbandCacheStore } from "./cacheStore.js";

interface BridgeLogger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

type NormalizedCommandInput = {
  reqId: string;
  region: string;
  nodeAddr: string;
  sensorId: string;
  cmd: CommandKind;
  rateSec?: number;
  mode?: "normal" | "emg";
  source: "ui" | "mqtt";
};

type CameraCommandKind = "set_rate" | "status";

type NormalizedCameraCommandInput = {
  reqId: string;
  region: string;
  cameraId?: string;
  cmd: CameraCommandKind;
  rateSec?: number;
  source: "ui" | "mqtt";
};

type CommandValidationResult =
  | { ok: true; value: NormalizedCommandInput }
  | { ok: false; reason: string };

type CameraCommandValidationResult =
  | { ok: true; value: NormalizedCameraCommandInput }
  | { ok: false; reason: string };

const ACK_OK_STATUS = new Set(["queued", "applied", "accepted", "ack", "acked", "ok", "success"]);
const ACK_FAIL_STATUS = new Set(["failed", "reject", "rejected", "invalid", "error"]);
const ACK_TIMEOUT_STATUS = new Set(["timeout", "expired"]);
const TS_MIN_MS = Date.UTC(2020, 0, 1);
const TS_MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000;
const REQ_ID_MIN = 1;
const REQ_ID_MAX = 0xffff;
const CAMERA_ID_PATTERN = /^\d{5}$/;

function buildControlTopic(prefix: string, region: string): string {
  const cleanPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return `${cleanPrefix}/${region}`;
}

function buildControlTopicWildcard(prefix: string): string {
  const cleanPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return `${cleanPrefix}/+`;
}

function buildCameraControlTopic(prefix: string, region: string, cameraId?: string): string {
  const cleanPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (cameraId && cameraId.length > 0) {
    return `${cleanPrefix}/${region}/${cameraId}`;
  }
  return `${cleanPrefix}/${region}`;
}

function buildCameraControlWildcard(prefix: string, withCameraId: boolean): string {
  const cleanPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return withCameraId ? `${cleanPrefix}/+/+` : `${cleanPrefix}/+`;
}

function normalizeNodeAddr(input: string): string | null {
  const text = input.trim();
  const parts = text.split(/[._-]/).map((item) => item.trim()).filter((item) => item.length > 0);
  if (parts.length !== 2) {
    return null;
  }

  const parsed = parts.map((part) => {
    const isHex = /^0x/i.test(part) || /[a-f]/i.test(part);
    const value = Number.parseInt(part, isHex ? 16 : 10);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return null;
    }
    return value;
  });

  if (parsed[0] === null || parsed[1] === null) {
    return null;
  }

  return `${parsed[0]}.${parsed[1]}`;
}

function normalizeSensorId(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (text === "*") {
    return "*";
  }

  if (/^[0-9]$/.test(text)) {
    return text;
  }

  return null;
}

function normalizeCameraId(input: unknown): string | undefined {
  if (input === undefined || input === null || input === "") {
    return undefined;
  }

  const text = String(input).trim();
  return CAMERA_ID_PATTERN.test(text) ? text : undefined;
}

function normalizeMode(input: unknown): "normal" | "emg" | undefined {
  if (input === undefined || input === null || input === "") {
    return undefined;
  }

  const text = String(input).trim().toLowerCase();
  if (text === "normal" || text === "0") {
    return "normal";
  }
  if (text === "emg" || text === "1" || text === "emergency") {
    return "emg";
  }
  return undefined;
}

function toPositiveInt(input: unknown): number | undefined {
  if (input === undefined || input === null || input === "") {
    return undefined;
  }
  const value = Number(input);
  if (!Number.isFinite(value)) {
    return undefined;
  }
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : undefined;
}

function normalizeReqId(input: unknown, allowZero = false): string | null {
  const text = String(input ?? "").trim();
  if (text.length === 0) {
    return null;
  }

  const num = Number(text);
  if (!Number.isInteger(num)) {
    return null;
  }

  if (allowZero && num === 0) {
    return "0";
  }

  if (num < REQ_ID_MIN || num > REQ_ID_MAX) {
    return null;
  }

  return String(num);
}

function normalizeRegion(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!/^\d+$/.test(text)) {
    return null;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value <= 0) {
    return null;
  }
  return String(value);
}

function normalizeEventTimestamp(input: unknown, fallbackTs: number = Date.now()): number {
  const raw = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(raw) || raw <= 0) {
    return fallbackTs;
  }

  let candidate = raw;
  if (candidate >= 1_000_000_000_000_000) {
    candidate = Math.round(candidate / 1_000_000);
  } else if (candidate >= 10_000_000_000_000) {
    candidate = Math.round(candidate / 1000);
  } else if (candidate < 10_000_000_000) {
    candidate = Math.round(candidate * 1000);
  } else {
    candidate = Math.round(candidate);
  }

  const maxMs = Date.now() + TS_MAX_FUTURE_SKEW_MS;
  if (candidate < TS_MIN_MS || candidate > maxMs) {
    return fallbackTs;
  }
  return candidate;
}

export class MqttBridge {
  private readonly logger: BridgeLogger;
  private readonly hub: WsHub;
  private readonly cache: NarrowbandCacheStore;
  private client: MqttClient | null = null;
  private connected = false;
  private started = false;
  private lastError = "";
  private lastConnectedAt: number | undefined;
  private pendingTimer: NodeJS.Timeout | null = null;
  private timeoutBusy = false;
  private autoReqIdCursor = (Date.now() % REQ_ID_MAX) + 1;
  private readonly cameraAutoQueryAttempted = new Set<string>();
  private readonly onTelemetry?: (event: NormalizedEvent) => void;
  private lastChatSendMs = new Map<string, number>();
  private readonly CHAT_SEND_INTERVAL_MS = 3500;

  constructor(logger: BridgeLogger, hub: WsHub, cache: NarrowbandCacheStore, onTelemetry?: (event: NormalizedEvent) => void) {
    this.logger = logger;
    this.hub = hub;
    this.cache = cache;
    this.onTelemetry = onTelemetry;
  }

  start(): void {
    if (!config.mqttBridgeEnabled || this.started) {
      return;
    }

    if (!/^mqtts?:\/\//i.test(config.mqttBrokerUrl)) {
      this.lastError = "MQTT_BROKER_URL must use mqtt:// or mqtts://";
      this.logger.error({ broker: config.mqttBrokerUrl }, "invalid broker protocol for tcp mqtt bridge");
      return;
    }

    this.started = true;
    this.client = mqtt.connect(config.mqttBrokerUrl, {
      clientId: config.mqttClientId,
      username: config.mqttUsername || undefined,
      password: config.mqttPassword || undefined,
      reconnectPeriod: config.mqttReconnectMs,
      connectTimeout: config.mqttConnectTimeoutMs,
      clean: true,
      protocolVersion: 4
    });

    this.client.on("connect", () => {
      this.connected = true;
      this.lastError = "";
      this.lastConnectedAt = Date.now();

      const topics = [
        this.getControlTopicWildcard(),
        this.getCameraControlRegionWildcard(),
        this.getCameraControlDeviceWildcard(),
        config.mqttAckTopic,
        config.mqttCollectTopic,
        config.cameraCollectTopic,
        config.cameraStatusTopic,
        "sensor/topology/delta",
        "sensor/topology/snapshot",
        "sensor/chat/from/+",             // narrowband chat: handheld → frontend
        "sensor/chat/delivered",          // narrowband chat delivery: root → frontend
        "sensor/handheld/online"          // narrowband handheld presence: root → frontend
      ];
      for (const topic of topics) {
        this.client?.subscribe(topic, { qos: config.mqttSubscribeQos }, (error) => {
          if (error) {
            this.lastError = error.message;
            this.logger.error({ error, topic }, "mqtt subscribe failed");
            return;
          }
          this.logger.info({ topic }, "mqtt bridge subscribed");
        });
      }

      this.logger.info({ broker: config.mqttBrokerUrl, clientId: config.mqttClientId }, "mqtt bridge connected");
    });

    this.client.on("message", (topic, payload) => {
      void this.handleTopicMessage(topic, payload);
    });

    this.client.on("error", (error) => {
      this.connected = false;
      this.lastError = error.message;
      this.logger.error({ error }, "mqtt bridge error");
    });

    this.client.on("close", () => {
      this.connected = false;
      this.logger.warn({}, "mqtt bridge connection closed");
    });

    this.client.on("offline", () => {
      this.connected = false;
      this.logger.warn({}, "mqtt bridge offline");
    });

    this.pendingTimer = setInterval(() => {
      void this.resolvePendingTimeouts();
    }, 1000);
  }

  async stop(): Promise<void> {
    if (this.pendingTimer) {
      clearInterval(this.pendingTimer);
      this.pendingTimer = null;
    }

    const client = this.client;
    this.client = null;
    this.connected = false;
    this.started = false;

    if (!client) {
      return;
    }

    await new Promise<void>((resolve) => {
      client.end(true, () => resolve());
    });
  }

  getStatus(): MqttBridgeStatus {
    return {
      enabled: config.mqttBridgeEnabled,
      connected: this.connected,
      brokerUrl: config.mqttBrokerUrl,
      clientId: config.mqttClientId,
      collectTopic: config.mqttCollectTopic,
      controlTopic: this.getControlTopic(),
      ackTopic: config.mqttAckTopic,
      cameraCollectTopic: config.cameraCollectTopic,
      cameraControlTopic: this.getCameraControlTopic(),
      cameraStatusTopic: config.cameraStatusTopic,
      lastError: this.lastError || undefined,
      lastConnectedAt: this.lastConnectedAt
    };
  }

  async publishTelemetry(event: NormalizedEvent): Promise<void> {
    if (!config.mqttBridgeEnabled || !this.connected || !this.client) {
      return;
    }

    if (event.telemetryType === "camera") {
      return;
    }

    const payload: Record<string, unknown> = {
      ts: event.recvTs,
      fc: event.functionCode,
      region: Number(event.region ?? config.mqttRegion),
      node_addr: event.node,
      sid: event.sensorId,
      metrics: event.metrics,
      source_client_id: config.mqttClientId
    };

    await this.publish(config.mqttCollectTopic, payload, {
      qos: config.mqttPublishQos,
      retain: config.mqttRetain
    });
  }

  async dispatchCommand(input: CommandDispatchInput): Promise<CommandRecord> {
    const valid = this.normalizeCommandInput(input);
    if (!valid.ok) {
      const rejected = this.buildRejectedRecord(input, valid.reason);
      this.saveAndBroadcast(rejected);
      return rejected;
    }

    let record = this.buildCommandRecord(valid.value, "pending", "PENDING", "command accepted by backend");
    this.saveAndBroadcast(record);

    if (!this.connected || !this.client) {
      record = this.toNextStatus(record, "failed", "MQTT_OFFLINE", "mqtt bridge offline");
      this.saveAndBroadcast(record);
      return record;
    }

    try {
      await this.publishControlRecord(record);
      record = this.toNextStatus(record, "sent", "SENT", "command published to control topic");
      this.saveAndBroadcast(record);
      return record;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "publish command failed";
      record = this.toNextStatus(record, "failed", "PUBLISH_FAILED", reason);
      this.saveAndBroadcast(record);
      return record;
    }
  }

  async dispatchCameraCommand(input: CameraCommandDispatchInput): Promise<CommandRecord> {
    const valid = this.normalizeCameraCommandInput(input);
    if (!valid.ok) {
      const rejected = this.buildRejectedCameraRecord(input, valid.reason);
      this.saveAndBroadcast(rejected);
      return rejected;
    }

    let record = this.buildCameraCommandRecord(valid.value, "pending", "PENDING", "camera command accepted by backend");
    this.saveAndBroadcast(record);

    if (!this.connected || !this.client) {
      record = this.toNextStatus(record, "failed", "MQTT_OFFLINE", "mqtt bridge offline");
      this.saveAndBroadcast(record);
      return record;
    }

    try {
      await this.publishCameraControlRecord(record);
      if (record.cmd === "status") {
        record = this.toNextStatus(record, "sent", "SENT", "camera status query published");
      } else {
        //20260410新增：camera set_rate 默认无ACK主题，发布成功即记为已受理
        record = this.toNextStatus(record, "acked", "DISPATCHED", "camera set_rate published");
      }
      this.saveAndBroadcast(record);
      if (record.cameraId) {
        this.cache.markCameraQueried(record.region, record.cameraId);
      }
      return record;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "publish camera command failed";
      record = this.toNextStatus(record, "failed", "PUBLISH_FAILED", reason);
      this.saveAndBroadcast(record);
      return record;
    }
  }

  private async handleTopicMessage(topic: string, payload: Buffer): Promise<void> {
    // DEBUG: log ALL incoming MQTT topics to confirm delivery
    if (topic.startsWith("sensor/chat/") || topic.startsWith("sensor/topology/")) {
      this.logger.info({ topic, len: payload.length }, "mqtt message received");
    }
    if (topic === config.mqttCollectTopic) {
      this.handleCollectTopicMessage(topic, payload);
      return;
    }

    if (topic === config.cameraCollectTopic) {
      this.handleCameraCollectTopicMessage(topic, payload);
      return;
    }

    if (this.isControlTopic(topic)) {
      await this.handleControlTopicMessage(topic, payload);
      return;
    }

    if (this.isCameraControlTopic(topic)) {
      await this.handleCameraControlTopicMessage(topic, payload);
      return;
    }

    if (topic === config.mqttAckTopic) {
      this.handleAckTopicMessage(topic, payload);
      return;
    }

    if (topic === "sensor/topology/delta" || topic === "sensor/topology/snapshot") {
      this.handleTopologyMessage(topic, payload);
      return;
    }

    if (topic.startsWith("sensor/chat/from/")) {
      this.handleChatTopicMessage(topic, payload);
      return;
    }

    if (topic === "sensor/chat/delivered") {
      this.handleChatDeliveredMessage(topic, payload);
      return;
    }

    if (topic === "sensor/handheld/online") {
      this.handleHandheldOnlineMessage(topic, payload);
      return;
    }

    if (topic === config.cameraStatusTopic) {
      this.handleCameraStatusTopicMessage(topic, payload);
    }
  }

  /** Convert hex-format addr "80.30" → decimal "128.48" to match topology format */
  private normalizeChatAddr(hexAddr: string): string {
    const parts = hexAddr.split(".");
    if (parts.length !== 2) return hexAddr;
    const u0 = parseInt(parts[0], 16);
    const u1 = parseInt(parts[1], 16);
    if (isNaN(u0) || isNaN(u1)) return hexAddr;
    return `${u0}.${u1}`;
  }

  private handleChatTopicMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid chat payload json");
      return;
    }

    const text = String(parsed.text ?? "").trim();
    if (!text) {
      return;
    }

    // STM22 sends hex-format addr (e.g. "80.30"), but topology uses
    // decimal (e.g. "128.48"). Normalize to decimal for consistency.
    const rawFrom = String(parsed.from ?? "?").trim();
    const from = this.normalizeChatAddr(rawFrom);

    const chatMsg: ChatMessage = {
      type: "chat",
      ts: Math.floor(Date.now() / 1000),
      from,
      to: `${((Number(config.mqttRegion) << 3) & 0xFF).toString(16).padStart(2, '0')}.01`,
      text,
      topic,
      recvAt: Date.now()
    };

    this.hub.broadcast(chatMsg);
    this.logger.info({ topic, from: from, rawFrom, text: text.slice(0, 40) }, "chat message relayed to frontend");
  }

  /** Handle chat delivery confirmation from root via MQTT.
   *  Published by STM32 Handle_Chat_Ack when handheld ACKs a root-originated message. */
  private handleChatDeliveredMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid chat delivered json");
      return;
    }

    const ts = typeof parsed.ts === "number" ? parsed.ts : Math.floor(Date.now() / 1000);
    const to = String(parsed.to ?? "").trim();
    const seq = typeof parsed.seq === "number" ? parsed.seq : -1;

    if (!to || seq < 0) {
      this.logger.warn({ topic, to, seq }, "chat delivered missing fields");
      return;
    }

    const delivered: ChatDeliveredMessage = {
      type: "chat_delivered",
      ts,
      to,
      seq
    };

    this.hub.broadcast(delivered);
    this.logger.info({ to, seq }, "chat delivery relayed to frontend");
  }

  /** Handle handheld online notification from STM32 root via MQTT.
   *  Published by HANDHELD_ANNOUNCE handler with retries for reliability. */
  private handleHandheldOnlineMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid handheld online json");
      return;
    }

    const addr = String(parsed.addr ?? "").trim();
    const nodeType = typeof parsed.type === "number" ? parsed.type : 3;
    if (!addr) {
      this.logger.warn({ topic }, "handheld online missing addr");
      return;
    }

    this.cache.upsertHandheld(addr, { nodeType });
    this.hub.broadcast({ type: "handheld_online", addr, nodeType, ts: Math.floor(Date.now() / 1000) });
    this.logger.info({ addr, nodeType }, "handheld online cached");
  }

  /** Publish a chat reply from frontend to handheld via MQTT.
   *  Rate-limited per destination to prevent RF collision on mesh. */
  async publishChatReply(targetAddr: string, text: string): Promise<void> {
    if (!this.connected || !this.client) {
      throw new Error("mqtt bridge offline");
    }

    // Per-destination rate limiting: ensure >= 3.5s between sends
    const lastMs = this.lastChatSendMs.get(targetAddr) ?? 0;
    const elapsed = Date.now() - lastMs;
    if (elapsed < this.CHAT_SEND_INTERVAL_MS) {
      const waitMs = this.CHAT_SEND_INTERVAL_MS - elapsed;
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }

    const topic = `sensor/chat/to/${targetAddr}`;
    await this.publish(topic, { text }, {
      qos: config.mqttPublishQos,
      retain: false
    });
    this.lastChatSendMs.set(targetAddr, Date.now());
    this.logger.info({ topic, targetAddr, text: text.slice(0, 40) }, "chat reply published");
  }

  private async handleControlTopicMessage(topic: string, payload: Buffer): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid control payload json");
      return;
    }

    if (String(parsed.source_client_id ?? "") === config.mqttClientId) {
      return;
    }

    const valid = this.normalizeCommandInput({
      reqId: String(parsed.req_id ?? ""),
      region: String(parsed.region ?? this.parseRegionFromControlTopic(topic) ?? config.mqttRegion),
      nodeAddr: String(parsed.node_addr ?? ""),
      sensorId: String(parsed.sensor_id ?? ""),
      cmd: String(parsed.cmd ?? "") as CommandKind,
      rateSec: toPositiveInt(parsed.rate_sec),
      mode: normalizeMode(parsed.mode),
      source: "mqtt"
    });

    if (!valid.ok) {
      this.logger.warn({ topic, reason: valid.reason, payload: parsed }, "reject inbound control message");
      return;
    }

    const record = this.buildCommandRecord(
      valid.value,
      "received",
      "RECEIVED",
      "command observed on control topic"
    );
    this.saveAndBroadcast(record);
  }

  private async handleCameraControlTopicMessage(topic: string, payload: Buffer): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid camera control payload json");
      return;
    }

    if (String(parsed.source_client_id ?? "") === config.mqttClientId) {
      return;
    }

    //20260410调整：设备侧严格协议不携带req_id时直接忽略，避免误报无效日志
    if (parsed.req_id === undefined || parsed.req_id === null || String(parsed.req_id).trim() === "") {
      return;
    }

    const topicParts = this.parseCameraControlTopic(topic);
    const cameraIdInput = parsed.id ?? parsed.device_id ?? topicParts?.cameraId;
    const valid = this.normalizeCameraCommandInput({
      reqId: String(parsed.req_id ?? ""),
      region: String(parsed.region ?? topicParts?.region ?? config.mqttRegion),
      cameraId: cameraIdInput !== undefined && cameraIdInput !== null ? String(cameraIdInput) : undefined,
      cmd: String(parsed.cmd ?? "") as CameraCommandKind,
      rateSec: toPositiveInt(parsed.rate_sec),
      source: "mqtt"
    });

    if (!valid.ok) {
      this.logger.warn({ topic, reason: valid.reason, payload: parsed }, "reject inbound camera control message");
      return;
    }

    const record = this.buildCameraCommandRecord(
      valid.value,
      "received",
      "RECEIVED",
      "camera command observed on control topic"
    );
    this.saveAndBroadcast(record);
  }

  private handleAckTopicMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid ack payload json");
      return;
    }

    const reqId = normalizeReqId(parsed.req_id);
    if (!reqId) {
      this.handleAckWithoutReqId(parsed, topic);
      return;
    }

    const ackStatusText = String(parsed.status ?? "").trim().toLowerCase();
    const mappedStatus = this.mapAckStatus(ackStatusText);
    const mappedCode = String(parsed.code ?? (mappedStatus === "acked" ? "ACKED" : mappedStatus.toUpperCase()));
    const mappedMsg = String(parsed.msg ?? (ackStatusText || "ack received"));

    const current = this.cache.getCommand(reqId, "narrowband");
    if (!current) {
      const fallback = this.normalizeCommandInput({
        reqId,
        region: String(parsed.region ?? config.mqttRegion),
        nodeAddr: String(parsed.node_addr ?? ""),
        sensorId: String(parsed.sensor_id ?? ""),
        cmd: String(parsed.cmd ?? "") as CommandKind,
        rateSec: toPositiveInt(parsed.rate_sec),
        mode: normalizeMode(parsed.mode),
        source: "mqtt"
      });

      if (!fallback.ok) {
        this.handleAckWithoutReqId(parsed, topic);
        return;
      }

      const record = this.buildCommandRecord(fallback.value, mappedStatus, mappedCode, mappedMsg);
      this.saveAndBroadcast(record);
      return;
    }

    const updated: CommandRecord = {
      ...current,
      status: mappedStatus,
      code: mappedCode,
      msg: mappedMsg,
      retry: toPositiveInt(parsed.retry) ?? current.retry,
      updatedAt: Date.now()
    };
    this.saveAndBroadcast(updated);
  }

  private handleAckWithoutReqId(parsed: Record<string, unknown>, topic: string): void {
    const ackStatusText = String(parsed.status ?? "").trim().toLowerCase();
    const mappedStatus = this.mapAckStatus(ackStatusText);
    const mappedCode = String(parsed.code ?? "ACK_NO_REQ_ID");
    const mappedMsg = String(parsed.msg ?? (ackStatusText || "ack received without req_id"));

    const nodeAddr = normalizeNodeAddr(String(parsed.node_addr ?? "").trim());
    if (!nodeAddr) {
      this.logger.warn({ topic, payload: parsed }, "drop ack without req_id and invalid node_addr");
      return;
    }

    const candidate = this.cache
      .listPendingCommands()
      .filter((item) => item.targetType !== "camera" && item.nodeAddr === nodeAddr)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    if (!candidate) {
      this.logger.warn({ topic, nodeAddr, payload: parsed }, "drop ack without req_id and no pending candidate");
      return;
    }

    const updated: CommandRecord = {
      ...candidate,
      status: mappedStatus,
      code: mappedCode,
      msg: `ack fallback by node_addr: ${mappedMsg}`,
      retry: toPositiveInt(parsed.retry) ?? candidate.retry,
      updatedAt: Date.now()
    };
    this.saveAndBroadcast(updated);
  }

  private handleCollectTopicMessage(topic: string, payload: Buffer): void {
    if (!this.onTelemetry) {
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid collect payload json");
      return;
    }

    if (String(parsed.source_client_id ?? "") === config.mqttClientId) {
      //20260409新增：忽略本桥接发布的telemetry，避免订阅回环导致前端重复点
      return;
    }

    const nodeAddr = normalizeNodeAddr(String(parsed.node_addr ?? "").trim());
    if (!nodeAddr) {
      this.logger.warn({ topic, payload: parsed }, "drop collect payload with invalid node_addr");
      return;
    }

    const sidRaw = parsed.sid;
    const sidNum = typeof sidRaw === "number" ? sidRaw : (typeof sidRaw === "string" ? Number(sidRaw) : undefined);

    const metricsRaw = parsed.metrics;
    const metricsObj = (metricsRaw && typeof metricsRaw === "object") ? (metricsRaw as Record<string, unknown>) : {};
    const metricValue = (value: unknown): number | undefined => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string") {
        const parsedNum = Number(value);
        if (Number.isFinite(parsedNum)) return parsedNum;
      }
      return undefined;
    };
    const metrics: MetricMap = {
      temp: metricValue(metricsObj.temp),
      humi: metricValue(metricsObj.humi),
      light: metricValue(metricsObj.light)
    };

    const recvTs = normalizeEventTimestamp(parsed.ts);
    const fcRaw = Number(parsed.fc);
    const fc = Number.isFinite(fcRaw) ? fcRaw : 0;

    const event: NormalizedEvent = {
      recvTs,
      source: "json",
      telemetryType: "narrowband",
      functionCode: fc,
      region: String(parsed.region ?? config.mqttRegion),
      root: String(parsed.root_addr ?? `root-${parsed.region ?? config.mqttRegion}`),
      node: nodeAddr,
      sensorId: Number.isFinite(sidNum as number) ? Number(sidNum) : undefined,
      sensorIdChar: Number.isFinite(sidNum as number) ? String(sidNum) : undefined,
      metrics,
      payloadHex: payload.toString("hex"),
      declaredPayloadLen: payload.length,
      payloadLen: payload.length,
      tailValid: null
    };

    this.onTelemetry(event);
  }

  private handleCameraCollectTopicMessage(topic: string, payload: Buffer): void {
    if (!this.onTelemetry) {
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid camera collect payload json");
      return;
    }

    if (String(parsed.source_client_id ?? "") === config.mqttClientId) {
      return;
    }

    const region = normalizeRegion(parsed.region ?? config.mqttRegion);
    const cameraId = normalizeCameraId(parsed.id ?? parsed.device_id);
    if (!region || !cameraId) {
      this.logger.warn({ topic, payload: parsed }, "drop camera collect payload with invalid region or id");
      return;
    }

    const metricsRaw = parsed.metrics;
    const metricsObj = (metricsRaw && typeof metricsRaw === "object") ? (metricsRaw as Record<string, unknown>) : {};
    const metricValue = (value: unknown): number | undefined => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string") {
        const parsedNum = Number(value);
        if (Number.isFinite(parsedNum)) return parsedNum;
      }
      return undefined;
    };

    const event: NormalizedEvent = {
      recvTs: normalizeEventTimestamp(parsed.ts),
      source: "json",
      telemetryType: "camera",
      functionCode: 0,
      region,
      root: `camera-root-${region}`,
      node: `camera.${cameraId}`,
      cameraId,
      cameraKey: `${region}|${cameraId}`,
      metrics: {
        temp: metricValue(metricsObj.temp),
        humi: metricValue(metricsObj.humi),
        light: metricValue(metricsObj.light)
      },
      payloadHex: payload.toString("hex"),
      declaredPayloadLen: payload.length,
      payloadLen: payload.length,
      tailValid: null
    };

    this.onTelemetry(event);
    void this.ensureCameraStatusAutoQueried(region, cameraId);
  }

  private handleCameraStatusTopicMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid camera status payload json");
      return;
    }

    const region = normalizeRegion(parsed.region ?? config.mqttRegion);
    const cameraId = normalizeCameraId(parsed.device_id ?? parsed.id);
    if (!region || !cameraId) {
      this.logger.warn({ topic, payload: parsed }, "drop camera status payload with invalid region or id");
      return;
    }

    const resultRaw = parsed.result;
    const resultObj = (resultRaw && typeof resultRaw === "object") ? (resultRaw as Record<string, unknown>) : {};
    const rateSec = toPositiveInt(resultObj.rate_sec);
    const state = String(resultObj.state ?? "").trim() || undefined;
    const entry: CameraStatusEntry = {
      cameraKey: `${region}|${cameraId}`,
      region,
      cameraId,
      state,
      rateSec,
      hasQueried: true,
      updatedAt: Date.now(),
      raw: parsed
    };

    this.cache.saveCameraStatus(entry);
    this.hub.broadcast({ type: "camera_status", data: entry });

    const pendingCandidate = this.cache
      .listPendingCommands()
      .filter((item) => {
        if (item.targetType !== "camera") {
          return false;
        }
        if (item.cmd !== "status") {
          return false;
        }
        if (item.region !== region) {
          return false;
        }
        if (item.cameraId && item.cameraId !== cameraId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    if (!pendingCandidate) {
      return;
    }

    const updated = this.toNextStatus(
      pendingCandidate,
      "acked",
      "STATUS_REPORTED",
      `camera status received: ${state ?? "unknown"}`
    );
    this.saveAndBroadcast(updated);
  }

  private handleTopologyMessage(topic: string, payload: Buffer): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.logger.warn({ topic }, "ignore invalid topology payload json");
      return;
    }

    const msg = parsed as unknown as TopologyMessage;
    const nodeTypeRaw = parsed.node_type as number | undefined;
    const nodeType = typeof nodeTypeRaw === "number" ? nodeTypeRaw : undefined;
    this.logger.info({ topic, op: (msg as TopologyDelta).op, dest: (msg as TopologyDelta).dest, nodeType },
      "topology msg received");
    this.hub.broadcast(msg);

    //20260618新增：拓扑消息同步落盘，解决页面刷新后拓扑图清空问题
    if (msg.type === "snapshot") {
      this.cache.saveTopologySnapshot(msg as TopologySnapshot);
    } else if (msg.type === "delta") {
      this.cache.saveTopologyDelta(msg as TopologyDelta);
    }

    // Track handheld presence from topology node_type field
    if (msg.type === "delta" && nodeType === 3) {  // LORA_HANDHELD
      const dest = String(parsed.dest ?? "").trim();
      this.logger.info({ nodeType, dest, op: (msg as TopologyDelta).op }, "handheld delta received");
      if (dest) {
        const delta = msg as TopologyDelta;
        if (delta.op === "add" || delta.op === "update") {
          this.cache.upsertHandheld(dest, { nodeType });
        } else if (delta.op === "remove") {
          this.cache.markHandheldOffline(dest);
        }
      }
    } else if (msg.type === "snapshot") {
      // Snapshot has nodes[] array, each with id + node_type
      const snap = msg as TopologySnapshot;
      const nodes = Array.isArray(snap.nodes) ? snap.nodes : [];
      for (const node of nodes) {
        const nt = typeof node.node_type === "number" ? node.node_type : undefined;
        if (nt === 3 && node.id) {
          this.logger.info({ nodeType: nt, dest: node.id }, "handheld from snapshot");
          this.cache.upsertHandheld(node.id, { nodeType: nt });
        }
      }
    }
  }

  private mapAckStatus(statusText: string): CommandStatus {
    if (ACK_TIMEOUT_STATUS.has(statusText)) {
      return "timeout";
    }
    if (ACK_FAIL_STATUS.has(statusText)) {
      return "failed";
    }
    if (ACK_OK_STATUS.has(statusText)) {
      return "acked";
    }
    return "acked";
  }

  private async resolvePendingTimeouts(): Promise<void> {
    if (this.timeoutBusy) {
      return;
    }

    this.timeoutBusy = true;
    try {
      const now = Date.now();
      const pendingList = this.cache.listPendingCommands();

      for (const pending of pendingList) {
        if (pending.status !== "pending" && pending.status !== "sent" && pending.status !== "received") {
          continue;
        }

        if (now - pending.updatedAt < config.commandAckTimeoutMs) {
          continue;
        }

        if (pending.retry < config.commandRetryTimes && this.connected && this.client) {
          try {
            //20260409新增：ACK超时后按配置进行同连接重发，避免多客户端并发重放
            if (pending.targetType === "camera") {
              await this.publishCameraControlRecord(pending);
            } else {
              await this.publishControlRecord(pending);
            }
            const retryRecord: CommandRecord = {
              ...pending,
              status: "sent",
              code: "RETRY_SENT",
              msg: `ack timeout, retry ${pending.retry + 1}/${config.commandRetryTimes}`,
              retry: pending.retry + 1,
              updatedAt: Date.now()
            };
            this.saveAndBroadcast(retryRecord);
            continue;
          } catch (error) {
            const reason = error instanceof Error ? error.message : "retry publish failed";
            const failed = this.toNextStatus(pending, "failed", "RETRY_FAILED", reason);
            this.saveAndBroadcast(failed);
            continue;
          }
        }

        const timeoutRecord = this.toNextStatus(pending, "timeout", "ACK_TIMEOUT", "no ack within timeout window");
        this.saveAndBroadcast(timeoutRecord);
      }
    } finally {
      this.timeoutBusy = false;
    }
  }

  private async publishControlRecord(record: CommandRecord): Promise<void> {
    const payload: Record<string, unknown> = {
      region: record.region,
      node_addr: record.nodeAddr,
      sensor_id: record.sensorId,
      req_id: Number(record.reqId),
      cmd: record.cmd,
      source_client_id: config.mqttClientId
    };

    if (record.cmd === "set_rate") {
      payload.rate_sec = record.rateSec;
    }

    if (record.cmd === "set_mode") {
      payload.mode = record.mode;
    }

    await this.publish(this.getControlTopic(record.region), payload, {
      qos: config.mqttPublishQos,
      retain: config.mqttRetain
    });
  }

  private async publishCameraControlRecord(record: CommandRecord): Promise<void> {
    const payload: Record<string, unknown> = {
      type: "sensor",
      cmd: record.cmd
    };

    if (record.cmd === "set_rate") {
      payload.rate_sec = record.rateSec;
    }

    const topic = this.getCameraControlTopic(record.region, record.cameraId);
    await this.publish(topic, payload, {
      qos: config.mqttPublishQos,
      retain: config.mqttRetain
    });
  }

  private publish(topic: string, payload: Record<string, unknown>, options: IClientPublishOptions): Promise<void> {
    if (!this.client) {
      return Promise.reject(new Error("mqtt client unavailable"));
    }

    return new Promise((resolve, reject) => {
      this.client?.publish(topic, JSON.stringify(payload), options, (error) => {
        if (error) {
          this.lastError = error.message;
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  private getControlTopic(region: string = config.mqttRegion): string {
    return buildControlTopic(config.mqttControlTopicPrefix, region);
  }

  private getCameraControlTopic(region: string = config.mqttRegion, cameraId?: string): string {
    return buildCameraControlTopic(config.cameraControlTopicPrefix, region, cameraId);
  }

  private getControlTopicWildcard(): string {
    return buildControlTopicWildcard(config.mqttControlTopicPrefix);
  }

  private getCameraControlRegionWildcard(): string {
    return buildCameraControlWildcard(config.cameraControlTopicPrefix, false);
  }

  private getCameraControlDeviceWildcard(): string {
    return buildCameraControlWildcard(config.cameraControlTopicPrefix, true);
  }

  private isControlTopic(topic: string): boolean {
    const cleanPrefix = config.mqttControlTopicPrefix.endsWith("/")
      ? config.mqttControlTopicPrefix.slice(0, -1)
      : config.mqttControlTopicPrefix;
    if (!topic.startsWith(`${cleanPrefix}/`)) {
      return false;
    }
    const suffix = topic.slice(cleanPrefix.length + 1);
    return suffix.length > 0 && suffix.indexOf("/") < 0;
  }

  private isCameraControlTopic(topic: string): boolean {
    return this.parseCameraControlTopic(topic) !== undefined;
  }

  private hasPendingCameraStatusCommand(region: string, cameraId: string): boolean {
    return this.cache.listPendingCommands().some((item) => {
      if (item.targetType !== "camera") {
        return false;
      }
      if (item.cmd !== "status") {
        return false;
      }
      if (item.region !== region) {
        return false;
      }
      if (item.cameraId && item.cameraId !== cameraId) {
        return false;
      }
      return true;
    });
  }

  private nextAutoReqId(): string {
    const span = REQ_ID_MAX - REQ_ID_MIN + 1;
    for (let attempt = 0; attempt < span; attempt += 1) {
      this.autoReqIdCursor += 1;
      if (this.autoReqIdCursor > REQ_ID_MAX) {
        this.autoReqIdCursor = REQ_ID_MIN;
      }

      const candidate = String(this.autoReqIdCursor);
      if (!this.cache.getCommand(candidate, "camera")) {
        return candidate;
      }
    }

    return String(((Date.now() % REQ_ID_MAX) || REQ_ID_MIN));
  }

  private async ensureCameraStatusAutoQueried(region: string, cameraId: string): Promise<void> {
    if (!this.connected || !this.client) {
      return;
    }

    const cameraKey = `${region}|${cameraId}`;
    if (this.cameraAutoQueryAttempted.has(cameraKey)) {
      return;
    }

    const status = this.cache.getCameraStatus(region, cameraId);
    const hasState = typeof status?.state === "string" && status.state.trim().length > 0;
    const hasRate = Number.isFinite(status?.rateSec);
    if (hasState || hasRate) {
      return;
    }

    if (this.hasPendingCameraStatusCommand(region, cameraId)) {
      return;
    }

    this.cameraAutoQueryAttempted.add(cameraKey);

    //20260410新增：camera接入后若无可用配置则自动补发status，避免前端长期显示“未查询”
    const reqId = this.nextAutoReqId();
    const record = await this.dispatchCameraCommand({
      reqId,
      region,
      cameraId,
      cmd: "status",
      source: "mqtt"
    });

    if (record.status === "failed") {
      this.logger.warn({ region, cameraId, reqId, msg: record.msg }, "auto camera status query failed");
      return;
    }

    this.logger.info({ region, cameraId, reqId, status: record.status }, "auto camera status query dispatched");
  }

  private parseRegionFromControlTopic(topic: string): string | undefined {
    const cleanPrefix = config.mqttControlTopicPrefix.endsWith("/")
      ? config.mqttControlTopicPrefix.slice(0, -1)
      : config.mqttControlTopicPrefix;
    if (!topic.startsWith(`${cleanPrefix}/`)) {
      return undefined;
    }
    const regionPart = topic.slice(cleanPrefix.length + 1);
    const normalized = normalizeRegion(regionPart);
    return normalized ?? undefined;
  }

  private parseCameraControlTopic(topic: string): { region: string; cameraId?: string } | undefined {
    const cleanPrefix = config.cameraControlTopicPrefix.endsWith("/")
      ? config.cameraControlTopicPrefix.slice(0, -1)
      : config.cameraControlTopicPrefix;

    if (!topic.startsWith(`${cleanPrefix}/`)) {
      return undefined;
    }

    const suffix = topic.slice(cleanPrefix.length + 1);
    const parts = suffix.split("/");
    if (parts.length !== 1 && parts.length !== 2) {
      return undefined;
    }

    const region = normalizeRegion(parts[0]);
    if (!region) {
      return undefined;
    }

    if (parts.length === 1) {
      return { region };
    }

    const cameraId = normalizeCameraId(parts[1]);
    if (!cameraId) {
      return undefined;
    }

    return { region, cameraId };
  }

  private saveAndBroadcast(record: CommandRecord): void {
    this.cache.saveCommand(record);
    this.hub.broadcast({ type: "command", data: record });
  }

  private buildRejectedRecord(input: Partial<CommandDispatchInput>, reason: string): CommandRecord {
    const now = Date.now();
    return {
      reqId: String(input.reqId ?? "").trim() || `invalid-${now}`,
      region: String(input.region ?? config.mqttRegion).trim() || config.mqttRegion,
      nodeAddr: String(input.nodeAddr ?? "").trim() || "invalid",
      sensorId: normalizeSensorId(input.sensorId ?? "") ?? "?",
      cmd: (input.cmd as CommandKind) ?? "set_rate",
      targetType: "narrowband",
      rateSec: input.rateSec,
      mode: input.mode,
      source: input.source ?? "ui",
      status: "failed",
      code: "INVALID_COMMAND",
      msg: reason,
      retry: 0,
      createdAt: now,
      updatedAt: now
    };
  }

  private buildRejectedCameraRecord(input: Partial<CameraCommandDispatchInput>, reason: string): CommandRecord {
    const now = Date.now();
    const cameraId = normalizeCameraId(input.cameraId);
    const region = normalizeRegion(input.region ?? config.mqttRegion) ?? config.mqttRegion;
    return {
      reqId: String(input.reqId ?? "").trim() || `invalid-camera-${now}`,
      region,
      nodeAddr: cameraId ? `camera/${cameraId}` : "camera/*",
      sensorId: cameraId ?? "*",
      cmd: (input.cmd as CommandKind) ?? "set_rate",
      targetType: "camera",
      cameraId,
      cameraKey: cameraId ? `${region}|${cameraId}` : undefined,
      rateSec: input.rateSec,
      source: input.source ?? "ui",
      status: "failed",
      code: "INVALID_CAMERA_COMMAND",
      msg: reason,
      retry: 0,
      createdAt: now,
      updatedAt: now
    };
  }

  private buildCommandRecord(value: NormalizedCommandInput, status: CommandStatus, code: string, msg: string): CommandRecord {
    const now = Date.now();
    return {
      reqId: value.reqId,
      region: value.region,
      nodeAddr: value.nodeAddr,
      sensorId: value.sensorId,
      cmd: value.cmd,
      targetType: "narrowband",
      rateSec: value.rateSec,
      mode: value.mode,
      source: value.source,
      status,
      code,
      msg,
      retry: 0,
      createdAt: now,
      updatedAt: now
    };
  }

  private buildCameraCommandRecord(value: NormalizedCameraCommandInput, status: CommandStatus, code: string, msg: string): CommandRecord {
    const now = Date.now();
    const cameraId = value.cameraId;
    return {
      reqId: value.reqId,
      region: value.region,
      nodeAddr: cameraId ? `camera/${cameraId}` : "camera/*",
      sensorId: cameraId ?? "*",
      cmd: value.cmd,
      targetType: "camera",
      cameraId,
      cameraKey: cameraId ? `${value.region}|${cameraId}` : undefined,
      rateSec: value.rateSec,
      source: value.source,
      status,
      code,
      msg,
      retry: 0,
      createdAt: now,
      updatedAt: now
    };
  }

  private toNextStatus(record: CommandRecord, status: CommandStatus, code: string, msg: string): CommandRecord {
    return {
      ...record,
      status,
      code,
      msg,
      updatedAt: Date.now()
    };
  }

  private normalizeCommandInput(input: Partial<CommandDispatchInput>): CommandValidationResult {
    const reqId = normalizeReqId(input.reqId);
    if (!reqId) {
      return { ok: false, reason: "req_id must be integer in [1,65535]" };
    }

    const region = normalizeRegion(input.region ?? config.mqttRegion);
    if (!region) {
      return { ok: false, reason: "region must be positive integer" };
    }

    const nodeAddrRaw = String(input.nodeAddr ?? "").trim();
    const nodeAddr = normalizeNodeAddr(nodeAddrRaw);
    if (!nodeAddr) {
      return { ok: false, reason: "node_addr must be valid address like 200.48" };
    }

    const sensorId = normalizeSensorId(input.sensorId);
    if (!sensorId) {
      return { ok: false, reason: "sensor_id must be 0-9 or *" };
    }

    if (input.cmd !== "set_rate" && input.cmd !== "set_mode") {
      return { ok: false, reason: "cmd must be set_rate or set_mode" };
    }

    const cmd = input.cmd;
    const rateSec = toPositiveInt(input.rateSec);
    const mode = normalizeMode(input.mode);

    if (cmd === "set_rate") {
      if (!rateSec || rateSec < 30 || rateSec > 600) {
        return { ok: false, reason: "set_rate requires rate_sec in [30,600]" };
      }
    }

    if (cmd === "set_mode") {
      if (!mode) {
        return { ok: false, reason: "set_mode requires mode normal/emg" };
      }
    }

    return {
      ok: true,
      value: {
        reqId,
        region,
        nodeAddr,
        sensorId,
        cmd,
        rateSec,
        mode,
        source: input.source ?? "ui"
      }
    };
  }

  private normalizeCameraCommandInput(input: Partial<CameraCommandDispatchInput>): CameraCommandValidationResult {
    const reqId = normalizeReqId(input.reqId);
    if (!reqId) {
      return { ok: false, reason: "req_id must be integer in [1,65535]" };
    }

    const region = normalizeRegion(input.region ?? config.mqttRegion);
    if (!region) {
      return { ok: false, reason: "region must be positive integer" };
    }

    if (input.cmd !== "set_rate" && input.cmd !== "status") {
      return { ok: false, reason: "cmd must be set_rate or status" };
    }

    const cameraId = normalizeCameraId(input.cameraId);
    if (input.cameraId !== undefined && input.cameraId !== null && input.cameraId !== "" && !cameraId) {
      return { ok: false, reason: "camera id must be 5 digits" };
    }

    const rateSec = toPositiveInt(input.rateSec);
    if (input.cmd === "set_rate") {
      if (!rateSec || rateSec < 5 || rateSec > 600) {
        return { ok: false, reason: "set_rate requires rate_sec in [5,600]" };
      }
    }

    return {
      ok: true,
      value: {
        reqId,
        region,
        cameraId,
        cmd: input.cmd,
        rateSec,
        source: input.source ?? "ui"
      }
    };
  }
}
