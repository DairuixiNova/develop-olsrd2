# Phase3 Integration Contract

## 1. Runtime Endpoints
- Health: GET /health
- Health detail: GET /health/detail
- Metrics: GET /metrics
- Snapshot: GET /snapshot
- History: GET /history?limit=500
- History CSV: GET /history.csv?limit=2000
- WebSocket: /ws/live

## 2. WebSocket Message Types
- Snapshot push on connect:
  - { "type": "snapshot", "data": [NormalizedEvent, ...] }
- Live event push:
  - { "type": "event", "data": NormalizedEvent }

## 3. NormalizedEvent Schema
- recvTs: number (ms)
- source: "json" | "unknown"
- functionCode: number
- root: string (A.B)
- node: string (A.B)
- sensorId?: number
- sensorIdChar?: string
- metrics: { temp?: number; humi?: number; light?: number }
- rawText?: string
- payloadHex: string
- declaredPayloadLen: number
- payloadLen: number
- tailValid: boolean | null (direct-json has null)

## 4. Root Frame Contract (unchanged)
- byte0: functioncode
- byte1-2: root_addr
- byte3-4: node_addr
- byte5-6: payload_len (little-endian)
- byte7..: payload
- tail: 0x0A 0x0D

## 5. Local Debug Commands
- Start server:
  - npm run dev
- Send JSON sample packet:
  - npm run sim:json
- Send wrapped JSON sample packet:
  - node tools/sendSampleUdp.mjs wrapped-json
- Send invalid sample packet:
  - npm run sim:invalid

## 6. Frontend Access Pattern
1. On page load, call GET /snapshot once.
2. Open WebSocket /ws/live.
3. Merge incoming event messages into charts/cards.
4. Poll GET /metrics for counters and parser mix.
5. Poll GET /health/detail for alert banner status.
6. Use GET /history.csv for export action.

## 7. Metrics Additions
- jsonParseFailures: malformed JSON payload count (direct + wrapped).
- counterSaturated: whether any counter has been clamped at MAX_SAFE_INTEGER.
