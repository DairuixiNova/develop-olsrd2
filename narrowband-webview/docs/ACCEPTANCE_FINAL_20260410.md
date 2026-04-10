# Final Acceptance Record

Template Version: ACCEPTANCE_TEMPLATE_V1
Date: 2026-04-10
Scope: camerasensor 四步验收
Broker: mqtt://127.0.0.1:1883
Backend: http://127.0.0.1:18080
Overall Result: PASS

## Step 1 - 上传（collect）
Result: PASS
Topic: camerasensor/collect
Payload:
```json
{
  "region": 1,
  "id": 12345,
  "metrics": {
    "temp": 25,
    "humi": 60
  },
  "ts": 123456
}
```
Observed:
- GET /camera/history status: 200
- history count: 1
- latest telemetryType: camera
- latest identity: region=1, cameraId=12345, cameraKey=1|12345

## Step 2 - 下发（control set_rate）
Result: PASS
Topic: camerasensor/control/1/12345
Expected Payload:
```json
{
  "type": "sensor",
  "cmd": "set_rate",
  "rate_sec": 60
}
```
Observed:
- POST /camera/command/send status: 200
- API ok: true
- Captured MQTT payload matches expected fields exactly

## Step 3 - 查询（control status）
Result: PASS
Topic: camerasensor/control/1/12345
Expected Payload:
```json
{
  "type": "sensor",
  "cmd": "status"
}
```
Observed:
- POST /camera/status/query status: 200
- API ok: true
- Internal query reqId: 48178
- Captured MQTT payload matches expected fields exactly

## Step 4 - 状态回填（status report）
Result: PASS
Topic: camerasensor/status
Payload:
```json
{
  "type": "response-sensor",
  "device_id": 12345,
  "region": 1,
  "result": {
    "state": "running",
    "rate_sec": 60
  }
}
```
Observed:
- GET /camera/status status: 200
- latest state: running
- latest rateSec: 60
- Query command reqId=48178 transitioned to status=acked
- command code: STATUS_REPORTED

## Raw JSON Record
```json
{
  "templateVersion": "ACCEPTANCE_TEMPLATE_V1",
  "startedAt": "2026-04-10T07:33:18.226Z",
  "finishedAt": "2026-04-10T07:33:20.893Z",
  "broker": "mqtt://127.0.0.1:1883",
  "backend": "http://127.0.0.1:18080",
  "scope": "camerasensor 四步验收",
  "steps": {
    "upload_collect": {
      "pass": true,
      "topic": "camerasensor/collect",
      "payload": {
        "region": 1,
        "id": 12345,
        "metrics": {
          "temp": 25,
          "humi": 60
        },
        "ts": 123456
      },
      "observed": {
        "historyStatus": 200,
        "historyCount": 1
      }
    },
    "downlink_control": {
      "pass": true,
      "topic": "camerasensor/control/1/12345",
      "expectedPayload": {
        "type": "sensor",
        "cmd": "set_rate",
        "rate_sec": 60
      },
      "observed": {
        "httpStatus": 200,
        "httpOk": true,
        "capturedPayload": {
          "type": "sensor",
          "cmd": "set_rate",
          "rate_sec": 60
        }
      }
    },
    "status_query": {
      "pass": true,
      "topic": "camerasensor/control/1/12345",
      "expectedPayload": {
        "type": "sensor",
        "cmd": "status"
      },
      "observed": {
        "httpStatus": 200,
        "httpOk": true,
        "queryReqId": "48178",
        "capturedPayload": {
          "type": "sensor",
          "cmd": "status"
        }
      }
    },
    "status_report_backfill": {
      "pass": true,
      "topic": "camerasensor/status",
      "payload": {
        "type": "response-sensor",
        "device_id": 12345,
        "region": 1,
        "result": {
          "state": "running",
          "rate_sec": 60
        }
      },
      "observed": {
        "cameraStatusHttp": 200,
        "latestStatus": {
          "cameraKey": "1|12345",
          "region": "1",
          "cameraId": "12345",
          "state": "running",
          "rateSec": 60,
          "hasQueried": true,
          "updatedAt": 1775806400082
        },
        "queryCommand": {
          "reqId": "48178",
          "status": "acked",
          "code": "STATUS_REPORTED"
        }
      }
    }
  },
  "overallPass": true
}
```
