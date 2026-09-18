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
       │ eth1 STA         │  → L2A
       │ eth2 STA         │  → L2B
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

# === 固定四节点冷启动部署 ===
# 先恢复 GW，再以持久角色识别 ADB 节点。USB 总线路径会在重启后变化，不能写死。
./deploy/deploy.sh gw --core-only
./deploy/deploy.sh node --adb auto --role l2a --core-only
./deploy/deploy.sh node --adb auto --role l2b --core-only
./deploy/deploy.sh node --adb auto --role l3 --core-only

# 四节点全部启动后验收：5 个原生 NHDP 邻居、4 条 GRE、L2A 主回程。
./scripts/verify-fixed-topology.sh

# 隔离或关闭 L2A 分支后验收双向备回程，再恢复 L2A 并重复上一条命令。
./scripts/verify-fixed-topology.sh --route-via l2b
```

也可以使用总控脚本完成整套顺序部署。它只发现一次 GW 管理 IP，等待每个目标和
核心服务就绪后，再继续下一个节点：

```bash
# 自动发现 GW；三台节点 ADB 都可见时使用 ADB，否则经 GW SSH 部署
./deploy/auto-deploy.sh

# 明确指定节点通道
./deploy/auto-deploy.sh --node-transport adb
./deploy/auto-deploy.sh --node-transport ssh

# 不访问串口，使用已知的 GW 管理 IP
./deploy/auto-deploy.sh --gw-ip 172.30.154.222

# 仅检查将执行的顺序和参数，不修改设备
./deploy/auto-deploy.sh --gw-ip 172.30.154.222 --dry-run
```

固定顺序为 `GW → L2A → L2B → L3`。默认只部署 `olsrd2` 和 `gre-meshd`；
使用 `--with-linkd` 可额外部署 linkd。完整验收依赖三台节点可通过 ADB 识别；
SSH 回退模式下如果 ADB 不可见，脚本会完成部署并明确提示跳过现有验收脚本。
SSH 模式部署 L3 时不会使用依赖 Mesh 的 `10.0.2.1` 管理路径；脚本会按 L3 MAC
从 L2A 的 dnsmasq lease 自动找出 `10.0.0.x` 地址，并使用
`GW → L2A → L3` 双跳路径，确保停止 L3 olsrd2 后部署连接仍然存在。

### 串口出现后自动运行

安装主机侧 systemd unit 和 udev 规则后，`ttyUSB*` 或 `ttyACM*` 串口出现时会自动
启动总控脚本：

```bash
sudo ./deploy/install-auto-deploy-service.sh
```

安装动作本身不会开始部署。重新插入串口或重启主机后触发。查看执行状态和日志：

```bash
systemctl status olsrd2-auto-deploy.service
journalctl -u olsrd2-auto-deploy.service -f
```

如需安装后立刻运行一次：

```bash
sudo ./deploy/install-auto-deploy-service.sh --start-now
```

systemd 服务以执行 `sudo` 的普通用户运行，并显式附加 `dialout` 组，因此无需等待
重新登录来获得串口权限。若仓库被移动到其他目录，重新运行安装脚本以更新 unit
中的绝对路径。卸载命令为：

```bash
sudo ./deploy/install-auto-deploy-service.sh --uninstall
```

ADB 模式按 `/etc/olsrd2-topology-role` 识别节点，并在该标识尚未写入时通过固定 `eth0` 地址推断角色。显式 USB 路径仅用于首次写入角色标识；之后应使用 `--adb auto`。

此固定拓扑只部署 `olsrd2` 和 `gre-meshd`；不部署 `linkd`。L3 的 `eth1` 固定连接 L2A（`10.0.0.1`），`eth2` 固定连接 L2B（`10.0.1.1`）。

部署脚本自动完成以下操作：
- 停止旧服务、强制清理僵尸进程 (udhcpc/dhcpcd)
- 清理残留 IP/路由/旧 GRE 隧道
- 推送二进制和配置 (`olsrd2`、`gre-meshd`)
- 写入角色化的静态骨干地址、L3 双 STA DHCP IAID 和端点路由
- 配置 eth/STA 接口性能参数 (ring buffer/EEE/flow control/RPS)
- 在 BusyBox 节点安装启动链: 接口恢复 → `olsrd2` → `gre-meshd`
- `gre-meshd --debug` 日志输出到 `/var/log/`

验收脚本会检查每条 NHDP 邻居所在的原生接口、四个固定 GRE 对端、L2A/L2B 到 L3 的 `/24` 与 `/32` GRE 固定路由、L3 STA 端点路由，以及 GW/L3 双向的 `proto 99` 固定主备路由和实际 ping 数据面。默认要求 L2A 主路径；`--route-via l2b` 用于 L2A 分支故障期间的验收。

部署参数通过 `deploy/deploy.conf` 配置（模板: `deploy.conf.example`）。

### 通过串口发现 GW 管理 IP

GW 管理地址由 DHCP 分配、断电后可能变化时，可以先轮询串口，再继续原有 SSH 部署：

```bash
# 指定串口设备
./deploy/deploy.sh gw --gw-serial /dev/ttyUSB0

# 并行扫描 /dev/serial/by-id/*、/dev/ttyUSB* 和 /dev/ttyACM*
# 只接受默认管理网段 172.30.154.0/24 内的 eth1 地址，因此不会误选 L2/L3。
./deploy/deploy.sh gw --gw-serial auto

# 节点使用同一个动态发现的 GW 作为 SSH ProxyJump
./deploy/deploy.sh node --gw-serial auto --ip 192.168.10.193 --role l2a
```

GW 的 RK3568 控制台默认串口参数为 `1500000 8N1`，管理接口为 `eth1`，轮询超时
90 秒。T153 节点串口为 115200；本功能只查找 GW，因此自动扫描统一使用 GW 的
1500000 波特率。可通过
`--gw-serial-baud`、`--gw-serial-timeout`、`--gw-serial-interface` 和
`--gw-management-subnet` 调整。串口登录账号默认复用 `GW_USER/GW_PASS`，也可设置
`GW_SERIAL_USER`、`GW_SERIAL_PASS`。

`deploy.conf` 中使用 `${GW_IP:-默认值}`，因此环境变量也可以直接覆盖配置：

```bash
GW_IP=172.30.154.31 ./deploy/deploy.sh gw
```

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
