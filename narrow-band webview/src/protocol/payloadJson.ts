export interface RootJsonPayload {
  ver?: number;
  ts?: number;
  v?: number;
  fc?: number;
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

export function tryParseJsonPayload(payload: Buffer): {
  obj: RootJsonPayload;
  text: string;
} | null {
  const text = payload.toString("utf8").trim();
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
    return null;
  }
}
