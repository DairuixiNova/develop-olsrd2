export interface RootUdpFrame {
  functionCode: number;
  rootAddr: [number, number];
  nodeAddr: [number, number];
  declaredPayloadLen: number;
  payload: Buffer;
  tailValid: boolean | null;
  packetLength: number;
}

export type FrameParseResult =
  | { ok: true; frame: RootUdpFrame }
  | { ok: false; reason: string };

export interface MetricMap {
  temp?: number;
  humi?: number;
  light?: number;
}

export type TelemetryType = "narrowband" | "camera";

export interface NormalizedEvent {
  recvTs: number;
  source: "json" | "unknown";
  telemetryType?: TelemetryType;
  functionCode: number;
  region?: string;
  root: string;
  node: string;
  sensorId?: number;
  sensorIdChar?: string;
  cameraId?: string;
  cameraKey?: string;
  metrics: MetricMap;
  rawText?: string;
  payloadHex: string;
  declaredPayloadLen: number;
  payloadLen: number;
  tailValid: boolean | null;
}

export interface BackendStats {
  udpPackets: number;
  frameParseErrors: number;
  jsonParseFailures: number;
  jsonPayloads: number;
  unknownPayloads: number;
  droppedPackets: number;
  oversizedPackets: number;
  rateLimitedPackets: number;
  udpRestartCount: number;
  counterSaturated: boolean;
  lastPacketAt: number;
}

export type CommandKind = "set_rate" | "set_mode" | "status";

export type CommandSource = "ui" | "mqtt";

export type CommandTargetType = "narrowband" | "camera";

export type CommandStatus = "pending" | "sent" | "received" | "acked" | "timeout" | "failed";

export interface CommandDispatchInput {
  reqId: string;
  region?: string;
  nodeAddr: string;
  sensorId: string;
  cmd: CommandKind;
  rateSec?: number;
  mode?: "normal" | "emg";
  source: CommandSource;
}

export interface CameraCommandDispatchInput {
  reqId: string;
  region?: string;
  cameraId?: string;
  cmd: "set_rate" | "status";
  rateSec?: number;
  source: CommandSource;
}

export interface CommandRecord {
  reqId: string;
  region: string;
  nodeAddr: string;
  sensorId: string;
  cmd: CommandKind;
  targetType?: CommandTargetType;
  cameraId?: string;
  cameraKey?: string;
  rateSec?: number;
  mode?: "normal" | "emg";
  source: CommandSource;
  status: CommandStatus;
  code: string;
  msg: string;
  retry: number;
  createdAt: number;
  updatedAt: number;
}

export interface MqttBridgeStatus {
  enabled: boolean;
  connected: boolean;
  brokerUrl: string;
  clientId: string;
  collectTopic: string;
  controlTopic: string;
  ackTopic: string;
  cameraCollectTopic?: string;
  cameraControlTopic?: string;
  cameraStatusTopic?: string;
  lastError?: string;
  lastConnectedAt?: number;
}

export interface CameraStatusEntry {
  cameraKey: string;
  region: string;
  cameraId: string;
  state?: string;
  rateSec?: number;
  hasQueried: boolean;
  updatedAt: number;
  raw?: Record<string, unknown>;
}

/* ── Topology types (AP1 → backend → frontend) ── */

export interface TopologyNode {
  id: string;          // e.g. "200.48"
  valid: number;       // 1 = active, 0 = inactive
  lastSeen?: number;   // unix seconds
  node_type?: number;  // 3 = LORA_HANDHELD
}

export interface TopologyLink {
  source: string;      // nexthop address
  target: string;      // dest address
  cost: number;
  valid: number;       // 1 = active, 0 = inactive
}

export interface TopologySnapshot {
  type: "snapshot";
  ts: number;
  nodes: TopologyNode[];
  links: TopologyLink[];
}

export interface TopologyDelta {
  type: "delta";
  ts: number;
  op: "add" | "update" | "remove";
  dest: string;
  nexthop: string;
  cost: number;
  valid: number;
  reason?: string;
  suppress_count?: number;
  /** Node type from neighbor table (3 = LORA_HANDHELD, 0 = unknown) */
  node_type?: number;
}

export type TopologyMessage = TopologySnapshot | TopologyDelta;

/* ── Narrowband Chat types (handheld ↔ frontend via MQTT bridge) ── */

export interface ChatMessage {
  /** Message type for WebSocket routing */
  type: "chat";
  /** Unix timestamp (seconds) from the sending device */
  ts: number;
  /** Sender address in "u8[1].u8[0]" format (e.g. "60.01") */
  from: string;
  /** Recipient address — typically "0.01" (root node) */
  to: string;
  /** Chat text content */
  text: string;
  /** MQTT topic this message was received on */
  topic?: string;
  /** Client receive timestamp (milliseconds) */
  recvAt: number;
}

export interface ChatSendRequest {
  /** Target handheld address hex string (2-char hex, e.g. "60") */
  targetAddr: string;
  /** Message text */
  text: string;
}

/* ── Chat delivery confirmation (root → frontend via MQTT) ── */

export interface ChatDeliveredMessage {
  type: "chat_delivered";
  /** Unix timestamp (seconds) from root node */
  ts: number;
  /** Target handheld address hex string (e.g. "80") */
  to: string;
  /** Delivered message seq number */
  seq: number;
}

/* ── Handheld terminal online status (root → frontend via topology delta/snapshot) ── */

export interface HandheldTerminal {
  /** Rime address in "u8[1].u8[0]" format (e.g. "128.48" → "48.80") */
  addr: string;
  /** NSM-U1 module address hex (e.g. "C080") */
  mod?: string;
  /** Node type (3 = LORA_HANDHELD) */
  nodeType: number;
  /** Online status */
  online: boolean;
  /** Last seen timestamp (milliseconds) */
  lastSeen: number;
}
