export interface RootJsonPayload {
  ver?: number;
  ts?: number;
  v?: number;
  fc?: number;
  region?: number | string;
  root_addr?: string;
  node_addr?: string;
  payload_len?: number;
  tail_hex?: string;
  r?: string;
  n?: string;
  sid?: number | string;
  sensor_id?: number | string;
  metrics?: Record<string, unknown>;
  tu?: number;
  m?: Record<string, unknown>;
  temp?: number | string;
  humi?: number | string;
  light?: number | string;
  raw?: string;
  [key: string]: unknown;
}

export type JsonParseErrorReason = "utf8-invalid" | "json-invalid";

export interface JsonParseErrorContext {
  reason: JsonParseErrorReason;
  textPreview?: string;
}

export function tryParseJsonPayload(payload: Buffer): {
  obj: RootJsonPayload;
  text: string;
} | null;
export function tryParseJsonPayload(
  payload: Buffer,
  onParseError?: (context: JsonParseErrorContext) => void
): {
  obj: RootJsonPayload;
  text: string;
} | null;
export function tryParseJsonPayload(
  payload: Buffer,
  onParseError?: (context: JsonParseErrorContext) => void
): {
  obj: RootJsonPayload;
  text: string;
} | null {
  //20260403新增：使用严格UTF-8解码，避免无效字节被U+FFFD静默替换后误入JSON链路
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(payload).trim();
  } catch {
    //20260403新增：仅在可能为JSON开头时上报UTF-8解析失败，减少二进制噪声日志
    if (payload.length > 0 && payload[0] === 0x7b) {
      onParseError?.({ reason: "utf8-invalid" });
    }
    return null;
  }

  if (!text || text[0] !== "{") {
    return null;
  }

  try {
    const obj = JSON.parse(text) as RootJsonPayload;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return null;
    }
    return { obj, text };
  } catch {
    onParseError?.({ reason: "json-invalid", textPreview: text.slice(0, 120) });
    return null;
  }
}
