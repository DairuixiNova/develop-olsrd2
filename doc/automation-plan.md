# Mesh 自动化方案 v3

## 设计原则

- **事件驱动**: NHDP 2s 周期轮询，等价于事件驱动（NHDP hello 每 2s 发送，轮询不丢事件）
- **模块解耦**: 隧道管理 / 链路监控 / STA 控制 三个独立模块，各自独立二进制
- **不中断数据流**: 扫描 AP / 切换链路时用空闲接口，主链路不受影响

## 架构

```
┌──────────┐   邻居事件    ┌──────────┐
│ gre-meshd │ ←────────── │  NHDP    │
│  隧道管理  │  (2s TCP轮询) │  (olsrd2) │
│  (Go 独立) │             └──────────┘
└──────────┘                    ↑
    │                     domain_metric_in
    │                           │
    │                  ┌────────┴───────┐
    │                  │   linkd       │
    │                  │ (link-monitord │
    │                  │  + sta-manager)│
    │                  │  (Go 独立)      │
    │                  └───────┬────────┘
    │                          │
    ▼                          ▼
 隧道创建/删除           链路劣化→扫AP→切换
```

gre-meshd 和 linkd 是两个独立 Go 二进制，唯一的交集是 olsrd2 telnet。linkd 内部 link-monitord 和 sta-manager 合并为一个进程（函数调用通信）。

## 模块1: gre-meshd (隧道管理) — ✅ 已实现

### 实现状态

Go 语言实现，独立二进制（`/usr/sbin/gre-meshd`），通过持久 TCP 连接轮询 olsrd2 telnet JSON API。

### 核心逻辑

```
每 2 秒:
1. 获取 NHDP JSON: /nhdpinfo json link (持久 TCP telnet 连接)
2. 提取 symmetric 邻居 (neighbor_originator, link_bindto, if)
3. 对比当前隧道 (tgre) → 新建/删除
4. 热添加/删除 NHDP 接口 (/add_iface, /del_iface)
```

### 功能清单

- 邻居发现 → GRE 隧道创建（tgre），Szudzik 配对确定性分配 /31 IP
- 邻居消失（连续 3 次丢失 = 6s）→ 隧道删除
- 邻居 IP 变化 → 自动重建隧道
- 启动恢复：扫描已有 tgre 隧道重建状态
- 下行口配置：`/etc/gre-meshd-downlink` → 配 IP/dnsmasq/dhcpcd
- dhcpcd 修复：添加 `noipv4ll` + 清理 169.254 地址 + 重启 dhcpcd
- originator 周期复检（每 20s），处理 olsrd2 冷启动滞后
- TCP BBR + fq 自动配置
- `--once` 单次诊断模式，`--debug` 调试日志
- SIGTERM/SIGINT 优雅退出，触发隧道清理

### 隧道规格

| 属性 | 值 |
|------|-----|
| 类型 | GRE |
| 命名 | `tgre0`, `tgre1`, ... |
| IP 池 | `10.254.0.0/16` (/31 子网) |
| 分配算法 | Szudzik 配对 (originator 对 → pairID → /31) |
| 容量 | ~32768 隧道 |
| MTU | 1476 |
| TTL | 64 |

### 辅助功能

- **黑名单**: 两端都在 WAPI 子网且非 GW → 跳过（L2↔L2B 无直连物理链路）
- **路由保护**: 添加 `/32` host route 防止 OLSR 劫持外层 IP
- **WAPI STA 直连**: 判断 `shouldSkipTunnel` 避免无效隧道

## 模块2: link-monitord (链路监控) — 待实现

### 功能

- 2s 轮询 `/nhdpinfo json link`，提取 `domain_metric_in_raw` + `link_status`
- 用 `StaManager` interface 解耦模块3，当前空实现打日志

### 接口定义

```go
// staman.go
type StaManager interface {
    ScanAndSwitch(badIface string) error
}

// 当前 stub 实现
type stubStaManager struct{}
func (s *stubStaManager) ScanAndSwitch(badIface string) error {
    log.Printf("linkd: degradation on %s, would trigger AP scan/switch", badIface)
    return nil
}
```

### 检测逻辑

```
每 2 秒:
1. 查 /nhdpinfo json link
2. 对每条 symmetric 链路, 取 domain_metric_in_raw
3. 滑动窗口 (5 次 = 10s) 检测劣化
4. 阈值: metric > 50M 且连续 3 次 → 触发
5. 触发 → staManager.ScanAndSwitch(badIface)

健康状态: 每次检测后打结构化日志
```

### 输出

```
# 正常
linkd: iface=eth1 metric=2105088 status=healthy

# 劣化
linkd: iface=eth1 metric=167769600 status=degraded (trigger switch)
linkd: ScanAndSwitch(eth1) → stub: would trigger AP scan/switch
```

## 模块3: sta-manager (AP管理) — 待实现

### 功能

HTTPS 调 WAPI 管理页：扫描 AP、连接、获取状态。

### 对接

```go
// wapi.go (未来)
type wapiStaManager struct { baseURL string; client *http.Client }

func (w *wapiStaManager) ScanAndSwitch(badIface string) error {
    aps := w.scan()           // GET /api/scan
    best := pickBest(aps)     // 按信号排序
    if best.ssid == currentSSID { return nil }
    w.connect(best.ssid)      // POST /api/connect
    // 新链路上线后 NHDP 自动发现, gre-meshd 自适配
}
```

### main.go 切换

```go
func main() {
    var staMgr StaManager
    if wapiURL != "" {
        staMgr = newWapiStaManager(wapiURL)
    } else {
        staMgr = &stubStaManager{}
    }
    runMonitor(staMgr)
}
```

## 模块间通信

不需要。sta-manager 切 AP 后物理链路变 → NHDP 邻居自然消失/出现 → gre-meshd 自己感知并适配隧道。通过 NHDP 状态自然解耦。

## 完整生命周期

```
[节点上电]
    │
    ▼
[sta-manager: 连接配置的 AP]
    │
    ▼
[获取 IP] ──→ [gre-meshd: 启动, 配置下行口, 修复 dhcpcd, 等待 NHDP]
    │
    ▼
[NHDP 邻居出现] ──→ [gre-meshd: 建隧道 + /32 路由 + /add_iface]
    │
    ▼
[olsrd2 学习路由, mesh 正常工作]
    │
    ├──────────────────────────────┐
    │ linkd 持续监控               │
    │                              │
    │  [主链路健康] ──→ 保持        │
    │  [主链路劣化] ──→ 空闲口扫 AP  │
    │  [找到更好AP] ──→ 切换, 断旧   │
    │                              │
    ▼                              ▼
[NHDP 邻居变化] ──→ [gre-meshd: 适配隧道]
```

## 部署

```ini
# /etc/systemd/system/gre-meshd.service
[Unit]
Description=GRE Tunnel Manager for OLSRv2 Mesh
After=olsrd2.service
Requires=olsrd2.service

[Service]
Type=simple
ExecStart=/usr/sbin/gre-meshd
Restart=on-failure
User=root

[Install]
WantedBy=multi-user.target
```

生产环境使用 `deploy/deploy.sh` 一键部署，自动编译（C + Go）并分发。

## 隧道 IP 分配

### /31 子网 (RFC 3021)

隧道是点对点链路，使用 /31 节省一半地址空间：

| 方案 | 隧道数/16 |
|------|----------|
| /30 (4 IP) | 16384 |
| **/31 (2 IP)** | **32768** |

### Szudzik 配对算法

```
pairID = Szudzik(min(originatorA, originatorB), max(originatorA, originatorB))
base = pairID * 2
tunnel IP = 10.254.{base>>8}.{base&0xFF}/31
```

两端独立计算，结果一致。

## IP 规划

| 网段 | 用途 |
|------|------|
| 192.168.10.0/24 | WAPI AP 骨干 |
| 10.0.N.0/24 | 各节点下行子网 |
| 10.254.0.0/16 | GRE 隧道 /31 池 |
