# olsrd2 — yuukang/OLSRd2 for Embedded

OLSRv2 路由协议嵌入式部署，基于 OONF 框架。

## 拓扑

```
                    外网
                     │
                ┌────┴────┐
                │   GW    │  RK3568, aarch64, LubanCat
                │ eth1 WAN│
                │ eth0 ───│──→ WAPI AP (有线)
                └────┴────┘
                     │ 5.8G WAPI
            ┌────────┼──────────┐
            ▼        ▼          ▼
        ┌────────┐┌────────┐┌────────┐
        │  L2A   ││  L2B   ││  ...   │  T153, armv7l, Buildroot
        │eth0 AP ││eth0 AP ││        │  eth0: 下行子网 (10.0.x.0/24)
        │eth1 STA││eth1 STA││        │  eth1/eth2: WAPI STA 上行
        └───┬────┘└───┬────┘└────────┘
            │         │
            ▼         ▼
       ┌──────────────────┐
       │  L3              │  T153, armv7l
       │ eth0 AP          │  下行子网
       │ eth1 STA         │  → L2B
       │ eth2 STA         │  → L2A
       └──────────────────┘
```

每个节点的 eth0 是 AP 模式，服务下行子网。eth1/eth2 是 WAPI STA，无线连接到 WAPI AP 或其他节点的 AP。

## 项目结构

```
├── OONF/              # OLSR.org Network Framework 源码 (vendor, 直接纳入)
├── toolchain/         # 交叉编译 CMake 工具链
├── daemons/
│   ├── gre-meshd/     # GRE 隧道自动管理 (Go)
│   │   ├── gre-meshd.go
│   │   ├── gre-meshd.service
│   │   └── go.mod
│   └── linkd/         # 链路监控守护进程 (Go)
│       ├── main.go
│       ├── monitor.go
│       ├── staman.go
│       ├── wapi.go
│       ├── debug.go
│       ├── linkd.conf.example
│       ├── linkd.service
│       └── go.mod
├── deploy/            # 部署脚本及配置
│   ├── config/        # gw / node olsrd2 配置文件
│   ├── deploy.sh      # 一键部署
│   ├── deploy.conf    # 部署参数 (本地配置, 不入库)
│   ├── deploy.conf.example  # 部署参数模板
│   ├── monitor.sh     # 进程存活 + core dump + ping 快照监控
│   ├── subnets.conf   # 下行子网分配记录 (本地配置, 不入库)
│   └── subnets.conf.example  # 子网分配表模板
├── doc/               # 文档 (如 WAPI CPE API 参考)
├── scripts/
│   ├── build.sh       # 构建脚本 (含 Go 交叉编译)
│   └── lubancat-update-firmware.sh  # LubanCat 固件更新
├── CMakeLists.txt     # 顶层构建入口
├── version.cmake      # 版本信息 (构建时自动生成)
└── output/            # 编译产物（自动生成）
```

## GRE 隧道管理 (gre-meshd)

Go 实现的守护进程，每 2s 通过 HTTP 轮询 olsrd2 内嵌 HTTP server (`127.0.0.1:1980`) 的 `/telnet/<command>` 桥接接口（如 `/telnet/nhdpinfo%20json%20link`），自动为 symmetric 邻居创建/删除 GRE 隧道。隧道 IP 基于 originator 用 Szudzik 配对函数确定性分配 /31 子网。

- 自动检测下行口并配置 IP/dnsmasq/dhcpcd (`/etc/gre-meshd-downlink`)
- 启动时修复 dhcpcd.conf (noipv4ll) + 清理 169.254 地址
- 周期性复检 originator，处理 olsrd2 冷启动滞后
- JSON 缓存验证 + 过期检查，防缓存损坏
- 同子网检查禁止跨级 GRE 隧道
- 持久化 Telnet 连接，断连自动重试 `/add_iface` 操作
- 已屏蔽 Originator 定期清理，防内存泄漏
- 信号优雅退出，SIGTERM 触发隧道清理

## 链路监控 (linkd)

linkd 合并了 link-monitord（链路劣化检测）和 sta-manager（AP 管理），通过 WAPI CPE HTTPS API 实现 AP 扫描/切换。

- 每 2s 优先读取 gre-meshd 共享缓存 (`/tmp/nhdp.json`)，过期或为空时回退 HTTP 查询 olsrd2 NHDP JSON API，滑动窗口检测链路劣化
- **劣化密度检测**：窗口 15 次内 ≥8 次劣化才触发切换，防瞬时抖动
- **仅监测上行口**：劣化检测针对 eth1/eth2 上行口（STA 口），tgre 隧道不直接触发切换，其 missed_hello 通过对应 eth 口聚合判断
- **智能 AP 选择**：逐个尝试、距离比较、冷却机制 + AP 白名单
- **双 CPE 互斥**：切换时排除另一 STA 口已连 BSSID
- **冷启动保护**：InitialConnect 后锁 120s + 90s 宽限期，防 NHDP 收敛期误切换
- **GW 直连保护**：hop=1 邻居劣化锁定所有接口不切换
- TCP 调试控制台 (`nc 127.0.0.1 <port>`): 手动 scan/switch/lock/unlock
- lock 模式：固定连接到指定 AP，不自动切换
- 密码 MD5 哈希: `MD5("R@k" + raw + "WiRe1EsS")`

```bash
# 调试模式（本地测试 WAPI API）
./linkd --debug --debug-port 2010 --wapi-pass 12345678

# 连接调试控制台
nc 127.0.0.1 2010
> status            # 查看当前连接
> scan 5g           # 扫描 5G
> switch <ssid> <enc> <key>  # 手动切换
> lock <ssid>       # 锁定 AP
> unlock            # 解锁
```

配置文件: `/etc/linkd.conf` (key=value 格式，模板见 `daemons/linkd/linkd.conf.example`)

## 首次克隆

```bash
git clone git@github.com:yuukang/olsrd2.git
```

## 编译

```bash
# 本地编译
./scripts/build.sh native

# Gateway 交叉编译 (aarch64, musl 静态)
./scripts/build.sh gw

# Mesh 节点交叉编译 (armv7l, musl 静态)
./scripts/build.sh node
```

编译产物输出到 `output/gw/` 和 `output/node/`。

## 部署

```bash
# === SSH 跳板部署 (GW→节点, 需要 GW 在线) ===
# Gateway
./deploy/deploy.sh gw

# Mesh 节点 (GW 作为跳板)
./deploy/deploy.sh node --ip <target-ip>

# L3+ 首次部署 (GW→VIA→TARGET 双跳板)
./deploy/deploy.sh node --ip <target-ip> --via root@192.168.10.194

# === ADB 直连部署 (USB 直连节点, 无需 GW) ===
# L2A (自动检测 IP + 子网)
./deploy/deploy.sh node --adb usb:2-2

# L2B (指定下行子网 + 初始 AP)
./deploy/deploy.sh node --adb usb:2-1 --subnet 10.0.1.0/24 --sta-eth1 <ssid-5g>

# L3 (无 WAPI IP, 必须指定子网, 双上行初始 AP)
./deploy/deploy.sh node --adb usb:2-3 --subnet 10.0.2.0/24 --sta-eth1 <ssid-5g-a> --sta-eth2 <ssid-5g-b>
```

ADB 模式自动检测设备 IP，无需密码和跳板。USB 路径通过 `adb devices -l` 确认，每次拔插后需重新识别路径对应的节点身份。

`--via` 用于 L3+ 节点首次部署：GW 无法直接到达目标时，通过已入网节点作为第二跳板。`--sta-eth1`/`--sta-eth2` 指定 linkd 冷启动时的初始 AP SSID，避免 CPE 无目标随机连接。

部署脚本自动完成以下操作：
- 停止旧服务、强制清理僵尸进程 (udhcpc/dhcpcd)
- 清理残留 IP/路由/旧 GRE 隧道
- 推送二进制和配置 (`olsrd2` `gre-meshd` `linkd`)
- 配置 WAPI CPE 管理 IP (eth1=231, eth2=232, 本地=230)
- 配置 eth/STA 接口性能参数 (ring buffer/EEE/flow control/RPS)
- 启动服务链: olsrd2 → linkd → gre-meshd（monitor.sh 随 olsrd2 一起启动）
- gre-meshd/linkd `--debug` 日志输出到 `/var/log/`

部署参数通过 `deploy/deploy.conf` 配置（模板: `deploy.conf.example`）。

## 监控

`deploy/monitor.sh` 在节点上持续运行，提供：

- **进程存活检测** — olsrd2 / gre-meshd / linkd 存活状态
- **core dump 收集** — 崩溃时自动保存 core 文件
- **ping 快照** — 定期记录到指定目标（默认 `8.8.8.8`）的连通性，断连时自动收集 core dump + 网络快照

```bash
# 手动运行
./deploy/monitor.sh
# 日志输出到 /var/log/monitor/monitor.log
```

## OONF 源码修改

OONF 源码直接纳入本仓库 (`OONF/`)，不再使用 git submodule。所有修改直接在源码上完成，涵盖以下主要改动：

- **内嵌 HTTP Server** — 启用 `127.0.0.1:1980` HTTP → telnet 桥接，查询走 HTTP (`/telnet/nhdpinfo%20json%20link` 等)，写命令走 telnet:2009 (`/add_iface` `/del_iface`)，读写分离，消除多客户端端口争用
- **接口热添加/删除** — telnet 控制台 `/add_iface` `/del_iface` 直接操作 NHDP 运行时，绕过配置数据库
- **单播 Hello** — `[interface] unicast_hello` 配置项，P2P 接口/GRE 隧道自动启用
- **P2P MPR 兜底** — N2 为空时（P2P 单邻居）默认选为 flooding MPR，同一邻居双链路优先 GRE 隧道
- **组播回环防护** — 收到 src 为本机 IP 的 Hello 时跳过
- **link-local/WAPI 地址过滤** — `169.254.0.0/16` 和 `192.168.71.0/24` 不进入地址树
- **DIAG 诊断日志** — NHDP/RFC5444 接收路径可追踪诊断

## 接口热添加/热删除

olsrd2 运行时可以通过 HTTP 或 telnet 动态添加/删除 mesh 接口，无需重启：

```bash
# HTTP (推荐，olsrd2 内嵌 server → telnet 桥接)
curl "http://127.0.0.1:1980/telnet/add_iface%20tgre0"

# Telnet (兼容旧方式)
echo "/add_iface tgre0" | nc 127.0.0.1 2009
echo "/del_iface tgre0" | nc 127.0.0.1 2009
```

内部直接操作 NHDP 运行时接口（`nhdp_interface_add` / `nhdp_interface_remove`），绕过配置数据库，避免 `oonf_cfg_apply` 同步阻塞事件循环。已存在接口时 remove+add 重建 socket 而非 ++refcount。配合 gre-meshd 可实现邻居变化时自动创建/删除隧道，通信不中断。

## NHDP 单播 Hello

P2P 接口（GRE 隧道）自动使用单播 Hello。普通接口可通过配置启用：

```ini
[interface=eth0]
unicast_hello   true
```

有已知邻居时用单播发送，仅冷启动时回退组播。避免 WAPI STA 芯片组播队列拥塞导致丢包。unicast_hello 模式下定期发送组播 HELLO 避免邻居发现死锁。

## 性能调优

部署脚本自动对 mesh 接口进行性能调优：

- **ring buffer** — RX/TX ring 调大（1024），减少丢包
- **EEE (Energy Efficient Ethernet)** — GW 关闭，消除链路休眠导致的延迟抖动
- **Flow Control** — 节点 eth1/eth2 启用 pause frames (ethtool -A)，缓解拥塞丢包
- **RPS (Receive Packet Steering)** — 启用，多核分发接收中断
- **防 link flap** — netdev_budget 调大 + ethtool 参数组合，减少链路抖动

## 版本历史

详见 [CHANGELOG.md](CHANGELOG.md)。
