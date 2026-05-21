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
├── deploy/            # 部署脚本及配置
│   └── config/        # gw / node 配置文件
├── scripts/
│   ├── build.sh       # 构建脚本
│   └── patch.sh       # 补丁管理工具
├── CMakeLists.txt     # 顶层构建入口
└── output/            # 编译产物（自动生成）
```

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
# Gateway
./deploy/deploy.sh gw

# Mesh 节点
./deploy/deploy.sh node --ip <target-ip>
```

## 更新上游

```bash
git submodule update --remote upstream/OONF
```

## 补丁列表

| 补丁 | 说明 |
|------|------|
| `001-version-from-build.patch` | 从预生成的 version.cmake 加载版本号，支持 `/` 字符的 SOVERSION |
| `002-unicast-hello.patch` | NHDP Hello 单播支持：P2P 接口强制单播，已知邻居单播发送，冷启动组播回退 |
| `003-hot-iface.patch` | 接口热添加/热删除：telnet `/add_iface` `/del_iface`，通过 cfg 配置系统运行时接口管理 |
| `004-accept-unicast-ptp.patch` | P2P 接口单播包 metric 计算修复：pointtopoint flag + unicast_hello 兜底检查 |

## 接口热添加/热删除

olsrd2 运行时可以通过 telnet 动态添加/删除 mesh 接口，无需重启：

```bash
# 创建 GRE 隧道后热加入
echo "/add_iface tgre0" | nc 127.0.0.1 2009

# 删除前先热退出
echo "/del_iface tgre0" | nc 127.0.0.1 2009
```

内部通过 cfg 配置系统的运行时接口（`cfg_db_add_namedsection` + `oonf_cfg_trigger_commit`）管理，与 config 文件路径走相同的成熟回调，socket/定时器/地址采集全自动处理。配合链路监控 daemon 可实现邻居变化时自动创建/删除隧道，通信不中断。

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
./scripts/patch.sh create --name <已有补丁名> --force
```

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

### 限制与约束

1. **禁止直接编辑 `.patch` 文件**：checksum 会拦截，必须先 `apply` → 改 upstream 源码 → `create` 重新生成
2. **禁止在未 apply 状态下修改 upstream**：修改 upstream 前必须先 `apply`，否则改动会丢失
3. **禁止对 upstream/OONF 手动运行 `git checkout` 或 `git reset`**：会绕过 `.patches-applied` 状态追踪
4. **禁止多个 patch 修改同一文件**：违反会被拒绝，用 `isolate` 流程解决
5. **从任意目录运行 `patch.sh` 均安全**：所有路径基于脚本位置自动计算
