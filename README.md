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
                └─────────┘
                     │ 5.8G WAPI
            ┌────────┼────────┐
            ▼        ▼        ▼
        ┌───────┐┌───────┐┌───────┐
        │  L2A  ││  L2B  ││  ...  │  T153, armv7l, Buildroot
        │eth0 AP││eth0 AP││       │  eth0: 下行子网 (10.0.x.0/24)
        │eth1 AP││eth1 AP││       │  eth1/eth2: WAPI STA 上行
        └──┬────┘└──┬────┘└───────┘
           │        │
           ▼        ▼
       ┌──────────────────┐
       │  L3              │  T153, armv7l
       │ eth0 AP: 下行    │  eth1 STA → L2B
       │ eth1 STA → L2B   │  eth2 STA → L2A
       │ eth2 STA → L2A   │
       └──────────────────┘
```

每个节点的 eth0 是 AP 模式，服务下行子网。eth1/eth2 是 WAPI STA，无线连接到 WAPI AP 或其他节点的 AP。

## 项目结构

```
├── upstream/OONF/     # 上游源码 (git submodule)
├── patches/           # 自定义补丁 (.patch)，含 checksum 防篡改
├── toolchain/         # 交叉编译 CMake 工具链
├── daemons/
│   ├── gre-meshd/     # GRE 隧道自动管理 (Go)
│   └── linkd/         # 链路监控守护进程 (Go)
├── deploy/            # 部署脚本及配置
│   ├── config/        # gw / node 配置文件
│   └── deploy.sh      # 一键部署
├── scripts/
│   ├── build.sh       # 构建脚本 (含 Go 编译)
│   └── patch.sh       # 补丁管理工具
├── CMakeLists.txt     # 顶层构建入口
└── output/            # 编译产物（自动生成）
```

## GRE 隧道管理 (gre-meshd)

Go 实现的守护进程，每 2s 轮询 olsrd2 NHDP JSON API，自动为 symmetric 邻居创建/删除 GRE 隧道。隧道 IP 基于 originator 用 Szudzik 配对函数确定性分配 /31 子网。

- 自动检测下行口并配置 IP/dnsmasq/dhcpcd (`/etc/gre-meshd-downlink`)
- 启动时修复 dhcpcd.conf (noipv4ll) + 清理 169.254 地址
- 周期性复检 originator，处理 olsrd2 冷启动滞后
- 信号优雅退出，SIGTERM 触发隧道清理

## 链路监控 (linkd)

linkd 合并了 link-monitord（链路劣化检测）和 sta-manager（AP 管理），通过 WAPI CPE HTTPS API 实现 AP 扫描/切换。

- 每 2s 轮询 olsrd2 NHDP JSON API，滑动窗口检测链路劣化
- 劣化触发自动扫描切换 AP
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

配置文件: `/etc/linkd.conf` (key=value 格式)

## 首次克隆

```bash
git clone --recursive git@github.com:yuukang/olsrd2.git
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

# === ADB 直连部署 (USB 直连节点, 无需 GW) ===
# L2A (自动检测 IP + 子网)
./deploy/deploy.sh node --adb usb:2-2

# L2B (指定下行子网)
./deploy/deploy.sh node --adb usb:2-1 --subnet 10.0.1.0/24

# L3 (无 WAPI IP, 必须指定子网)
./deploy/deploy.sh node --adb usb:2-3 --subnet 10.0.2.0/24
```

ADB 模式自动检测设备 IP，无需密码和跳板。USB 路径通过 `adb devices -l` 确认，每次拔插后需重新识别路径对应的节点身份。

## 更新上游

```bash
git submodule update --remote upstream/OONF
```

## 补丁列表

| 补丁 | 说明 |
|------|------|
| `001-version-from-build.patch` | 从预生成的 version.cmake 加载版本号，支持 `/` 字符的 SOVERSION |
| `002-unicast-hello.patch` | unicast Hello + P2P 组播发送：P2P 接口用组播 target 发（GRE 封成单播），普通接口有邻居时单播、冷启动组播 |
| `003-hot-iface.patch` | 接口热添加/热删除：`/add_iface` `/del_iface` 直接操作 NHDP 运行时，完整初始化 socket（组播地址、接口绑定、SO_BINDTODEVICE） |
| `004-accept-unicast-ptp.patch` | P2P 接口单播包 metric 计算修复 |
| `005-exclude-linklocal-acl.patch` | OS 层过滤 169.254.0.0/16 link-local 地址 + 192.168.71.0/24 WAPI CPE 管理网地址 |
| `006-reflect-guard.patch` | 多网口节点组播回环防护：收到 src 为本机 IP 的 Hello 时跳过 |
| `007-p2p-flood-ipv4.patch` | P2P 接口强制 IPv4 flooding，解决 GRE 链路因 dualstack 分类导致 IPv4 TC 转发被阻 |
| `008-p2p-mpr-fallback.patch` | RFC7181 flooding MPR N2 为空时（P2P 单邻居）默认选为 flooding MPR + 同一邻居双链路时优先 GRE 隧道 |
| `009-sym-guard.patch` | `neigh->symmetric` 上下溢保护 |

## 接口热添加/热删除

olsrd2 运行时可以通过 telnet 动态添加/删除 mesh 接口，无需重启：

```bash
# 创建 GRE 隧道后热加入
echo "/add_iface tgre0" | nc 127.0.0.1 2009

# 删除前先热退出
echo "/del_iface tgre0" | nc 127.0.0.1 2009
```

内部直接操作 NHDP 运行时接口（`nhdp_interface_add` / `nhdp_interface_remove`），绕过配置数据库，避免 `oonf_cfg_apply` 同步阻塞事件循环。配合 gre-meshd 可实现邻居变化时自动创建/删除隧道，通信不中断。

## NHDP 单播 Hello

P2P 接口（GRE 隧道）自动使用单播 Hello。普通接口可通过配置启用：

```ini
[interface=eth0]
unicast_hello   true
```

有已知邻居时用单播发送，仅冷启动时回退组播。避免 WAPI STA 芯片组播队列拥塞导致丢包。

## 补丁管理 (patch.sh)

**切勿直接编辑 `patches/` 目录下的 `.patch` 文件！** 每个 patch 末尾包含 SHA256 checksum，直接编辑会导致校验失败，`apply` 会拒绝执行。

所有补丁操作通过 `scripts/patch.sh` 完成：

```bash
# 基本操作
./scripts/patch.sh apply                # 应用所有补丁
./scripts/patch.sh apply --stop-after N  # 只应用到第 N 个补丁
./scripts/patch.sh revert               # 回滚所有补丁（精准回滚）
./scripts/patch.sh status               # 查看状态
./scripts/patch.sh status --porcelain   # 机器可读格式
./scripts/patch.sh verify               # 完整性验证
```

### 新建补丁

修改未被任何现有 patch 占用的文件时，新建补丁会自动排除已应用 patch 的文件：

```bash
./scripts/patch.sh apply
# 修改 upstream/OONF/ 源码 ...
./scripts/patch.sh create --name <功能名称>
```

如果修改的文件已被其他 patch 占用，使用 `--force` 自动隔离（不同区域自动处理，同区域报错）：

```bash
./scripts/patch.sh create --name <新补丁名> --force
```

### 修改已有补丁

```bash
./scripts/patch.sh apply
# 修改 upstream/OONF/ 源码 ...
./scripts/patch.sh create --name <已有补丁名> --force --dry-run  # 先预览
./scripts/patch.sh create --name <已有补丁名> --force            # 确认后覆盖
```

`create --force` 会自动检查补丁是否已应用（未应用会拒绝），并显示新旧 patch 的文件数/行数对比。文件数减少时会有醒目的 `⚠` 警告。

### 同一文件被多个补丁修改（冲突处理）

`create --force` 检测到同文件冲突时会报错提示。使用 `isolate` 命令自动隔离冲突 patch：

```bash
# 1. 隔离冲突（自动移走冲突 patch 到 tmp/）
./scripts/patch.sh isolate <目标patch编号>

# 2. 修改 upstream/OONF/ 源码

# 3. 生成/覆盖补丁
./scripts/patch.sh create --name <补丁名> --force

# 4. 恢复 + 全量验证
./scripts/patch.sh restore
```

`isolate` 会将冲突的 patch 移到 `tmp/`（已 gitignore），`restore` 恢复并重新 apply 全部。如果 `restore` 时报 warn（patch 无法 apply），说明修改区域有重叠，需要同样流程更新冲突的 patch。

## 版本历史

详见 [CHANGELOG.md](CHANGELOG.md)。

