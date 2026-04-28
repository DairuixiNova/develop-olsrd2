import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const defaultCacheDataDir = path.resolve(currentDir, "../../mqtt-webview/mqtt-collector/data");

function toInt(input: string | undefined, fallbackValue: number): number {
  if (!input) return fallbackValue;
  const value = Number(input);
  return Number.isFinite(value) ? value : fallbackValue;
}

function toPositiveInt(input: string | undefined, fallbackValue: number, min = 1): number {
  const value = toInt(input, fallbackValue);
  return Math.max(min, value);
}

function toBool(input: string | undefined, fallbackValue: boolean): boolean {
  if (!input) return fallbackValue;
  const normalized = input.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  return fallbackValue;
}

function toPort(input: string | undefined, fallbackValue: number): number {
  const value = toInt(input, fallbackValue);
  return Math.max(1, Math.min(65535, value));
}

function toQos(input: string | undefined, fallbackValue: 0 | 1 | 2): 0 | 1 | 2 {
  const value = toInt(input, fallbackValue);
  if (value <= 0) return 0;
  if (value === 1) return 1;
  return 2;
}

function toCsvList(input: string | undefined, fallback: string[]): string[] {
  if (!input) return fallback;
  const values = input
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return values.length > 0 ? values : fallback;
}

export const config = {
  udpHost: process.env.UDP_HOST ?? "0.0.0.0",
  udpPort: toPort(process.env.UDP_PORT, 5000),
  udpMaxPacketBytes: toPositiveInt(process.env.UDP_MAX_PACKET_BYTES, 4096, 64),
  udpRecvBufferBytes: toPositiveInt(process.env.UDP_RECV_BUFFER_BYTES, 1024 * 1024, 1024),
  udpRestartDelayMs: toPositiveInt(process.env.UDP_RESTART_DELAY_MS, 1000, 100),
  jsonParseWarnIntervalMs: toPositiveInt(process.env.JSON_PARSE_WARN_INTERVAL_MS, 10000, 500),
  invalidFrameWarnIntervalMs: toPositiveInt(process.env.INVALID_FRAME_WARN_INTERVAL_MS, 2000, 200),
  jsonParseLogPreview: toBool(process.env.JSON_PARSE_LOG_PREVIEW, false),
  strictTailValidation: toBool(process.env.STRICT_TAIL_VALIDATION, false),
  udpRateWindowMs: toPositiveInt(process.env.UDP_RATE_WINDOW_MS, 1000, 100),
  udpRateGlobalPerWindow: toPositiveInt(process.env.UDP_RATE_GLOBAL_PER_WINDOW, 2000, 1),
  udpRatePerSourcePerWindow: toPositiveInt(process.env.UDP_RATE_PER_SOURCE_PER_WINDOW, 300, 1),
  udpRateMaxTrackedSources: toPositiveInt(process.env.UDP_RATE_MAX_TRACKED_SOURCES, 4096, 128),
  udpRateByIpOnly: toBool(process.env.UDP_RATE_BY_IP_ONLY, true),
  httpHost: process.env.HTTP_HOST ?? "0.0.0.0",
  httpPort: toPort(process.env.HTTP_PORT, 8080),
  historyLimit: toPositiveInt(process.env.HISTORY_LIMIT, 5000, 1),
  wsPath: process.env.WS_PATH ?? "/ws/live",
  mqttBridgeEnabled: toBool(process.env.MQTT_BRIDGE_ENABLED, true),
  mqttBrokerUrl: process.env.MQTT_BROKER_URL ?? "mqtt://127.0.0.1:1883",
  mqttClientId: process.env.MQTT_CLIENT_ID ?? `narrowband-bridge-${process.pid}`,
  mqttUsername: process.env.MQTT_USERNAME ?? "",
  mqttPassword: process.env.MQTT_PASSWORD ?? "",
  mqttRegion: process.env.MQTT_REGION ?? "1",
  mqttCollectTopic: process.env.MQTT_COLLECT_TOPIC ?? "sensor/collect",
  mqttControlTopicPrefix: process.env.MQTT_CONTROL_TOPIC_PREFIX ?? "sensor/control",
  mqttAckTopic: process.env.MQTT_ACK_TOPIC ?? "sensor/ack",
  cameraCollectTopic: process.env.CAMERA_COLLECT_TOPIC ?? "camerasensor/collect",
  cameraControlTopicPrefix: process.env.CAMERA_CONTROL_TOPIC_PREFIX ?? "camerasensor/control",
  cameraStatusTopic: process.env.CAMERA_STATUS_TOPIC ?? "camerasensor/status",
  mqttPublishQos: toQos(process.env.MQTT_PUBLISH_QOS, 1),
  mqttSubscribeQos: toQos(process.env.MQTT_SUBSCRIBE_QOS, 1),
  mqttRetain: toBool(process.env.MQTT_RETAIN, false),
  mqttReconnectMs: toPositiveInt(process.env.MQTT_RECONNECT_MS, 5000, 1000),
  mqttConnectTimeoutMs: toPositiveInt(process.env.MQTT_CONNECT_TIMEOUT_MS, 30000, 1000),
  commandAckTimeoutMs: toPositiveInt(process.env.COMMAND_ACK_TIMEOUT_MS, 120000, 1000),
  commandRetryTimes: toPositiveInt(process.env.COMMAND_RETRY_TIMES, 2, 0),
  commandHistoryLimit: toPositiveInt(process.env.COMMAND_HISTORY_LIMIT, 500, 1),
  cacheDataDir: process.env.NB_CACHE_DATA_DIR ?? defaultCacheDataDir,
  cacheRetentionDays: toPositiveInt(process.env.NB_CACHE_RETENTION_DAYS, 7, 1),
  cachePendingRetentionHours: toPositiveInt(process.env.NB_CACHE_PENDING_HOURS, 24, 1),
  cacheSnapshotRetentionHours: toPositiveInt(process.env.NB_CACHE_SNAPSHOT_HOURS, 48, 1),
  cacheCleanIntervalMs: toPositiveInt(process.env.NB_CACHE_CLEAN_INTERVAL_MS, 60 * 60 * 1000, 1000),
  cacheMaxRecords: toPositiveInt(process.env.NB_CACHE_MAX_RECORDS, 30000, 100),
  clearHistoryToken: process.env.CLEAR_HISTORY_TOKEN ?? "",
  corsAllowAll: toBool(process.env.CORS_ALLOW_ALL, false),
  corsAllowedOrigins: toCsvList(process.env.CORS_ALLOWED_ORIGINS, [
    "http://127.0.0.1:8080",
    "http://localhost:8080",
    "http://127.0.0.1:5173",
    "http://localhost:5173"
  ]),
  staticNoStore: toBool(process.env.STATIC_NO_STORE, process.env.NODE_ENV !== "production")
};
