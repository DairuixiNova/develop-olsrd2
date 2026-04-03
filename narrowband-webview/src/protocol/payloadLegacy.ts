import type { MetricMap } from "../types.js";

function extractMetric(rawText: string, key: string): number | undefined {
  const regex = new RegExp(`${key}:(-?\\d+)`, "i");
  const match = rawText.match(regex);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

export interface LegacyPayloadParsed {
  sensorId: number;
  sensorIdChar: string;
  rawText: string;
  metrics: MetricMap;
}

export function parseLegacyPayload(payload: Buffer): LegacyPayloadParsed | null {
  if (payload.length < 2) {
    return null;
  }

  const sensorId = payload[0];
  const sensorIdChar = String.fromCharCode(sensorId);
  // Legacy sensor_connect链路约定首字节为ASCII数字字符（'0'/'1'等）
  if (sensorId < 0x30 || sensorId > 0x39) {
    return null;
  }

  const rawText = payload.subarray(1).toString("utf8").replace(/\0+$/g, "");

  // 至少应包含一个已知指标关键字，否则按unknown处理
  const hasKnownMetric = /temp:|humi:|light:/i.test(rawText);
  if (!hasKnownMetric) {
    return null;
  }

  const metrics: MetricMap = {
    temp: extractMetric(rawText, "temp"),
    humi: extractMetric(rawText, "humi"),
    light: extractMetric(rawText, "light")
  };

  return {
    sensorId,
    sensorIdChar,
    rawText,
    metrics
  };
}
