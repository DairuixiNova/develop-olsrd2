# Phase3 Integration Contract

## 1. Runtime Endpoints
- Health: GET /health
- Health detail: GET /health/detail
- Metrics: GET /metrics
- MQTT bridge status: GET /mqtt/status
- Snapshot: GET /snapshot
- History: GET /history?limit=500
- History CSV: GET /history.csv?limit=2000
- Command send: POST /command/send
- Command history: GET /command/history?limit=60
- WebSocket: /ws/live

## 2. WebSocket Message Types
- Snapshot push on connect:
  - { "type": "snapshot", "data": [NormalizedEvent, ...] }
- Live event push:
  - { "type": "event", "data": NormalizedEvent }
- Command status push:
  - { "type": "command", "data": CommandRecord }

## 2.1 MQTT Topic Contract
- Telemetry publish topic: sensor/collect
- Control subscribe topic: sensor/control/{region}
- Ack subscribe topic: sensor/ack
- Backend only creates one MQTT client and reuses it for publish/subscribe.

## 2.2 Command Payload Contract
- Required fields:
  - req_id: uint16 integer in [1, 65535] (required)
  - region: positive integer string, control topic becomes sensor/control/{region}
  - node_addr: string (A.B decimal, also accepts hex token input and normalizes to decimal)
  - sensor_id: string (0-9 or *)
  - cmd: set_rate | set_mode
- set_rate extra field:
  - rate_sec: number in [30, 600]
- set_mode extra field:
  - mode: normal | emg

## 3. NormalizedEvent Schema
- recvTs: number (ms)
- source: "json" | "unknown"
- functionCode: number
- region?: string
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

## 8. Cache Files And TTL
- Cache directory: mqtt-webview/mqtt-collector/data
- telemetry_nb.json: telemetry history, default TTL 7 days
- cmd_log_nb.json: command log history, default TTL 7 days
- cmd_pending_nb.json: pending command queue, default TTL 24 hours
- node_snapshot_nb.json: latest node snapshot, default TTL 48 hours
- Cleaner interval default: 1 hour
