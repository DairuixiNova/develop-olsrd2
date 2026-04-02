# VISUALIZATION_NODE_BACKEND

Node.js backend for Root UDP ingestion and realtime visualization feed.

## Features
- UDP listener for Root packets.
- Root outer-frame parser (functioncode/root/node/len/payload/tail).
- Dual payload parser:
  - JSON payload (Root json mode).
  - Legacy binary payload fallback.
- WebSocket realtime broadcast.
- Built-in dashboard page served at GET /.
- REST endpoints:
  - GET /health
   - GET /health/detail
  - GET /metrics
  - GET /snapshot
  - GET /history?limit=500
   - GET /history.csv?limit=2000

## Quick Start
1. Install dependencies:
   npm install

2. Run development mode:
   npm run dev

3. Open dashboard in browser:
    http://127.0.0.1:8080/

4. Build and run production mode:
   npm run build
   npm start

## Local Simulation
- Send sample JSON packet:
   npm run sim:json
- Send sample legacy packet:
   npm run sim:legacy
- Send malformed packet (should be unknown):
   npm run sim:invalid

## Environment Variables
- UDP_HOST (default 0.0.0.0)
- UDP_PORT (default 5000)
- HTTP_HOST (default 0.0.0.0)
- HTTP_PORT (default 8080)
- HISTORY_LIMIT (default 5000)
- WS_PATH (default /ws/live)

## Root Frame Contract
Outer frame is binary only for legacy/wrapped traffic:
- byte0: functioncode
- byte1-2: root_addr
- byte3-4: node_addr
- byte5-6: payload len (little-endian)
- byte7..: payload
- tail: 0x0A 0x0D

When Root runs in JSON upload mode, UDP body is direct JSON text (no outer frame header/tail).

## Root JSON Payload (Current)
Recommended payload format when Root is in JSON upload mode:

```json
{
   "ts": 1775036400,
   "fc": 0,
   "node_addr": "49.2",
   "sid": 48,
   "metrics": {
      "temp": 25,
      "humi": 60,
      "light": 72
   }
}
```

Notes:
- `node_addr`: source node address from frame header.
- `metrics`: parsed measurement values, while legacy `raw` is removed.
- Backend remains backward compatible with old JSON fields (`v`, `r`, `n`, `m`, `raw`).

## Phase4 Enhancements
- Alert banner driven by GET /health/detail.
- Node staleness/offline status derived from event receive timestamp.
- Parser mix KPIs (json/legacy/unknown) in dashboard.
- CSV export button (downloads GET /history.csv).
