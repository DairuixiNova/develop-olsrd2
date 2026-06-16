# WAPI CPE 管理后台 API 参考

设备 IP: `192.168.71.230` (HTTPS, 自签证书)
管理账号: `admin` / `12345678`

| 场景 | CPE IP | 说明 |
|------|--------|------|
| 本地开发 | `192.168.71.230` | 本机直连 CPE |
| 节点 eth1 | `192.168.71.231` | L2/L3 主 STA 口 |
| 节点 eth2 | `192.168.71.232` | L3 第二 STA 口 |

## 认证机制

所有 API 通过 `POST /cgi-bin/xxx` 调用，token 放在 body 的 `X-Token` 字段。token 有效期 300 秒。

密码在前端做 MD5 哈希：`MD5("R@k" + password + "WiRe1EsS")`。以 `12345678` 为例，哈希值为 `672e81f3fc89f70d6132384199c924e2`。

```bash
# 计算密码哈希
echo -n "R@k12345678WiRe1EsS" | md5sum
# → 672e81f3fc89f70d6132384199c924e2
```

---

## 1. 登录

```
POST /cgi-bin/user?login
Content-Type: application/json

{"username":"admin","password":"672e81f3fc89f70d6132384199c924e2"}
```

响应：
```json
{"code":0, "message":"成功", "token":"<token>", "login_timeout":300, "user_type":1}
```

错误码：
- `code:10002` — 密码错误

```bash
curl -sk https://192.168.71.230/cgi-bin/user?login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"672e81f3fc89f70d6132384199c924e2"}'
```

---

## 2. 获取用户信息

```
POST /cgi-bin/user?info
{"X-Token":"<token>"}
```

响应：
```json
{"code":0, "data":{"role":"1", "name":"admin"}}
```

---

## 3. 扫描 WAPI 网络

```
POST /cgi-bin/wlan
{"X-Token":"<token>","cmd":"scan","band":"5g"}
```

`band` 可选 `"5g"` 或 `"2g"`。

响应：
```json
{
  "code": 0,
  "data": {
    "ssidList": [
      {
        "address": "0C:08:51:12:08:84",
        "essid": "\"B0851G-5G\"",
        "chan": "161",
        "rssi": "-38",
        "encryption": "WAPI-PSK (SM4)"
      }
    ]
  }
}
```

过滤 WAPI 网络：检查 `encryption` 字段是否包含 `"WAPI"` 子串。

```bash
curl -sk https://192.168.71.230/cgi-bin/wlan \
  -H "Content-Type: application/json" \
  -d '{"X-Token":"<token>","cmd":"scan","band":"5g"}'
```

---

## 4. 连接 WAPI 网络

```
POST /cgi-bin/wlan
{
  "X-Token":"<token>",
  "cmd":"connect",
  "mode":"sta",
  "ssid":"B0851G-5G",
  "wds":true,
  "band":"5g",
  "bindBssid":false,
  "address":"",
  "encryption":"wapi-psk",
  "key":"12345678",
  "cert_group":"",
  "asu_ip":"",
  "network":"lan"
}
```

字段说明：
- `mode`: 固定 `"sta"`
- `ssid`: 扫描结果中的 `essid`（去掉首尾引号）
- `band`: `"5g"` 或 `"2g"`（根据扫描结果的 `chan`，>14 为 5G）
- `encryption`: 加密类型，从扫描结果的 `encryption` 字段映射得到，可选值包括 `"wapi-psk"`、`"psk2"`、`"psk-mixed"`、`"none"` 等（本项目不使用 WAPI 证书，即不用 `"wapi-cert"`）
- `key`: WAPI PSK 密码
- `address`: BSSID 地址，`bindBssid:false` 时为空
- `network`: 固定 `"lan"`

响应：
```json
{"code":0, "message":"成功"}
```

注意：连接是异步的，返回成功只表示命令已接受。需要通过 `system/info` 轮询确认连接建立。

```bash
curl -sk https://192.168.71.230/cgi-bin/wlan \
  -H "Content-Type: application/json" \
  -d '{"X-Token":"<token>","cmd":"connect","mode":"sta","ssid":"B0851G-5G","wds":true,"band":"5g","bindBssid":false,"address":"","encryption":"wapi-psk","key":"12345678","cert_group":"","asu_ip":"","network":"lan"}'
```

---

## 5. 获取连接状态 (system/info)

这是确认连接状态的核心 API，前端每 3 秒轮询一次。

```
POST /cgi-bin/system
{"X-Token":"<token>","method":"system/info"}
```

响应中 `data.data` 是 JSON 字符串，需要二次解析。

关键字段（`ssidList[0]`）：

| 字段 | 含义 | STA 已连接时的值示例 |
|------|------|---------------------|
| `mode` | 工作模式 | `"Client"` (STA) |
| `ssid` | 连接的 SSID | `"B0851G-5G"` |
| `bssid` | 对端 AP 的 BSSID | `"0c:08:51:12:08:84"` |
| `rssi` | 信号强度 (dBm) | `"-36"` |
| `bit_rate` | 连接速率 (Mbps) | `"433.3"` |
| `frequency` | 信道/频率 | `"161 (5.805 GHz)"` |
| `encryption` | 加密类型 | `"wapi-psk"` |
| `tx_power` | 发射功率 (dBm) | `"17"` |
| `hwmode` | 无线协议 | `"802.11nac"` |

判断连接状态：
- `mode == "Client"` 且 `bssid` 非空 → 已连接
- `bssid` 为空或 `"00:00:00:00:00:00"` → 未连接/连接中断

```bash
curl -sk https://192.168.71.230/cgi-bin/system \
  -H "Content-Type: application/json" \
  -d '{"X-Token":"<token>","method":"system/info"}' | \
  python3 -c "import sys,json; d=json.loads(json.load(sys.stdin)['data']['data']); print(json.dumps(d.get('ssidList',[]), indent=2))"
```

---

## 6. 获取当前 WLAN 配置

```
POST /cgi-bin/wlan
{"X-Token":"<token>","cmd":"getSsidList"}
```

响应：
```json
{
  "code": 0,
  "data": {
    "ssidList": [
      {
        "name": "default_radio0",
        "ssid": "B0851G-5G",
        "band": "5g",
        "macaddr": "c8:58:6a:79:d9:83",
        "bssid": "C8:58:6A:79:D9:83",
        "encryption": "wapi-psk",
        "key": "12345678",
        "mode": "sta",
        "network": "lan"
      }
    ]
  }
}
```

用于获取当前 VAP 的配置参数，`mode` 字段区分 AP/STA 模式。

---

## 7. 删除 SSID

```
POST /cgi-bin/wlan
{"X-Token":"<token>","name":"<vapName>","cmd":"deleteSsid"}
```

`vapName` 来自 `getSsidList` 返回的 `name` 字段。

---

## API 端点汇总

| 端点 | 用途 | 关键参数 |
|------|------|---------|
| `/cgi-bin/user?login` | 登录 | `username`, `password`(MD5) |
| `/cgi-bin/user?info` | 用户信息 | `X-Token` |
| `/cgi-bin/user?logout` | 登出 | `X-Token` |
| `/cgi-bin/wlan` | WLAN 操作 | `cmd`: scan/connect/getSsidList/deleteSsid |
| `/cgi-bin/system` | 系统状态 | `method`: system/info |
| `/cgi-bin/device` | 设备管理 | (Bad Gateway, 可能需特定参数) |
| `/cgi-bin/wan` | WAN 配置 | - |
| `/cgi-bin/network` | 网络配置 | - |
| `/cgi-bin/dhcp` | DHCP 配置 | - |
| `/cgi-bin/firewall` | 防火墙 | - |
| `/cgi-bin/wapi_cert?<action>` | WAPI 证书管理 | - |
