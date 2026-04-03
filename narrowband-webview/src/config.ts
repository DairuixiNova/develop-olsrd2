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
