export interface RootUdpFrame {
  functionCode: number;
  rootAddr: [number, number];
  nodeAddr: [number, number];
  declaredPayloadLen: number;
  payload: Buffer;
  tailValid: boolean;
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

export interface NormalizedEvent {
  recvTs: number;
  source: "json" | "legacy" | "unknown";
  functionCode: number;
  root: string;
  node: string;
  sensorId?: number;
  sensorIdChar?: string;
  metrics: MetricMap;
  rawText?: string;
  payloadHex: string;
  declaredPayloadLen: number;
  payloadLen: number;
  tailValid: boolean;
}

export interface BackendStats {
  udpPackets: number;
  frameParseErrors: number;
  jsonPayloads: number;
  legacyPayloads: number;
  unknownPayloads: number;
  lastPacketAt: number;
}
