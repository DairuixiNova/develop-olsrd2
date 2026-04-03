import { formatAddr } from "../protocol/rootFrame.js";
import type { LegacyPayloadParsed } from "../protocol/payloadLegacy.js";
import type { RootJsonPayload } from "../protocol/payloadJson.js";
import type { MetricMap, NormalizedEvent, RootUdpFrame } from "../types.js";

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeMetricMap(m: unknown): MetricMap {
  if (!m || typeof m !== "object" || Array.isArray(m)) {
    return {};
  }

  const map = m as Record<string, unknown>;
  return {
    temp: numberOrUndefined(map.temp),
    humi: numberOrUndefined(map.humi),
    light: numberOrUndefined(map.light)
  };
}

function textOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

function normalizeJsonMetricMap(obj: RootJsonPayload): MetricMap {
  const nested = normalizeMetricMap(obj.metrics ?? obj.m);
  return {
    temp: nested.temp ?? numberOrUndefined(obj.temp),
    humi: nested.humi ?? numberOrUndefined(obj.humi),
    light: nested.light ?? numberOrUndefined(obj.light)
  };
}

export function normalizeFromJson(frame: RootUdpFrame, parsed: { obj: RootJsonPayload; text: string }): NormalizedEvent {
  const sid = numberOrUndefined(parsed.obj.sid ?? parsed.obj.sensor_id);
  const frameRootFallback = frame.rootAddr[0] === 0 && frame.rootAddr[1] === 0 ? "root" : formatAddr(frame.rootAddr);
  const rootAddr = textOrUndefined(parsed.obj.root_addr) ?? textOrUndefined(parsed.obj.r) ?? frameRootFallback;
  const nodeAddr = textOrUndefined(parsed.obj.node_addr) ?? textOrUndefined(parsed.obj.n) ?? formatAddr(frame.nodeAddr);
  const functionCode = numberOrUndefined(parsed.obj.fc) ?? frame.functionCode;

  return {
    recvTs: Date.now(),
    source: "json",
    functionCode,
    root: rootAddr,
    node: nodeAddr,
    sensorId: sid,
    sensorIdChar: sid !== undefined ? String.fromCharCode(sid) : undefined,
    metrics: normalizeJsonMetricMap(parsed.obj),
    rawText: typeof parsed.obj.raw === "string" ? parsed.obj.raw : undefined,
    payloadHex: frame.payload.toString("hex"),
    declaredPayloadLen: frame.declaredPayloadLen,
    payloadLen: frame.payload.length,
    tailValid: frame.tailValid
  };
}

export function normalizeFromLegacy(frame: RootUdpFrame, legacy: LegacyPayloadParsed): NormalizedEvent {
  return {
    recvTs: Date.now(),
    source: "legacy",
    functionCode: frame.functionCode,
    root: formatAddr(frame.rootAddr),
    node: formatAddr(frame.nodeAddr),
    sensorId: legacy.sensorId,
    sensorIdChar: legacy.sensorIdChar,
    metrics: legacy.metrics,
    rawText: legacy.rawText,
    payloadHex: frame.payload.toString("hex"),
    declaredPayloadLen: frame.declaredPayloadLen,
    payloadLen: frame.payload.length,
    tailValid: frame.tailValid
  };
}

export function normalizeUnknown(frame: RootUdpFrame): NormalizedEvent {
  return {
    recvTs: Date.now(),
    source: "unknown",
    functionCode: frame.functionCode,
    root: formatAddr(frame.rootAddr),
    node: formatAddr(frame.nodeAddr),
    metrics: {},
    rawText: frame.payload.toString("utf8"),
    payloadHex: frame.payload.toString("hex"),
    declaredPayloadLen: frame.declaredPayloadLen,
    payloadLen: frame.payload.length,
    tailValid: frame.tailValid
  };
}
